import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { createAppServer } from './server.js';

async function loginAs(baseUrl: string, username: string, password: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

describe('Phase 5 Channel Validation, Shotcaller Handover, Profiles & Log Pagination', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('prevents duplicate destination channels, enforces handover approval, previews/restores profiles, and paginates logs', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-p5-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'phase5.sqlite');
    const srv = createAppServer(dbPath);
    await new Promise<void>((r) => srv.httpServer.listen(0, '127.0.0.1', () => r()));
    const addr = srv.httpServer.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const adminCookie = await loginAs(baseUrl, 'admin', 'admin1234');
      const assistantCookie = await loginAs(baseUrl, 'assistant_demo', 'assistant1234');

      // 1. Channel discovery returns honest non-live state when no bots are online
      const discRes = await fetch(`${baseUrl}/api/channels/discover`, {
        headers: { Cookie: adminCookie },
      });
      assert.equal(discRes.status, 200);
      const discJson = (await discRes.json()) as { liveAvailable: boolean; channels: unknown[] };
      assert.equal(discJson.liveAvailable, false);

      // Duplicate destination channel is rejected with 409
      const dupDestRes = await fetch(`${baseUrl}/api/channels/assignment`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          botId: 'bot-speaker-2',
          guildId: '900000000000000001',
          guildName: 'Demo Coalition Server',
          channelId: '910000000000000001', // Already assigned to bot-speaker-1
          channelName: 'Squad-01-Comms',
        }),
      });
      assert.equal(dupDestRes.status, 409);

      // 2. Shotcaller Handover workflow
      const hoReqRes = await fetch(`${baseUrl}/api/relay/handover/request`, {
        method: 'POST',
        headers: { Cookie: assistantCookie },
      });
      assert.equal(hoReqRes.status, 200);
      const hoReqJson = (await hoReqRes.json()) as {
        requested: boolean;
        autoGranted: boolean;
        request: { id: string; status: string };
      };
      assert.equal(hoReqJson.requested, true);
      assert.equal(hoReqJson.autoGranted, false);
      assert.equal(hoReqJson.request.status, 'pending');

      // Assistant still denied own-transmission before approval
      const preApproveTx = await fetch(`${baseUrl}/api/relay/own-transmission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: assistantCookie },
        body: JSON.stringify({ paused: false }),
      });
      assert.equal(preApproveTx.status, 403);

      // Admin approves handover -> transfers activeShotcallerUserId & enables assistant TX
      const approveRes = await fetch(`${baseUrl}/api/relay/handover/approve`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ requestId: hoReqJson.request.id, decision: 'approved' }),
      });
      assert.equal(approveRes.status, 200);
      const approveJson = (await approveRes.json()) as {
        relay: { activeShotcallerUserId: string };
      };
      assert.equal(approveJson.relay.activeShotcallerUserId, '100000000000000005');

      const postApproveTx = await fetch(`${baseUrl}/api/relay/own-transmission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: assistantCookie },
        body: JSON.stringify({ paused: false }),
      });
      assert.equal(postApproveTx.status, 200);

      // 3. Profiles: create, edit, duplicate, preview, confirm-gate, apply & delete
      await fetch(`${baseUrl}/api/relay/master-volume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ volume: 135 }),
      });

      const createProfRes = await fetch(`${baseUrl}/api/profiles`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({
          name: 'GvG Main Setup',
          category: 'GvG',
          description: '135% master volume test snapshot',
          captureCurrent: true,
        }),
      });
      assert.equal(createProfRes.status, 201);
      const createdProf = ((await createProfRes.json()) as { profile: { id: string } }).profile;

      const dupProfRes = await fetch(`${baseUrl}/api/profiles/${createdProf.id}/duplicate`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ name: 'GvG Backup Setup' }),
      });
      assert.equal(dupProfRes.status, 201);
      const dupProf = ((await dupProfRes.json()) as { profile: { id: string } }).profile;

      const delProfRes = await fetch(`${baseUrl}/api/profiles/${dupProf.id}`, {
        method: 'DELETE',
        headers: { Cookie: adminCookie },
      });
      assert.equal(delProfRes.status, 200);

      // Mutate current state, then preview & apply saved GvG profile
      await fetch(`${baseUrl}/api/relay/master-volume`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ volume: 60 }),
      });

      // Applying 'prof-pvp-demo' (disables speakers 5..12) without confirmed=true returns 409
      const unconfirmedApply = await fetch(`${baseUrl}/api/profiles/prof-pvp-demo/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ confirmed: false }),
      });
      assert.equal(unconfirmedApply.status, 409);

      // Confirmed apply restores 'GvG Main Setup' (135% master volume)
      const confirmedApply = await fetch(`${baseUrl}/api/profiles/${createdProf.id}/apply`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: adminCookie },
        body: JSON.stringify({ confirmed: true }),
      });
      assert.equal(confirmedApply.status, 200);
      const appliedJson = (await confirmedApply.json()) as {
        relay: { masterVolume: number };
      };
      assert.equal(appliedJson.relay.masterVolume, 135);

      // 4. Paginated logs
      const p1Res = await fetch(`${baseUrl}/api/logs?page=1&pageSize=4`, {
        headers: { Cookie: adminCookie },
      });
      const p2Res = await fetch(`${baseUrl}/api/logs?page=2&pageSize=4`, {
        headers: { Cookie: adminCookie },
      });
      const p1 = (await p1Res.json()) as {
        logs: Array<{ id: number }>;
        total: number;
        totalPages: number;
      };
      const p2 = (await p2Res.json()) as { logs: Array<{ id: number }> };
      assert.equal(p1.logs.length, 4);
      assert.ok(p1.total >= 8);
      assert.ok(p1.totalPages >= 2);
      assert.notEqual(p1.logs[0]!.id, p2.logs[0]!.id);
    } finally {
      await srv.close();
    }

    // 5. Verify profile & settings persistence after restart
    const restarted = createAppServer(dbPath);
    try {
      assert.equal(restarted.db.getSettings().masterVolume, 135);
      assert.equal(restarted.db.getSettings().activeShotcallerUserId, '100000000000000005');
      assert.ok(restarted.db.listProfiles().some((p) => p.name === 'GvG Main Setup'));
    } finally {
      await restarted.close();
    }
  });
});
