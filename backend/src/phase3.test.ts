import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import WebSocket from 'ws';
import type { BotClientUserInfo, ManagedDiscordClient } from './botManager/BotManager.js';
import { createAppServer } from './server.js';

function createStubClientFactory(opts?: {
  onLogin?: (token: string, client: ManagedDiscordClient) => void;
}) {
  let activeCount = 0;
  let maxConcurrentLogins = 0;
  let currentLogins = 0;
  const createdClients: ManagedDiscordClient[] = [];

  const factory = (): ManagedDiscordClient => {
    const emitter = new EventEmitter() as ManagedDiscordClient;
    let userInfo: BotClientUserInfo | null = null;
    let destroyed = false;

    emitter.login = async (token: string) => {
      currentLogins += 1;
      if (currentLogins > maxConcurrentLogins) maxConcurrentLogins = currentLogins;
      await new Promise((r) => setTimeout(r, 15));
      currentLogins -= 1;

      if (opts?.onLogin) {
        opts.onLogin(token, emitter);
      }

      if (token.startsWith('bad-token')) {
        const err = new Error('An invalid token was provided.') as Error & { code?: string };
        err.code = 'TokenInvalid';
        throw err;
      }

      if (token.startsWith('rate-limit-username')) {
        userInfo = { id: '888000000000000099', username: 'rate_bot' };
      } else {
        const suffix = token.slice(-2);
        userInfo = { id: `8880000000000000${suffix}`, username: `real_bot_${suffix}` };
      }

      activeCount += 1;
      queueMicrotask(() => {
        if (!destroyed) emitter.emit('ready', userInfo);
      });
      return token;
    };

    emitter.destroy = () => {
      if (!destroyed) {
        destroyed = true;
        if (userInfo) activeCount = Math.max(0, activeCount - 1);
      }
    };

    emitter.getUserInfo = () => userInfo;

    emitter.setUsername = async (newUsername: string) => {
      if (newUsername === 'rate_limited_name') {
        throw new Error('429 Too Many Requests: You are changing your username too fast.');
      }
      userInfo = { id: userInfo!.id, username: newUsername };
      return userInfo;
    };

    createdClients.push(emitter);
    return emitter;
  };

  return {
    factory,
    getActiveCount: () => activeCount,
    getMaxConcurrentLogins: () => maxConcurrentLogins,
    getClients: () => createdClients,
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

describe('Phase 3 Centralized 13-Bot BotManager, Encrypted Tokens & Lifecycle', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('encrypts tokens externally, rejects invalid tokens, enforces RBAC, and persists across restart', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-p3-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'phase3.sqlite');
    const stub = createStubClientFactory();

    const srv = createAppServer(dbPath, {
      botManager: {
        clientFactory: stub.factory,
        baseBackoffMs: 30,
        maxBackoffMs: 100,
        maxReconnectAttempts: 3,
        bulkConcurrency: 2,
        loginStaggerMs: 10,
      },
    });
    await new Promise<void>((resolve) => srv.httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.httpServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed binding port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;
    const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;

    try {
      const adminCookie = await loginLocal(baseUrl, 'admin', 'admin1234');
      const opCookie = await loginLocal(baseUrl, 'operator_lead', 'operator1234');

      // 1. Bot Operator cannot register tokens or change Discord username
      const opTokenAttempt = await fetch(`${baseUrl}/api/bots/bot-shotcaller/token`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: opCookie },
        body: JSON.stringify({ token: 'valid-bot-token-00000000000000' }),
      });
      assert.equal(opTokenAttempt.status, 403);

      // 2. Invalid token validation fails cleanly and NEVER marks bot online
      const badTokenRes = await fetch(`${baseUrl}/api/bots/bot-speaker-3/token`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ token: 'bad-token-12345678901234567890' }),
      });
      assert.equal(badTokenRes.status, 422);
      const badJson = (await badTokenRes.json()) as {
        ok: boolean;
        bot: { hasToken: boolean; connectionState: string; lastError: string };
      };
      assert.equal(badJson.ok, false);
      assert.equal(badJson.bot.hasToken, false);
      assert.equal(badJson.bot.connectionState, 'error');
      assert.ok(badJson.bot.lastError.includes('Invalid Discord bot token'));

      // 3. Valid token registration for Shotcaller + Speakers 1 & 2; token is NEVER returned
      const rawToken0 = 'valid-discord-bot-token-for-slot-00';
      const reg0 = await fetch(`${baseUrl}/api/bots/bot-shotcaller/token`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ token: rawToken0 }),
      });
      assert.equal(reg0.status, 200);
      const reg0Text = await reg0.text();
      assert.ok(!reg0Text.includes(rawToken0), 'Raw token must NEVER appear in API response');
      const reg0Json = JSON.parse(reg0Text) as {
        ok: boolean;
        bot: { hasToken: boolean; discordUsername: string; isDemo: boolean; connectionState: string };
      };
      assert.equal(reg0Json.ok, true);
      assert.equal(reg0Json.bot.hasToken, true);
      assert.equal(reg0Json.bot.discordUsername, 'real_bot_00');
      assert.equal(reg0Json.bot.isDemo, false);
      assert.equal(reg0Json.bot.connectionState, 'offline'); // Validated & disconnected cleanly

      // Verify raw token is encrypted inside SQLite (not plaintext)
      const rawDbRow = srv.db.db
        .prepare('SELECT token_ciphertext FROM bots WHERE id = ?')
        .get('bot-shotcaller') as { token_ciphertext: string };
      assert.ok(!rawDbRow.token_ciphertext.includes(rawToken0));

      for (const idx of [1, 2]) {
        const res = await fetch(`${baseUrl}/api/bots/bot-speaker-${idx}/token`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ token: `valid-discord-bot-token-for-slot-0${idx}` }),
        });
        assert.equal(res.status, 200);
      }

      // 4. Duplicate login prevention (2 concurrent start calls)
      const [s1, s2] = await Promise.all([
        fetch(`${baseUrl}/api/bots/bot-shotcaller/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ action: 'start' }),
        }),
        fetch(`${baseUrl}/api/bots/bot-shotcaller/action`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ action: 'start' }),
        }),
      ]);
      assert.equal(s1.status, 200);
      assert.equal(s2.status, 200);

      // 5. Bulk start-selected respects concurrency limit & isolates failure
      const bulkSel = await fetch(`${baseUrl}/api/bots/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          action: 'start-selected',
          botIds: ['bot-speaker-1', 'bot-speaker-2', 'bot-speaker-3'],
        }),
      });
      assert.equal(bulkSel.status, 200);
      const bulkSelJson = (await bulkSel.json()) as {
        progress: { total: number; succeeded: number; failed: number };
      };
      assert.equal(bulkSelJson.progress.total, 3);
      assert.equal(bulkSelJson.progress.succeeded, 2);
      assert.equal(bulkSelJson.progress.failed, 1);
      assert.ok(stub.getMaxConcurrentLogins() <= 2);

      // 6. Optional Change Discord Username (success + rejection handling)
      const renameDiscordOk = await fetch(`${baseUrl}/api/bots/bot-speaker-1/discord-username`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ username: 'SquadAlphaBot', confirmed: true }),
      });
      assert.equal(renameDiscordOk.status, 200);

      const renameDiscordRejected = await fetch(
        `${baseUrl}/api/bots/bot-speaker-1/discord-username`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
          body: JSON.stringify({ username: 'rate_limited_name', confirmed: true }),
        },
      );
      assert.equal(renameDiscordRejected.status, 400);

      // 7. Duplicate Display Name warning & blocking policy + WebSocket broadcast
      let wsUpdatedName: string | null = null;
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(wsUrl, { headers: { Cookie: adminCookie } });
        ws.once('error', reject);
        ws.on('message', async (buf) => {
          const msg = JSON.parse(buf.toString()) as {
            type: string;
            data?: { id?: string; displayName?: string };
          };
          if (msg.type === 'connected') {
            const dupRes = await fetch(`${baseUrl}/api/bots/bot-speaker-2/display-name`, {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
              body: JSON.stringify({ displayName: 'Alpha Squad Relay' }), // same as bot-speaker-1
            });
            assert.equal(dupRes.status, 200);
            const dupJson = (await dupRes.json()) as { duplicateWarning: string | null };
            assert.ok(dupJson.duplicateWarning);
          } else if (msg.type === 'bot:updated' && msg.data?.id === 'bot-speaker-2') {
            wsUpdatedName = msg.data.displayName ?? null;
            ws.close();
            resolve();
          }
        });
      });
      assert.equal(wsUpdatedName, 'Alpha Squad Relay');

      // Switch duplicate policy to 'block' -> 409 Conflict
      await fetch(`${baseUrl}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ duplicateDisplayNamePolicy: 'block' }),
      });
      const blockedDupRes = await fetch(`${baseUrl}/api/bots/bot-speaker-4/display-name`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ displayName: 'Alpha Squad Relay' }),
      });
      assert.equal(blockedDupRes.status, 409);

      // 8. Transient disconnect triggers exponential backoff reconnect back to online
      const activeClient = stub.getClients().find((c) => c.getUserInfo()?.id === '888000000000000002');
      assert.ok(activeClient);
      activeClient.emit('disconnect', 1006);
      await new Promise((r) => setTimeout(r, 150));
      const reconnectedBot = srv.db.getBotById('bot-speaker-2')!;
      assert.equal(reconnectedBot.connectionState, 'online');

      // Stop all cleanly
      const stopAll = await fetch(`${baseUrl}/api/bots/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ action: 'stop-all' }),
      });
      assert.equal(stopAll.status, 200);
    } finally {
      await srv.close();
    }

    // 9. Restart from SQLite: bots reset to offline (never falsely online) while retaining tokens & names
    const restarted = createAppServer(dbPath, {
      botManager: { clientFactory: stub.factory },
    });
    try {
      const bot0 = restarted.db.getBotById('bot-shotcaller')!;
      const bot2 = restarted.db.getBotById('bot-speaker-2')!;
      assert.equal(bot0.connectionState, 'offline');
      assert.equal(bot0.hasToken, true);
      assert.equal(bot0.discordUsername, 'real_bot_00');
      assert.equal(bot2.displayName, 'Alpha Squad Relay');
    } finally {
      await restarted.close();
    }
  });

  it('enforces RBAC and confirmation on full reset, clearing all bot tokens and OAuth secrets cleanly', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-p3-reset-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'phase3-reset.sqlite');
    const stub = createStubClientFactory();

    const srv = createAppServer(dbPath, {
      botManager: {
        clientFactory: stub.factory,
        loginStaggerMs: 0,
      },
    });
    await new Promise<void>((resolve) => srv.httpServer.listen(0, '127.0.0.1', () => resolve()));
    const addr = srv.httpServer.address();
    if (!addr || typeof addr === 'string') throw new Error('Failed binding port');
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const adminCookie = await loginLocal(baseUrl, 'admin', 'admin1234');
      const opCookie = await loginLocal(baseUrl, 'operator_lead', 'operator1234');

      // Seed a live bot token + start it + save OAuth secrets + activeShotcallerUserId
      await fetch(`${baseUrl}/api/bots/bot-shotcaller/token`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ token: 'valid-bot-token-reset-000000000' }),
      });
      await fetch(`${baseUrl}/api/bots/bot-shotcaller/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ action: 'start' }),
      });
      await fetch(`${baseUrl}/api/discord/oauth-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          clientId: '123456789012345678',
          clientSecret: 'super-secret-value-123456',
          redirectUri: 'http://127.0.0.1:3001/api/auth/discord/callback',
          guildBotToken: 'valid-guild-lookup-token-00000000',
          configuredGuildId: '999999999999999999',
          configuredGuildName: 'Reset Test Guild',
        }),
      });
      await fetch(`${baseUrl}/api/settings`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ activeShotcallerUserId: '555555555555555555' }),
      });

      // Bot Operator cannot trigger reset
      const opReset = await fetch(`${baseUrl}/api/settings/reset-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: opCookie },
        body: JSON.stringify({ confirmed: true }),
      });
      assert.equal(opReset.status, 403);

      // Missing confirmation is rejected with 400
      const unconfirmedReset = await fetch(`${baseUrl}/api/settings/reset-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ confirmed: false }),
      });
      assert.equal(unconfirmedReset.status, 400);

      // Confirmed Super Admin reset clears tokens, OAuth secrets, and restores defaults
      const resetRes = await fetch(`${baseUrl}/api/settings/reset-all`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ confirmed: true }),
      });
      assert.equal(resetRes.status, 200);
      const resetJson = (await resetRes.json()) as {
        ok: boolean;
        bots: Array<{ id: string; hasToken: boolean; connectionState: string }>;
        settings: { activeShotcallerUserId: string | null; configuredGuildId: string | null };
        oauth: { configured: boolean; hasClientSecret: boolean; hasGuildBotToken: boolean };
      };
      assert.equal(resetJson.ok, true);
      assert.equal(resetJson.bots.length, 13);
      assert.equal(resetJson.bots.every((b) => !b.hasToken && b.connectionState === 'offline'), true);
      assert.equal(resetJson.settings.activeShotcallerUserId, '100000000000000001');
      assert.equal(resetJson.settings.configuredGuildId, null);
      assert.equal(resetJson.oauth.configured, false);
      assert.equal(resetJson.oauth.hasClientSecret, false);
      assert.equal(resetJson.oauth.hasGuildBotToken, false);

      // Verify bot slots can immediately accept new tokens afterward (shuttingDown stayed false)
      const reReg = await fetch(`${baseUrl}/api/bots/bot-shotcaller/token`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ token: 'valid-bot-token-after-reset-00000' }),
      });
      assert.equal(reReg.status, 200);
      const startAgain = await fetch(`${baseUrl}/api/bots/bot-shotcaller/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ action: 'start' }),
      });
      assert.equal(startAgain.status, 200);
    } finally {
      await srv.close();
    }
  });
});
