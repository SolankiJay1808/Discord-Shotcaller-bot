import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  type AuthenticatedRequest,
  permissions,
  requireAuth,
  requirePermission,
} from '../auth/rbac.js';
import { isAllowedLocalRedirectUri } from '../config.js';
import type { AppDatabase } from '../db/sqlite.js';
import {
  DiscordApiError,
  fetchGuildRolesWithBotToken,
  fetchGuildWithBotToken,
} from '../services/discordApi.js';
import type { RealtimeGateway } from '../ws/gateway.js';

const oauthConfigSchema = z.object({
  clientId: z.string().trim().min(1).max(64),
  clientSecret: z.string().trim().max(128).optional(),
  redirectUri: z.string().trim().min(1).max(256),
  guildBotToken: z.string().trim().max(256).optional(),
  configuredGuildId: z.string().trim().max(32).nullable().optional(),
  configuredGuildName: z.string().trim().max(64).nullable().optional(),
});

const createMappingSchema = z.object({
  guildId: z.string().trim().min(1).max(32),
  roleId: z.string().trim().min(1).max(32),
  roleName: z.string().trim().min(1).max(100),
  accessGroup: z.enum(['BOT_OPERATOR', 'SHOTCALLER', 'ASSISTANT_SHOTCALLER']),
  enabled: z.boolean().default(true),
});

const toggleMappingSchema = z.object({
  enabled: z.boolean(),
});

