import { Router } from 'express';
import { z } from 'zod';
import {
  type AuthenticatedRequest,
  permissions,
  requireAuth,
  requirePermission,
} from '../auth/rbac.js';
import type { AppDatabase } from '../db/sqlite.js';
import type { ProfileDiffItem, ProfilePreviewResult, RelayProfile, RelayProfileConfig } from '../types.js';
import type { VoiceRelayEngine } from '../voice/VoiceRelayEngine.js';
import type { RealtimeGateway } from '../ws/gateway.js';

const botAssignmentSchema = z.object({
  botId: z.string().min(1),
  enabled: z.boolean(),
  volume: z.number().int().min(0).max(200),
  isMuted: z.boolean(),
  assignedGuildId: z.string().nullable(),
  assignedGuildName: z.string().nullable(),
  assignedChannelId: z.string().nullable(),
  assignedChannelName: z.string().nullable(),
});

const createProfileSchema = z.object({
  name: z.string().trim().min(1).max(64),
  category: z.enum(['Raid', 'GvG', 'PvP', 'Practice', 'Custom']),
  description: z.string().trim().max(240).default(''),
  captureCurrent: z.boolean().default(true),
  config: z
    .object({
      relayMode: z.enum(['opus-passthrough', 'opus-player', 'decode-reencode']),
      masterVolume: z.number().int().min(0).max(200),
      globalMute: z.boolean(),
      activeSourceChannelId: z.string().nullable(),
      activeShotcallerUserId: z.string().nullable(),
      bots: z.array(botAssignmentSchema),
    })
    .optional(),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
  category: z.enum(['Raid', 'GvG', 'PvP', 'Practice', 'Custom']).optional(),
  description: z.string().trim().max(240).optional(),
  captureCurrent: z.boolean().optional(),
});

const duplicateProfileSchema = z.object({
  name: z.string().trim().min(1).max(64).optional(),
});

const applyProfileSchema = z.object({
  confirmed: z.boolean().default(false),
});

function snapshotCurrentConfig(db: AppDatabase): RelayProfileConfig {
  const settings = db.getSettings();
  const bots = db.listBots();
  return {
    relayMode: settings.relayMode,
    masterVolume: settings.masterVolume,
    globalMute: settings.globalMute,
    activeSourceChannelId: settings.activeSourceChannelId,
    activeShotcallerUserId: settings.activeShotcallerUserId,
    bots: bots.map((b) => ({
      botId: b.id,
      enabled: b.enabled,
      volume: b.volume,
      isMuted: b.isMuted,
      assignedGuildId: b.assignedGuildId,
      assignedGuildName: b.assignedGuildName,
      assignedChannelId: b.assignedChannelId,
      assignedChannelName: b.assignedChannelName,
    })),
  };
}

