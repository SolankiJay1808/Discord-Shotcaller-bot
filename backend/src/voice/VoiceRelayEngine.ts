import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import {
  EndBehaviorType,
  VoiceConnectionStatus,
  entersState,
  joinVoiceChannel,
} from '@discordjs/voice';
import { PermissionFlagsBits } from 'discord.js';
import { computeEffectivePermissions } from '../auth/policy.js';
import type { ActorContext, BotManager } from '../botManager/BotManager.js';
import type { AppDatabase } from '../db/sqlite.js';
import type {
  BotConnectionState,
  PublicBot,
  RelayEngineState,
  RelaySettings,
  RelayStatus,
  SourceCaptureState,
  SpeakerOutputTelemetry,
  StageHealth,
} from '../types.js';
import type { RealtimeGateway } from '../ws/gateway.js';

const require = createRequire(import.meta.url);
const OPUS_SILENCE_FRAME = Buffer.from([0xf8, 0xff, 0xfe]);

export interface VoiceReceiveHandle extends EventEmitter {
  destroy(): void;
}

export interface ManagedVoiceConnection extends EventEmitter {
  getStatus(): 'signalling' | 'connecting' | 'ready' | 'disconnected' | 'destroyed';
  playOpusPacket(packet: Buffer): void;
  setSpeaking(speaking: boolean): void;
  subscribeUser(userId: string): VoiceReceiveHandle;
  rejoin(): boolean;
  destroy(): void;
  syncTimestampGap?(elapsedMs: number): void;
  getVoicePingMs?(): { ws?: number; udp?: number };
}

export interface VoiceJoinRequest {
  bot: PublicBot;
  guildId: string;
  channelId: string;
  selfDeaf: boolean;
  selfMute: boolean;
}

export type VoiceConnectionFactory = (
  req: VoiceJoinRequest,
  botManager: BotManager,
) => Promise<ManagedVoiceConnection>;

interface OpusCodec {
  decode(opus: Buffer): Buffer;
  encode(pcm: Buffer, frameSize: number): Buffer;
  delete?(): void;
}

function createOpusCodec(): OpusCodec {
  const OpusScript = require('opusscript') as new (
    samplingRate: number,
    channels: number,
    application: number,
  ) => OpusCodec;
  return new OpusScript(48000, 2, 2048); // 48kHz stereo VOIP
}

function scalePcm16(pcmBuffer: Buffer, gain: number): Buffer {
  const out = Buffer.allocUnsafe(pcmBuffer.length);
  const sampleCount = pcmBuffer.length >> 1;
  for (let i = 0; i < sampleCount; i++) {
    const sample = pcmBuffer.readInt16LE(i * 2);
    const scaled = Math.round(sample * gain);
    const clamped = scaled > 32767 ? 32767 : scaled < -32768 ? -32768 : scaled;
    out.writeInt16LE(clamped, i * 2);
  }
  return out;
}

export async function createDiscordVoiceConnection(
  req: VoiceJoinRequest,
  botManager: BotManager,
): Promise<ManagedVoiceConnection> {
  const managedClient = botManager.getActiveClient(req.bot.id);
  const rawClient = managedClient?.getRawClient?.();
  if (!rawClient || !rawClient.isReady()) {
    throw new Error(`Bot "${req.bot.displayName}" must be logged into Discord before joining voice.`);
  }

  const guild = await rawClient.guilds.fetch(req.guildId);
  const channel = await guild.channels.fetch(req.channelId);
  if (!channel || !channel.isVoiceBased()) {
    throw new Error(`Channel ${req.channelId} in "${guild.name}" is missing or not a voice channel.`);
  }

  const me = await guild.members.fetchMe();
  const perms = channel.permissionsFor(me);
  if (!perms?.has(PermissionFlagsBits.ViewChannel) || !perms.has(PermissionFlagsBits.Connect)) {
    throw new Error(`Bot "${req.bot.displayName}" lacks ViewChannel/Connect permission on #${channel.name}.`);
  }
  if (!req.selfMute && !perms.has(PermissionFlagsBits.Speak)) {
    throw new Error(`Speaker Bot "${req.bot.displayName}" lacks Speak permission on #${channel.name}.`);
  }

  const connection = joinVoiceChannel({
    channelId: channel.id,
    guildId: guild.id,
    adapterCreator: guild.voiceAdapterCreator,
    group: req.bot.id,
    selfDeaf: req.selfDeaf,
    selfMute: req.selfMute,
    daveEncryption: true,
    decryptionFailureTolerance: 100,
  });

  const wrapper = new EventEmitter() as ManagedVoiceConnection;
  let currentStatus: ReturnType<ManagedVoiceConnection['getStatus']> = 'connecting';

  const mapStatus = (s: VoiceConnectionStatus): ReturnType<ManagedVoiceConnection['getStatus']> => {
    switch (s) {
      case VoiceConnectionStatus.Ready:
        return 'ready';
      case VoiceConnectionStatus.Signalling:
        return 'signalling';
      case VoiceConnectionStatus.Connecting:
        return 'connecting';
      case VoiceConnectionStatus.Disconnected:
        return 'disconnected';
      case VoiceConnectionStatus.Destroyed:
        return 'destroyed';
    }
  };

  connection.on('stateChange', (_oldState, newState) => {
    currentStatus = mapStatus(newState.status);
    wrapper.emit('stateChange', currentStatus);
    if (newState.status === VoiceConnectionStatus.Disconnected) {
      void (async () => {
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5_000),
            entersState(connection, VoiceConnectionStatus.Connecting, 5_000),
          ]);
        } catch {
          wrapper.emit('disconnected');
        }
      })();
    }
  });

  connection.on('error', (err) => {
    wrapper.emit('error', err);
  });

  if (!req.selfDeaf) {
    connection.receiver.speaking.on('start', (userId) => {
      wrapper.emit('speakingStart', userId);
    });
  }

  wrapper.getStatus = () => currentStatus;
  wrapper.playOpusPacket = (packet: Buffer) => connection.playOpusPacket(packet);
  wrapper.setSpeaking = (speaking: boolean) => connection.setSpeaking(speaking);
  wrapper.rejoin = () => connection.rejoin();
  wrapper.syncTimestampGap = (elapsedMs: number) => {
    const state = connection.state;
    if (state.status !== VoiceConnectionStatus.Ready) return;
    const netState = state.networking.state as {
      code?: number;
      connectionData?: { timestamp: number };
    };
    if (netState.code !== 4 || !netState.connectionData) return;
    if (elapsedMs > 40) {
      const sampleJump = Math.round(elapsedMs * 48);
      netState.connectionData.timestamp = (netState.connectionData.timestamp + sampleJump) >>> 0;
    }
  };
  wrapper.getVoicePingMs = () => ({
    ws: connection.ping.ws,
    udp: connection.ping.udp,
  });
  wrapper.destroy = () => {
    try {
      if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
        connection.destroy();
      }
    } catch {
      // Ignore already destroyed
    }
  };
  wrapper.subscribeUser = (userId: string) => {
    const stream = connection.receiver.subscribe(userId, {
      end: { behavior: EndBehaviorType.AfterSilence, duration: 800 },
    });
    const handle = new EventEmitter() as VoiceReceiveHandle;
    stream.on('data', (chunk: Buffer) => handle.emit('data', chunk));
    stream.on('end', () => handle.emit('end'));
    stream.on('error', (err) => handle.emit('error', err));
    handle.destroy = () => {
      if (!stream.destroyed) {
        stream.destroy();
      }
    };
    return handle;
  };

  try {
    await entersState(connection, VoiceConnectionStatus.Ready, 15_000);
    currentStatus = 'ready';
    return wrapper;
  } catch (err) {
    wrapper.destroy();
    throw new Error(
      `Voice connection timed out for "${req.bot.displayName}": ${err instanceof Error ? err.message : String(err)}`,
    );
  }
}

