import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import type { AppDatabase } from '../db/sqlite.js';
import { verifySignedSessionToken } from '../security/crypto.js';
import type { EffectivePermissions, PublicUser } from '../types.js';
import { computeEffectivePermissions } from './policy.js';

export interface AuthenticatedRequest extends Request {
  user?: PublicUser;
  permissions?: EffectivePermissions;
  sessionId?: string;
}

export function parseCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  const parts = cookieHeader.split(';');
  for (const part of parts) {
    const eqIdx = part.indexOf('=');
    if (eqIdx === -1) continue;
    const key = part.slice(0, eqIdx).trim();
    if (key === name) {
      return decodeURIComponent(part.slice(eqIdx + 1).trim());
    }
  }
  return null;
}

export function resolveUserFromSessionCookie(
  db: AppDatabase,
  signedCookie: string | undefined | null,
): { user: PublicUser; permissions: EffectivePermissions; sessionId: string } | null {
  if (!signedCookie) return null;
  const sessionId = verifySignedSessionToken(signedCookie);
  if (!sessionId) return null;
  const user = db.getSessionUser(sessionId);
  if (!user) return null;
  const settings = db.getSettings();
  const mappings = db.listRoleMappings(settings.configuredGuildId);
  const perms = computeEffectivePermissions(user, mappings, settings);
  return { user, permissions: perms, sessionId };
}

export function requireAuth(db: AppDatabase) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    const rawCookie =
      (req.cookies?.[config.sessionCookieName] as string | undefined) ??
      parseCookieValue(req.headers.cookie, config.sessionCookieName);
    const resolved = resolveUserFromSessionCookie(db, rawCookie);
    if (!resolved) {
      db.addLog({
        actorUserId: null,
        actorUsername: 'anonymous',
        action: 'ACCESS_DENIED',
        target: req.originalUrl,
        status: 'warning',
        message: `Unauthenticated request blocked on ${req.method} ${req.originalUrl}.`,
        isDemo: false,
      });
      res.status(401).json({
        error: 'UNAUTHORIZED',
        message: 'Authentication required. Please sign in on the localhost dashboard.',
      });
      return;
    }
    req.user = resolved.user;
    req.permissions = resolved.permissions;
    req.sessionId = resolved.sessionId;
    next();
  };
}

export function requirePermission(
  db: AppDatabase,
  check: (perms: EffectivePermissions) => boolean,
  deniedMessage: string,
) {
  return (req: AuthenticatedRequest, res: Response, next: NextFunction): void => {
    if (!req.user || !req.permissions) {
      res.status(401).json({ error: 'UNAUTHORIZED', message: 'Authentication required.' });
      return;
    }
    if (!check(req.permissions)) {
      db.addLog({
        actorUserId: req.user.id,
        actorUsername: req.user.username,
        action: 'ACCESS_DENIED',
        target: req.originalUrl,
        status: 'warning',
        message: `Denied ${req.method} ${req.originalUrl} for "${req.user.username}" (groups=${req.permissions.effectiveGroups.join(',')}).`,
        isDemo: req.user.isDemo,
      });
      res.status(403).json({ error: 'FORBIDDEN', message: deniedMessage });
      return;
    }
    next();
  };
}

export const permissions = {
  canViewDashboard: (_p: EffectivePermissions): boolean => true,
  canOperateBots: (p: EffectivePermissions): boolean => p.canOperateBots,
  canEditBotDisplayNames: (p: EffectivePermissions): boolean => p.canEditBotDisplayNames,
  canControlRelay: (p: EffectivePermissions): boolean => p.canControlRelay,
  canTransmitVoice: (p: EffectivePermissions): boolean => p.canTransmitVoice,
  canPauseOwnTransmission: (p: EffectivePermissions): boolean => p.canPauseOwnTransmission,
  canRequestHandover: (p: EffectivePermissions): boolean => p.canRequestHandover,
  canApproveHandover: (p: EffectivePermissions): boolean => p.canApproveHandover,
  canAssignChannels: (p: EffectivePermissions): boolean => p.canAssignChannels,
  canManageUsers: (p: EffectivePermissions): boolean => p.canManageUsers,
  canManageSettings: (p: EffectivePermissions): boolean => p.canManageSettings,
  canManageRoleMappings: (p: EffectivePermissions): boolean => p.canManageRoleMappings,
  canManageSecrets: (p: EffectivePermissions): boolean => p.canManageSecrets,
};