function buildPreview(
  db: AppDatabase,
  voiceRelay: VoiceRelayEngine,
  profile: RelayProfile,
): ProfilePreviewResult {
  const settings = db.getSettings();
  const currentBots = new Map(db.listBots().map((b) => [b.id, b]));
  const changes: ProfileDiffItem[] = [];

  if (settings.relayMode !== profile.config.relayMode) {
    changes.push({
      target: 'Relay Engine',
      field: 'relayMode',
      from: settings.relayMode,
      to: profile.config.relayMode,
      disruptive: false,
    });
  }
  if (settings.masterVolume !== profile.config.masterVolume) {
    changes.push({
      target: 'Relay Engine',
      field: 'masterVolume',
      from: `${settings.masterVolume}%`,
      to: `${profile.config.masterVolume}%`,
      disruptive: false,
    });
  }
  if (settings.globalMute !== profile.config.globalMute) {
    changes.push({
      target: 'Relay Engine',
      field: 'globalMute',
      from: String(settings.globalMute),
      to: String(profile.config.globalMute),
      disruptive: false,
    });
  }
  if ((settings.activeSourceChannelId ?? '') !== (profile.config.activeSourceChannelId ?? '')) {
    changes.push({
      target: 'Source Channel',
      field: 'activeSourceChannelId',
      from: settings.activeSourceChannelId ?? 'none',
      to: profile.config.activeSourceChannelId ?? 'none',
      disruptive: true,
    });
  }
  if ((settings.activeShotcallerUserId ?? '') !== (profile.config.activeShotcallerUserId ?? '')) {
    changes.push({
      target: 'Active Shotcaller',
      field: 'activeShotcallerUserId',
      from: settings.activeShotcallerUserId ?? 'none',
      to: profile.config.activeShotcallerUserId ?? 'none',
      disruptive: true,
    });
  }

  for (const targetBot of profile.config.bots) {
    const cur = currentBots.get(targetBot.botId);
    if (!cur) continue;
    if (cur.enabled !== targetBot.enabled) {
      changes.push({
        target: cur.displayName,
        field: 'enabled',
        from: String(cur.enabled),
        to: String(targetBot.enabled),
        disruptive: true,
      });
    }
    if ((cur.assignedChannelId ?? '') !== (targetBot.assignedChannelId ?? '')) {
      changes.push({
        target: cur.displayName,
        field: 'channel',
        from: cur.assignedChannelName ?? cur.assignedChannelId ?? 'none',
        to: targetBot.assignedChannelName ?? targetBot.assignedChannelId ?? 'none',
        disruptive: true,
      });
    }
    if (cur.volume !== targetBot.volume) {
      changes.push({
        target: cur.displayName,
        field: 'volume',
        from: `${cur.volume}%`,
        to: `${targetBot.volume}%`,
        disruptive: false,
      });
    }
    if (cur.isMuted !== targetBot.isMuted) {
      changes.push({
        target: cur.displayName,
        field: 'isMuted',
        from: String(cur.isMuted),
        to: String(targetBot.isMuted),
        disruptive: false,
      });
    }
  }

  const relayActive = voiceRelay.isRunningOrPaused();
  const disruptiveChangesCount = changes.filter((c) => c.disruptive).length;
  return {
    profileId: profile.id,
    profileName: profile.name,
    relayActive,
    disruptiveChangesCount,
    requiresConfirmation: disruptiveChangesCount > 0 || relayActive,
    changes,
  };
}

