import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const OPUS_SILENCE_FRAME = Buffer.from([0xf8, 0xff, 0xfe]);

function generateRealOpusToneFrame(): Buffer {
  const OpusScript = require('opusscript') as new (sr: number, ch: number, app: number) => {
    encode: (pcm: Buffer, frameSize: number) => Buffer;
    delete: () => void;
  };
  const enc = new OpusScript(48000, 2, 2048);
  const pcm = Buffer.alloc(960 * 2 * 2);
  for (let i = 0; i < 960; i++) {
    const sample = Math.round(Math.sin((2 * Math.PI * 440 * i) / 48000) * 12000);
    pcm.writeInt16LE(sample, i * 4);
    pcm.writeInt16LE(sample, i * 4 + 2);
  }
  const opus = enc.encode(pcm, 960);
  enc.delete();
  return opus;
}

function createStubBotClientFactory() {
  return (): ManagedDiscordClient => {
    const emitter = new EventEmitter() as ManagedDiscordClient;
    let userInfo: BotClientUserInfo | null = null;
    emitter.login = async (token: string) => {
      const suffix = token.slice(-2);
      userInfo = { id: `8880000000000000${suffix}`, username: `voice_bot_${suffix}` };
      queueMicrotask(() => emitter.emit('ready', userInfo));
      return token;
    };
    emitter.destroy = () => {};
    emitter.getUserInfo = () => userInfo;
    emitter.setUsername = async (u: string) => {
      userInfo = { id: userInfo!.id, username: u };
      return userInfo;
    };
    return emitter;
  };
}

interface MockVoiceRig {
  factory: VoiceConnectionFactory;
  sourceConn: () => MockConn | null;
  destConns: Map<string, MockConn>;
}

interface MockConn extends ManagedVoiceConnection {
  sentPackets: Buffer[];
  speakingHistory: boolean[];
  timestampGaps: number[];
  simulateAudioFrame: (userId: string, packet: Buffer) => void;
  endUserSpeech: (userId: string) => void;
  throwOnPlay: boolean;
  setMockStatus: (s: 'ready' | 'disconnected' | 'destroyed') => void;
}

function createMockVoiceRig(): MockVoiceRig {
  let activeSource: MockConn | null = null;
  const destConns = new Map<string, MockConn>();

  const factory: VoiceConnectionFactory = async (req) => {
    const conn = new EventEmitter() as MockConn;
    let status: 'signalling' | 'connecting' | 'ready' | 'disconnected' | 'destroyed' = 'ready';
    const subs = new Map<string, VoiceReceiveHandle>();
    conn.sentPackets = [];
    conn.speakingHistory = [];
    conn.timestampGaps = [];
    conn.throwOnPlay = false;

    conn.getStatus = () => status;
    conn.syncTimestampGap = (elapsedMs: number) => {
      conn.timestampGaps.push(elapsedMs);
    };
    conn.getVoicePingMs = () => ({ ws: 18, udp: 22 });
    conn.playOpusPacket = (packet: Buffer) => {
      if (conn.throwOnPlay) {
        throw new Error('Simulated UDP/DAVE output failure');
      }
      conn.sentPackets.push(packet);
    };
    conn.setSpeaking = (speaking: boolean) => {
      conn.speakingHistory.push(speaking);
    };
    conn.subscribeUser = (userId: string) => {
      const handle = new EventEmitter() as VoiceReceiveHandle;
      handle.destroy = () => {
        subs.delete(userId);
      };
      subs.set(userId, handle);
      return handle;
    };
    conn.rejoin = () => {
      status = 'connecting';
      queueMicrotask(() => {
        status = 'ready';
        conn.emit('stateChange', 'ready');
      });
      return true;
    };
    conn.destroy = () => {
      status = 'destroyed';
      for (const h of subs.values()) h.destroy();
      subs.clear();
    };
    conn.simulateAudioFrame = (userId: string, packet: Buffer) => {
      if (!subs.has(userId)) {
        conn.emit('speakingStart', userId);
      }
      const h = subs.get(userId);
      if (h) {
        h.emit('data', packet);
      }
    };
    conn.endUserSpeech = (userId: string) => {
      const h = subs.get(userId);
      if (h) {
        subs.delete(userId);
        h.emit('end');
      }
    };
    conn.setMockStatus = (s) => {
      status = s;
      conn.emit('stateChange', s);
      if (s === 'disconnected') conn.emit('disconnected');
    };

    if (!req.selfDeaf) {
      activeSource = conn;
    } else {
      destConns.set(req.bot.id, conn);
    }
    return conn;
  };

  return { factory, sourceConn: () => activeSource, destConns };
}

