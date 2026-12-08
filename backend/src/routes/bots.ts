import { Router } from 'express';
import { z } from 'zod';
import {
  type AuthenticatedRequest,
  permissions,
  requireAuth,
  requirePermission,
} from '../auth/rbac.js';
import type { BotManager } from '../botManager/BotManager.js';
import type { AppDatabase } from '../db/sqlite.js';
import type { VoiceRelayEngine } from '../voice/VoiceRelayEngine.js';
import type { RealtimeGateway } from '../ws/gateway.js';

const displayNameSchema = z.object({
  displayName: z
    .string()
    .trim()
    .min(1, 'Display name cannot be empty.')
    .max(48, 'Display name must be 48 characters or fewer.'),
});

const tokenRegisterSchema = z.object({
  token: z.string().trim().min(20, 'Official Discord bot token is too short.').max(256),
});

const discordUsernameSchema = z.object({
  username: z.string().trim().min(2).max(32),
  confirmed: z.literal(true, {
    errorMap: () => ({ message: 'Explicit confirmation is required to change Discord username.' }),
  }),
});

const botConfigSchema = z.object({
  enabled: z.boolean().optional(),
  volume: z.number().int().min(0).max(200).optional(),
  isMuted: z.boolean().optional(),
  assignedGuildId: z.string().trim().max(32).nullable().optional(),
  assignedGuildName: z.string().trim().max(64).nullable().optional(),
  assignedChannelId: z.string().trim().max(32).nullable().optional(),
  assignedChannelName: z.string().trim().max(64).nullable().optional(),
});

const singleActionSchema = z.object({
  action: z.enum(['start', 'stop', 'restart', 'reconnect', 'mute', 'unmute']),
});

const bulkActionSchema = z.object({
  action: z.enum([
    'start-all',
    'stop-all',
    'restart-all',
    'start-selected',
    'stop-selected',
    'reconnect-failed',
  ]),
  botIds: z.array(z.string().min(1)).optional(),
});