export function createDiscordRolesRouter(db: AppDatabase, gateway: RealtimeGateway): Router {
  const router = Router();
  router.use(requireAuth(db));
  router.use(
    requirePermission(
      db,
      permissions.canManageRoleMappings,
      'Only Super Admins can manage Discord OAuth configuration and role mappings.',
    ),
  );

  router.get('/oauth-config', (_req, res) => {
    res.json({ config: db.getPublicOAuthStatus() });
  });

  router.put('/oauth-config', (req: AuthenticatedRequest, res) => {
    const parsed = oauthConfigSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: parsed.error.issues[0]?.message ?? 'Invalid Discord OAuth configuration.',
      });
      return;
    }

    if (!isAllowedLocalRedirectUri(parsed.data.redirectUri)) {
      res.status(400).json({
        error: 'INVALID_REDIRECT_URI',
        message: 'Redirect URI must target http://127.0.0.1 or http://localhost.',
      });
      return;
    }

    db.setBackendSecret('discord_client_id', parsed.data.clientId);
    db.setBackendSecret('discord_redirect_uri', parsed.data.redirectUri);
    if (parsed.data.clientSecret && parsed.data.clientSecret.length > 0) {
      db.setBackendSecret('discord_client_secret', parsed.data.clientSecret);
    }
    if (parsed.data.guildBotToken && parsed.data.guildBotToken.length > 0) {
      db.setBackendSecret('discord_guild_bot_token', parsed.data.guildBotToken);
    }

    if (
      parsed.data.configuredGuildId !== undefined ||
      parsed.data.configuredGuildName !== undefined
    ) {
      db.updateSettings({
        configuredGuildId: parsed.data.configuredGuildId ?? null,
        configuredGuildName: parsed.data.configuredGuildName ?? null,
      });
    }

    const log = db.addLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'DISCORD_OAUTH_CONFIG_UPDATED',
      target: parsed.data.configuredGuildId ?? 'oauth2',
      status: 'success',
      message: 'Updated backend-encrypted Discord OAuth2 / guild lookup configuration.',
      isDemo: false,
    });
    gateway.broadcast('log:created', log);

    res.json({ config: db.getPublicOAuthStatus() });
  });

  router.post('/guilds/:guildId/fetch-roles', async (req: AuthenticatedRequest, res) => {
    const guildId = String(req.params.guildId).trim();
    if (!/^\d{15,22}$/.test(guildId)) {
      res.status(400).json({
        error: 'INVALID_GUILD_ID',
        message: 'Guild ID must be a valid Discord snowflake (15–22 digits).',
      });
      return;
    }

    const secrets = db.getOAuthRuntimeSecrets();
    if (!secrets.guildBotToken) {
      res.status(400).json({
        error: 'BOT_TOKEN_REQUIRED',
        message:
          'A backend Discord Bot Token is required to retrieve server roles from Discord API v10.',
      });
      return;
    }

    try {
      const [guild, apiRoles] = await Promise.all([
        fetchGuildWithBotToken(secrets.guildBotToken, guildId),
        fetchGuildRolesWithBotToken(secrets.guildBotToken, guildId),
      ]);

      const normalized = apiRoles.map((r) => ({
        roleId: r.id,
        name: r.name,
        color: r.color,
        position: r.position,
        permissions: r.permissions,
        managed: r.managed,
        hoist: r.hoist,
        mentionable: r.mentionable,
      }));

      const savedRoles = db.saveGuildRoles(guild.id, normalized);
      const settings = db.updateSettings({
        configuredGuildId: guild.id,
        configuredGuildName: guild.name,
      });

      const log = db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'DISCORD_ROLES_FETCHED',
        target: guild.id,
        status: 'success',
        message: `Retrieved ${savedRoles.length} roles from Discord guild "${guild.name}" (${guild.id}).`,
        isDemo: false,
      });
      gateway.broadcast('settings:updated', settings);
      gateway.broadcast('log:created', log);

      res.json({
        guild: { id: guild.id, name: guild.name },
        roles: savedRoles,
        settings,
      });
    } catch (err) {
      const status = err instanceof DiscordApiError ? err.status : 502;
      const msg =
        err instanceof Error
          ? err.message
          : 'Failed to retrieve roles from Discord API.';
      db.addLog({
        actorUserId: req.user!.id,
        actorUsername: req.user!.username,
        action: 'DISCORD_ROLES_FETCH_FAILED',
        target: guildId,
        status: 'error',
        message: `Guild role fetch failed (${status}): ${msg}`,
        isDemo: false,
      });
      res.status(status >= 400 && status < 600 ? status : 502).json({
        error: 'DISCORD_API_ERROR',
        message: msg,
      });
    }
  });

  router.get('/guilds/:guildId/roles', (req, res) => {
    const guildId = String(req.params.guildId).trim();
    res.json({ roles: db.listGuildRoles(guildId) });
  });

  router.get('/role-mappings', (req, res) => {
    const guildId = typeof req.query.guildId === 'string' ? req.query.guildId : undefined;
    res.json({ mappings: db.listRoleMappings(guildId) });
  });

  router.post('/role-mappings', (req: AuthenticatedRequest, res) => {
    const parsed = createMappingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: parsed.error.issues[0]?.message ?? 'Invalid role mapping payload.',
      });
      return;
    }

    const mapping = db.upsertRoleMapping({
      id: `map-${randomUUID().slice(0, 8)}`,
      ...parsed.data,
    });

    const log = db.addLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'DISCORD_ROLE_MAPPING_SAVED',
      target: `${mapping.guildId}:${mapping.roleId}`,
      status: 'success',
      message: `Mapped Discord role "${mapping.roleName}" (${mapping.roleId}) -> ${mapping.accessGroup} (enabled=${mapping.enabled}).`,
      isDemo: false,
    });
    gateway.broadcast('roles:updated', mapping);
    gateway.broadcast('log:created', log);

    res.status(201).json({ mapping });
  });

  router.patch('/role-mappings/:id', (req: AuthenticatedRequest, res) => {
    const parsed = toggleMappingSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({ error: 'INVALID_INPUT', message: 'Expected { enabled: boolean }.' });
      return;
    }

    const updated = db.updateRoleMappingEnabled(String(req.params.id), parsed.data.enabled);
    if (!updated) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Role mapping not found.' });
      return;
    }

    const log = db.addLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'DISCORD_ROLE_MAPPING_TOGGLED',
      target: updated.id,
      status: 'info',
      message: `${updated.enabled ? 'Enabled' : 'Disabled'} mapping "${updated.roleName}" -> ${updated.accessGroup}.`,
      isDemo: false,
    });
    gateway.broadcast('roles:updated', updated);
    gateway.broadcast('log:created', log);

    res.json({ mapping: updated });
  });

  router.delete('/role-mappings/:id', (req: AuthenticatedRequest, res) => {
    const deleted = db.deleteRoleMapping(String(req.params.id));
    if (!deleted) {
      res.status(404).json({ error: 'NOT_FOUND', message: 'Role mapping not found.' });
      return;
    }

    const log = db.addLog({
      actorUserId: req.user!.id,
      actorUsername: req.user!.username,
      action: 'DISCORD_ROLE_MAPPING_REMOVED',
      target: deleted.id,
      status: 'warning',
      message: `Removed mapping "${deleted.roleName}" (${deleted.roleId}) from ${deleted.accessGroup}.`,
      isDemo: false,
    });
    gateway.broadcast('roles:updated', deleted);
    gateway.broadcast('log:created', log);

    res.json({ ok: true, deleted });
  });

  return router;
}