interface OutputPipeline {
  botId: string;
  slotIndex: number;
  connection: ManagedVoiceConnection;
  voiceState: BotConnectionState;
  packetsSent: number;
  packetsDropped: number;
  lastError: string | null;
  reconnectAttempts: number;
  speaking: boolean;
  lastPacketClockMs: number | null;
}

export interface VoiceRelayEngineOptions {
  voiceFactory?: VoiceConnectionFactory;
  telemetryIntervalMs?: number;
  maxOutputReconnects?: number;
}

export class VoiceRelayEngine {
  private readonly voiceFactory: VoiceConnectionFactory;
  private readonly telemetryIntervalMs: number;
  private readonly maxOutputReconnects: number;
  private engineState: RelayEngineState = 'stopped';
  private sourceCaptureState: SourceCaptureState = 'idle';
  private sourceConnection: ManagedVoiceConnection | null = null;
  private readonly outputs = new Map<string, OutputPipeline>();
  private readonly activeSubscriptions = new Map<string, VoiceReceiveHandle>();
  private activeSpeakerUserId: string | null = null;
  private activeSpeakerName: string | null = null;
  private opusCodec: OpusCodec | null = null;
  private telemetryTimer: NodeJS.Timeout | null = null;
  private lastMessage = 'Voice Relay Engine stopped.';
  private startedAt: string | null = null;

  // Frame telemetry (strictly counters & timings — zero audio buffers retained)
  private packetsReceived = 0;
  private packetsForwarded = 0;
  private packetsDropped = 0;
  private ignoredUnauthorizedPackets = 0;
  private lastIgnoredSpeakerId: string | null = null;
  private lastIgnoredReason: string | null = null;
  private readonly loggedIgnoredSpeakers = new Set<string>();
  private processingNsTotal = 0n;
  private processingNsMax = 0n;
  private lastPacketTimestampMs: number | null = null;
  private interPacketDeltasMs: number[] = [];
  private cachedStateVersion = -1;
  private cachedSettings: RelaySettings | null = null;
  private cachedBotsById = new Map<string, PublicBot>();

  constructor(
    private readonly db: AppDatabase,
    private readonly gateway: RealtimeGateway,
    private readonly botManager: BotManager,
    options: VoiceRelayEngineOptions = {},
  ) {
    this.voiceFactory = options.voiceFactory ?? createDiscordVoiceConnection;
    this.telemetryIntervalMs = options.telemetryIntervalMs ?? 1000;
    this.maxOutputReconnects = options.maxOutputReconnects ?? 3;
  }

  private resetTelemetry(): void {
    this.packetsReceived = 0;
    this.packetsForwarded = 0;
    this.packetsDropped = 0;
    this.ignoredUnauthorizedPackets = 0;
    this.lastIgnoredSpeakerId = null;
    this.lastIgnoredReason = null;
    this.loggedIgnoredSpeakers.clear();
    this.processingNsTotal = 0n;
    this.processingNsMax = 0n;
    this.lastPacketTimestampMs = null;
    this.interPacketDeltasMs = [];
    this.activeSpeakerUserId = null;
    this.activeSpeakerName = null;
  }

  private ensureCodec(): OpusCodec {
    if (!this.opusCodec) {
      this.opusCodec = createOpusCodec();
    }
    return this.opusCodec;
  }

  private getHotPathState(): { settings: RelaySettings; botsById: Map<string, PublicBot> } {
    const version = this.db.getStateVersion();
    if (this.cachedSettings && this.cachedStateVersion === version) {
      return { settings: this.cachedSettings, botsById: this.cachedBotsById };
    }
    this.cachedSettings = this.db.getSettings();
    this.cachedBotsById = new Map(this.db.listBots().map((b) => [b.id, b]));
    this.cachedStateVersion = version;
    return { settings: this.cachedSettings, botsById: this.cachedBotsById };
  }