export function createBotsRouter(
  db: AppDatabase,
  gateway: RealtimeGateway,
  botManager: BotManager,
  voiceRelay: VoiceRelayEngine,
): Router {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/', (_req, res) => {
    const bots = db.listBots();
    res.json({ bots, total: bots.length, bulkProgress: botManager.getBulkProgress() });
  });

  router.get('/bulk-progress', (_req, res) => {
    res.json({ progress: botManager.getBulkProgress() });
  });

  router.get('/:id', (req, res) => {
    const bot = db.getBotById(String(req.params.id));
    if (!bot) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Bot not found.' });
      return;
    }
    res.json({ bot });
  });

  router.put(
    '/:id/token',
    requirePermission(
      db,
      permissions.canManageSecrets,
      'Only Super Admins can register or update bot tokens.',
    ),
    async (req: AuthenticatedRequest, res) => {
      const parsed = tokenRegisterSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: parsed.error.issues[0]?.message ?? 'Invalid bot token payload.',
        });
        return;
      }

      const botId = String(req.params.id);
      if (!db.getBotById(botId)) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Bot not found.' });
        return;
      }

      try {
        const result = await botManager.registerAndValidateToken(botId, parsed.data.token, {
          id: req.user!.id,
          username: req.user!.username,
        });
        res.status(result.ok ? 200 : 422).json(result);
      } catch (err) {
        res.status(400).json({
          error: 'TOKEN_VALIDATION_ERROR',
          message: err instanceof Error ? err.message : 'Failed validating token.',
        });
      }
    },
  );

  router.delete(
    '/:id/token',
    requirePermission(
      db,
      permissions.canManageSecrets,
      'Only Super Admins can remove bot tokens.',
    ),
    async (req: AuthenticatedRequest, res) => {
      const botId = String(req.params.id);
      if (!db.getBotById(botId)) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Bot not found.' });
        return;
      }
      const bot = await botManager.clearBotToken(botId, {
        id: req.user!.id,
        username: req.user!.username,
      });
      res.json({ ok: true, bot });
    },
  );

  router.patch(
    '/:id/display-name',
    requirePermission(
      db,
      permissions.canEditBotDisplayNames,
      'Only Super Admins or explicitly authorized Bot Operators can edit bot display names.',
    ),
    (req: AuthenticatedRequest, res) => {
      const parsed = displayNameSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: parsed.error.issues[0]?.message ?? 'Invalid display name.',
        });
        return;
      }

      const botId = String(req.params.id);
      const existing = db.getBotById(botId);
      if (!existing) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Bot not found.' });
        return;
      }

      const settings = db.getSettings();
      const duplicate = db.findDuplicateDisplayName(parsed.data.displayName, botId);
      let duplicateWarning: string | null = null;

      if (duplicate) {
        if (settings.duplicateDisplayNamePolicy === 'block') {
          res.status(409).json({
            error: 'DUPLICATE_DISPLAY_NAME',
            message: `Display name "${parsed.data.displayName}" is already used by ${duplicate.id}. Duplicate names are blocked by policy.`,
          });
          return;
        }
        if (settings.duplicateDisplayNamePolicy === 'warn') {
          duplicateWarning = `Warning: "${parsed.data.displayName}" is already used by ${duplicate.id} (internal IDs remain unique).`;
        }
      }

      const updated = db.updateBotDisplayName(botId, parsed.data.displayName)!;
      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'BOT_DISPLAY_NAME_UPDATED',
        target: updated.id,
        status: duplicateWarning ? 'warning' : 'success',
        message: duplicateWarning
          ? `Local display name changed to "${updated.displayName}" (${duplicateWarning}).`
          : `Local display name changed to "${updated.displayName}" (actual Discord username "${updated.discordUsername}" unchanged).`,
        isDemo: updated.isDemo,
      });

      gateway.broadcast('bot:updated', updated);
      gateway.broadcast('log:created', log);
      res.json({ bot: updated, duplicateWarning });
    },
  );

  router.post(
    '/:id/discord-username',
    requirePermission(
      db,
      permissions.canManageSecrets,
      'Only Super Admins can attempt updating an actual Discord bot username.',
    ),
    async (req: AuthenticatedRequest, res) => {
      const parsed = discordUsernameSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: parsed.error.issues[0]?.message ?? 'Invalid username payload.',
        });
        return;
      }

      try {
        const result = await botManager.changeDiscordUsername(
          String(req.params.id),
          parsed.data.username,
          { id: req.user!.id, username: req.user!.username },
        );
        res.json(result);
      } catch (err) {
        res.status(400).json({
          error: 'DISCORD_USERNAME_UPDATE_FAILED',
          message: err instanceof Error ? err.message : 'Discord rejected username update.',
        });
      }
    },
  );

  router.patch(
    '/:id/config',
    requirePermission(
      db,
      permissions.canOperateBots,
      'Only Super Admins and Bot Operators can modify bot configuration.',
    ),
    (req: AuthenticatedRequest, res) => {
      const parsed = botConfigSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: parsed.error.issues[0]?.message ?? 'Invalid bot config.',
        });
        return;
      }

      const botId = String(req.params.id);
      const updated = db.updateBotConfig(botId, parsed.data);
      if (!updated) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Bot not found.' });
        return;
      }

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'BOT_CONFIG_UPDATED',
        target: updated.id,
        status: 'info',
        message: `Updated "${updated.displayName}" (enabled=${updated.enabled}, vol=${updated.volume}%, muted=${updated.isMuted}).`,
        isDemo: updated.isDemo,
      });

      gateway.broadcast('bot:updated', updated);
      gateway.broadcast('log:created', log);
      voiceRelay.refreshBotAudioConfig(updated.id);
      res.json({ bot: updated });
    },
  );

  router.post(
    '/bulk',
    requirePermission(
      db,
      permissions.canOperateBots,
      'Only Super Admins and Bot Operators can trigger bulk bot lifecycle actions.',
    ),
    async (req: AuthenticatedRequest, res) => {
      const parsed = bulkActionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message:
            'Expected action: start-all | stop-all | restart-all | start-selected | stop-selected | reconnect-failed.',
        });
        return;
      }

      if (
        (parsed.data.action === 'start-selected' || parsed.data.action === 'stop-selected') &&
        (!parsed.data.botIds || parsed.data.botIds.length === 0)
      ) {
        res.status(400).json({
          error: 'NO_BOTS_SELECTED',
          message: 'Select at least one bot for selected bulk operation.',
        });
        return;
      }

      const progress = await botManager.runBulk(
        parsed.data.action,
        { id: req.user!.id, username: req.user!.username },
        parsed.data.botIds,
      );

      res.json({
        executed: progress.succeeded > 0,
        liveOperation: true,
        action: parsed.data.action,
        progress,
        message:
          progress.total === 0
            ? `No eligible bots matched "${parsed.data.action}".`
            : `Completed "${parsed.data.action}": ${progress.succeeded}/${progress.total} succeeded, ${progress.failed} failed.`,
      });
    },
  );

  router.post(
    '/:id/action',
    requirePermission(
      db,
      permissions.canOperateBots,
      'Only Super Admins and Bot Operators can control bots.',
    ),
    async (req: AuthenticatedRequest, res) => {
      const parsed = singleActionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'Expected action: start | stop | restart | reconnect | mute | unmute.',
        });
        return;
      }

      const botId = String(req.params.id);
      const bot = db.getBotById(botId);
      if (!bot) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Bot not found.' });
        return;
      }

      if (parsed.data.action === 'mute' || parsed.data.action === 'unmute') {
        const isMuted = parsed.data.action === 'mute';
        const updated = db.updateBotConfig(bot.id, { isMuted })!;
        const log = db.addLog({
          actorUserId: req.user!.id,
          actorUsername: req.user!.username,
          action: isMuted ? 'BOT_MUTED' : 'BOT_UNMUTED',
          target: updated.id,
          status: 'success',
          message: `Set persisted mute state for "${updated.displayName}" to ${isMuted}.`,
          isDemo: updated.isDemo,
        });
        gateway.broadcast('bot:updated', updated);
        gateway.broadcast('log:created', log);
        voiceRelay.refreshBotAudioConfig(updated.id);
        res.json({
          ok: true,
          executed: true,
          liveOperation: false,
          bot: updated,
          message: `Persisted mute=${isMuted} in SQLite.`,
        });
        return;
      }

      const actor = { id: req.user!.id, username: req.user!.username };
      let result;
      if (parsed.data.action === 'start') {
        result = await botManager.startBot(botId, actor);
      } else if (parsed.data.action === 'stop') {
        result = await botManager.stopBot(botId, actor);
      } else if (parsed.data.action === 'restart') {
        result = await botManager.restartBot(botId, actor);
      } else {
        result = await botManager.reconnectBot(botId, actor);
      }

      res.json({
        ...result,
        liveOperation: true,
        action: parsed.data.action,
      });
    },
  );

  return router;
}
