import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  type AuthenticatedRequest,
  permissions,
  requireAuth,
  requirePermission,
} from '../auth/rbac.js';
import type { AppDatabase } from '../db/sqlite.js';
import type { RealtimeGateway } from '../ws/gateway.js';

const roleEnum = z.enum([
  'SUPER_ADMIN',
  'BOT_OPERATOR',
  'SHOTCALLER',
  'ASSISTANT_SHOTCALLER',
  'VIEWER',
]);

const createUserSchema = z.object({
  username: z.string().trim().min(2).max(48),
  password: z.string().min(6).max(128),
  discordUserId: z.string().trim().max(32).nullable().optional(),
  role: roleEnum,
  canEditBotNames: z.boolean().default(false),
  isShotcallerAuthorized: z.boolean().default(false),
  assistantHandoverAuthorized: z.boolean().default(false),
});

const patchUserSchema = z.object({
  role: roleEnum.optional(),
  canEditBotNames: z.boolean().optional(),
  isShotcallerAuthorized: z.boolean().optional(),
  assistantHandoverAuthorized: z.boolean().optional(),
  discordUserId: z.string().trim().max(32).nullable().optional(),
});

export function createUsersRouter(db: AppDatabase, gateway: RealtimeGateway): Router {
  const router = Router();
  router.use(requireAuth(db));

  router.get('/', (_req, res) => {
    res.json({ users: db.listUsers() });
  });

  router.post(
    '/',
    requirePermission(db, permissions.canManageUsers, 'Only Super Admins can create users.'),
    (req: AuthenticatedRequest, res) => {
      const parsed = createUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: parsed.error.issues[0]?.message ?? 'Invalid user payload.',
        });
        return;
      }

      if (db.findUserAuthByUsername(parsed.data.username)) {
        res.status(409).json({
          error: 'DUPLICATE_USERNAME',
          message: `Username "${parsed.data.username}" already exists.`,
        });
        return;
      }

      const created = db.createUser({
        id: `usr-${randomUUID().slice(0, 8)}`,
        username: parsed.data.username,
        password: parsed.data.password,
        discordUserId: parsed.data.discordUserId ?? null,
        role: parsed.data.role,
        canEditBotNames: parsed.data.canEditBotNames,
        isShotcallerAuthorized: parsed.data.isShotcallerAuthorized,
        assistantHandoverAuthorized: parsed.data.assistantHandoverAuthorized,
      });

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'USER_CREATED',
        target: created.id,
        status: 'success',
        message: `Created user "${created.username}" with role ${created.role}.`,
        isDemo: false,
      });
      gateway.broadcast('log:created', log);

      res.status(201).json({ user: created });
    },
  );

  router.patch(
    '/:id',
    requirePermission(
      db,
      permissions.canManageUsers,
      'Only Super Admins can modify user roles and permissions.',
    ),
    (req: AuthenticatedRequest, res) => {
      const parsed = patchUserSchema.safeParse(req.body);
      if (!parsed.success) {
        res.status(400).json({
          error: 'INVALID_INPUT',
          message: parsed.error.issues[0]?.message ?? 'Invalid user update payload.',
        });
        return;
      }

      const userId = String(req.params.id);
      if (userId === req.user!.id && parsed.data.role && parsed.data.role !== 'SUPER_ADMIN') {
        res.status(400).json({
          error: 'SELF_DEMOTION_BLOCKED',
          message: 'You cannot demote your own Super Admin account.',
        });
        return;
      }

      const updated = db.updateUserPermissions(userId, parsed.data);
      if (!updated) {
        res.status(404).json({ error: 'NOT_FOUND', message: 'User not found.' });
        return;
      }

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'USER_PERMISSIONS_UPDATED',
        target: updated.id,
        status: 'success',
        message: `Updated "${updated.username}" (role=${updated.role}, canEditBotNames=${updated.canEditBotNames}, shotcaller=${updated.isShotcallerAuthorized}, handover=${updated.assistantHandoverAuthorized}).`,
        isDemo: updated.isDemo,
      });
      gateway.broadcast('log:created', log);

      res.json({ user: updated });
    },
  );

  return router;
}