export function createProfilesRouter(
  db: AppDatabase,
  gateway: RealtimeGateway,
  voiceRelay: VoiceRelayEngine,
): Router {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/', (_req, res) => {
    res.json({ profiles: db.listProfiles() });
  });

  router.post(
    '/',
    requirePermission(
      db,
      permissions.canOperateBots,
      'Only Super Admins and Bot Operators can create configuration profiles.',
    ),
    (req: AuthenticatedRequest, res) => {
      const parsed = createProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: parsed.error.issues[0]?.message ?? 'Invalid profile payload.',
        });
        return;
      }

      const config = parsed.data.config ?? snapshotCurrentConfig(db);
      const profile = db.createProfile({
        name: parsed.data.name,
        category: parsed.data.category,
        description: parsed.data.description,
        config,
        isDemo: false,
      });

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'PROFILE_CREATED',
        target: profile.id,
        status: 'success',
        message: `Created profile "${profile.name}" (${profile.category}).`,
        isDemo: false,
      });
      gateway.broadcast('log:created', log);
      res.status(201).json({ profile });
    },
  );

  router.put(
    '/:id',
    requirePermission(
      db,
      permissions.canOperateBots,
      'Only Super Admins and Bot Operators can edit profiles.',
    ),
    (req: AuthenticatedRequest, res) => {
      const parsed = updateProfileSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: parsed.error.issues[0]?.message ?? 'Invalid profile update.',
        });
        return;
      }

      const updated = db.updateProfile(String(req.params.id), {
        name: parsed.data.name,
        category: parsed.data.category,
        description: parsed.data.description,
        config: parsed.data.captureCurrent ? snapshotCurrentConfig(db) : undefined,
      });
      if (!updated) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Profile not found.' });
        return;
      }

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'PROFILE_UPDATED',
        target: updated.id,
        status: 'success',
        message: `Updated profile "${updated.name}" (${updated.category}).`,
        isDemo: updated.isDemo,
      });
      gateway.broadcast('log:created', log);
      res.json({ profile: updated });
    },
  );

  router.post(
    '/:id/duplicate',
    requirePermission(
      db,
      permissions.canOperateBots,
      'Only Super Admins and Bot Operators can duplicate profiles.',
    ),
    (req: AuthenticatedRequest, res) => {
      const source = db.getProfileById(String(req.params.id));
      if (!source) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Profile not found.' });
        return;
      }
      const parsed = duplicateProfileSchema.safeParse(req.body ?? {});
      const copyName =
        parsed.success && parsed.data.name ? parsed.data.name : `${source.name} (Copy)`;

      const duplicate = db.createProfile({
        name: copyName,
        category: source.category,
        description: source.description,
        config: source.config,
        isDemo: false,
      });

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'PROFILE_DUPLICATED',
        target: duplicate.id,
        status: 'success',
        message: `Duplicated profile "${source.name}" as "${duplicate.name}".`,
        isDemo: false,
      });
      gateway.broadcast('log:created', log);
      res.status(201).json({ profile: duplicate });
    },
  );

  router.delete(
    '/:id',
    requirePermission(
      db,
      permissions.canOperateBots,
      'Only Super Admins and Bot Operators can delete profiles.',
    ),
    (req: AuthenticatedRequest, res) => {
      const deleted = db.deleteProfile(String(req.params.id));
      if (!deleted) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Profile not found.' });
        return;
      }

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'PROFILE_DELETED',
        target: deleted.id,
        status: 'warning',
        message: `Deleted profile "${deleted.name}".`,
        isDemo: deleted.isDemo,
      });
      gateway.broadcast('log:created', log);
      res.json({ ok: true, deleted });
    },
  );

  router.post('/:id/preview', (req, res) => {
    const profile = db.getProfileById(String(req.params.id));
    if (!profile) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Profile not found.' });
      return;
    }
    res.json({ preview: buildPreview(db, voiceRelay, profile) });
  });

  router.post(
    '/:id/apply',
    requirePermission(
      db,
      permissions.canOperateBots,
      'Only Super Admins and Bot Operators can apply configuration profiles.',
    ),
    async (req: AuthenticatedRequest, res) => {
      const profile = db.getProfileById(String(req.params.id));
      if (!profile) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Profile not found.' });
        return;
      }
      const parsed = applyProfileSchema.safeParse(req.body ?? {});
      const confirmed = parsed.success ? parsed.data.confirmed : false;
      const preview = buildPreview(db, voiceRelay, profile);

      if (preview.requiresConfirmation && !confirmed) {
        res.status(409).json({
          error: 'CONFIRMATION_REQUIRED',
          message: `Applying "${profile.name}" affects ${preview.disruptiveChangesCount} connection setting(s). Confirm to proceed.`,
          preview,
        });
        return;
      }

      const settings = db.updateSettings({
        relayMode: profile.config.relayMode,
        masterVolume: profile.config.masterVolume,
        globalMute: profile.config.globalMute,
        activeSourceChannelId: profile.config.activeSourceChannelId,
        activeShotcallerUserId: profile.config.activeShotcallerUserId,
      });

      const updatedBots = [];
      for (const b of profile.config.bots) {
        const updated = db.updateBotConfig(b.botId, {
          enabled: b.enabled,
          volume: b.volume,
          isMuted: b.isMuted,
          assignedGuildId: b.assignedGuildId,
          assignedGuildName: b.assignedGuildName,
          assignedChannelId: b.assignedChannelId,
          assignedChannelName: b.assignedChannelName,
        });
        if (updated) {
          updatedBots.push(updated);
          gateway.broadcast('bot:updated', updated);
          voiceRelay.refreshBotAudioConfig(updated.id);
        }
      }

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'PROFILE_APPLIED',
        target: profile.id,
        status: 'success',
        message: `Applied profile "${profile.name}" (${preview.changes.length} settings/bot updates).`,
        isDemo: profile.isDemo,
      });

      const relay = voiceRelay.getStatus();
      gateway.broadcast('settings:updated', settings);
      gateway.broadcast('relay:updated', relay);
      gateway.broadcast('log:created', log);

      res.json({
        applied: true,
        profile,
        preview,
        settings,
        relay,
        bots: updatedBots,
      });
    },
  );

  return router;
}
