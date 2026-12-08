import { EventEmitter } from 'node:events';
import { Client, Events, GatewayIntentBits } from 'discord.js';
import type { AppDatabase } from '../db/sqlite.js';
import type { BulkProgressState, PublicBot } from '../types.js';
import type { RealtimeGateway } from '../ws/gateway.js';

export interface BotClientUserInfo {
  id: string;
  username: string;
}

export interface ManagedDiscordClient extends EventEmitter {
  login(token: string): Promise<string>;
  destroy(): Promise<void> | void;
  getUserInfo(): BotClientUserInfo | null;
  setUsername(newUsername: string): Promise<BotClientUserInfo>;
  getRawClient?: () => Client;
}

export type BotClientFactory = () => ManagedDiscordClient;

const FATAL_CLOSE_CODES = new Set([4004, 4010, 4011, 4013, 4014]);

export function createDiscordJsClient(): ManagedDiscordClient {
  const emitter = new EventEmitter() as ManagedDiscordClient;
  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  client.once(Events.ClientReady, (readyClient) => {
    emitter.emit('ready', {
      id: readyClient.user.id,
      username: readyClient.user.username,
    } satisfies BotClientUserInfo);
  });

  client.on(Events.ShardDisconnect, (closeEvent) => {
    emitter.emit('disconnect', closeEvent.code);
  });

  client.on(Events.ShardReconnecting, () => {
    emitter.emit('reconnecting');
  });

  client.on(Events.ShardResume, () => {
    emitter.emit('resume');
  });

  client.on(Events.Invalidated, () => {
    emitter.emit('invalidated');
  });

  client.on(Events.Error, (err) => {
    emitter.emit('error', err);
  });

  emitter.login = (token: string) => client.login(token);
  emitter.destroy = () => client.destroy();
  emitter.getUserInfo = () =>
    client.user ? { id: client.user.id, username: client.user.username } : null;
  emitter.setUsername = async (newUsername: string) => {
    if (!client.user) {
      throw new Error('Bot must be logged in to change its Discord username.');
    }
    const updated = await client.user.setUsername(newUsername);
    return { id: updated.id, username: updated.username };
  };
  emitter.getRawClient = () => client;

  return emitter;
}

export interface BotManagerOptions {
  clientFactory?: BotClientFactory;
  baseBackoffMs?: number;
  maxBackoffMs?: number;
  maxReconnectAttempts?: number;
  bulkConcurrency?: number;
  loginStaggerMs?: number;
  loginTimeoutMs?: number;
}

export interface BotActionResult {
  ok: boolean;
  executed: boolean;
  bot: PublicBot;
  message: string;
  error?: string;
}

export interface ActorContext {
  id: string | null;
  username: string;
}

function formatDiscordError(err: unknown): { message: string; fatal: boolean } {
  const raw = err instanceof Error ? err.message : String(err);
  const code =
    typeof err === 'object' && err !== null && 'code' in err
      ? String((err as { code?: unknown }).code ?? '')
      : '';

  if (
    code === 'TokenInvalid' ||
    raw.includes('An invalid token was provided') ||
    raw.includes('4004')
  ) {
    return { message: 'Invalid Discord bot token rejected by Discord (4004).', fatal: true };
  }
  if (code === 'DisallowedIntents' || raw.includes('disallowed intent') || raw.includes('4014')) {
    return {
      message: 'Discord rejected privileged/disallowed Gateway intents (4014).',
      fatal: true,
    };
  }
  return { message: raw, fatal: false };
}

export class BotManager {
  private readonly clients = new Map<string, ManagedDiscordClient>();
  private readonly inFlightOps = new Map<string, Promise<BotActionResult>>();
  private readonly reconnectTimers = new Map<string, NodeJS.Timeout>();
  private readonly manuallyStopped = new Set<string>();
  private readonly clientFactory: BotClientFactory;
  private readonly baseBackoffMs: number;
  private readonly maxBackoffMs: number;
  private readonly maxReconnectAttempts: number;
  private readonly bulkConcurrency: number;
  private readonly loginStaggerMs: number;
  private readonly loginTimeoutMs: number;
  private shuttingDown = false;
  private bulkProgress: BulkProgressState = {
    active: false,
    action: null,
    total: 0,
    completed: 0,
    succeeded: 0,
    failed: 0,
    errors: [],
  };