  private getAuthorizedSpeakers(): Map<string, string> {
    const settings = this.db.getSettings();
    const mappings = this.db.listRoleMappings(settings.configuredGuildId);
    const users = this.db.listUsers();
    const map = new Map<string, string>();

    if (settings.activeShotcallerUserId) {
      const matched = users.find((u) => u.discordUserId === settings.activeShotcallerUserId);
      map.set(settings.activeShotcallerUserId, matched?.username ?? settings.activeShotcallerUserId);
    }

    for (const user of users) {
      if (!user.discordUserId) continue;
      if (user.isShotcallerAuthorized) {
        map.set(user.discordUserId, user.username);
        continue;
      }
      const perms = computeEffectivePermissions(user, mappings, settings);
      if (perms.canTransmitVoice) {
        map.set(user.discordUserId, user.username);
      }
    }

    return map;
  }

  private getAllBotDiscordIds(): Set<string> {
    return new Set(this.db.listBots().map((b) => b.discordUserId));
  }

  public getStatus(): RelayStatus {
    const settings = this.db.getSettings();
    const bots = this.db.listBots();
    const channels = this.db.listChannels();
    const users = this.db.listUsers();

    const shotcallerBot = bots.find((b) => b.botRole === 'shotcaller');
    const sourceChannel = channels.find((c) => c.channelId === settings.activeSourceChannelId);
    const shotcallerUser = users.find((u) => u.discordUserId === settings.activeShotcallerUserId);

    const avgProcUs =
      this.packetsForwarded > 0
        ? Number(this.processingNsTotal / BigInt(this.packetsForwarded)) / 1000
        : 0;
    const avgLatencyMs = Number((avgProcUs / 1000).toFixed(3));

    const speakerOutputs: SpeakerOutputTelemetry[] = bots
      .filter((b) => b.botRole === 'speaker')
      .map((bot) => {
        const pipe = this.outputs.get(bot.id);
        const effVol = Math.min(200, Math.max(0, Math.round((bot.volume * settings.masterVolume) / 100)));
        const isMuted = settings.globalMute || bot.isMuted;
        let activePath: SpeakerOutputTelemetry['activePath'] = 'offline';
        if (pipe && pipe.voiceState === 'voice_ready') {
          if (isMuted || effVol === 0) activePath = 'muted';
          else if (effVol === 100 && settings.relayMode !== 'decode-reencode') activePath = 'opus-passthrough';
          else activePath = 'dsp-gain';
        }
        return {
          botId: bot.id,
          slotIndex: bot.slotIndex,
          displayName: bot.displayName,
          voiceState: pipe ? pipe.voiceState : bot.connectionState,
          activePath,
          transmitting: Boolean(pipe?.speaking && this.engineState === 'running' && !isMuted),
          effectiveVolume: effVol,
          isMuted,
          packetsSent: pipe?.packetsSent ?? 0,
          packetsDropped: pipe?.packetsDropped ?? 0,
          latencyMs: pipe && pipe.voiceState === 'voice_ready' ? avgLatencyMs : 0,
          lastError: pipe?.lastError ?? bot.lastError,
        };
      });

    const activeOutputs = speakerOutputs.filter((o) => o.voiceState === 'voice_ready').length;
    const erroredOutputs = speakerOutputs.filter((o) => o.voiceState === 'error').length;
    const avgDeltaMs =
      this.interPacketDeltasMs.length > 0
        ? this.interPacketDeltasMs.reduce((a, b) => a + b, 0) / this.interPacketDeltasMs.length
        : 0;

    const statusMap: Record<RelayEngineState, RelayStatus['status']> = {
      stopped: bots.every((b) => !b.hasToken) ? 'blocked_demo_mode' : 'idle',
      starting: 'active',
      running: 'active',
      paused: 'paused',
      error: 'error',
    };

    const sourceHealth: StageHealth =
      this.sourceCaptureState === 'error'
        ? 'error'
        : this.sourceCaptureState === 'paused'
          ? 'paused'
          : this.sourceCaptureState === 'listening' || this.sourceCaptureState === 'receiving'
            ? 'healthy'
            : 'idle';

    const centralHealth: StageHealth =
      this.engineState === 'error'
        ? 'error'
        : this.engineState === 'paused'
          ? 'paused'
          : this.engineState === 'running' || this.engineState === 'starting'
            ? 'healthy'
            : 'idle';

    const outputHealth: StageHealth =
      this.engineState === 'stopped'
        ? 'idle'
        : this.engineState === 'paused'
          ? 'paused'
          : erroredOutputs > 0 && activeOutputs === 0
            ? 'error'
            : erroredOutputs > 0
              ? 'degraded'
              : activeOutputs > 0
                ? 'healthy'
                : 'degraded';

    return {
      status: statusMap[this.engineState],
      engineState: this.engineState,
      liveGatewayAvailable: true,
      isDemo: bots.every((b) => b.isDemo),
      globalMute: settings.globalMute,
      masterVolume: settings.masterVolume,
      shotcallerSelfPaused: settings.shotcallerSelfPaused,
      relayMode: settings.relayMode,
      sourceGuildName: shotcallerBot?.assignedGuildName ?? sourceChannel?.guildName ?? null,
      sourceChannelId: shotcallerBot?.assignedChannelId ?? settings.activeSourceChannelId,
      sourceChannelName: shotcallerBot?.assignedChannelName ?? sourceChannel?.channelName ?? null,
      activeShotcallerUserId: settings.activeShotcallerUserId,
      activeShotcallerName: shotcallerUser?.username ?? null,
      activeOutputs,
      maxOutputs: 12,
      message: this.lastMessage,
      stages: {
        sourceCapture: sourceHealth,
        centralRelay: centralHealth,
        outputDispatch: outputHealth,
      },
      telemetry: {
        sourceCaptureState: this.sourceCaptureState,
        activeSpeakerUserId: this.activeSpeakerUserId,
        activeSpeakerName: this.activeSpeakerName,
        packetsReceived: this.packetsReceived,
        packetsForwarded: this.packetsForwarded,
        packetsDropped: this.packetsDropped,
        ignoredUnauthorizedPackets: this.ignoredUnauthorizedPackets,
        lastIgnoredSpeakerId:
          this.lastIgnoredSpeakerId && !this.getAuthorizedSpeakers().has(this.lastIgnoredSpeakerId)
            ? this.lastIgnoredSpeakerId
            : null,
        lastIgnoredReason:
          this.lastIgnoredSpeakerId && !this.getAuthorizedSpeakers().has(this.lastIgnoredSpeakerId)
            ? this.lastIgnoredReason
            : null,
        avgProcessingUs: Number(avgProcUs.toFixed(2)),
        maxProcessingUs: Number((Number(this.processingNsMax) / 1000).toFixed(2)),
        avgInterPacketMs: Number(avgDeltaMs.toFixed(2)),
        sourceUdpPingMs: this.sourceConnection?.getVoicePingMs?.()?.udp ?? null,
        outputUdpPingMs: (() => {
          const pings: number[] = [];
          for (const pipe of this.outputs.values()) {
            const p = pipe.connection.getVoicePingMs?.()?.udp;
            if (typeof p === 'number') pings.push(p);
          }
          if (pings.length === 0) return null;
          return Math.round(pings.reduce((a, b) => a + b, 0) / pings.length);
        })(),
        rssMb: Number((process.memoryUsage().rss / 1024 / 1024).toFixed(1)),
        startedAt: this.startedAt,
      },
      outputs: speakerOutputs,
    };
  }

