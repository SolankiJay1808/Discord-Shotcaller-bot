import 'dotenv/config';
import { createRequire } from 'node:module';
import { Client, GatewayIntentBits, Events } from 'discord.js';
import {
  AudioPlayerStatus,
  EndBehaviorType,
  NoSubscriberBehavior,
  StreamType,
  VoiceConnection,
  VoiceConnectionStatus,
  createAudioPlayer,
  createAudioResource,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';

const require = createRequire(import.meta.url);

type RelayMode = 'opus-passthrough' | 'opus-player' | 'decode-reencode';

const OPUS_SILENCE_FRAME = Buffer.from([0xf8, 0xff, 0xfe]);

interface Config {
  shotcallerToken: string;
  speakerToken: string;
  sourceGuildId: string;
  sourceChannelId: string;
  destGuildId: string;
  destChannelId: string;
  authorizedUserId: string;
  relayMode: RelayMode;
  testDurationSeconds: number;
}

function loadConfig(): Config {
  const required = [
    'SHOTCALLER_BOT_TOKEN',
    'SPEAKER_BOT_TOKEN',
    'SOURCE_GUILD_ID',
    'SOURCE_CHANNEL_ID',
    'DEST_GUILD_ID',
    'DEST_CHANNEL_ID',
    'AUTHORIZED_USER_ID',
  ] as const;

  const missing = required.filter((key) => !process.env[key]?.trim());
  if (missing.length > 0) {
    throw new Error(
      `Missing required environment variables: ${missing.join(', ')}. Copy prototype/.env.example to prototype/.env and populate real bot tokens & IDs.`,
    );
  }

  const modeRaw = (process.env.RELAY_MODE ?? 'opus-passthrough').trim();
  if (modeRaw !== 'opus-passthrough' && modeRaw !== 'opus-player' && modeRaw !== 'decode-reencode') {
    throw new Error(`Invalid RELAY_MODE="${modeRaw}". Expected opus-passthrough | opus-player | decode-reencode.`);
  }

  return {
    shotcallerToken: process.env.SHOTCALLER_BOT_TOKEN!.trim(),
    speakerToken: process.env.SPEAKER_BOT_TOKEN!.trim(),
    sourceGuildId: process.env.SOURCE_GUILD_ID!.trim(),
    sourceChannelId: process.env.SOURCE_CHANNEL_ID!.trim(),
    destGuildId: process.env.DEST_GUILD_ID!.trim(),
    destChannelId: process.env.DEST_CHANNEL_ID!.trim(),
    authorizedUserId: process.env.AUTHORIZED_USER_ID!.trim(),
    relayMode: modeRaw,
    testDurationSeconds: Number(process.env.TEST_DURATION_SECONDS ?? '0') || 0,
  };
}

interface Metrics {
  packetsReceived: number;
  packetsForwarded: number;
  packetsDropped: number;
  utterances: number;
  ignoredSpeakers: Set<string>;
  processingNsTotal: bigint;
  processingNsMax: bigint;
  interPacketDeltasMs: number[];
  reconnectAttempts: number;
  reconnectSuccesses: number;
}

function attachReconnectHandler(label: string, connection: VoiceConnection, metrics: Metrics): void {
  connection.on('stateChange', (oldState, newState) => {
    console.log(`[${label}] VoiceConnection: ${oldState.status} -> ${newState.status}`);
  });

  connection.on(VoiceConnectionStatus.Disconnected, async () => {
    metrics.reconnectAttempts += 1;
    try {
      await Promise.race([
        entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
        entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
      ]);
      // Connection is recovering automatically via gateway/voice server move
    } catch {
      try {
        const rejoined = connection.rejoin();
        if (rejoined) {
          await entersState(connection, VoiceConnectionStatus.Ready, 10_000);
          metrics.reconnectSuccesses += 1;
          console.log(`[${label}] Rejoined voice channel successfully`);
        }
      } catch (err) {
        console.error(`[${label}] Reconnect failed:`, err);
      }
    }
  });

  connection.on('error', (err) => {
    console.error(`[${label}] VoiceConnection error:`, err);
  });
}

async function main(): Promise<void> {
  const cfg = loadConfig();
  console.log(`[Phase0] Starting 2-bot voice relay prototype (mode=${cfg.relayMode})`);
  console.log(`[Phase0] Authorized speaker filter: ${cfg.authorizedUserId}`);
  console.log('[Phase0] Audio recording/disk persistence: DISABLED (memory stream only)');

  const listenerClient = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });
  const speakerClient = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  const metrics: Metrics = {
    packetsReceived: 0,
    packetsForwarded: 0,
    packetsDropped: 0,
    utterances: 0,
    ignoredSpeakers: new Set(),
    processingNsTotal: 0n,
    processingNsMax: 0n,
    interPacketDeltasMs: [],
    reconnectAttempts: 0,
    reconnectSuccesses: 0,
  };

  let sourceConn: VoiceConnection | null = null;
  let destConn: VoiceConnection | null = null;
  let cleaningUp = false;

  const cleanup = async (reason: string): Promise<void> => {
    if (cleaningUp) return;
    cleaningUp = true;
    console.log(`\n[Phase0] Cleaning up (${reason})...`);

    try {
      sourceConn?.destroy();
    } catch (err) {
      console.error('[Phase0] Error destroying source connection:', err);
    }
    try {
      destConn?.destroy();
    } catch (err) {
      console.error('[Phase0] Error destroying dest connection:', err);
    }
    await Promise.allSettled([listenerClient.destroy(), speakerClient.destroy()]);

    const avgProcUs =
      metrics.packetsForwarded > 0
        ? Number(metrics.processingNsTotal / BigInt(metrics.packetsForwarded)) / 1000
        : 0;
    const maxProcUs = Number(metrics.processingNsMax) / 1000;
    const avgDeltaMs =
      metrics.interPacketDeltasMs.length > 0
        ? metrics.interPacketDeltasMs.reduce((a, b) => a + b, 0) / metrics.interPacketDeltasMs.length
        : 0;

    console.log('\n=== Phase 0 Prototype Telemetry ===');
    console.log(`Relay Mode:           ${cfg.relayMode}`);
    console.log(`Utterances Forwarded: ${metrics.utterances}`);
    console.log(`Packets Received:     ${metrics.packetsReceived}`);
    console.log(`Packets Forwarded:    ${metrics.packetsForwarded}`);
    console.log(`Packets Dropped:      ${metrics.packetsDropped}`);
    console.log(`Ignored Other Users:  ${metrics.ignoredSpeakers.size}`);
    console.log(`Avg Proc Latency:     ${avgProcUs.toFixed(2)} us`);
    console.log(`Max Proc Latency:     ${maxProcUs.toFixed(2)} us`);
    console.log(`Avg Inter-Packet Δ:   ${avgDeltaMs.toFixed(2)} ms (expected ~20.00 ms)`);
    console.log(`Reconnects:           ${metrics.reconnectSuccesses}/${metrics.reconnectAttempts}`);
    console.log(`Memory RSS:           ${(process.memoryUsage().rss / 1024 / 1024).toFixed(1)} MB`);
    process.exit(0);
  };

  process.on('SIGINT', () => void cleanup('SIGINT'));
  process.on('SIGTERM', () => void cleanup('SIGTERM'));

  await Promise.all([
    new Promise<void>((resolve, reject) => {
      listenerClient.once(Events.ClientReady, (c) => {
        console.log(`[Listener] Logged in as ${c.user.tag} (${c.user.id})`);
        resolve();
      });
      listenerClient.login(cfg.shotcallerToken).catch(reject);
    }),
    new Promise<void>((resolve, reject) => {
      speakerClient.once(Events.ClientReady, (c) => {
        console.log(`[Speaker1] Logged in as ${c.user.tag} (${c.user.id})`);
        resolve();
      });
      speakerClient.login(cfg.speakerToken).catch(reject);
    }),
  ]);

  const sourceGuild = await listenerClient.guilds.fetch(cfg.sourceGuildId);
  const destGuild = await speakerClient.guilds.fetch(cfg.destGuildId);

  sourceConn = joinVoiceChannel({
    channelId: cfg.sourceChannelId,
    guildId: sourceGuild.id,
    adapterCreator: sourceGuild.voiceAdapterCreator,
    group: 'shotcaller-listener',
    selfDeaf: false, // MUST be false to receive audio
    selfMute: true,
    daveEncryption: true,
  });
  attachReconnectHandler('Listener', sourceConn, metrics);

  destConn = joinVoiceChannel({
    channelId: cfg.destChannelId,
    guildId: destGuild.id,
    adapterCreator: destGuild.voiceAdapterCreator,
    group: 'speaker-1',
    selfDeaf: true,
    selfMute: false,
    daveEncryption: true,
  });
  attachReconnectHandler('Speaker1', destConn, metrics);

  await Promise.all([
    entersState(sourceConn, VoiceConnectionStatus.Ready, 15_000),
    entersState(destConn, VoiceConnectionStatus.Ready, 15_000),
  ]);
  console.log('[Phase0] Both voice connections reached Ready state!');

  const player =
    cfg.relayMode === 'opus-player'
      ? createAudioPlayer({
          behaviors: { noSubscriber: NoSubscriberBehavior.Pause },
        })
      : null;

  if (player) {
    destConn.subscribe(player);
    player.on('stateChange', (oldState, newState) => {
      console.log(`[Speaker1] AudioPlayer: ${oldState.status} -> ${newState.status}`);
    });
    player.on('error', (err) => {
      console.error('[Speaker1] AudioPlayer error:', err);
    });
  }

  // Optional decode/re-encode codec instances for mode === 'decode-reencode'
  type OpusCodec = {
    encode: (pcm: Buffer, frameSize: number) => Buffer;
    decode: (opus: Buffer) => Buffer;
  };
  let opusCodec: OpusCodec | null = null;
  if (cfg.relayMode === 'decode-reencode') {
    const OpusScript = require('opusscript') as new (sr: number, ch: number, app: number) => OpusCodec;
    opusCodec = new OpusScript(48000, 2, 2048);
  }

  let activeUtteranceSubscribed = false;

  sourceConn.receiver.speaking.on('start', (userId) => {
    if (userId !== cfg.authorizedUserId) {
      metrics.ignoredSpeakers.add(userId);
      return;
    }
    if (activeUtteranceSubscribed) {
      return;
    }

    activeUtteranceSubscribed = true;
    metrics.utterances += 1;
    console.log(`[Listener] Authorized user ${userId} started speaking (utterance #${metrics.utterances})`);

    const opusStream = sourceConn!.receiver.subscribe(userId, {
      end: {
        behavior: EndBehaviorType.AfterSilence,
        duration: 250,
      },
    });

    if (cfg.relayMode === 'opus-player' && player) {
      const resource = createAudioResource(opusStream, {
        inputType: StreamType.Opus,
        inlineVolume: false,
      });
      player.play(resource);
      opusStream.on('data', () => {
        metrics.packetsReceived += 1;
        metrics.packetsForwarded += 1;
      });
      opusStream.once('end', () => {
        activeUtteranceSubscribed = false;
        console.log(`[Listener] Utterance #${metrics.utterances} ended (player=${player.state.status})`);
      });
      opusStream.on('error', (err) => {
        activeUtteranceSubscribed = false;
        console.error('[Listener] Opus stream error:', err);
      });
      return;
    }

    if (destConn?.state.status === VoiceConnectionStatus.Ready) {
      destConn.setSpeaking(true);
    }

    let lastPacketTimeMs: number | null = null;

    opusStream.on('data', (opusPacket: Buffer) => {
      const startNs = process.hrtime.bigint();
      const nowMs = performance.now();
      if (lastPacketTimeMs !== null) {
        metrics.interPacketDeltasMs.push(nowMs - lastPacketTimeMs);
        if (metrics.interPacketDeltasMs.length > 500) {
          metrics.interPacketDeltasMs.shift();
        }
      }
      lastPacketTimeMs = nowMs;
      metrics.packetsReceived += 1;

      if (!destConn || destConn.state.status !== VoiceConnectionStatus.Ready) {
        metrics.packetsDropped += 1;
        return;
      }

      try {
        let packetToSend = opusPacket;
        if (cfg.relayMode === 'decode-reencode' && opusCodec) {
          const pcm = opusCodec.decode(opusPacket);
          const frameSize = Math.floor(pcm.length / 4); // 16-bit stereo = 4 bytes/sample
          packetToSend = opusCodec.encode(pcm, frameSize);
        }

        destConn.playOpusPacket(packetToSend);
        metrics.packetsForwarded += 1;

        const procNs = process.hrtime.bigint() - startNs;
        metrics.processingNsTotal += procNs;
        if (procNs > metrics.processingNsMax) {
          metrics.processingNsMax = procNs;
        }
      } catch (err) {
        metrics.packetsDropped += 1;
        console.error('[Relay] Failed forwarding Opus packet:', err);
      }
    });

    opusStream.once('end', () => {
      activeUtteranceSubscribed = false;
      if (destConn?.state.status === VoiceConnectionStatus.Ready) {
        // Send 5 silence frames per Discord voice spec so client jitter buffers close cleanly
        for (let i = 0; i < 5; i++) {
          try {
            destConn.playOpusPacket(OPUS_SILENCE_FRAME);
          } catch {
            break;
          }
        }
        destConn.setSpeaking(false);
      }
      console.log(`[Listener] Utterance #${metrics.utterances} ended (forwarded=${metrics.packetsForwarded})`);
    });

    opusStream.on('error', (err) => {
      activeUtteranceSubscribed = false;
      console.error('[Listener] Opus stream error:', err);
    });
  });

  if (cfg.testDurationSeconds > 0) {
    console.log(`[Phase0] Auto-stopping test in ${cfg.testDurationSeconds}s...`);
    setTimeout(() => void cleanup(`timeout ${cfg.testDurationSeconds}s`), cfg.testDurationSeconds * 1000);
  } else {
    console.log('[Phase0] Listening for authorized speaker audio. Press Ctrl+C to stop.');
  }
}

void main().catch((err) => {
  console.error('[Phase0] Fatal error:', err);
  process.exit(1);
});
