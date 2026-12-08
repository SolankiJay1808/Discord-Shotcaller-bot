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

export function createLogsRouter(db: AppDatabase): Router {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/', (req, res) => {
    const rawPage = Number(req.query.page ?? '1');
    const rawPageSize = Number(req.query.pageSize ?? req.query.limit ?? '25');
    const status = typeof req.query.status === 'string' ? req.query.status : 'all';
    const search = typeof req.query.search === 'string' ? req.query.search : '';

    const result = db.queryLogs({
      page: Number.isFinite(rawPage) ? rawPage : 1,
      pageSize: Number.isFinite(rawPageSize) ? rawPageSize : 25,
      status,
      search,
    });
    res.json(result);
  });

  return router;
}

const settingsPatchSchema = z.object({
  relayMode: z.enum(['opus-passthrough', 'opus-player', 'decode-reencode']).optional(),
  autoReconnect: z.boolean().optional(),
  globalMute: z.boolean().optional(),
  masterVolume: z.number().int().min(0).max(200).optional(),
  shotcallerSelfPaused: z.boolean().optional(),
  activeSourceChannelId: z.string().trim().max(32).nullable().optional(),
  activeShotcallerUserId: z.string().trim().max(32).nullable().optional(),
  allowMultipleShotcallers: z.boolean().optional(),
  allowOperatorVoiceTransmission: z.boolean().optional(),
  requireDiscordRoleVerification: z.boolean().optional(),
  allowAssistantShotcaller: z.boolean().optional(),
  handoverPolicy: z
    .enum(['super_admin_or_shotcaller_approval', 'automatic_request', 'manual_only'])
    .optional(),
  configuredGuildId: z.string().trim().max(32).nullable().optional(),
  configuredGuildName: z.string().trim().max(64).nullable().optional(),
  duplicateDisplayNamePolicy: z.enum(['warn', 'block', 'allow']).optional(),
  allowDuplicateDestinations: z.boolean().optional(),
});

const resetAllSchema = z.object({
  confirmed: z.literal(true, {
    errorMap: () => ({ message: 'Explicit confirmation is required to reset all tokens and settings.' }),
  }),
});

export function createSettingsRouter(
  db: AppDatabase,
  gateway: RealtimeGateway,
  voiceRelay: VoiceRelayEngine,
  botManager: BotManager,
): Router {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/', (_req, res) => {
    res.json({ settings: db.getSettings() });
  });

  router.patch(
    '/',
    requirePermission(db, permissions.canManageSettings, 'Only Super Admins can update settings.'),
    (req: AuthenticatedRequest, res) => {
      const parsed = settingsPatchSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: parsed.error.issues[0]?.message ?? 'Invalid settings update.',
        });
        return;
      }

      const settings = db.updateSettings(parsed.data);
      const relay = voiceRelay.getStatus();
      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'SETTINGS_UPDATED',
        target: 'relay_settings',
        status: 'success',
        message: `Persisted settings update (dupNames=${settings.duplicateDisplayNamePolicy}, dupDest=${settings.allowDuplicateDestinations}, relayMode=${settings.relayMode}).`,
        isDemo: settings.demoMode,
      });

      gateway.broadcast('settings:updated', settings);
      gateway.broadcast('relay:updated', relay);
      gateway.broadcast('log:created', log);

      res.json({ settings, relay });
    },
  );

  router.post(
    '/reset-all',
    requirePermission(
      db,
      permissions.canManageSecrets,
      'Only Super Admins can reset all bot tokens and configuration.',
    ),
    async (req: AuthenticatedRequest, res) => {
      const parsed = resetAllSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'CONFIRMATION_REQUIRED',
          message: parsed.error.issues[0]?.message ?? 'Confirmation required.',
        });
        return;
      }

      const actor = { id: req.user!.id, username: req.user!.username };
      if (voiceRelay.getStatus().engineState !== 'stopped') {
        await voiceRelay.stopRelay(actor);
      }
      await botManager.disconnectAllForReset();

      const { bots, settings } = db.resetAllTokensAndConfig();
      const relay = voiceRelay.getStatus();
      const oauth = db.getPublicOAuthStatus();

      const log = db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'SYSTEM_FULL_RESET',
        target: 'all-tokens-and-config',
        status: 'warning',
        message: `Super Admin "${actor.username}" reset all 13 bot tokens, Discord OAuth/guild secrets, role mappings, channel assignments, and relay settings.`,
        isDemo: true,
      });

      for (const bot of bots) {
        gateway.broadcast('bot:updated', bot);
      }
      gateway.broadcast('settings:updated', settings);
      gateway.broadcast('relay:updated', relay);
      gateway.broadcast('log:created', log);

      res.json({
        ok: true,
        bots,
        settings,
        relay,
        oauth,
        message:
          'All bot tokens, Discord OAuth secrets, role mappings, channel assignments, and relay settings have been reset.',
      });
    },
  );

  return router;
}
