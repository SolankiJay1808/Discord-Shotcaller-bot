import assert from 'node:assert/strict';
import express from 'express';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';

function createMockDiscordApi() {
  const app = express();
  app.use(express.urlencoded({ extended: false }));
  app.use(express.json());

  const guildId = '999000000000000001';
  const roles = [
    {
      id: '999000000000000001',
      name: '@everyone',
      color: 0,
      position: 0,
      permissions: '104324673',
      managed: false,
      hoist: false,
      mentionable: false,
    },
    {
      id: '700000000000000001',
      name: 'Raid Shotcaller',
      color: 3771368,
      position: 5,
      permissions: '3145728',
      managed: false,
      hoist: true,
      mentionable: true,
    },
    {
      id: '700000000000000002',
      name: 'Relay Operator',
      color: 2148759,
      position: 4,
      permissions: '8192',
      managed: false,
      hoist: false,
      mentionable: false,
    },
    {
      id: '700000000000000003',
      name: 'Backup Caller',
      color: 16098851,
      position: 3,
      permissions: '0',
      managed: false,
      hoist: false,
      mentionable: true,
    },
  ];

  // Map OAuth code -> user & guild roles
  const usersByToken: Record<
    string,
    { id: string; username: string; roles: string[] | null }
  > = {
    'tok-shotcaller': {
      id: '555000000000000001',
      username: 'CallerAlice',
      roles: ['700000000000000001'],
    },
    'tok-multi': {
      id: '555000000000000002',
      username: 'MultiBob',
      roles: ['700000000000000002', '700000000000000003'],
    },
    'tok-outsider': {
      id: '555000000000000003',
      username: 'OutsiderEve',
      roles: null, // Not in guild
    },
  };

  app.post('/oauth2/token', (req, res) => {
    const code = String(req.body.code ?? '');
    if (code === 'code-shotcaller') {
      res.json({ access_token: 'tok-shotcaller', token_type: 'Bearer', scope: 'identify guilds.members.read', expires_in: 3600 });
      return;
    }
    if (code === 'code-multi') {
      res.json({ access_token: 'tok-multi', token_type: 'Bearer', scope: 'identify guilds.members.read', expires_in: 3600 });
      return;
    }
    if (code === 'code-outsider') {
      res.json({ access_token: 'tok-outsider', token_type: 'Bearer', scope: 'identify guilds.members.read', expires_in: 3600 });
      return;
    }
    res.status(400).json({ message: 'Invalid authorization code' });
  });

  app.get('/users/@me', (req, res) => {
    const token = String(req.headers.authorization ?? '').replace(/^Bearer\s+/i, '');
    const u = usersByToken[token];
    if (!u) {
      res.status(401).json({ message: 'Unauthorized' });
      return;
    }
    res.json({ id: u.id, username: u.username, avatar: null });
  });

  app.get(`/guilds/${guildId}`, (req, res) => {
    if (req.headers.authorization !== 'Bot valid-bot-token') {
      res.status(401).json({ message: 'Invalid bot token' });
      return;
    }
    res.json({ id: guildId, name: 'Test Coalition Guild', icon: null });
  });

  app.get(`/guilds/${guildId}/roles`, (req, res) => {
    if (req.headers.authorization !== 'Bot valid-bot-token') {
      res.status(401).json({ message: 'Invalid bot token' });
      return;
    }
    res.json(roles);
  });

  app.get(`/guilds/${guildId}/members/:userId`, (req, res) => {
    if (req.headers.authorization !== 'Bot valid-bot-token') {
      res.status(401).json({ message: 'Invalid bot token' });
      return;
    }
    const found = Object.values(usersByToken).find((u) => u.id === req.params.userId);
    if (!found || found.roles === null) {
      res.status(404).json({ message: 'Unknown Member' });
      return;
    }
    res.json({ user: { id: found.id, username: found.username }, roles: found.roles });
  });

  const server = createServer(app);
  return {
    guildId,
    start: async () => {
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
      const addr = server.address();
      if (!addr || typeof addr === 'string') throw new Error('Failed binding mock Discord API');
      return `http://127.0.0.1:${addr.port}`;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

async function loginLocal(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

async function performDiscordOAuthLogin(baseUrl: string, code: string) {
  const startRes = await fetch(`${baseUrl}/api/auth/discord/login`, { redirect: 'manual' });
  assert.equal(startRes.status, 302);
  const location = startRes.headers.get('location');
  assert.ok(location);
  const state = new URL(location).searchParams.get('state');
  assert.ok(state);

  const cbRes = await fetch(
    `${baseUrl}/api/auth/discord/callback?code=${encodeURIComponent(code)}&state=${encodeURIComponent(state)}`,
    { redirect: 'manual' },
  );
  assert.equal(cbRes.status, 302);
  return {
    location: cbRes.headers.get('location') ?? '',
    cookie: cbRes.headers.get('set-cookie')?.split(';')[0] ?? null,
  };
}

describe('Phase 2 Discord OAuth2, Role Assignment, Multi-Role Union & Rate Limiting', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('retrieves Discord roles, persists mappings, enforces multi-role union & policy gates, and audits denials', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-p2-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'phase2.sqlite');

    const mockDiscord = createMockDiscordApi();
    const mockBaseUrl = await mockDiscord.start();
    process.env.DISCORD_API_BASE = mockBaseUrl;
    process.env.DISCORD_OAUTH_AUTHORIZE_URL = `${mockBaseUrl}/oauth2/authorize`;

    const { createAppServer } = await import('./server.js');
    const srv = createAppServer(dbPath);
    await new Promise<void>((resolve) => srv.httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.httpServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed binding app server');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const adminCookie = await loginLocal(baseUrl, 'admin', 'admin1234');

      // 1. Reject invalid non-localhost redirect URI
      const badRedirectRes = await fetch(`${baseUrl}/api/discord/oauth-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          clientId: 'client-123',
          clientSecret: 'super-secret-value',
          redirectUri: 'https://evil.example.com/callback',
        }),
      });
      assert.equal(badRedirectRes.status, 400);

      // 2. Save valid localhost OAuth config & verify secret is NEVER returned
      const saveOAuthRes = await fetch(`${baseUrl}/api/discord/oauth-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          clientId: 'client-123',
          clientSecret: 'super-secret-value',
          redirectUri: `${baseUrl}/api/auth/discord/callback`,
          guildBotToken: 'valid-bot-token',
          configuredGuildId: mockDiscord.guildId,
        }),
      });
      assert.equal(saveOAuthRes.status, 200);
      const oauthText = await saveOAuthRes.text();
      assert.ok(!oauthText.includes('super-secret-value'), 'Client secret must never be returned');
      assert.ok(!oauthText.includes('valid-bot-token'), 'Bot token must never be returned');

      // 3. Fetch live roles from Discord guild API
      const fetchRolesRes = await fetch(
        `${baseUrl}/api/discord/guilds/${mockDiscord.guildId}/fetch-roles`,
        { method: 'POST', headers: { Cookie: adminCookie } },
      );
      assert.equal(fetchRolesRes.status, 200);
      const rolesPayload = (await fetchRolesRes.json()) as {
        guild: { name: string };
        roles: Array<{ roleId: string; name: string }>;
      };
      assert.equal(rolesPayload.guild.name, 'Test Coalition Guild');
      assert.equal(rolesPayload.roles.length, 4);

      // 4. Map Discord roles to Shotcaller, Bot Operator, Assistant Shotcaller
      const createMap = async (roleId: string, roleName: string, accessGroup: string) => {
        const res = await fetch(`${baseUrl}/api/discord/role-mappings`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({
            guildId: mockDiscord.guildId,
            roleId,
            roleName,
            accessGroup,
            enabled: true,
          }),
        });
        assert.equal(res.status, 201);
        return (await res.json()) as { mapping: { id: string } };
      };

      const callerMap = await createMap('700000000000000001', 'Raid Shotcaller', 'SHOTCALLER');
      await createMap('700000000000000002', 'Relay Operator', 'BOT_OPERATOR');
      await createMap('700000000000000003', 'Backup Caller', 'ASSISTANT_SHOTCALLER');

      // 5. Account A (CallerAlice — SHOTCALLER only)
      const aliceLogin = await performDiscordOAuthLogin(baseUrl, 'code-shotcaller');
      assert.ok(aliceLogin.cookie);
      const aliceMeRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: aliceLogin.cookie },
      });
      const aliceMe = (await aliceMeRes.json()) as {
        permissions: {
          canTransmitVoice: boolean;
          canPauseOwnTransmission: boolean;
          canOperateBots: boolean;
          effectiveGroups: string[];
        };
      };
      assert.equal(aliceMe.permissions.canTransmitVoice, true);
      assert.equal(aliceMe.permissions.canPauseOwnTransmission, true);
      assert.equal(aliceMe.permissions.canOperateBots, false);

      // Shotcaller can toggle own transmission, but is rejected from bot management & oauth config
      const aliceTx = await fetch(`${baseUrl}/api/relay/own-transmission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceLogin.cookie },
        body: JSON.stringify({ paused: true }),
      });
      assert.equal(aliceTx.status, 200);

      const aliceBulkDenied = await fetch(`${baseUrl}/api/bots/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceLogin.cookie },
        body: JSON.stringify({ action: 'start-all' }),
      });
      assert.equal(aliceBulkDenied.status, 403);

      const aliceSecretsDenied = await fetch(`${baseUrl}/api/discord/oauth-config`, {
        headers: { Cookie: aliceLogin.cookie },
      });
      assert.equal(aliceSecretsDenied.status, 403);

      // 6. Account B (MultiBob — BOT_OPERATOR + ASSISTANT_SHOTCALLER union!)
      const bobLogin = await performDiscordOAuthLogin(baseUrl, 'code-multi');
      assert.ok(bobLogin.cookie);
      const bobMeRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: { Cookie: bobLogin.cookie },
      });
      const bobMe = (await bobMeRes.json()) as {
        user: { id: string };
        permissions: {
          canOperateBots: boolean;
          canRequestHandover: boolean;
          canTransmitVoice: boolean;
          effectiveGroups: string[];
        };
      };
      assert.equal(bobMe.permissions.canOperateBots, true);
      assert.equal(bobMe.permissions.canRequestHandover, true);
      // Policy default: allowOperatorVoiceTransmission=false & assistant handover not yet approved
      assert.equal(bobMe.permissions.canTransmitVoice, false);

      const bobDeniedTx = await fetch(`${baseUrl}/api/relay/own-transmission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: bobLogin.cookie },
        body: JSON.stringify({ paused: false }),
      });
      assert.equal(bobDeniedTx.status, 403);

      // Shotcaller Alice approves handover for Assistant Shotcaller Bob
      const approveRes = await fetch(`${baseUrl}/api/relay/handover/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceLogin.cookie },
        body: JSON.stringify({ userId: bobMe.user.id, authorized: true }),
      });
      assert.equal(approveRes.status, 200);

      const bobApprovedTx = await fetch(`${baseUrl}/api/relay/own-transmission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: bobLogin.cookie },
        body: JSON.stringify({ paused: false }),
      });
      assert.equal(bobApprovedTx.status, 200);

      // 7. Account C (OutsiderEve — not in guild) denied when requireDiscordRoleVerification=true
      const eveLogin = await performDiscordOAuthLogin(baseUrl, 'code-outsider');
      assert.equal(eveLogin.cookie, null);
      assert.ok(eveLogin.location.includes('guild_membership_required'));

      // 8. Disabling Shotcaller mapping immediately revokes Alice's transmission permission
      const toggleRes = await fetch(
        `${baseUrl}/api/discord/role-mappings/${callerMap.mapping.id}`,
        {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ enabled: false }),
        },
      );
      assert.equal(toggleRes.status, 200);

      const aliceRevokedTx = await fetch(`${baseUrl}/api/relay/own-transmission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: aliceLogin.cookie },
        body: JSON.stringify({ paused: true }),
      });
      assert.equal(aliceRevokedTx.status, 403);

      // 9. Rate-limit login attempts after 10 bad tries
      for (let i = 0; i < 10; i++) {
        const failRes = await fetch(`${baseUrl}/api/auth/login`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username: 'ratelimit_user', password: 'wrong' }),
        });
        assert.equal(failRes.status, 401);
      }
      const limitedRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'ratelimit_user', password: 'wrong' }),
      });
      assert.equal(limitedRes.status, 429);
      assert.ok(limitedRes.headers.get('retry-after'));

      // 10. Audit log contains login, role mapping, and denied access events
      const logsRes = await fetch(`${baseUrl}/api/logs?limit=100`, {
        headers: { Cookie: adminCookie },
      });
      const logsJson = (await logsRes.json()) as { logs: Array<{ action: string }> };
      const actions = new Set(logsJson.logs.map((l) => l.action));
      assert.ok(actions.has('AUTH_DISCORD_LOGIN'));
      assert.ok(actions.has('AUTH_DISCORD_GUILD_DENIED'));
      assert.ok(actions.has('DISCORD_ROLE_MAPPING_SAVED'));
      assert.ok(actions.has('ACCESS_DENIED'));
      assert.ok(actions.has('AUTH_RATE_LIMITED'));
    } finally {
      await srv.close();
      await mockDiscord.close();
    }

    // 11. Restart server from same SQLite DB and verify guild roles & mappings persisted
    const restarted = createAppServer(dbPath);
    await new Promise<void>((resolve) =>
      restarted.httpServer.listen(0, '127.0.0.1', () => resolve()),
    );
    const addr2 = restarted.httpServer.address();
    if (!addr2 || typeof addr2 === 'string') throw new Error('Failed binding restarted server');
    const baseUrl2 = `http://127.0.0.1:${addr2.port}`;
    try {
      const adminCookie2 = await loginLocal(baseUrl2, 'admin', 'admin1234');
      const persistedRolesRes = await fetch(
        `${baseUrl2}/api/discord/guilds/${mockDiscord.guildId}/roles`,
        { headers: { Cookie: adminCookie2 } },
      );
      const persistedRoles = (await persistedRolesRes.json()) as { roles: unknown[] };
      assert.equal(persistedRoles.roles.length, 4);

      const persistedMapsRes = await fetch(`${baseUrl2}/api/discord/role-mappings`, {
        headers: { Cookie: adminCookie2 },
      });
      const persistedMaps = (await persistedMapsRes.json()) as { mappings: unknown[] };
      assert.equal(persistedMaps.mappings.length, 3);
    } finally {
      await restarted.close();
    }
  });
});
