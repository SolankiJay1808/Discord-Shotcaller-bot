import { randomUUID } from 'node:crypto';
import type { Server as HttpServer } from 'node:http';
import { Server as SocketIOServer } from 'socket.io';
import { WebSocket, WebSocketServer } from 'ws';
import { z } from 'zod';
import { computeEffectivePermissions } from '../auth/policy.js';
import { parseCookieValue, permissions, resolveUserFromSessionCookie } from '../auth/rbac.js';
import { config } from '../config.js';
import type { AppDatabase } from '../db/sqlite.js';
import type { EffectivePermissions, OperatorNotification, PublicUser } from '../types.js';

interface AuthedWebSocket extends WebSocket {
  userId?: string;
}

const inboundActionSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('ping') }),
  z.object({
    type: z.literal('bot:rename_display'),
    botId: z.string().min(1),
    displayName: z.string().trim().min(1).max(48),
  }),
  z.object({
    type: z.literal('relay:request_handover'),
  }),
]);

export class RealtimeGateway {
  private readonly wss: WebSocketServer;
  private readonly io: SocketIOServer;

  constructor(server: HttpServer, private readonly db: AppDatabase) {
    // 1. Primary Socket.IO realtime server (/socket.io)
    this.io = new SocketIOServer(server, {
      path: '/socket.io',
      cors: { origin: true, credentials: true },
    });

    this.io.use((socket, next) => {
      const cookieToken = parseCookieValue(socket.handshake.headers.cookie, config.sessionCookieName);
      const resolved = resolveUserFromSessionCookie(this.db, cookieToken);
      if (!resolved) {
        this.db.addLog({
          actorUserId: null,
          actorUsername: 'anonymous',
          action: 'ACCESS_DENIED',
          target: '/socket.io',
          status: 'warning',
          message: 'Rejected unauthenticated Socket.IO handshake.',
          isDemo: false,
        });
        next(new Error('UNAUTHORIZED'));
        return;
      }
      (socket.data as { userId?: string }).userId = resolved.user.id;
      next();
    });

    this.io.on('connection', (socket) => {
      const userId = (socket.data as { userId?: string }).userId;
      const freshUser = userId ? this.db.getUserById(userId) : null;
      if (!freshUser) {
        socket.disconnect(true);
        return;
      }
      const settings = this.db.getSettings();
      const perms = computeEffectivePermissions(
        freshUser,
        this.db.listRoleMappings(settings.configuredGuildId),
        settings,
      );
      socket.emit('connected', {
        userId: freshUser.id,
        role: freshUser.role,
        effectiveGroups: perms.effectiveGroups,
        serverTime: new Date().toISOString(),
      });

      socket.on('action', (payload: unknown, ack?: (res: unknown) => void) => {
        const res = this.processAction(userId!, payload);
        if (ack) ack(res);
        else if (res && typeof res === 'object' && 'type' in res && (res as { type: string }).type === 'error') {
          socket.emit('error', res);
        }
      });
    });

    // 2. Legacy /ws endpoint preserved for raw WebSocket clients & tests
    this.wss = new WebSocketServer({ noServer: true });

    server.on('upgrade', (req, socket, head) => {
      const reqUrl = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
      if (reqUrl.pathname.startsWith('/socket.io')) {
        // Let Socket.IO's upgrade handler process /socket.io
        return;
      }
      if (reqUrl.pathname !== '/ws') {
        socket.destroy();
        return;
      }

      const cookieToken = parseCookieValue(req.headers.cookie, config.sessionCookieName);
      const resolved = resolveUserFromSessionCookie(this.db, cookieToken);
      if (!resolved) {
        this.db.addLog({
          actorUserId: null,
          actorUsername: 'anonymous',
          action: 'ACCESS_DENIED',
          target: '/ws',
          status: 'warning',
          message: 'Rejected unauthenticated WebSocket upgrade on /ws.',
          isDemo: false,
        });
        socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
        socket.destroy();
        return;
      }

      this.wss.handleUpgrade(req, socket, head, (ws) => {
        const authedWs = ws as AuthedWebSocket;
        authedWs.userId = resolved.user.id;
        this.wss.emit('connection', authedWs, resolved.user, resolved.permissions);
      });
    });

    this.wss.on(
      'connection',
      (ws: AuthedWebSocket, user: PublicUser, perms: EffectivePermissions) => {
        this.sendJson(ws, {
          type: 'connected',
          userId: user.id,
          role: user.role,
          effectiveGroups: perms.effectiveGroups,
          serverTime: new Date().toISOString(),
        });

        ws.on('message', (raw) => {
          let parsedJson: unknown;
          try {
            parsedJson = JSON.parse(raw.toString());
          } catch {
            this.sendJson(ws, { type: 'error', code: 'BAD_JSON', message: 'Malformed JSON payload.' });
            return;
          }
          if (!ws.userId) return;
          const res = this.processAction(ws.userId, parsedJson);
          if (res) {
            this.sendJson(ws, res);
          }
        });
      },
    );
  }

