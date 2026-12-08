import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import WebSocket from 'ws';
import { createAppServer } from './server.js';

async function startTempServer(dbFilePath: string) {
  const srv = createAppServer(dbFilePath);
  await new Promise<void>((resolve) => {
    srv.httpServer.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = srv.httpServer.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('Failed to bind ephemeral port');
  }
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}/ws`;
  return { srv, baseUrl, wsUrl };
}

async function loginAs(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200, `Login for ${username} should succeed`);
  const setCookie = res.headers.get('set-cookie');
  assert.ok(setCookie, 'Session cookie must be returned');
  return setCookie.split(';')[0]!;
}

describe('Phase 1 Backend API, RBAC, WebSocket & SQLite Persistence', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      const dir = tempDirs.pop()!;
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('exposes public /api/health and enforces 401 on protected endpoints & WS', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-test-'));
    tempDirs.push(dir);
    const { srv, baseUrl, wsUrl } = await startTempServer(join(dir, 'test.sqlite'));

    try {
      const healthRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(healthRes.status, 200);
      const health = (await healthRes.json()) as { ok: boolean; sqliteConnected: boolean; demoMode: boolean };
      assert.equal(health.ok, true);
      assert.equal(health.sqliteConnected, true);
      assert.equal(health.demoMode, true);

      // Protected REST routes reject unauthenticated calls
      const botsRes = await fetch(`${baseUrl}/api/bots`);
      assert.equal(botsRes.status, 401);

      const renameRes = await fetch(`${baseUrl}/api/bots/bot-speaker-1/display-name`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName: 'Hack Attempt' }),
      });
      assert.equal(renameRes.status, 401);

      // Unauthenticated WS upgrade is rejected
      await assert.rejects(
        () =>
          new Promise<void>((resolve, reject) => {
            const ws = new WebSocket(wsUrl);
            ws.once('open', () => {
              ws.close();
              resolve();
            });
            ws.once('error', (err) => reject(err));
          }),
      );
    } finally {
      await srv.close();
    }
  });

  it('enforces RBAC on Display Name editing, user management, and WebSocket actions', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-test-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'rbac.sqlite');
    const { srv, baseUrl, wsUrl } = await startTempServer(dbPath);

    try {
      const viewerCookie = await loginAs(baseUrl, 'viewer', 'viewer1234');
      const opBasicCookie = await loginAs(baseUrl, 'operator_basic', 'operator1234');
      const opLeadCookie = await loginAs(baseUrl, 'operator_lead', 'operator1234');
      const adminCookie = await loginAs(baseUrl, 'admin', 'admin1234');

      // Viewer cannot rename bots or start relay
      const viewerRename = await fetch(`${baseUrl}/api/bots/bot-speaker-1/display-name`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: viewerCookie },
        body: JSON.stringify({ displayName: 'Viewer Edit' }),
      });
      assert.equal(viewerRename.status, 403);

      // Basic Operator (canEditBotNames = false) cannot rename bot display names
      const opBasicRename = await fetch(`${baseUrl}/api/bots/bot-speaker-1/display-name`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: opBasicCookie },
        body: JSON.stringify({ displayName: 'Basic Edit' }),
      });
      assert.equal(opBasicRename.status, 403);

      // Lead Operator (canEditBotNames = true) CAN rename display name, and cannot manage users
      const opLeadRename = await fetch(`${baseUrl}/api/bots/bot-speaker-1/display-name`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: opLeadCookie },
        body: JSON.stringify({ displayName: 'Alpha Comms Renamed' }),
      });
      assert.equal(opLeadRename.status, 200);
      const renamedData = (await opLeadRename.json()) as {
        bot: { displayName: string; discordUsername: string };
      };
      assert.equal(renamedData.bot.displayName, 'Alpha Comms Renamed');
      assert.equal(renamedData.bot.discordUsername, 'demo-speaker-01'); // Discord username untouched

      const opLeadCreateUser = await fetch(`${baseUrl}/api/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: opLeadCookie },
        body: JSON.stringify({
          username: 'unauth_new',
          password: 'password123',
          role: 'VIEWER',
        }),
      });
      assert.equal(opLeadCreateUser.status, 403);

      // WebSocket action enforcement for basic operator
      await new Promise<void>((resolve, reject) => {
        const ws = new WebSocket(wsUrl, { headers: { Cookie: opBasicCookie } });
        ws.once('error', reject);
        ws.on('message', (buf) => {
          const msg = JSON.parse(buf.toString()) as { type: string; code?: string };
          if (msg.type === 'connected') {
            ws.send(
              JSON.stringify({
                type: 'bot:rename_display',
                botId: 'bot-speaker-2',
                displayName: 'WS Forbidden Test',
              }),
            );
          } else if (msg.type === 'error') {
            assert.equal(msg.code, 'FORBIDDEN');
            ws.close();
            resolve();
          }
        });
      });

      // Bulk start-all with no tokens configured attempts real start and reports 0 succeeded (never simulated online)
      const bulkRes = await fetch(`${baseUrl}/api/bots/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ action: 'start-all' }),
      });
      assert.equal(bulkRes.status, 200);
      const bulkJson = (await bulkRes.json()) as {
        executed: boolean;
        liveOperation: boolean;
        progress: { total: number; succeeded: number; failed: number };
      };
      assert.equal(bulkJson.executed, false);
      assert.equal(bulkJson.liveOperation, true);
      assert.equal(bulkJson.progress.succeeded, 0);
      assert.equal(bulkJson.progress.failed, 13);
    } finally {
      await srv.close();
    }

    // Re-open SQLite DB from disk to verify Display Name persistence across restart
    const restarted = await startTempServer(dbPath);
    try {
      const adminCookie2 = await loginAs(restarted.baseUrl, 'admin', 'admin1234');
      const botsRes = await fetch(`${restarted.baseUrl}/api/bots`, {
        headers: { Cookie: adminCookie2 },
      });
      assert.equal(botsRes.status, 200);
      const botsJson = (await botsRes.json()) as {
        bots: Array<{ id: string; displayName: string; discordUsername: string }>;
      };
      assert.equal(botsJson.bots.length, 13);
      const speaker1 = botsJson.bots.find((b) => b.id === 'bot-speaker-1');
      assert.equal(speaker1?.displayName, 'Alpha Comms Renamed');
      assert.equal(speaker1?.discordUsername, 'demo-speaker-01');
    } finally {
      await restarted.srv.close();
    }
  });
});