async function loginAdmin(baseUrl: string): Promise<string> {
  const res = await fetch(`${baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: 'admin', password: 'admin1234' }),
  });
  assert.equal(res.status, 200);
  return res.headers.get('set-cookie')!.split(';')[0]!;
}

async function provisionAndStartBots(baseUrl: string, cookie: string, speakerCount: number) {
  const registerAndStart = async (botId: string, suffix: string) => {
    const reg = await fetch(`${baseUrl}/api/bots/${botId}/token`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ token: `valid-voice-bot-token-slot-${suffix}` }),
    });
    assert.equal(reg.status, 200);
    const start = await fetch(`${baseUrl}/api/bots/${botId}/action`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Cookie: cookie },
      body: JSON.stringify({ action: 'start' }),
    });
    assert.equal(start.status, 200);
  };

  await registerAndStart('bot-shotcaller', '00');
  for (let i = 1; i <= speakerCount; i++) {
    await registerAndStart(`bot-speaker-${i}`, String(i).padStart(2, '0'));
  }
}

describe('Phase 4 Staged Voice Relay Tests (1->1, 1->3, 1->12 with Transport Stub)', () => {
  const tempDirs: string[] = [];

  afterEach(() => {
    while (tempDirs.length > 0) {
      rmSync(tempDirs.pop()!, { recursive: true, force: true });
    }
  });

  it('Stage 1 (1->1): forwards Opus passthrough only for authorized shotcaller, prevents feedback, flushes silence', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-p4-s1-'));
    tempDirs.push(dir);
    const rig = createMockVoiceRig();
    const srv = createAppServer(join(dir, 's1.sqlite'), {
      botManager: { clientFactory: createStubBotClientFactory(), loginStaggerMs: 0 },
      voiceRelay: { voiceFactory: rig.factory, telemetryIntervalMs: 500 },
    });
    await new Promise<void>((r) => srv.httpServer.listen(0, '127.0.0.1', () => r()));
    const addr = srv.httpServer.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const cookie = await loginAdmin(baseUrl);
      await provisionAndStartBots(baseUrl, cookie, 1);

      const startRes = await fetch(`${baseUrl}/api/relay/start`, {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      assert.equal(startRes.status, 200);
      const startJson = (await startRes.json()) as { executed: boolean; relay: { activeOutputs: number } };
      assert.equal(startJson.executed, true);
      assert.equal(startJson.relay.activeOutputs, 1);

      const src = rig.sourceConn()!;
      const dst1 = rig.destConns.get('bot-speaker-1')!;
      const opusTone = generateRealOpusToneFrame();

      // Unauthorized user + bot self-ID are ignored (feedback prevention)
      src.simulateAudioFrame('999000000000000001', opusTone);
      src.simulateAudioFrame('888000000000000001', opusTone);
      assert.equal(dst1.sentPackets.length, 0);

      // Authorized Shotcaller (100000000000000001) sends 50 Opus frames
      for (let i = 0; i < 50; i++) {
        src.simulateAudioFrame('100000000000000001', opusTone);
      }
      src.endUserSpeech('100000000000000001');

      // Pause >140ms (beyond the 100ms silence flush + 40ms gap threshold) and verify RTP gap sync
      await new Promise((r) => setTimeout(r, 170));
      src.simulateAudioFrame('100000000000000001', opusTone);
      src.endUserSpeech('100000000000000001');

      // 50 + 1 tone frames + 2 * 5 Opus silence frames flushed on end
      assert.equal(dst1.sentPackets.length, 61);
      assert.equal(dst1.sentPackets[0]!.equals(opusTone), true);
      assert.equal(dst1.sentPackets[60]!.equals(OPUS_SILENCE_FRAME), true);
      assert.equal(dst1.speakingHistory.at(-1), false);
      assert.equal(dst1.timestampGaps.length, 1);

      const statusRes = await fetch(`${baseUrl}/api/relay/status`, { headers: { Cookie: cookie } });
      const statusJson = (await statusRes.json()) as {
        relay: {
          telemetry: {
            packetsReceived: number;
            packetsForwarded: number;
            ignoredUnauthorizedPackets: number;
            lastIgnoredSpeakerId: string | null;
            lastIgnoredReason: string | null;
            sourceUdpPingMs: number | null;
            outputUdpPingMs: number | null;
          };
        };
      };
      assert.equal(statusJson.relay.telemetry.packetsReceived, 51);
      assert.equal(statusJson.relay.telemetry.packetsForwarded, 51);
      assert.equal(statusJson.relay.telemetry.sourceUdpPingMs, 22);
      assert.equal(statusJson.relay.telemetry.outputUdpPingMs, 22);
      assert.equal(statusJson.relay.telemetry.ignoredUnauthorizedPackets, 1);
      assert.equal(statusJson.relay.telemetry.lastIgnoredSpeakerId, '999000000000000001');
      assert.ok(statusJson.relay.telemetry.lastIgnoredReason?.includes('999000000000000001'));
    } finally {
      await srv.close();
    }
  });

  it('Stage 2 (1->3): verifies Opus passthrough + DSP gain scaling, individual mute, pause/resume & self-pause', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-p4-s2-'));
    tempDirs.push(dir);
    const rig = createMockVoiceRig();
    const srv = createAppServer(join(dir, 's2.sqlite'), {
      botManager: { clientFactory: createStubBotClientFactory(), loginStaggerMs: 0 },
      voiceRelay: { voiceFactory: rig.factory, telemetryIntervalMs: 500 },
    });
    await new Promise<void>((r) => srv.httpServer.listen(0, '127.0.0.1', () => r()));
    const addr = srv.httpServer.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const cookie = await loginAdmin(baseUrl);
      await provisionAndStartBots(baseUrl, cookie, 3);

      // Speaker 1: 100% (Opus passthrough); Speaker 2: 50% (DSP gain); Speaker 3: Muted
      await fetch(`${baseUrl}/api/bots/bot-speaker-2/config`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ volume: 50 }),
      });
      await fetch(`${baseUrl}/api/bots/bot-speaker-3/action`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ action: 'mute' }),
      });

      const startRes = await fetch(`${baseUrl}/api/relay/start`, {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      assert.equal(((await startRes.json()) as { relay: { activeOutputs: number } }).relay.activeOutputs, 3);

      const src = rig.sourceConn()!;
      const dst1 = rig.destConns.get('bot-speaker-1')!;
      const dst2 = rig.destConns.get('bot-speaker-2')!;
      const dst3 = rig.destConns.get('bot-speaker-3')!;
      const opusTone = generateRealOpusToneFrame();

      for (let i = 0; i < 10; i++) {
        src.simulateAudioFrame('100000000000000001', opusTone);
      }
      assert.equal(dst1.sentPackets.length, 10);
      assert.equal(dst1.sentPackets[0]!.equals(opusTone), true); // Zero-decode passthrough
      assert.equal(dst2.sentPackets.length, 10);
      assert.equal(dst2.sentPackets[0]!.equals(opusTone), false); // Scaled via opusscript DSP
      assert.equal(dst3.sentPackets.length, 0); // Muted

      // Pause relay drops incoming frames without tearing down connections
      await fetch(`${baseUrl}/api/relay/pause`, { method: 'POST', headers: { Cookie: cookie } });
      src.simulateAudioFrame('100000000000000001', opusTone);
      assert.equal(dst1.sentPackets.length, 15); // 10 + 5 silence frames flushed on pause

      // Resume & test Shotcaller self-pause
      await fetch(`${baseUrl}/api/relay/resume`, { method: 'POST', headers: { Cookie: cookie } });
      await fetch(`${baseUrl}/api/relay/own-transmission`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Cookie: cookie },
        body: JSON.stringify({ paused: true }),
      });
      src.simulateAudioFrame('100000000000000001', opusTone);
      assert.equal(dst1.sentPackets.length, 15); // Dropped cleanly while self-paused
    } finally {
      await srv.close();
    }
  });

  it('Stage 3 (1->12): relays simultaneously to 12 speakers, isolates output failures & recovers disconnects', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'sc-p4-s3-'));
    tempDirs.push(dir);
    const rig = createMockVoiceRig();
    const srv = createAppServer(join(dir, 's3.sqlite'), {
      botManager: { clientFactory: createStubBotClientFactory(), loginStaggerMs: 0, bulkConcurrency: 4 },
      voiceRelay: { voiceFactory: rig.factory, telemetryIntervalMs: 500 },
    });
    await new Promise<void>((r) => srv.httpServer.listen(0, '127.0.0.1', () => r()));
    const addr = srv.httpServer.address() as { port: number };
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    try {
      const cookie = await loginAdmin(baseUrl);
      await provisionAndStartBots(baseUrl, cookie, 12);

      const startRes = await fetch(`${baseUrl}/api/relay/start`, {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      const startJson = (await startRes.json()) as { executed: boolean; relay: { activeOutputs: number } };
      assert.equal(startJson.executed, true);
      assert.equal(startJson.relay.activeOutputs, 12);

      const src = rig.sourceConn()!;
      const opusTone = generateRealOpusToneFrame();

      // Stream 100 frames across all 12 outputs
      for (let i = 0; i < 100; i++) {
        src.simulateAudioFrame('100000000000000001', opusTone);
      }
      for (let i = 1; i <= 12; i++) {
        assert.equal(rig.destConns.get(`bot-speaker-${i}`)!.sentPackets.length, 100);
      }

      // Isolate Speaker 7 failure + disconnect/rejoin mid-stream without crashing other 11 outputs
      const spk7 = rig.destConns.get('bot-speaker-7')!;
      spk7.throwOnPlay = true;
      src.simulateAudioFrame('100000000000000001', opusTone);
      assert.equal(rig.destConns.get('bot-speaker-1')!.sentPackets.length, 101);
      assert.equal(spk7.sentPackets.length, 100);

      spk7.throwOnPlay = false;
      spk7.setMockStatus('disconnected');
      await new Promise((r) => setTimeout(r, 20)); // Allow mock rejoin -> ready

      for (let i = 0; i < 49; i++) {
        src.simulateAudioFrame('100000000000000001', opusTone);
      }
      src.endUserSpeech('100000000000000001');

      assert.equal(rig.destConns.get('bot-speaker-1')!.sentPackets.length, 155); // 150 + 5 silence
      assert.equal(spk7.sentPackets.length, 154); // 100 + 49 after rejoin + 5 silence

      const statusRes = await fetch(`${baseUrl}/api/relay/status`, { headers: { Cookie: cookie } });
      const statusJson = (await statusRes.json()) as {
        relay: {
          telemetry: {
            packetsReceived: number;
            packetsForwarded: number;
            packetsDropped: number;
            avgProcessingUs: number;
            maxProcessingUs: number;
            rssMb: number;
          };
        };
      };
      console.log('[Phase 4 Stage 3 Benchmark (1->12 Stubbed Transport)]', statusJson.relay.telemetry);
      assert.equal(statusJson.relay.telemetry.packetsReceived, 150);
      assert.equal(statusJson.relay.telemetry.packetsForwarded, 1799);
      assert.equal(statusJson.relay.telemetry.packetsDropped, 1);

      const stopRes = await fetch(`${baseUrl}/api/relay/stop`, {
        method: 'POST',
        headers: { Cookie: cookie },
      });
      const stopJson = (await stopRes.json()) as {
        executed: boolean;
        relay: { engineState: string; activeOutputs: number };
      };
      assert.equal(stopJson.executed, true);
      assert.equal(stopJson.relay.engineState, 'stopped');
      assert.equal(stopJson.relay.activeOutputs, 0);
    } finally {
      await srv.close();
    }
  });
});