  private broadcastRelayState(): void {
    this.gateway.broadcast('relay:updated', this.getStatus());
  }

  private startTelemetryLoop(): void {
    this.stopTelemetryLoop();
    this.telemetryTimer = setInterval(() => {
      if (this.engineState === 'running' || this.engineState === 'paused') {
        this.broadcastRelayState();
      }
    }, this.telemetryIntervalMs);
  }

  private stopTelemetryLoop(): void {
    if (this.telemetryTimer) {
      clearInterval(this.telemetryTimer);
      this.telemetryTimer = null;
    }
  }

  public async startRelay(actor: ActorContext): Promise<{ ok: boolean; relay: RelayStatus; message: string }> {
    if (this.engineState === 'running' || this.engineState === 'starting') {
      return {
        ok: true,
        relay: this.getStatus(),
        message: 'Voice Relay Engine is already running.',
      };
    }

    const bots = this.db.listBots();
    const settings = this.db.getSettings();
    const shotcallerBot = bots.find((b) => b.botRole === 'shotcaller');

    if (!shotcallerBot || !shotcallerBot.enabled) {
      const msg = 'Shotcaller Listener Bot is missing or disabled.';
      this.engineState = 'error';
      this.sourceCaptureState = 'error';
      this.lastMessage = msg;
      this.broadcastRelayState();
      return { ok: false, relay: this.getStatus(), message: msg };
    }

    if (shotcallerBot.connectionState !== 'online' && shotcallerBot.connectionState !== 'voice_ready') {
      const msg =
        'Shotcaller Listener Bot must be logged in and online before starting the voice relay.';
      this.engineState = 'error';
      this.sourceCaptureState = 'error';
      this.lastMessage = msg;
      this.broadcastRelayState();
      return { ok: false, relay: this.getStatus(), message: msg };
    }

    const sourceGuildId = shotcallerBot.assignedGuildId ?? settings.configuredGuildId;
    const sourceChannelId = shotcallerBot.assignedChannelId ?? settings.activeSourceChannelId;
    if (!sourceGuildId || !sourceChannelId) {
      const msg = 'Configure a Source Guild ID and Source Voice Channel ID for the Shotcaller Bot.';
      this.engineState = 'error';
      this.sourceCaptureState = 'error';
      this.lastMessage = msg;
      this.broadcastRelayState();
      return { ok: false, relay: this.getStatus(), message: msg };
    }

    this.engineState = 'starting';
    this.sourceCaptureState = 'idle';
    this.resetTelemetry();
    this.lastMessage = 'Connecting Shotcaller Listener and online Speaker Bots to voice channels...';
    this.broadcastRelayState();

    // 1. Connect Shotcaller Bot to source voice channel (selfDeaf: false, selfMute: true)
    try {
      const srcConn = await this.voiceFactory(
        {
          bot: shotcallerBot,
          guildId: sourceGuildId,
          channelId: sourceChannelId,
          selfDeaf: false,
          selfMute: true,
        },
        this.botManager,
      );
      this.sourceConnection = srcConn;
      this.attachSourceListeners(shotcallerBot, srcConn);
      const updatedSrc = this.db.updateBotRuntimeState(shotcallerBot.id, {
        connectionState: 'voice_ready',
        lastError: null,
      });
      if (updatedSrc) this.gateway.broadcast('bot:updated', updatedSrc);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      this.engineState = 'error';
      this.sourceCaptureState = 'error';
      this.lastMessage = `Source capture connection failed: ${msg}`;
      const updatedSrc = this.db.updateBotRuntimeState(shotcallerBot.id, {
        connectionState: 'error',
        lastError: msg,
      });
      if (updatedSrc) this.gateway.broadcast('bot:updated', updatedSrc);
      this.db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'RELAY_START_FAILED',
        target: shotcallerBot.id,
        status: 'error',
        message: this.lastMessage,
        isDemo: false,
      });
      this.broadcastRelayState();
      return { ok: false, relay: this.getStatus(), message: this.lastMessage };
    }

    // 2. Connect eligible Speaker Bots independently (isolated failures!)
    const eligibleSpeakers = bots.filter(
      (b) =>
        b.botRole === 'speaker' &&
        b.enabled &&
        (b.connectionState === 'online' || b.connectionState === 'voice_ready') &&
        b.assignedGuildId &&
        b.assignedChannelId,
    );

    await Promise.allSettled(
      eligibleSpeakers.map(async (speaker) => {
        try {
          const destConn = await this.voiceFactory(
            {
              bot: speaker,
              guildId: speaker.assignedGuildId!,
              channelId: speaker.assignedChannelId!,
              selfDeaf: true,
              selfMute: false,
            },
            this.botManager,
          );
          const pipeline: OutputPipeline = {
            botId: speaker.id,
            slotIndex: speaker.slotIndex,
            connection: destConn,
            voiceState: 'voice_ready',
            packetsSent: 0,
            packetsDropped: 0,
            lastError: null,
            reconnectAttempts: 0,
            speaking: false,
            lastPacketClockMs: null,
          };
          this.outputs.set(speaker.id, pipeline);
          this.attachOutputListeners(speaker, pipeline);
          const updatedSpk = this.db.updateBotRuntimeState(speaker.id, {
            connectionState: 'voice_ready',
            lastError: null,
          });
          if (updatedSpk) this.gateway.broadcast('bot:updated', updatedSpk);
        } catch (err) {
          const msg = err instanceof Error ? err.message : String(err);
          const updatedSpk = this.db.updateBotRuntimeState(speaker.id, {
            connectionState: 'error',
            lastError: msg,
          });
          if (updatedSpk) this.gateway.broadcast('bot:updated', updatedSpk);
          this.db.addLog({
            actorUserId: actor.id,
            actorUsername: actor.username,
            action: 'SPEAKER_VOICE_JOIN_FAILED',
            target: speaker.id,
            status: 'warning',
            message: `Speaker "${speaker.displayName}" failed joining voice: ${msg}`,
            isDemo: false,
          });
        }
      }),
    );

    this.engineState = 'running';
    this.sourceCaptureState = settings.shotcallerSelfPaused ? 'paused' : 'listening';
    this.startedAt = new Date().toISOString();
    this.lastMessage = `Voice Relay running: listening on source #${shotcallerBot.assignedChannelName ?? sourceChannelId}, ${this.outputs.size} speaker destination(s) ready.`;
    this.startTelemetryLoop();

    const log = this.db.addLog({
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'RELAY_STARTED',
      target: 'relay-engine',
      status: 'success',
      message: this.lastMessage,
      isDemo: false,
    });
    this.gateway.broadcast('log:created', log);
    this.broadcastRelayState();

    return { ok: true, relay: this.getStatus(), message: this.lastMessage };
  }

  private attachSourceListeners(shotcallerBot: PublicBot, conn: ManagedVoiceConnection): void {
    conn.on('speakingStart', (userId: string) => {
      if (this.engineState !== 'running') return;

      // Prevent feedback loops: ignore all 13 bot accounts unconditionally
      if (this.getAllBotDiscordIds().has(userId)) {
        return;
      }

      const settings = this.db.getSettings();
      if (settings.shotcallerSelfPaused) {
        return;
      }

      const authorizedSpeakers = this.getAuthorizedSpeakers();
      const speakerName = authorizedSpeakers.get(userId);
      if (!speakerName) {
        this.recordIgnoredSpeaker(
          userId,
          `Discord User ID ${userId} spoke in source channel #${shotcallerBot.assignedChannelName ?? 'source'} but is not authorized as an active Shotcaller (current activeShotcallerUserId=${settings.activeShotcallerUserId ?? 'none'}).`,
        );
        return;
      }

      // Enforce single-shotcaller lock when allowMultipleShotcallers is OFF
      if (!settings.allowMultipleShotcallers && this.activeSpeakerUserId && this.activeSpeakerUserId !== userId) {
        this.recordIgnoredSpeaker(
          userId,
          `Blocked speaker ${speakerName} (${userId}) because ${this.activeSpeakerName ?? this.activeSpeakerUserId} is currently transmitting under single-shotcaller policy.`,
        );
        return;
      }

      // Prevent duplicate subscriptions for the same active speaker
      if (this.activeSubscriptions.has(userId)) {
        return;
      }

      const handle = conn.subscribeUser(userId);
      this.activeSubscriptions.set(userId, handle);
      this.activeSpeakerUserId = userId;
      this.activeSpeakerName = speakerName;
      this.sourceCaptureState = 'receiving';
      this.broadcastRelayState();

      handle.on('data', (opusPacket: Buffer) => {
        this.handleIncomingOpusFrame(opusPacket);
      });

      const finishUtterance = () => {
        if (this.activeSubscriptions.get(userId) === handle) {
          this.activeSubscriptions.delete(userId);
        }
        if (this.activeSubscriptions.size === 0) {
          this.activeSpeakerUserId = null;
          this.activeSpeakerName = null;
          this.flushSilenceToOutputs();
          if (this.engineState === 'running') {
            this.sourceCaptureState = this.db.getSettings().shotcallerSelfPaused ? 'paused' : 'listening';
          }
          this.broadcastRelayState();
        }
      };

      handle.once('end', finishUtterance);
      handle.on('error', (err) => {
        finishUtterance();
        const log = this.db.addLog({
          actorUserId: null,
          actorUsername: 'relay-engine',
          action: 'SOURCE_STREAM_ERROR',
          target: shotcallerBot.id,
          status: 'warning',
          message: `AudioReceiveStream error for ${speakerName}: ${err instanceof Error ? err.message : String(err)}`,
          isDemo: false,
        });
        this.gateway.broadcast('log:created', log);
      });
    });

    conn.on('disconnected', () => {
      if (this.sourceConnection !== conn || this.engineState === 'stopped') return;
      this.sourceCaptureState = 'error';
      this.gateway.notifyOperators({
        kind: 'source_loss',
        severity: 'error',
        title: 'Shotcaller Source Voice Disconnected',
        message: `${shotcallerBot.displayName} lost connection to source voice channel.`,
        botId: shotcallerBot.id,
      });
      const rejoined = conn.rejoin();
      if (!rejoined) {
        this.lastMessage = 'Shotcaller source voice connection disconnected.';
        this.db.updateBotRuntimeState(shotcallerBot.id, {
          connectionState: 'reconnecting',
          lastError: 'Source voice disconnected',
        });
      }
      this.broadcastRelayState();
    });

    conn.on('stateChange', (st: ReturnType<ManagedVoiceConnection['getStatus']>) => {
      if (this.sourceConnection !== conn) return;
      if (st === 'ready' && this.engineState === 'running') {
        this.sourceCaptureState = this.db.getSettings().shotcallerSelfPaused ? 'paused' : 'listening';
        this.db.updateBotRuntimeState(shotcallerBot.id, {
          connectionState: 'voice_ready',
          lastError: null,
        });
        this.broadcastRelayState();
      }
    });

    conn.on('error', (err) => {
      if (this.sourceConnection !== conn) return;
      const msg = err instanceof Error ? err.message : String(err);
      const log = this.db.addLog({
        actorUserId: null,
        actorUsername: 'relay-engine',
        action: 'SOURCE_VOICE_ERROR',
        target: shotcallerBot.id,
        status: 'warning',
        message: `Source voice connection error on "${shotcallerBot.displayName}": ${msg}`,
        isDemo: false,
      });
      this.gateway.broadcast('log:created', log);
    });
  }

  private recordIgnoredSpeaker(userId: string, reason: string): void {
    this.ignoredUnauthorizedPackets += 1;
    this.lastIgnoredSpeakerId = userId;
    this.lastIgnoredReason = reason;

    const dedupeKey = `${userId}:${reason}`;
    if (!this.loggedIgnoredSpeakers.has(dedupeKey)) {
      this.loggedIgnoredSpeakers.add(dedupeKey);
      const log = this.db.addLog({
        actorUserId: null,
        actorUsername: 'relay-engine',
        action: 'SOURCE_SPEAKER_IGNORED',
        target: userId,
        status: 'warning',
        message: reason,
        isDemo: false,
      });
      this.gateway.broadcast('log:created', log);
    }
    this.broadcastRelayState();
  }

  private attachOutputListeners(speaker: PublicBot, pipeline: OutputPipeline): void {
    pipeline.connection.on('disconnected', () => {
      if (this.outputs.get(speaker.id) !== pipeline || this.engineState === 'stopped') return;
      pipeline.speaking = false;
      if (pipeline.reconnectAttempts >= this.maxOutputReconnects) {
        pipeline.voiceState = 'error';
        pipeline.lastError = 'Destination voice disconnected (max rejoin attempts reached).';
        const updated = this.db.updateBotRuntimeState(speaker.id, {
          connectionState: 'error',
          lastError: pipeline.lastError,
        });
        if (updated) this.gateway.broadcast('bot:updated', updated);
        this.gateway.notifyOperators({
          kind: 'destination_loss',
          severity: 'error',
          title: `Destination Lost: ${speaker.displayName}`,
          message: pipeline.lastError,
          botId: speaker.id,
        });
        this.broadcastRelayState();
        return;
      }

      pipeline.reconnectAttempts += 1;
      pipeline.voiceState = 'reconnecting';
      pipeline.lastError = `Rejoining voice channel (${pipeline.reconnectAttempts}/${this.maxOutputReconnects})`;
      pipeline.connection.rejoin();
      const updated = this.db.updateBotRuntimeState(speaker.id, {
        connectionState: 'reconnecting',
        lastError: pipeline.lastError,
      });
      if (updated) this.gateway.broadcast('bot:updated', updated);
      this.broadcastRelayState();
    });

    pipeline.connection.on('stateChange', (st: ReturnType<ManagedVoiceConnection['getStatus']>) => {
      if (this.outputs.get(speaker.id) !== pipeline) return;
      if (st === 'ready') {
        pipeline.voiceState = 'voice_ready';
        pipeline.reconnectAttempts = 0;
        pipeline.lastError = null;
        const updated = this.db.updateBotRuntimeState(speaker.id, {
          connectionState: 'voice_ready',
          lastError: null,
        });
        if (updated) this.gateway.broadcast('bot:updated', updated);
        this.broadcastRelayState();
      }
    });

    pipeline.connection.on('error', (err) => {
      pipeline.lastError = err instanceof Error ? err.message : String(err);
      pipeline.packetsDropped += 1;
    });
  }

  private handleIncomingOpusFrame(opusPacket: Buffer): void {
    const startNs = process.hrtime.bigint();
    const nowMs = performance.now();
    if (this.lastPacketTimestampMs !== null) {
      const deltaMs = nowMs - this.lastPacketTimestampMs;
      if (deltaMs <= 200) {
        this.interPacketDeltasMs.push(deltaMs);
        if (this.interPacketDeltasMs.length > 500) {
          this.interPacketDeltasMs.shift();
        }
      }
    }
    this.lastPacketTimestampMs = nowMs;
    this.packetsReceived += 1;

    const { settings, botsById } = this.getHotPathState();
    if (this.engineState !== 'running' || settings.globalMute || settings.shotcallerSelfPaused) {
      this.packetsDropped += 1;
      return;
    }

    let decodedPcm: Buffer | null = null;
    let encodedTierCache: Map<number, Buffer> | null = null;

    for (const pipeline of this.outputs.values()) {
      const bot = botsById.get(pipeline.botId);
      if (!bot || !bot.enabled || bot.isMuted) {
        if (pipeline.speaking) {
          this.sendSilenceToPipeline(pipeline);
        }
        continue;
      }

      if (pipeline.voiceState !== 'voice_ready' || pipeline.connection.getStatus() !== 'ready') {
        pipeline.packetsDropped += 1;
        this.packetsDropped += 1;
        continue;
      }

      const effectiveVolume = Math.min(
        200,
        Math.max(0, Math.round((bot.volume * settings.masterVolume) / 100)),
      );
      if (effectiveVolume === 0) {
        if (pipeline.speaking) {
          this.sendSilenceToPipeline(pipeline);
        }
        continue;
      }

      try {
        let packetOut = opusPacket;
        const needsDsp = effectiveVolume !== 100 || settings.relayMode === 'decode-reencode';
        if (needsDsp) {
          if (!encodedTierCache) encodedTierCache = new Map();
          const cached = encodedTierCache.get(effectiveVolume);
          if (cached) {
            packetOut = cached;
          } else {
            const codec = this.ensureCodec();
            if (!decodedPcm) {
              decodedPcm = codec.decode(opusPacket);
            }
            const gain = effectiveVolume / 100;
            const pcmOut = gain === 1 ? decodedPcm : scalePcm16(decodedPcm, gain);
            const frameSize = Math.floor(pcmOut.length / 4); // 16-bit stereo = 4 bytes/sample
            packetOut = codec.encode(pcmOut, frameSize);
            encodedTierCache.set(effectiveVolume, packetOut);
          }
        }

        if (!pipeline.speaking) {
          pipeline.connection.setSpeaking(true);
          pipeline.speaking = true;
        }
        if (pipeline.lastPacketClockMs !== null) {
          const gapMs = nowMs - pipeline.lastPacketClockMs;
          if (gapMs > 40) {
            pipeline.connection.syncTimestampGap?.(Math.max(0, gapMs - 20));
          }
        }
        pipeline.connection.playOpusPacket(packetOut);
        pipeline.lastPacketClockMs = nowMs;
        pipeline.packetsSent += 1;
        this.packetsForwarded += 1;
      } catch (err) {
        pipeline.packetsDropped += 1;
        this.packetsDropped += 1;
        pipeline.lastError = err instanceof Error ? err.message : 'Packet dispatch failed';
      }
    }

    const procNs = process.hrtime.bigint() - startNs;
    this.processingNsTotal += procNs;
    if (procNs > this.processingNsMax) {
      this.processingNsMax = procNs;
    }
  }

  private sendSilenceToPipeline(pipeline: OutputPipeline): void {
    if (pipeline.connection.getStatus() !== 'ready') {
      pipeline.speaking = false;
      return;
    }
    for (let i = 0; i < 5; i++) {
      try {
        pipeline.connection.playOpusPacket(OPUS_SILENCE_FRAME);
        if (pipeline.lastPacketClockMs !== null) {
          pipeline.lastPacketClockMs += 20;
        }
      } catch {
        break;
      }
    }
    try {
      pipeline.connection.setSpeaking(false);
    } catch {
      // Ignore
    }
    pipeline.speaking = false;
  }

  private flushSilenceToOutputs(): void {
    for (const pipeline of this.outputs.values()) {
      if (pipeline.speaking) {
        this.sendSilenceToPipeline(pipeline);
      }
    }
  }

  public pauseRelay(actor: ActorContext): RelayStatus {
    if (this.engineState === 'running') {
      this.engineState = 'paused';
      this.sourceCaptureState = 'paused';
      this.flushSilenceToOutputs();
      this.lastMessage = 'Voice Relay paused by operator.';
      const log = this.db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'RELAY_PAUSED',
        target: 'relay-engine',
        status: 'info',
        message: this.lastMessage,
        isDemo: false,
      });
      this.gateway.broadcast('log:created', log);
      this.broadcastRelayState();
    }
    return this.getStatus();
  }

  public resumeRelay(actor: ActorContext): RelayStatus {
    if (this.engineState === 'paused') {
      this.engineState = 'running';
      const settings = this.db.getSettings();
      this.sourceCaptureState = settings.shotcallerSelfPaused ? 'paused' : 'listening';
      this.lastMessage = 'Voice Relay resumed.';
      const log = this.db.addLog({
        actorUserId: actor.id,
        actorUsername: actor.username,
        action: 'RELAY_RESUMED',
        target: 'relay-engine',
        status: 'success',
        message: this.lastMessage,
        isDemo: false,
      });
      this.gateway.broadcast('log:created', log);
      this.broadcastRelayState();
    }
    return this.getStatus();
  }

  public setShotcallerSelfPause(paused: boolean, actor: ActorContext): RelayStatus {
    this.db.updateSettings({ shotcallerSelfPaused: paused });
    if (paused) {
      this.flushSilenceToOutputs();
      if (this.engineState === 'running') {
        this.sourceCaptureState = 'paused';
      }
    } else if (this.engineState === 'running') {
      this.sourceCaptureState = 'listening';
    }
    const log = this.db.addLog({
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: paused ? 'SHOTCALLER_TX_PAUSED' : 'SHOTCALLER_TX_RESUMED',
      target: actor.id ?? 'shotcaller',
      status: 'info',
      message: `Shotcaller "${actor.username}" ${paused ? 'paused' : 'resumed'} own voice transmission.`,
      isDemo: false,
    });
    this.gateway.broadcast('settings:updated', this.db.getSettings());
    this.gateway.broadcast('log:created', log);
    this.broadcastRelayState();
    return this.getStatus();
  }

  public setGlobalMute(muted: boolean, actor: ActorContext): RelayStatus {
    const updated = this.db.updateSettings({ globalMute: muted });
    if (muted) {
      this.flushSilenceToOutputs();
    }
    const log = this.db.addLog({
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: muted ? 'RELAY_GLOBAL_MUTE_ON' : 'RELAY_GLOBAL_MUTE_OFF',
      target: 'relay-engine',
      status: 'success',
      message: `Global Mute set to ${muted}.`,
      isDemo: updated.demoMode,
    });
    this.gateway.broadcast('settings:updated', updated);
    this.gateway.broadcast('log:created', log);
    this.broadcastRelayState();
    return this.getStatus();
  }

  public setMasterVolume(volume: number, actor: ActorContext): RelayStatus {
    const clamped = Math.min(200, Math.max(0, Math.round(volume)));
    const updated = this.db.updateSettings({ masterVolume: clamped });
    if (clamped === 0) {
      this.flushSilenceToOutputs();
    }
    const log = this.db.addLog({
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'RELAY_MASTER_VOLUME',
      target: 'relay-engine',
      status: 'info',
      message: `Master volume set to ${clamped}%.`,
      isDemo: updated.demoMode,
    });
    this.gateway.broadcast('settings:updated', updated);
    this.gateway.broadcast('log:created', log);
    this.broadcastRelayState();
    return this.getStatus();
  }

  public isRunningOrPaused(): boolean {
    return this.engineState === 'running' || this.engineState === 'paused' || this.engineState === 'starting';
  }

  public executeHandover(
    nextDiscordUserId: string,
    nextUsername: string,
    actor: ActorContext,
  ): RelayStatus {
    // 1. Stop previous source stream & flush silence before activating next source
    for (const sub of this.activeSubscriptions.values()) {
      try {
        sub.destroy();
      } catch {
        // Ignore
      }
    }
    this.activeSubscriptions.clear();
    this.flushSilenceToOutputs();
    this.activeSpeakerUserId = null;
    this.activeSpeakerName = null;
    if (this.engineState === 'running') {
      this.sourceCaptureState = 'listening';
    }

    // 2. Enforce single active shotcaller by default
    const settings = this.db.getSettings();
    if (!settings.allowMultipleShotcallers) {
      for (const u of this.db.listUsers()) {
        if (u.assistantHandoverAuthorized && u.discordUserId !== nextDiscordUserId) {
          this.db.updateUserPermissions(u.id, { assistantHandoverAuthorized: false });
        }
      }
    }

    const updatedSettings = this.db.updateSettings({
      activeShotcallerUserId: nextDiscordUserId,
      shotcallerSelfPaused: false,
    });

    const log = this.db.addLog({
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'SHOTCALLER_HANDOVER_EXECUTED',
      target: nextDiscordUserId,
      status: 'success',
      message: `Stopped previous source and activated Shotcaller "${nextUsername}" (${nextDiscordUserId}).`,
      isDemo: false,
    });

    this.gateway.broadcast('settings:updated', updatedSettings);
    this.gateway.broadcast('log:created', log);
    this.gateway.notifyOperators({
      kind: 'handover',
      severity: 'info',
      title: 'Shotcaller Handover Completed',
      message: `Active shotcaller transferred to ${nextUsername} by ${actor.username}.`,
    });
    this.broadcastRelayState();
    return this.getStatus();
  }

  public refreshBotAudioConfig(botId: string): void {
    const pipe = this.outputs.get(botId);
    const bot = this.db.getBotById(botId);
    if (pipe && (!bot || !bot.enabled || bot.isMuted || bot.volume === 0)) {
      this.sendSilenceToPipeline(pipe);
    }
    this.broadcastRelayState();
  }

  public async stopRelay(actor: ActorContext): Promise<{ ok: boolean; relay: RelayStatus; message: string }> {
    this.stopTelemetryLoop();
    this.flushSilenceToOutputs();

    for (const sub of this.activeSubscriptions.values()) {
      try {
        sub.destroy();
      } catch {
        // Ignore
      }
    }
    this.activeSubscriptions.clear();

    if (this.sourceConnection) {
      try {
        this.sourceConnection.destroy();
      } catch {
        // Ignore
      }
      this.sourceConnection = null;
    }

    for (const pipe of this.outputs.values()) {
      try {
        pipe.connection.destroy();
      } catch {
        // Ignore
      }
    }
    this.outputs.clear();

    // Restore bots from voice_ready back to online if gateway client is still alive
    for (const bot of this.db.listBots()) {
      if (bot.connectionState === 'voice_ready' || bot.connectionState === 'reconnecting') {
        const hasLiveClient = Boolean(this.botManager.getActiveClient(bot.id));
        const updated = this.db.updateBotRuntimeState(bot.id, {
          connectionState: hasLiveClient ? 'online' : 'offline',
          lastError: null,
        });
        if (updated) this.gateway.broadcast('bot:updated', updated);
      }
    }

    if (this.opusCodec?.delete) {
      try {
        this.opusCodec.delete();
      } catch {
        // Ignore
      }
      this.opusCodec = null;
    }

    this.engineState = 'stopped';
    this.sourceCaptureState = 'idle';
    this.activeSpeakerUserId = null;
    this.activeSpeakerName = null;
    this.startedAt = null;
    this.lastMessage = 'Voice Relay Engine stopped cleanly.';

    const log = this.db.addLog({
      actorUserId: actor.id,
      actorUsername: actor.username,
      action: 'RELAY_STOPPED',
      target: 'relay-engine',
      status: 'info',
      message: this.lastMessage,
      isDemo: false,
    });
    this.gateway.broadcast('log:created', log);
    this.broadcastRelayState();

    return { ok: true, relay: this.getStatus(), message: this.lastMessage };
  }
}