  constructor(
    private readonly db: AppDatabase,
    private readonly gateway: RealtimeGateway,
    options: BotManagerOptions = {},
  ) {
    this.clientFactory = options.clientFactory ?? createDiscordJsClient;
    this.baseBackoffMs = options.baseBackoffMs ?? 2000;
    this.maxBackoffMs = options.maxBackoffMs ?? 32000;
    this.maxReconnectAttempts = options.maxReconnectAttempts ?? 5;
    this.bulkConcurrency = options.bulkConcurrency ?? 2;
    this.loginStaggerMs = options.loginStaggerMs ?? 500;
    this.loginTimeoutMs = options.loginTimeoutMs ?? 15000;
  }

  public getBulkProgress(): BulkProgressState {
    return { ...this.bulkProgress, errors: [...this.bulkProgress.errors] };
  }

  public getActiveClient(botId: string): ManagedDiscordClient | null {
    return this.clients.get(botId) ?? null;
  }

  private emitBotUpdate(bot: PublicBot): void {
    this.gateway.broadcast('bot:updated', bot);
  }

  private emitBulkProgress(): void {
    this.gateway.broadcast('bot:bulk_progress', this.getBulkProgress());
  }

  private clearReconnectTimer(botId: string): void {
    const timer = this.reconnectTimers.get(botId);
    if (timer) {
      clearTimeout(timer);
      this.reconnectTimers.delete(botId);
    }
  }

  private async loginClientWithTimeout(
    client: ManagedDiscordClient,
    token: string,
  ): Promise<BotClientUserInfo> {
    return new Promise<BotClientUserInfo>((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        reject(new Error(`Discord Gateway login timed out after ${this.loginTimeoutMs}ms.`));
      }, this.loginTimeoutMs);

      const onReady = (info: BotClientUserInfo) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.off('error', onError);
        client.off('disconnect', onDisconnect);
        resolve(info);
      };

