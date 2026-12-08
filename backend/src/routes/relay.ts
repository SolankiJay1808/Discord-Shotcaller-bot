import { Router } from 'express';
import { z } from 'zod';
import {
  type AuthenticatedRequest,
  permissions,
  requireAuth,
  requirePermission,
} from '../auth/rbac.js';
import type { AppDatabase } from '../db/sqlite.js';
import type { VoiceRelayEngine } from '../voice/VoiceRelayEngine.js';
import type { RealtimeGateway } from '../ws/gateway.js';

const globalMuteSchema = z.object({ muted: z.boolean() });
const masterVolumeSchema = z.object({ volume: z.number().int().min(0).max(200) });
const ownTransmissionSchema = z.object({ paused: z.boolean() });
const approveHandoverSchema = z.object({
  userId: z.string().min(1).optional(),
  authorized: z.boolean().optional(),
  requestId: z.string().min(1).optional(),
  decision: z.enum(['approved', 'denied']).optional(),
});

export function createRelayRouter(
  db: AppDatabase,
  gateway: RealtimeGateway,
  voiceRelay: VoiceRelayEngine,
): Router {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/status', (_req, res) => {
    res.json({ relay: voiceRelay.getStatus() });
  });

  router.post(
    '/start',
    requirePermission(
      db,
      permissions.canControlRelay,
      'Only Super Admins and Bot Operators can start the voice relay.',
    ),
    async (req: AuthenticatedRequest, res) => {
      const result = await voiceRelay.startRelay({
        id: req.user!.id,
        username: req.user!.username,
      });
      res.json({
        executed: result.ok,
        liveOperation: true,
        relay: result.relay,
        message: result.message,
      });
    },
  );

  router.post(
    '/stop',
    requirePermission(
      db,
      permissions.canControlRelay,
      'Only Super Admins and Bot Operators can stop the voice relay.',
    ),
    async (req: AuthenticatedRequest, res) => {
      const result = await voiceRelay.stopRelay({
        id: req.user!.id,
        username: req.user!.username,
      });
      res.json({
        executed: result.ok,
        liveOperation: true,
        relay: result.relay,
        message: result.message,
      });
    },
  );

  router.post(
    '/pause',
    requirePermission(
      db,
      permissions.canControlRelay,
      'Only Super Admins and Bot Operators can pause the voice relay.',
    ),
    (req: AuthenticatedRequest, res) => {
      const relay = voiceRelay.pauseRelay({
        id: req.user!.id,
        username: req.user!.username,
      });
      res.json({ executed: true, liveOperation: true, relay, message: relay.message });
    },
  );

  router.post(
    '/resume',
    requirePermission(
      db,
      permissions.canControlRelay,
      'Only Super Admins and Bot Operators can resume the voice relay.',
    ),
    (req: AuthenticatedRequest, res) => {
      const relay = voiceRelay.resumeRelay({
        id: req.user!.id,
        username: req.user!.username,
      });
      res.json({ executed: true, liveOperation: true, relay, message: relay.message });
    },
  );

  router.post(
    '/global-mute',
    requirePermission(
      db,
      permissions.canControlRelay,
      'Only Super Admins and Bot Operators can toggle Global Mute.',
    ),
    (req: AuthenticatedRequest, res) => {
      const parsed = globalMuteSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'INVALID_INPUT', message: 'Expected { muted: boolean }.' });
        return;
      }

      const relay = voiceRelay.setGlobalMute(parsed.data.muted, {
        id: req.user!.id,
        username: req.user!.username,
      });
      res.json({
        executed: true,
        liveOperation: true,
        settings: db.getSettings(),
        relay,
        message: `Global Mute state (${relay.globalMute}) applied and saved to SQLite.`,
      });
    },
  );

  router.post(
    '/master-volume',
    requirePermission(
      db,
      permissions.canControlRelay,
      'Only Super Admins and Bot Operators can change Master Volume.',
    ),
    (req: AuthenticatedRequest, res) => {
      const parsed = masterVolumeSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'INVALID_INPUT', message: 'Expected { volume: 0..200 }.' });
        return;
      }

      const relay = voiceRelay.setMasterVolume(parsed.data.volume, {
        id: req.user!.id,
        username: req.user!.username,
      });
      res.json({
        executed: true,
        liveOperation: true,
        settings: db.getSettings(),
        relay,
        message: `Master volume set to ${relay.masterVolume}%.`,
      });
    },
  );

  router.post(
    '/own-transmission',
    requirePermission(
      db,
      permissions.canPauseOwnTransmission,
      'Only an authorized Shotcaller or active Assistant Shotcaller can pause or resume own voice transmission.',
    ),
    (req: AuthenticatedRequest, res) => {
      const parsed = ownTransmissionSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({ error: 'INVALID_INPUT', message: 'Expected { paused: boolean }.' });
        return;
      }

      const relay = voiceRelay.setShotcallerSelfPause(parsed.data.paused, {
        id: req.user!.id,
        username: req.user!.username,
      });
      res.json({
        executed: true,
        paused: relay.shotcallerSelfPaused,
        relay,
        message: `Shotcaller own transmission ${relay.shotcallerSelfPaused ? 'paused' : 'resumed'}.`,
      });
    },
  );

  router.get('/handover/requests', (_req, res) => {
    res.json({ requests: db.listHandoverRequests(25) });
  });

  router.post(
    '/handover/request',
    requirePermission(
      db,
      permissions.canRequestHandover,
      'Only authorized Assistant Shotcallers can request shotcaller handover.',
    ),
    (req: AuthenticatedRequest, res) => {
      const settings = db.getSettings();
      let autoGranted = false;

      const entry = db.createHandoverRequest({
        requesterUserId: req.user!.id,
        requesterUsername: req.user!.username,
        requesterDiscordId: req.user!.discordUserId,
        status: settings.handoverPolicy === 'automatic_request' ? 'approved' : 'pending',
        policy: settings.handoverPolicy,
        resolvedBy: settings.handoverPolicy === 'automatic_request' ? 'policy:automatic_request' : null,
      });

      if (settings.handoverPolicy === 'automatic_request') {
        db.updateUserPermissions(req.user!.id, { assistantHandoverAuthorized: true });
        if (req.user!.discordUserId) {
          voiceRelay.executeHandover(req.user!.discordUserId, req.user!.username, {
            id: req.user!.id,
            username: req.user!.username,
          });
        }
        autoGranted = true;
      } else {
        gateway.notifyOperators({
          kind: 'handover',
          severity: 'info',
          title: 'Shotcaller Handover Requested',
          message: `Assistant Shotcaller "${req.user!.username}" requested voice control.`,
        });
      }

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'HANDOVER_REQUESTED',
        target: entry.id,
        status: autoGranted ? 'success' : 'info',
        message: autoGranted
          ? `Handover automatically granted to Assistant Shotcaller "${req.user!.username}" under policy automatic_request.`
          : `Assistant Shotcaller "${req.user!.username}" requested handover (pending approval under ${settings.handoverPolicy}).`,
        isDemo: req.user!.isDemo,
      });
      gateway.broadcast('handover:updated', entry);
      gateway.broadcast('log:created', log);

      res.json({
        requested: true,
        autoGranted,
        request: entry,
        handoverPolicy: settings.handoverPolicy,
        message: log.message,
      });
    },
  );

  router.post(
    '/handover/approve',
    requirePermission(
      db,
      permissions.canApproveHandover,
      'Only Super Admins or active Shotcallers (when policy permits) can approve or deny handover.',
    ),
    (req: AuthenticatedRequest, res) => {
      const parsed = approveHandoverSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: 'Expected { requestId, decision } or { userId, authorized }.',
        });
        return;
      }

      let targetUserId = parsed.data.userId;
      let approved = parsed.data.authorized;
      let resolvedReq = null;

      if (parsed.data.requestId && parsed.data.decision) {
        const existingReq = db.getHandoverRequestById(parsed.data.requestId);
        if (!existingReq) {
          res.status(404).json({ error: 'NOT_FOUND', message: 'Handover request not found.' });
          return;
        }
        resolvedReq = db.resolveHandoverRequest(
          existingReq.id,
          parsed.data.decision,
          req.user!.username,
        );
        targetUserId = existingReq.requesterUserId;
        approved = parsed.data.decision === 'approved';
      }

      if (!targetUserId || approved === undefined) {
        res.status(400).json({ error: 'INVALID_INPUT', message: 'Target user and decision required.' });
        return;
      }

      const updated = db.updateUserPermissions(targetUserId, {
        assistantHandoverAuthorized: approved,
      });
      if (!updated) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'Target user not found.' });
        return;
      }

      let relay = voiceRelay.getStatus();
      if (approved && updated.discordUserId) {
        relay = voiceRelay.executeHandover(updated.discordUserId, updated.username, {
          id: req.user!.id,
          username: req.user!.username,
        });
      }

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: approved ? 'HANDOVER_APPROVED' : 'HANDOVER_DENIED',
        target: updated.id,
        status: approved ? 'success' : 'warning',
        message: `${approved ? 'Approved' : 'Denied/Revoked'} Assistant Shotcaller transmission for "${updated.username}".`,
        isDemo: updated.isDemo,
      });
      if (resolvedReq) gateway.broadcast('handover:updated', resolvedReq);
      gateway.broadcast('log:created', log);

      res.json({ user: updated, request: resolvedReq, relay });
    },
  );

  return router;
}
