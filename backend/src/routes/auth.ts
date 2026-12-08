import { randomBytes, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { LoginRateLimiter } from '../auth/rateLimit.js';
import {
  type AuthenticatedRequest,
  parseCookieValue,
  requireAuth,
  resolveUserFromSessionCookie,
} from '../auth/rbac.js';
import { config, isAllowedLocalRedirectUri } from '../config.js';
import type { AppDatabase } from '../db/sqlite.js';
import { signSessionToken, verifyPassword } from '../security/crypto.js';
import {
  DiscordApiError,
  exchangeDiscordOAuthCode,
  fetchDiscordCurrentUser,
  fetchGuildMemberWithBotToken,
  fetchOAuthGuildMember,
} from '../services/discordApi.js';

const loginSchema = z.object({
  username: z.string().trim().min(1).max(64),
  password: z.string().min(1).max(128),
});

function sanitizeRelativeReturnPath(raw: unknown): string {
  if (typeof raw !== 'string') return '/';
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) return '/';
  return trimmed;
}

export function createAuthRouter(db: AppDatabase): Router {
  const router = Router();
  const limiter = new LoginRateLimiter(10, 60_000);

  router.get('/oauth-status', (_req, res) => {
    const status = db.getPublicOAuthStatus();
    res.json({
      oauthConfigured: status.configured,
      configuredGuildId: status.configuredGuildId,
      configuredGuildName: status.configuredGuildName,
    });
  });

  router.post('/login', (req, res) => {
    const clientIp = req.ip || '127.0.0.1';
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) {
      res.status(400).json({
        error: 'INVALID_INPUT',
        message: 'Username and password are required.',
      });
      return;
    }

    const rateKey = `local:${clientIp}:${parsed.data.username.toLowerCase()}`;
    const rate = limiter.check(rateKey);
    if (!rate.allowed) {
      db.addLog({
        actorUserId: null,
        actorUsername: parsed.data.username,
        action: 'AUTH_RATE_LIMITED',
        target: 'local-login',
        status: 'warning',
        message: `Rate-limited login attempts for "${parsed.data.username}" from ${clientIp}.`,
        isDemo: false,
      });
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Too many login attempts. Try again in ${rate.retryAfterSeconds}s.`,
      });
      return;
    }

    const found = db.findUserAuthByUsername(parsed.data.username);
    if (!found || !verifyPassword(parsed.data.password, found.passwordHash)) {
      db.addLog({
        actorUserId: null,
        actorUsername: parsed.data.username,
        action: 'AUTH_LOGIN_FAILED',
        target: 'session',
        status: 'warning',
        message: `Failed local login attempt for username "${parsed.data.username}".`,
        isDemo: false,
      });
      res.status(401).json({
        error: 'INVALID_CREDENTIALS',
        message: 'Invalid username or password.',
      });
      return;
    }

    limiter.reset(rateKey);
    const sessionId = randomUUID();
    const expiresAt = Date.now() + config.sessionTtlMs;
    db.createSession(sessionId, found.user.id, expiresAt);

    const signedToken = signSessionToken(sessionId);
    res.cookie(config.sessionCookieName, signedToken, {
      httpOnly: true,
      sameSite: 'lax',
      secure: req.secure,
      path: '/',
      maxAge: config.sessionTtlMs,
    });

    db.addLog({
      actorUserId: found.user.id,
      actorUsername: found.user.username,
      action: 'AUTH_LOGIN',
      target: 'session',
      status: 'success',
      message: `Signed in locally as ${found.user.username} (${found.user.role}).`,
      isDemo: found.user.isDemo,
    });

    const resolved = resolveUserFromSessionCookie(db, signedToken);
    res.json({
      user: resolved?.user ?? found.user,
      permissions: resolved?.permissions,
    });
  });

  router.get('/discord/login', (req, res) => {
    const clientIp = req.ip || '127.0.0.1';
    const rate = limiter.check(`oauth:${clientIp}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: `Too many OAuth login attempts. Retry in ${rate.retryAfterSeconds}s.`,
      });
      return;
    }

    const secrets = db.getOAuthRuntimeSecrets();
    if (!secrets.clientId || !secrets.clientSecret) {
      res.status(503).json({
        error: 'OAUTH_NOT_CONFIGURED',
        message:
          'Discord OAuth2 is not configured yet. A Super Admin must configure Client ID and Client Secret in Settings or backend .env.',
      });
      return;
    }

    if (!isAllowedLocalRedirectUri(secrets.redirectUri)) {
      res.status(400).json({
        error: 'INVALID_REDIRECT_URI',
        message: 'Configured OAuth redirect URI must target localhost or 127.0.0.1.',
      });
      return;
    }

    const state = randomBytes(24).toString('hex');
    const returnPath = sanitizeRelativeReturnPath(req.query.next);
    db.createOAuthState(state, returnPath, Date.now() + config.oauthStateTtlMs);

    const authUrl = new URL(config.discordOAuthAuthorizeUrl);
    authUrl.searchParams.set('client_id', secrets.clientId);
    authUrl.searchParams.set('redirect_uri', secrets.redirectUri);
    authUrl.searchParams.set('response_type', 'code');
    authUrl.searchParams.set('scope', 'identify guilds.members.read');
    authUrl.searchParams.set('state', state);

    res.redirect(authUrl.toString());
  });

  router.get('/discord/callback', async (req, res) => {
    const clientIp = req.ip || '127.0.0.1';
    const rate = limiter.check(`oauth-cb:${clientIp}`);
    if (!rate.allowed) {
      res.setHeader('Retry-After', String(rate.retryAfterSeconds));
      res.status(429).json({
        error: 'RATE_LIMITED',
        message: 'Too many OAuth callback attempts.',
      });
      return;
    }

    const code = typeof req.query.code === 'string' ? req.query.code : '';
    const state = typeof req.query.state === 'string' ? req.query.state : '';
    const oauthError = typeof req.query.error === 'string' ? req.query.error : '';

    if (oauthError) {
      db.addLog({
        actorUserId: null,
        actorUsername: 'discord_oauth',
        action: 'AUTH_DISCORD_DENIED',
        target: 'oauth2',
        status: 'warning',
        message: `Discord OAuth2 authorization returned error: ${oauthError}`,
        isDemo: false,
      });
      res.redirect(`/?authError=${encodeURIComponent(oauthError)}`);
      return;
    }

    if (!code || !state) {
      res.status(400).json({ error: 'INVALID_CALLBACK', message: 'Missing OAuth code or state.' });
      return;
    }

    const stateEntry = db.consumeOAuthState(state);
    if (!stateEntry) {
      db.addLog({
        actorUserId: null,
        actorUsername: 'discord_oauth',
        action: 'AUTH_DISCORD_INVALID_STATE',
        target: 'oauth2',
        status: 'warning',
        message: 'Rejected Discord OAuth2 callback due to invalid or expired CSRF state.',
        isDemo: false,
      });
      res.status(400).json({
        error: 'INVALID_STATE',
        message: 'OAuth state is invalid or expired. Please try signing in again.',
      });
      return;
    }

    const secrets = db.getOAuthRuntimeSecrets();
    if (!secrets.clientId || !secrets.clientSecret || !isAllowedLocalRedirectUri(secrets.redirectUri)) {
      res.status(503).json({
        error: 'OAUTH_NOT_CONFIGURED',
        message: 'Discord OAuth2 backend configuration is invalid or incomplete.',
      });
      return;
    }

    try {
      const tokenData = await exchangeDiscordOAuthCode({
        clientId: secrets.clientId,
        clientSecret: secrets.clientSecret,
        code,
        redirectUri: secrets.redirectUri,
      });

      const discordUser = await fetchDiscordCurrentUser(tokenData.access_token);
      const settings = db.getSettings();
      const targetGuildId = settings.configuredGuildId;

      let discordRoleIds: string[] = [];
      let guildMemberVerified = false;

      if (targetGuildId) {
        // Server-side trusted verification: prefer Bot Token lookup, fallback to OAuth guilds.members.read
        if (secrets.guildBotToken) {
          try {
            const member = await fetchGuildMemberWithBotToken(
              secrets.guildBotToken,
              targetGuildId,
              discordUser.id,
            );
            discordRoleIds = member.roles;
            guildMemberVerified = true;
          } catch (err) {
            if (err instanceof DiscordApiError && err.status === 404) {
              guildMemberVerified = false;
            } else {
              // Fallback to OAuth user guild member endpoint
              try {
                const member = await fetchOAuthGuildMember(tokenData.access_token, targetGuildId);
                discordRoleIds = member.roles;
                guildMemberVerified = true;
              } catch {
                guildMemberVerified = false;
              }
            }
          }
        } else {
          try {
            const member = await fetchOAuthGuildMember(tokenData.access_token, targetGuildId);
            discordRoleIds = member.roles;
            guildMemberVerified = true;
          } catch {
            guildMemberVerified = false;
          }
        }
      }

      if (settings.requireDiscordRoleVerification && targetGuildId && !guildMemberVerified) {
        db.addLog({
          actorUserId: null,
          actorUsername: discordUser.username,
          action: 'AUTH_DISCORD_GUILD_DENIED',
          target: targetGuildId,
          status: 'warning',
          message: `Denied Discord OAuth login for ${discordUser.username} (${discordUser.id}): not a verified member of guild ${targetGuildId}.`,
          isDemo: false,
        });
        res.redirect('/?authError=guild_membership_required');
        return;
      }

      const avatarUrl = discordUser.avatar
        ? `https://cdn.discordapp.com/avatars/${discordUser.id}/${discordUser.avatar}.png`
        : null;

      const user = db.upsertDiscordUser({
        discordUserId: discordUser.id,
        username: discordUser.global_name || discordUser.username,
        avatarUrl,
        guildId: targetGuildId,
        discordRoleIds,
        guildMemberVerified,
        defaultRole: 'VIEWER',
      });

      const sessionId = randomUUID();
      const expiresAt = Date.now() + config.sessionTtlMs;
      db.createSession(sessionId, user.id, expiresAt, tokenData.access_token);

      const signedToken = signSessionToken(sessionId);
      res.cookie(config.sessionCookieName, signedToken, {
        httpOnly: true,
        sameSite: 'lax',
        secure: req.secure,
        path: '/',
        maxAge: config.sessionTtlMs,
      });

      db.addLog({
        actorUserId: user.id,
        actorUsername: user.username,
        action: 'AUTH_DISCORD_LOGIN',
        target: targetGuildId ?? 'discord-oauth',
        status: 'success',
        message: `Discord OAuth2 login succeeded for ${user.username} (${discordUser.id}); verified=${guildMemberVerified}, roles=${discordRoleIds.length}.`,
        isDemo: false,
      });

      res.redirect(stateEntry.redirectAfterLogin || '/');
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'OAuth2 callback exchange failed';
      db.addLog({
        actorUserId: null,
        actorUsername: 'discord_oauth',
        action: 'AUTH_DISCORD_ERROR',
        target: 'oauth2',
        status: 'error',
        message: `Discord OAuth2 exchange failed: ${msg}`,
        isDemo: false,
      });
      res.redirect(`/?authError=${encodeURIComponent('oauth_exchange_failed')}`);
    }
  });

  router.post('/logout', (req, res) => {
    const rawCookie =
      (req.cookies?.[config.sessionCookieName] as string | undefined) ??
      parseCookieValue(req.headers.cookie, config.sessionCookieName);
    const resolved = resolveUserFromSessionCookie(db, rawCookie);
    if (resolved) {
      db.deleteSession(resolved.sessionId);
      db.addLog({
        actorUserId: resolved.user.id,
        actorUsername: resolved.user.username,
        action: 'AUTH_LOGOUT',
        target: 'session',
        status: 'info',
        message: `Signed out user ${resolved.user.username}.`,
        isDemo: resolved.user.isDemo,
      });
    }
    res.clearCookie(config.sessionCookieName, { path: '/' });
    res.json({ ok: true });
  });

  router.get('/me', requireAuth(db), (req: AuthenticatedRequest, res) => {
    res.json({
      user: req.user,
      permissions: req.permissions,
    });
  });

  return router;
}