  private processAction(userId: string, payload: unknown): Record<string, unknown> | null {
    const freshUser = this.db.getUserById(userId);
    if (!freshUser) {
      return { type: 'error', code: 'UNAUTHORIZED', message: 'Session invalid or expired.' };
    }

    const settings = this.db.getSettings();
    const mappings = this.db.listRoleMappings(settings.configuredGuildId);
    const effectivePerms = computeEffectivePermissions(freshUser, mappings, settings);

    const parsed = inboundActionSchema.safeParse(payload);
    if (!parsed.success) {
      return {
        type: 'error',
        code: 'INVALID_ACTION',
        message: parsed.error.issues[0]?.message ?? 'Invalid WebSocket command.',
      };
    }

    if (parsed.data.type === 'ping') {
      return { type: 'pong', serverTime: new Date().toISOString() };
    }

    if (parsed.data.type === 'bot:rename_display') {
      if (!permissions.canEditBotDisplayNames(effectivePerms)) {
        const log = this.db.addLog({
          actorUserId: freshUser.id,
          actorUsername: freshUser.username,
          action: 'ACCESS_DENIED',
          target: 'ws:bot:rename_display',
          status: 'warning',
          message: `Denied WS bot:rename_display for "${freshUser.username}".`,
          isDemo: freshUser.isDemo,
        });
        this.broadcast('log:created', log);
        return {
          type: 'error',
          code: 'FORBIDDEN',
          message: 'Your account is not authorized to rename bot display names.',
        };
      }
      const updated = this.db.updateBotDisplayName(parsed.data.botId, parsed.data.displayName);
      if (!updated) {
        return { type: 'error', code: 'NOT_FOUND', message: 'Bot not found.' };
      }
      const log = this.db.addLog({
        actorUserId: freshUser.id,
        actorUsername: freshUser.username,
        action: 'BOT_DISPLAY_NAME_UPDATED',
        target: updated.id,
        status: 'success',
        message: `Updated local display name to "${updated.displayName}" (Discord account username "${updated.discordUsername}" unchanged).`,
        isDemo: updated.isDemo,
      });
      this.broadcast('bot:updated', updated);
      this.broadcast('log:created', log);
      return { type: 'ok', bot: updated };
    }

    if (parsed.data.type === 'relay:request_handover') {
      if (!permissions.canRequestHandover(effectivePerms)) {
        const log = this.db.addLog({
          actorUserId: freshUser.id,
          actorUsername: freshUser.username,
          action: 'ACCESS_DENIED',
          target: 'ws:relay:request_handover',
          status: 'warning',
          message: `Denied WS relay:request_handover for "${freshUser.username}".`,
          isDemo: freshUser.isDemo,
        });
        this.broadcast('log:created', log);
        return {
          type: 'error',
          code: 'FORBIDDEN',
          message: 'Only authorized Assistant Shotcallers can request handover.',
        };
      }
      const log = this.db.addLog({
        actorUserId: freshUser.id,
        actorUsername: freshUser.username,
        action: 'HANDOVER_REQUESTED',
        target: 'relay-engine',
        status: 'info',
        message: `Assistant Shotcaller "${freshUser.username}" requested voice handover.`,
        isDemo: freshUser.isDemo,
      });
      this.broadcast('log:created', log);
      return { type: 'ok' };
    }

    return null;
  }

  private sendJson(ws: WebSocket, payload: unknown): void {
    if (ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(payload));
    }
  }

  public broadcast(type: string, data: unknown): void {
    this.io.emit(type, data);
    const serialized = JSON.stringify({ type, data, timestamp: new Date().toISOString() });
    for (const client of this.wss.clients) {
      if (client.readyState === WebSocket.OPEN) {
        client.send(serialized);
      }
    }
  }

  public notifyOperators(
    input: Omit<OperatorNotification, 'id' | 'timestamp'>,
  ): OperatorNotification {
    const notification: OperatorNotification = {
      id: `notif-${randomUUID().slice(0, 8)}`,
      timestamp: new Date().toISOString(),
      ...input,
    };
    this.broadcast('operator:notification', notification);
    return notification;
  }

  public close(): void {
    this.io.close();
    this.wss.close();
  }
}