      const onError = (err: unknown) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.off('ready', onReady);
        client.off('disconnect', onDisconnect);
        reject(err instanceof Error ? err : new Error(String(err)));
      };

      const onDisconnect = (code: number) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.off('ready', onReady);
        client.off('error', onError);
        reject(new Error(`Discord Gateway closed during login (code=${code}).`));
      };

      client.once('ready', onReady);
      client.once('error', onError);
      client.once('disconnect', onDisconnect);

      Promise.resolve(client.login(token)).catch((err) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        client.off('ready', onReady);
        client.off('error', onError);
        client.off('disconnect', onDisconnect);
        reject(err);
      });
    });
  }

  public async registerAndValidateToken(
    botId: string,
    rawToken: string,
    actor: ActorContext,
  ): Promise<BotActionResult> {
    const existing = this.db.getBotById(botId);
    if (!existing) {
      throw new Error('Bot not found.');
    }

    const token = rawToken.trim();
    if (token.length < 20) {
      throw new Error('Token appears too short to be a valid official Discord bot token.');
    }

    // Stop active client cleanly if rotating token
    if (this.clients.has(botId)) {
      await this.stopBot(botId, actor);
    }

    const tempClient = this.clientFactory();
    try {
      const identity = await this.loginClientWithTimeout(tempClient, token);
      await Promise.resolve(tempClient.destroy());

      const updated = this.db.setBotToken(botId, token, {
        discordUserId: identity.id,
        discordUsername: identity.username,
      })!;

      const log = this.db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'BOT_TOKEN_REGISTERED',
        target: updated.id,
        status: 'success',
        message: `Validated official Discord bot token for "${updated.displayName}" (Discord account: ${identity.username}, ID: ${identity.id}).`,
        isDemo: false,
      });
      this.emitBotUpdate(updated);
      this.gateway.broadcast('log:created', log);

      return {
        ok: true,
        executed: true,
        bot: updated,
        message: `Credentials verified against Discord as ${identity.username} (${identity.id}) and stored encrypted on backend.`,
      };
    } catch (err) {
      try {
        await Promise.resolve(tempClient.destroy());
      } catch {
        // Ignore cleanup failure
      }
      const parsed = formatDiscordError(err);
      const updated = this.db.updateBotRuntimeState(botId, {
        connectionState: 'error',
        lastError: parsed.message,
      })!;

      const log = this.db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'BOT_TOKEN_VALIDATION_FAILED',
        target: updated.id,
        status: 'error',
        message: `Credential validation failed for "${updated.displayName}": ${parsed.message}`,
        isDemo: updated.isDemo,
      });
      this.emitBotUpdate(updated);
      this.gateway.broadcast('log:created', log);

      return {
        ok: false,
        executed: false,
        bot: updated,
        message: parsed.message,
        error: parsed.message,
      };
    }
  }

  public async clearBotToken(botId: string, actor: ActorContext): Promise<PublicBot> {
    if (this.clients.has(botId)) {
      await this.stopBot(botId, actor);
    }
    const updated = this.db.clearBotToken(botId);
    if (!updated) throw new Error('Bot not found.');
    const log = this.db.addLog({
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'BOT_TOKEN_REMOVED',
      target: updated.id,
      status: 'warning',
      message: `Removed stored bot token for "${updated.displayName}".`,
      isDemo: updated.isDemo,
    });
    this.emitBotUpdate(updated);
    this.gateway.broadcast('log:created', log);
    return updated;
  }

  private runExclusive(botId: string, fn: () => Promise<BotActionResult>): Promise<BotActionResult> {
    const existing = this.inFlightOps.get(botId);
    if (existing) {
      // Prevent duplicate login/reconnect loops
      return existing;
    }
    const promise = fn().finally(() => {
      this.inFlightOps.delete(botId);
    });
    this.inFlightOps.set(botId, promise);
    return promise;
  }

  public startBot(botId: string, actor: ActorContext): Promise<BotActionResult> {
    return this.runExclusive(botId, () => this.startBotInternal(botId, actor));
  }

  private async startBotInternal(botId: string, actor: ActorContext): Promise<BotActionResult> {
    const bot = this.db.getBotById(botId);
    if (!bot) throw new Error('Bot not found.');

    this.clearReconnectTimer(botId);
    this.manuallyStopped.delete(botId);

    if (!bot.enabled) {
      const updated = this.db.updateBotRuntimeState(botId, {
        connectionState: 'offline',
        lastError: 'Bot slot is disabled.',
      })!;
      this.emitBotUpdate(updated);
      return {
        ok: false,
        executed: false,
        bot: updated,
        message: `"${updated.displayName}" is disabled. Enable it before starting.`,
        error: 'Bot slot is disabled.',
      };
    }

    if (this.clients.has(botId) && bot.connectionState === 'online') {
      return {
        ok: true,
        executed: false,
        bot,
        message: `"${bot.displayName}" is already online.`,
      };
    }

    const token = this.db.getBotTokenPlaintext(botId);
    if (!token) {
      const msg = 'No official Discord bot token configured for this slot.';
      const updated = this.db.updateBotRuntimeState(botId, {
        connectionState: 'error',
        lastError: msg,
      })!;
      const log = this.db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'BOT_START_FAILED',
        target: updated.id,
        status: 'warning',
        message: `Cannot start "${updated.displayName}": ${msg}`,
        isDemo: updated.isDemo,
      });
      this.emitBotUpdate(updated);
      this.gateway.broadcast('log:created', log);
      return { ok: false, executed: false, bot: updated, message: msg, error: msg };
    }

    // Tear down any lingering client before creating a new one
    const stale = this.clients.get(botId);
    if (stale) {
      this.clients.delete(botId);
      try {
        await Promise.resolve(stale.destroy());
      } catch {
        // Ignore
      }
    }

    const connectingBot = this.db.updateBotRuntimeState(botId, {
      connectionState: 'connecting',
      lastError: null,
    })!;
    this.emitBotUpdate(connectingBot);

    const client = this.clientFactory();
    this.clients.set(botId, client);

    try {
      const identity = await this.loginClientWithTimeout(client, token);
      this.attachRuntimeListeners(botId, client);

      const now = new Date().toISOString();
      const onlineBot = this.db.updateBotRuntimeState(botId, {
        connectionState: 'online',
        discordUserId: identity.id,
        discordUsername: identity.username,
        lastConnectedAt: now,
        tokenVerifiedAt: now,
        lastError: null,
        reconnectAttempts: 0,
        isDemo: false,
      })!;

      const log = this.db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'BOT_ONLINE',
        target: onlineBot.id,
        status: 'success',
        message: `"${onlineBot.displayName}" logged into Discord as ${identity.username} (${identity.id}).`,
        isDemo: false,
      });
      this.emitBotUpdate(onlineBot);
      this.gateway.broadcast('log:created', log);

      return {
        ok: true,
        executed: true,
        bot: onlineBot,
        message: `"${onlineBot.displayName}" is now online as ${identity.username}.`,
      };
    } catch (err) {
      this.clients.delete(botId);
      try {
        await Promise.resolve(client.destroy());
      } catch {
        // Ignore
      }

      const parsed = formatDiscordError(err);
      const errBot = this.db.updateBotRuntimeState(botId, {
        connectionState: 'error',
        lastError: parsed.message,
      })!;
      const log = this.db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'BOT_START_FAILED',
        target: errBot.id,
        status: 'error',
        message: `Failed starting "${errBot.displayName}": ${parsed.message}`,
        isDemo: errBot.isDemo,
      });
      this.emitBotUpdate(errBot);
      this.gateway.broadcast('log:created', log);

      return {
        ok: false,
        executed: false,
        bot: errBot,
        message: parsed.message,
        error: parsed.message,
      };
    }
  }

  private attachRuntimeListeners(botId: string, client: ManagedDiscordClient): void {
    client.on('disconnect', (code: number) => {
      if (this.clients.get(botId) !== client) return;
      if (this.manuallyStopped.has(botId) || this.shuttingDown) return;

      if (FATAL_CLOSE_CODES.has(code)) {
        this.clients.delete(botId);
        try {
          void Promise.resolve(client.destroy());
        } catch {
          // Ignore
        }
        const msg = `Fatal Discord Gateway close code ${code}. Reconnect halted; inspect token/intents.`;
        const updated = this.db.updateBotRuntimeState(botId, {
          connectionState: 'error',
          lastError: msg,
        });
        if (updated) {
          this.emitBotUpdate(updated);
          const log = this.db.addLog({
            actorUserId: null,
            actorUsername: 'bot-manager',
            action: 'BOT_FATAL_DISCONNECT',
            target: updated.id,
            status: 'error',
            message: `"${updated.displayName}": ${msg}`,
            isDemo: updated.isDemo,
          });
          this.gateway.broadcast('log:created', log);
          this.gateway.notifyOperators({
            kind: 'disconnect',
            severity: 'error',
            title: `${updated.displayName} Disconnected (Fatal)`,
            message: msg,
            botId: updated.id,
          });
        }
        return;
      }

      this.scheduleReconnect(botId, `Gateway disconnected (code=${code})`);
    });

    client.on('reconnecting', () => {
      if (this.clients.get(botId) !== client || this.manuallyStopped.has(botId)) return;
      const updated = this.db.updateBotRuntimeState(botId, {
        connectionState: 'reconnecting',
      });
      if (updated) this.emitBotUpdate(updated);
    });

    client.on('resume', () => {
      if (this.clients.get(botId) !== client) return;
      this.clearReconnectTimer(botId);
      const updated = this.db.updateBotRuntimeState(botId, {
        connectionState: 'online',
        lastError: null,
        reconnectAttempts: 0,
      });
      if (updated) this.emitBotUpdate(updated);
    });

    client.on('invalidated', () => {
      if (this.clients.get(botId) !== client || this.manuallyStopped.has(botId)) return;
      this.scheduleReconnect(botId, 'Discord session invalidated');
    });

    client.on('error', (err: unknown) => {
      if (this.clients.get(botId) !== client) return;
      const parsed = formatDiscordError(err);
      const updated = this.db.updateBotRuntimeState(botId, {
        lastError: parsed.message,
      });
      if (updated) {
        this.emitBotUpdate(updated);
        const log = this.db.addLog({
          actorUserId: null,
          actorUsername: 'bot-manager',
          action: 'BOT_RUNTIME_ERROR',
          target: updated.id,
          status: 'warning',
          message: `"${updated.displayName}" error: ${parsed.message}`,
          isDemo: updated.isDemo,
        });
        this.gateway.broadcast('log:created', log);
      }
    });
  }

  private scheduleReconnect(botId: string, reason: string): void {
    if (this.shuttingDown || this.manuallyStopped.has(botId)) return;
    if (this.reconnectTimers.has(botId) || this.inFlightOps.has(botId)) return;

    const bot = this.db.getBotById(botId);
    if (!bot || !bot.enabled) return;

    const nextAttempt = bot.reconnectAttempts + 1;
    if (nextAttempt > this.maxReconnectAttempts) {
      const active = this.clients.get(botId);
      if (active) {
        this.clients.delete(botId);
        try {
          void Promise.resolve(active.destroy());
        } catch {
          // Ignore
        }
      }
      const msg = `${reason}. Exhausted max reconnect attempts (${this.maxReconnectAttempts}).`;
      const updated = this.db.updateBotRuntimeState(botId, {
        connectionState: 'error',
        lastError: msg,
      })!;
      const log = this.db.addLog({
        actorUserId: null,
        actorUsername: 'bot-manager',
        action: 'BOT_RECONNECT_EXHAUSTED',
        target: updated.id,
        status: 'error',
        message: `"${updated.displayName}": ${msg}`,
        isDemo: updated.isDemo,
      });
      this.emitBotUpdate(updated);
      this.gateway.broadcast('log:created', log);
      this.gateway.notifyOperators({
        kind: 'reconnect_failed',
        severity: 'error',
        title: `${updated.displayName} Reconnect Failed`,
        message: msg,
        botId: updated.id,
      });
      return;
    }

    const delayMs = Math.min(this.baseBackoffMs * 2 ** (nextAttempt - 1), this.maxBackoffMs);
    const updated = this.db.updateBotRuntimeState(botId, {
      connectionState: 'reconnecting',
      reconnectAttempts: nextAttempt,
      lastError: `${reason}. Reconnecting in ${delayMs}ms (attempt ${nextAttempt}/${this.maxReconnectAttempts})`,
    })!;
    this.emitBotUpdate(updated);

    const timer = setTimeout(() => {
      this.reconnectTimers.delete(botId);
      if (this.shuttingDown || this.manuallyStopped.has(botId)) return;
      void this.runExclusive(botId, async () => {
        const res = await this.startBotInternal(botId, {
          id: null,
          username: 'bot-manager',
        });
        // Preserve reconnectAttempts counter if retry failed again
        if (!res.ok) {
          this.db.updateBotRuntimeState(botId, { reconnectAttempts: nextAttempt });
          const current = this.db.getBotById(botId);
          if (current && current.connectionState === 'error') {
            this.scheduleReconnect(botId, res.error ?? 'Reconnect failed');
          }
        }
        return res;
      });
    }, delayMs);

    this.reconnectTimers.set(botId, timer);
  }

  public stopBot(botId: string, actor: ActorContext): Promise<BotActionResult> {
    return this.runExclusive(botId, () => this.stopBotInternal(botId, actor));
  }

  private async stopBotInternal(botId: string, actor: ActorContext): Promise<BotActionResult> {
    const bot = this.db.getBotById(botId);
    if (!bot) throw new Error('Bot not found.');

    this.manuallyStopped.add(botId);
    this.clearReconnectTimer(botId);

    const client = this.clients.get(botId);
    if (client) {
      this.clients.delete(botId);
      try {
        await Promise.resolve(client.destroy());
      } catch {
        // Ignore cleanup failure
      }
    }

    const updated = this.db.updateBotRuntimeState(botId, {
      connectionState: 'offline',
      reconnectAttempts: 0,
      lastError: null,
    })!;

    const log = this.db.addLog({
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'BOT_STOPPED',
      target: updated.id,
      status: 'info',
      message: `Stopped "${updated.displayName}".`,
      isDemo: updated.isDemo,
    });
    this.emitBotUpdate(updated);
    this.gateway.broadcast('log:created', log);

    return {
      ok: true,
      executed: true,
      bot: updated,
      message: `"${updated.displayName}" stopped cleanly.`,
    };
  }

  public async restartBot(botId: string, actor: ActorContext): Promise<BotActionResult> {
    await this.stopBot(botId, actor);
    return this.startBot(botId, actor);
  }

  public async reconnectBot(botId: string, actor: ActorContext): Promise<BotActionResult> {
    this.db.updateBotRuntimeState(botId, { reconnectAttempts: 0, lastError: null });
    return this.restartBot(botId, actor);
  }

  public async runBulk(
    action: 'start-all' | 'stop-all' | 'restart-all' | 'start-selected' | 'stop-selected' | 'reconnect-failed',
    actor: ActorContext,
    selectedIds?: string[],
  ): Promise<BulkProgressState> {
    const allBots = this.db.listBots();
    let targetBots: PublicBot[] = [];

    if (action === 'start-all' || action === 'stop-all' || action === 'restart-all') {
      targetBots =
        action === 'start-all' ? allBots.filter((b) => b.enabled) : allBots;
    } else if (action === 'start-selected' || action === 'stop-selected') {
      const idSet = new Set(selectedIds ?? []);
      targetBots = allBots.filter((b) => idSet.has(b.id));
    } else if (action === 'reconnect-failed') {
      targetBots = allBots.filter(
        (b) => b.enabled && (b.connectionState === 'error' || b.connectionState === 'reconnecting'),
      );
    }

    this.bulkProgress = {
      active: true,
      action,
      total: targetBots.length,
      completed: 0,
      succeeded: 0,
      failed: 0,
      errors: [],
    };
    this.emitBulkProgress();

    const isLoginOp = action !== 'stop-all' && action !== 'stop-selected';
    const queue = [...targetBots];
    const workerCount = Math.min(this.bulkConcurrency, Math.max(1, queue.length));

    const workers = Array.from({ length: workerCount }, async (_, workerIdx) => {
      if (isLoginOp && workerIdx > 0 && this.loginStaggerMs > 0) {
        await new Promise((r) => setTimeout(r, workerIdx * this.loginStaggerMs));
      }
      while (queue.length > 0) {
        const bot = queue.shift();
        if (!bot) break;

        let res: BotActionResult;
        try {
          if (action === 'start-all' || action === 'start-selected') {
            res = await this.startBot(bot.id, actor);
          } else if (action === 'stop-all' || action === 'stop-selected') {
            res = await this.stopBot(bot.id, actor);
          } else if (action === 'restart-all') {
            res = await this.restartBot(bot.id, actor);
          } else {
            res = await this.reconnectBot(bot.id, actor);
          }
        } catch (err) {
          res = {
            ok: false,
            executed: false,
            bot,
            message: err instanceof Error ? err.message : String(err),
            error: err instanceof Error ? err.message : String(err),
          };
        }

        this.bulkProgress.completed += 1;
        if (res.ok) {
          this.bulkProgress.succeeded += 1;
        } else {
          this.bulkProgress.failed += 1;
          this.bulkProgress.errors.push({
            botId: bot.id,
            displayName: bot.displayName,
            error: res.error ?? res.message,
          });
        }
        this.emitBulkProgress();

        if (isLoginOp && queue.length > 0 && this.loginStaggerMs > 0) {
          await new Promise((r) => setTimeout(r, this.loginStaggerMs));
        }
      }
    });

    await Promise.all(workers);
    this.bulkProgress.active = false;
    this.emitBulkProgress();
    return this.getBulkProgress();
  }

  public async changeDiscordUsername(
    botId: string,
    newUsername: string,
    actor: ActorContext,
  ): Promise<{ ok: boolean; bot: PublicBot; message: string }> {
    const bot = this.db.getBotById(botId);
    if (!bot) throw new Error('Bot not found.');

    const client = this.clients.get(botId);
    if (!client || bot.connectionState !== 'online') {
      throw new Error(
        'Bot must be online with an active Discord connection to attempt changing its Discord username, or change it in the Discord Developer Portal.',
      );
    }

    try {
      const updatedIdentity = await client.setUsername(newUsername);
      const updated = this.db.updateBotRuntimeState(botId, {
        discordUsername: updatedIdentity.username,
      })!;
      const log = this.db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'BOT_DISCORD_USERNAME_CHANGED',
        target: updated.id,
        status: 'success',
        message: `Updated actual Discord account username for "${updated.displayName}" to "${updatedIdentity.username}".`,
        isDemo: false,
      });
      this.emitBotUpdate(updated);
      this.gateway.broadcast('log:created', log);
      return {
        ok: true,
        bot: updated,
        message: `Discord account username updated to "${updatedIdentity.username}".`,
      };
    } catch (err) {
      const msg =
        err instanceof Error
          ? err.message
          : 'Discord rejected username change (Discord rate limits username updates to ~2/hour).';
      const log = this.db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'BOT_DISCORD_USERNAME_FAILED',
        target: bot.id,
        status: 'warning',
        message: `Discord rejected username update for "${bot.displayName}": ${msg}`,
        isDemo: bot.isDemo,
      });
      this.gateway.broadcast('log:created', log);
      throw new Error(
        `Discord API rejected username change: ${msg}. You can also update the bot username in the Discord Developer Portal.`,
      );
    }
  }

  public async disconnectAllForReset(): Promise<void> {
    for (const botId of this.reconnectTimers.keys()) {
      this.clearReconnectTimer(botId);
    }
    const entries = Array.from(this.clients.entries());
    this.clients.clear();
    await Promise.allSettled(
      entries.map(async ([botId, client]) => {
        this.manuallyStopped.add(botId);
        await Promise.resolve(client.destroy());
        this.db.updateBotRuntimeState(botId, {
          connectionState: 'offline',
          reconnectAttempts: 0,
        });
      }),
    );
  }

  public async shutdownAll(): Promise<void> {
    this.shuttingDown = true;
    await this.disconnectAllForReset();
  }
}
