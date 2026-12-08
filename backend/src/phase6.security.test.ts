import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { BotClientUserInfo, ManagedDiscordClient } from './botManager/BotManager.js';
import { config, isLoopbackHost } from './config.js';
import { createAppServer } from './server.js';

function createSimpleBotFactory() {
  return (): ManagedDiscordClient => {
    const emitter = new EventEmitter() as ManagedDiscordClient;
    let info: BotClientUserInfo | null = null;
    emitter.login = async (token: string) => {
      info = { id: '999000000000000099', username: 'sec_test_bot' };
      queueMicrotask(() => emitter.emit('ready', info));
      return token;
    };
    emitter.destroy = () => {};
    emitter.getUserInfo = () => info;
    emitter.setUsername = async (u: string) => ({ id: info!.id, username: u });
    return emitter;
  };
}

describe('Phase 6 Security Hardening, Secret Isolation, Session Expiry & Bundle Audit', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('verifies security headers, localhost-only guard, session expiry, and zero secret leakage across API, logs, and frontend bundle', async () => {
    assert.equal(isLoopbackHost('127.0.0.1'), true);
    assert.equal(isLoopbackHost('localhost'), true);
    assert.equal(isLoopbackHost('0.0.0.0'), false);
    assert.equal(isLoopbackHost('192.168.1.50'), false);

    const dir = mkdtempSync(join(tmpdir(), 'sc-p6-sec-'));
    tempDirs.push(dir);
    const srv = createAppServer(join(dir, 'sec.sqlite'), {
      botManager: { clientFactory: createSimpleBotFactory() },
    });
    await new Promise<void>((r) => srv.httpServer.listen(0, '127.0.0.1', () => r()));
    const addr = srv.httpServer.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      // 1. Security headers on /api/health
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      assert.equal(healthRes.headers.get('x-content-type-options'), 'nosniff');
      assert.equal(healthRes.headers.get('x-frame-options'), 'DENY');
      assert.equal(healthRes.headers.get('referrer-policy'), 'no-referrer');
      assert.ok(healthRes.headers.get('content-security-policy'));
      assert.equal(healthRes.headers.get('x-powered-by'), null);

      // 2. Login & register distinctive secrets
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'admin1234' }),
      });
      assert.equal(loginRes.status, 200);
      const adminCookie = loginRes.headers.get('set-cookie')!.split(';')[0]!;

      const botSecret = 'SECRET-BOT-TOKEN-XYZ-987654321';
      const oauthSecret = 'SECRET-OAUTH-CLIENT-XYZ-987654321';
      const guildToken = 'SECRET-GUILD-TOKEN-XYZ-987654321';

      await fetch(`${baseUrl}/api/bots/bot-shotcaller/token`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ token: botSecret }),
      });
      await fetch(`${baseUrl}/api/discord/oauth-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          clientId: 'public-client-id',
          clientSecret: oauthSecret,
          redirectUri: 'http://127.0.0.1:3001/api/auth/discord/callback',
          guildBotToken: guildToken,
        }),
      });

      // 3. Scan every sensitive API payload for zero secret leakage
      const endpoints = [
        '/api/bots',
        '/api/bots/bot-shotcaller',
        '/api/discord/oauth-config',
        '/api/auth/oauth-status',
        '/api/auth/me',
        '/api/settings',
        '/api/logs?page=1&pageSize=100',
        '/api/health',
      ];
      const forbiddenLiterals = [
        botSecret,
        oauthSecret,
        guildToken,
        config.sessionSecret,
        config.masterEncryptionKeyHex,
      ];

      for (const ep of endpoints) {
        const res = await fetch(`${baseUrl}${ep}`, { headers: { Cookie: adminCookie } });
        assert.equal(res.status, 200, `${ep} should succeed`);
        const bodyText = await res.text();
        for (const secret of forbiddenLiterals) {
          assert.ok(
            !bodyText.includes(secret),
            `Secret leaked in ${ep}: ${secret.slice(0, 12)}...`,
          );
        }
      }

      // 4. Scan built frontend bundle assets (if present) for secrets
      const assetsDir = join(config.frontendDistDir, 'assets');
      if (existsSync(assetsDir)) {
        for (const file of readdirSync(assetsDir)) {
          if (!file.endsWith('.js')) continue;
          const jsContent = readFileSync(join(assetsDir, file), 'utf8');
          for (const secret of forbiddenLiterals) {
            assert.ok(!jsContent.includes(secret), `Secret found in frontend asset ${file}`);
          }
        }
      }

      // 5. Session expiration enforcement in SQLite
      srv.db.db.prepare('UPDATE sessions SET expires_at = ?').run(Date.now() - 1000);
      const expiredRes = await fetch(`${baseUrl}/api/bots`, {
        headers: { Cookie: adminCookie },
      });
      assert.equal(expiredRes.status, 401);
    } finally {
      await srv.close();
    }
  });
});
