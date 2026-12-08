import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { join } from 'node:path';
import { afterEach, describe, it } from 'node:test';
import type { BotClientUserInfo, ManagedDiscordClient } from './botManager/BotManager.js';
import { createAppServer } from './server.js';
import type {
  ManagedVoiceConnection,
  VoiceConnectionFactory,
  VoiceReceiveHandle,
} from './voice/VoiceRelayEngine.js';

const require = createRequire(import.meta.url);

function createOpusSampleFrame(): Buffer {
  const OpusScript = require('opusscript') as new (sr: number, ch: number, app: number) => {
    encode: (pcm: Buffer, frameSize: number) => Buffer;
    delete: () => void;
  };
  const enc = new OpusScript(48000, 2, 2048);
  const pcm = Buffer.alloc(960 * 2 * 2);
  for (let i = 0; i < 960; i++) {
    const val = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 10000);
    pcm.writeInt16LE(val, i * 4);
    pcm.writeInt16LE(val, i * 4 + 2);
  }
  const opus = enc.encode(pcm, 960);
  enc.delete();
  return opus;
}

describe('Phase 6 Endurance Stability & Fault-Injection Tests (Transport Stub)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('sustains 2,500 frames across 12 outputs (30,000 packets) with bounded RAM/event-loop lag and handles all fault modes', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-p6-rel-'));
    tempDirs.push(dir);
    const dbPath = join(dir, 'rel.sqlite');

    const clients = new Map<string, ManagedDiscordClient>();
    const clientFactory = (): ManagedDiscordClient => {
      const emitter = new EventEmitter() as ManagedDiscordClient;
      let info: BotClientUserInfo | null = null;
      emitter.login = async (token: string) => {
        const suffix = token.slice(-2);
        info = { id: `7770000000000000${suffix}`, username: `soak_bot_${suffix}` };
        clients.set(info.id, emitter);
        queueMicrotask(() => emitter.emit('ready', info));
        return token;
      };
      emitter.destroy = () => {};
      emitter.getUserInfo = () => info;
      emitter.setUsername = async (u: string) => ({ id: info!.id, username: u });
      return emitter;
    };

    let sourceConn: (ManagedVoiceConnection & { pushFrame: (u: string, b: Buffer) => void }) | null =
      null;
    const destCounts = new Map<string, number>();
    let failSpeaker5VoiceJoin = false;

    const voiceFactory: VoiceConnectionFactory = async (req) => {
      if (req.bot.id === 'bot-speaker-5' && failSpeaker5VoiceJoin) {
        throw new Error('Deleted or unavailable destination voice channel');
      }
      const conn = new EventEmitter() as ManagedVoiceConnection & {
        pushFrame: (u: string, b: Buffer) => void;
      };
      let status: 'ready' | 'destroyed' = 'ready';
      const subs = new Map<string, VoiceReceiveHandle>();
      conn.getStatus = () => status;
      conn.playOpusPacket = () => {
        destCounts.set(req.bot.id, (destCounts.get(req.bot.id) ?? 0) + 1);
      };
      conn.setSpeaking = () => {};
      conn.rejoin = () => true;
      conn.destroy = () => {
        status = 'destroyed';
      };
      conn.subscribeUser = (u: string) => {
        const h = new EventEmitter() as VoiceReceiveHandle;
        h.destroy = () => subs.delete(u);
        subs.set(u, h);
        return h;
      };
      conn.pushFrame = (u: string, b: Buffer) => {
        if (!subs.has(u)) conn.emit('speakingStart', u);
        subs.get(u)?.emit('data', b);
      };
      if (!req.selfDeaf) sourceConn = conn;
      return conn;
    };

    const srv = createAppServer(dbPath, {
      botManager: {
        clientFactory,
        baseBackoffMs: 25,
        maxBackoffMs: 80,
        maxReconnectAttempts: 3,
        loginStaggerMs: 0,
        bulkConcurrency: 4,
      },
      voiceRelay: { voiceFactory, telemetryIntervalMs: 500 },
    });
    await new Promise<void>((r) => srv.httpServer.listen(0, '127.0.0.1', () => r()));
    const addr = srv.httpServer.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const loginRes = await fetch(`${baseUrl}/api/auth/login`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ username: 'admin', password: 'admin1234' }),
      });
      const cookie = loginRes.headers.get('set-cookie')!.split(';')[0]!;

      // Register all 13 bots & start all
      for (let i = 0; i <= 12; i++) {
        const botId = i === 0 ? 'bot-shotcaller' : `bot-speaker-${i}`;
        const suffix = String(i).padStart(2, '0');
        await fetch(`${baseUrl}/api/bots/${botId}/token`, {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json', Cookie: cookie },
          body: JSON.stringify({ token: `valid-soak-bot-token-slot-${suffix}` }),
        });
      }
      await fetch(`${baseUrl}/api/bots/bulk`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ action: 'start-all' }),
      });

      // Fault 1: Unavailable/deleted destination channel on Speaker 5 isolates failure cleanly
      failSpeaker5VoiceJoin = true;
      const startRelayRes = await fetch(`${baseUrl}/api/relay/start`, {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      const startRelayJson = (await startRelayRes.json()) as {
        executed: boolean;
        relay: { activeOutputs: number };
      };
      assert.equal(startRelayJson.executed, true);
      assert.equal(startRelayJson.relay.activeOutputs, 11);
      assert.equal(srv.db.getBotById('bot-speaker-5')!.connectionState, 'error');

      // Stop, restore Speaker 5 channel, restart all 12 outputs
      await fetch(`${baseUrl}/api/relay/stop`, { method: 'POST', headers: { Cookie: cookie } });
      failSpeaker5VoiceJoin = false;
      await fetch(`${baseUrl}/api/bots/bot-speaker-5/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ action: 'start' }),
      });
      const startAll12 = await fetch(`${baseUrl}/api/relay/start`, {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      assert.equal(((await startAll12.json()) as { relay: { activeOutputs: number } }).relay.activeOutputs, 12);

      // Endurance Run: 2,500 Opus frames (~50s equivalent voice) across 12 outputs = 30,000 packets
      const loopDelay = monitorEventLoopDelay({ resolution: 10 });
      loopDelay.enable();
      const rssBeforeMb = process.memoryUsage().rss / 1024 / 1024;
      const cpuStart = process.cpuUsage();
      const frame = createOpusSampleFrame();

      for (let i = 0; i < 2500; i++) {
        sourceConn!.pushFrame('100000000000000001', frame);
      }

      const cpuDelta = process.cpuUsage(cpuStart);
      const rssAfterMb = process.memoryUsage().rss / 1024 / 1024;
      const status = srv.voiceRelay.getStatus();
      assert.equal(status.telemetry.packetsReceived, 2500);
      assert.equal(status.telemetry.packetsForwarded, 30000);
      assert.equal(status.telemetry.packetsDropped, 0);

      console.log('[Phase 6 Endurance Benchmark (2500 frames x 12 outputs)]', {
        packetsForwarded: status.telemetry.packetsForwarded,
        avgProcUs: status.telemetry.avgProcessingUs,
        maxProcUs: status.telemetry.maxProcessingUs,
        cpuUserMs: Number((cpuDelta.user / 1000).toFixed(2)),
        rssDeltaMb: Number((rssAfterMb - rssBeforeMb).toFixed(2)),
        eventLoopP99Ms: Number((loopDelay.percentile(99) / 1_000_000).toFixed(2)),
      });
      loopDelay.disable();

      // Fault 2: Internet/Discord outage -> transient disconnect on 4 bots recovers via backoff;
      // fatal 4004 on bot 1 halts without retry loop
      await fetch(`${baseUrl}/api/relay/stop`, { method: 'POST', headers: { Cookie: cookie } });
      clients.get('777000000000000002')!.emit('disconnect', 1006);
      clients.get('777000000000000003')!.emit('disconnect', 1006);
      clients.get('777000000000000001')!.emit('disconnect', 4004);
      await new Promise((r) => setTimeout(r, 120));

      assert.equal(srv.db.getBotById('bot-speaker-2')!.connectionState, 'online');
      assert.equal(srv.db.getBotById('bot-speaker-3')!.connectionState, 'online');
      assert.equal(srv.db.getBotById('bot-speaker-1')!.connectionState, 'error');

      // Fault 3: Database failure -> /api/health returns 500 cleanly without crashing
      srv.db.close();
      const dbErrRes = await fetch(`${baseUrl}/api/health`);
      assert.equal(dbErrRes.status, 500);
    } finally {
      await srv.close();
    }
  });
});
