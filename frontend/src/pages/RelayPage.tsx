import { useState } from 'react';
import {
  Activity,
  Check,
  Hand,
  Mic,
  MicOff,
  Pause,
  Pencil,
  Play,
  Radio,
  RefreshCw,
  Square,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { ConnectionStatePill, DemoBadge } from '../components/DemoBadge';
import type {
  HandoverRequestEntry,
  PublicBot,
  RelayStatus,
  StageHealth,
  UserPermissions,
} from '../types';

interface RelayPageProps {
  bots: PublicBot[];
  relay: RelayStatus;
  handoverRequests: HandoverRequestEntry[];
  permissions: UserPermissions;
  onRelayStart: () => Promise<void>;
  onRelayStop: () => Promise<void>;
  onRelayPause: () => Promise<void>;
  onRelayResume: () => Promise<void>;
  onGlobalMute: (muted: boolean) => Promise<void>;
  onMasterVolume: (volume: number) => Promise<void>;
  onBotMuteToggle: (botId: string, currentlyMuted: boolean) => Promise<void>;
  onBotVolumeChange: (botId: string, volume: number) => Promise<void>;
  onBotReconnect: (botId: string) => Promise<void>;
  onEditBotName: (bot: PublicBot) => void;
  onResolveHandover: (requestId: string, decision: 'approved' | 'denied') => Promise<void>;
  onNotify: (kind: 'info' | 'success' | 'warning' | 'error', message: string) => void;
}

function StageHealthBadge({ label, health }: { label: string; health: StageHealth }) {
  const cls =
    health === 'healthy'
      ? 'border-[#20C997]/40 bg-[#20C997]/12 text-[#20C997]'
      : health === 'degraded' || health === 'paused'
        ? 'border-[#F5A623]/40 bg-[#F5A623]/12 text-[#F5A623]'
        : health === 'error'
          ? 'border-[#EF5350]/40 bg-[#EF5350]/12 text-[#EF5350]'
          : 'border-slate-500/30 bg-slate-500/10 text-slate-300';

  return (
    <div className={`rounded-xl border px-3 py-2 text-xs ${cls}`}>
      <p className="text-[10px] opacity-80 uppercase">{label}</p>
      <p className="font-semibold capitalize">{health}</p>
    </div>
  );
}

export function RelayPage({
  bots,
  relay,
  handoverRequests,
  permissions,
  onRelayStart,
  onRelayStop,
  onRelayPause,
  onRelayResume,
  onGlobalMute,
  onMasterVolume,
  onBotMuteToggle,
  onBotVolumeChange,
  onBotReconnect,
  onEditBotName,
  onResolveHandover,
  onNotify,
}: RelayPageProps) {
  const [masterVolDraft, setMasterVolDraft] = useState(relay.masterVolume);
  const [authorizingId, setAuthorizingId] = useState<string | null>(null);
  const listener = bots.find((b) => b.botRole === 'shotcaller');
  const speakers = bots.filter((b) => b.botRole === 'speaker');
  const pendingHandovers = handoverRequests.filter((r) => r.status === 'pending');

  const handleAuthorizeIgnoredSpeaker = async (discordUserId: string) => {
    setAuthorizingId(discordUserId);
    try {
      await api.updateSettings({ activeShotcallerUserId: discordUserId });
      onNotify(
        'success',
        `Authorized Discord User ID ${discordUserId} as the active Shotcaller. Speak again in #${relay.sourceChannelName ?? 'source'} to relay audio.`,
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed to authorize speaker.');
    } finally {
      setAuthorizingId(null);
    }
  };

  const handleOwnTxToggle = async () => {
    try {
      const res = await api.ownTransmission(!relay.shotcallerSelfPaused);
      onNotify('info', res.message);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Transmission control failed.');
    }
  };

  const handleRequestHandover = async () => {
    try {
      const res = await api.requestHandover();
      onNotify(res.autoGranted ? 'success' : 'info', res.message);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Handover request failed.');
    }
  };

  const engineBadgeColor =
    relay.engineState === 'running'
      ? 'bg-[#20C997]/15 text-[#20C997] border-[#20C997]/40'
      : relay.engineState === 'paused'
        ? 'bg-[#F5A623]/15 text-[#F5A623] border-[#F5A623]/40'
        : relay.engineState === 'error'
          ? 'bg-[#EF5350]/15 text-[#EF5350] border-[#EF5350]/40'
          : 'bg-slate-500/15 text-slate-300 border-slate-500/30';

  return (
    <div className="space-y-6">
      {/* Header & Main Relay Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="text-lg font-bold text-white">Voice Relay &amp; 12-Speaker Mixer</h2>
            <span
              className={`rounded-full border px-2.5 py-0.5 text-[10px] font-semibold uppercase ${engineBadgeColor}`}
            >
              Engine: {relay.engineState}
            </span>
            {relay.isDemo && <DemoBadge label="DEMO SLOTS" />}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Source: <strong className="text-slate-200">{relay.sourceGuildName ?? 'Unassigned'}</strong>{' '}
            / <span className="font-mono text-[#398BE8]">#{relay.sourceChannelName ?? 'none'}</span>{' '}
            • Active Shotcaller:{' '}
            <strong className="text-white">{relay.activeShotcallerName ?? 'None'}</strong> • Outputs:{' '}
            <strong className="font-mono text-[#20C997]">
              {relay.activeOutputs} / {relay.maxOutputs}
            </strong>
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          {permissions.canPauseOwnTransmission && (
            <button
              type="button"
              onClick={() => void handleOwnTxToggle()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#20C997]/40 bg-[#20C997]/15 px-3.5 py-2 text-xs font-semibold text-[#20C997] hover:bg-[#20C997]/25"
            >
              {relay.shotcallerSelfPaused ? (
                <Mic className="h-3.5 w-3.5" />
              ) : (
                <MicOff className="h-3.5 w-3.5" />
              )}
              {relay.shotcallerSelfPaused ? 'Resume Own TX' : 'Pause Own TX'}
            </button>
          )}
          {permissions.canRequestHandover && (
            <button
              type="button"
              onClick={() => void handleRequestHandover()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/15 px-3.5 py-2 text-xs font-semibold text-[#F5A623] hover:bg-[#F5A623]/25"
            >
              <Hand className="h-3.5 w-3.5" /> Request Handover
            </button>
          )}
          <button
            type="button"
            disabled={!permissions.canControlRelay || relay.engineState === 'running'}
            onClick={() => void onRelayStart()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#398BE8] px-3.5 py-2 text-xs font-semibold text-white hover:bg-[#398BE8]/90 disabled:opacity-40"
          >
            <Play className="h-3.5 w-3.5" /> Start Relay
          </button>
          {relay.engineState === 'paused' ? (
            <button
              type="button"
              disabled={!permissions.canControlRelay}
              onClick={() => void onRelayResume()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#20C997]/40 bg-[#20C997]/15 px-3.5 py-2 text-xs font-semibold text-[#20C997] hover:bg-[#20C997]/25 disabled:opacity-40"
            >
              <Play className="h-3.5 w-3.5" /> Resume Relay
            </button>
          ) : (
            <button
              type="button"
              disabled={!permissions.canControlRelay || relay.engineState !== 'running'}
              onClick={() => void onRelayPause()}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/15 px-3.5 py-2 text-xs font-semibold text-[#F5A623] hover:bg-[#F5A623]/25 disabled:opacity-40"
            >
              <Pause className="h-3.5 w-3.5" /> Pause Relay
            </button>
          )}
          <button
            type="button"
            disabled={!permissions.canControlRelay || relay.engineState === 'stopped'}
            onClick={() => void onRelayStop()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-white/10 disabled:opacity-40"
          >
            <Square className="h-3.5 w-3.5" /> Stop Relay
          </button>
          <button
            type="button"
            disabled={!permissions.canControlRelay}
            onClick={() => void onGlobalMute(!relay.globalMute)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold disabled:opacity-40 ${
              relay.globalMute
                ? 'border-[#F04483]/60 bg-[#F04483]/25 text-[#F04483]'
                : 'border-[#F04483]/40 bg-[#F04483]/15 text-[#F04483]'
            }`}
          >
            {relay.globalMute ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            {relay.globalMute ? 'Global Mute: ON' : 'Global Mute: OFF'}
          </button>
        </div>
      </div>

      {/* Ignored / Placeholder Shotcaller Diagnostics */}
      {relay.telemetry.lastIgnoredSpeakerId ? (
        <div className="rounded-2xl border border-[#EF5350]/45 bg-[#EF5350]/10 p-4 flex flex-wrap items-center justify-between gap-3 text-xs">
          <div className="space-y-1">
            <p className="font-semibold text-[#EF5350] uppercase">
              Voice Heard From Unauthorized Discord User ({relay.telemetry.lastIgnoredSpeakerId})
            </p>
            <p className="text-slate-300">
              {relay.telemetry.lastIgnoredReason ??
                `Discord User ID ${relay.telemetry.lastIgnoredSpeakerId} is speaking in the source channel but is not authorized to transmit.`}
            </p>
          </div>
          {permissions.canManageSettings && (
            <button
              type="button"
              disabled={authorizingId === relay.telemetry.lastIgnoredSpeakerId}
              onClick={() => void handleAuthorizeIgnoredSpeaker(relay.telemetry.lastIgnoredSpeakerId!)}
              className="shrink-0 rounded-xl bg-[#20C997] px-3.5 py-2 text-xs font-semibold text-[#090B12] hover:bg-[#20C997]/90 disabled:opacity-50"
            >
              {authorizingId === relay.telemetry.lastIgnoredSpeakerId
                ? 'Authorizing...'
                : `Authorize ${relay.telemetry.lastIgnoredSpeakerId} as Shotcaller`}
            </button>
          )}
        </div>
      ) : (
        relay.activeShotcallerUserId?.startsWith('1000000000000000') && (
          <div className="rounded-2xl border border-[#F5A623]/40 bg-[#F5A623]/10 p-4 text-xs text-slate-200">
            <p className="font-semibold text-[#F5A623] uppercase">
              Active Shotcaller ID Is Still Set To Demo Placeholder ({relay.activeShotcallerUserId})
            </p>
            <p className="mt-1 text-slate-300">
              Live audio from your real Discord account in{' '}
              <span className="font-mono text-[#398BE8]">#{relay.sourceChannelName ?? 'source'}</span>{' '}
              will be ignored until you set your real Discord User ID in{' '}
              <strong>Settings → Active Shotcaller Discord User ID</strong> (or start the relay,
              speak once in Discord, and click the Authorize button that appears here).
            </p>
          </div>
        )
      )}

      {/* Pending Handover Approvals */}
      {pendingHandovers.length > 0 && (
        <div className="rounded-2xl border border-[#F5A623]/40 bg-[#F5A623]/10 p-4 space-y-2.5">
          <p className="text-xs font-semibold text-[#F5A623] uppercase">
            Pending Shotcaller Handover Requests ({pendingHandovers.length})
          </p>
          {pendingHandovers.map((req) => (
            <div
              key={req.id}
              className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-[#090B12]/70 px-3.5 py-2.5 text-xs"
            >
              <div>
                <span className="font-semibold text-white">{req.requesterUsername}</span>
                <span className="ml-2 font-mono text-[11px] text-slate-400">
                  ({req.requesterDiscordId ?? 'no Discord ID'})
                </span>
                <span className="ml-2 text-slate-400">
                  requested at {new Date(req.createdAt).toLocaleTimeString()}
                </span>
              </div>
              {permissions.canApproveHandover && (
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => void onResolveHandover(req.id, 'approved')}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#20C997] px-2.5 py-1 text-[11px] font-semibold text-[#090B12]"
                  >
                    <Check className="h-3 w-3" /> Approve Handover
                  </button>
                  <button
                    type="button"
                    onClick={() => void onResolveHandover(req.id, 'denied')}
                    className="inline-flex items-center gap-1 rounded-lg bg-[#EF5350]/20 px-2.5 py-1 text-[11px] font-semibold text-[#EF5350]"
                  >
                    <X className="h-3 w-3" /> Deny
                  </button>
                </div>
              )}
            </div>
          ))}
        </div>
      )}

      {/* Per-Stage Audio Health, Master Volume & Telemetry */}
      <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
        <div className="card-surface p-5 space-y-3">
          <p className="text-xs font-semibold text-white uppercase">Per-Stage Audio Health</p>
          <div className="grid grid-cols-3 gap-2">
            <StageHealthBadge label="Source" health={relay.stages.sourceCapture} />
            <StageHealthBadge label="Relay" health={relay.stages.centralRelay} />
            <StageHealthBadge label="Outputs" health={relay.stages.outputDispatch} />
          </div>
          {listener && (
            <div className="flex items-center justify-between pt-1 text-xs text-slate-400">
              <span>{listener.displayName}</span>
              <ConnectionStatePill state={listener.connectionState} isDemo={listener.isDemo} />
            </div>
          )}
        </div>

        <div className="card-surface p-5 space-y-3">
          <div className="flex items-center justify-between text-xs">
            <span className="font-semibold text-white">Master Output Volume</span>
            <span className="font-mono text-[#398BE8]">{masterVolDraft}%</span>
          </div>
          <div className="flex items-center gap-3">
            <input
              type="range"
              min={0}
              max={200}
              value={masterVolDraft}
              disabled={!permissions.canControlRelay}
              onChange={(e) => setMasterVolDraft(Number(e.target.value))}
              className="w-full accent-[#398BE8]"
            />
            {permissions.canControlRelay && (
              <button
                type="button"
                disabled={masterVolDraft === relay.masterVolume}
                onClick={() => void onMasterVolume(masterVolDraft)}
                className="rounded-lg bg-[#398BE8] px-3 py-1.5 text-xs font-semibold text-white disabled:opacity-40"
              >
                Apply
              </button>
            )}
          </div>
          <p className="text-[11px] text-slate-400">{relay.message}</p>
        </div>

        <div className="card-surface p-5 space-y-2.5 text-xs">
          <div className="flex items-center justify-between">
            <span className="inline-flex items-center gap-1.5 font-semibold text-white">
              <Activity className="h-4 w-4 text-[#20C997]" /> Pipeline Telemetry
            </span>
            <span className="font-mono text-[11px] text-slate-400">
              Capture: <strong className="text-white">{relay.telemetry.sourceCaptureState}</strong>
            </span>
          </div>
          <div className="grid grid-cols-2 gap-2 pt-1">
            <div className="rounded-xl bg-[#090B12]/70 p-2">
              <p className="text-[10px] text-slate-400">RX / TX Packets</p>
              <p className="font-mono text-xs font-semibold text-white">
                {relay.telemetry.packetsReceived} /{' '}
                <span className="text-[#20C997]">{relay.telemetry.packetsForwarded}</span>
              </p>
            </div>
            <div className="rounded-xl bg-[#090B12]/70 p-2">
              <p className="text-[10px] text-slate-400">Latency / RSS</p>
              <p className="font-mono text-xs font-semibold text-[#398BE8]">
                {relay.telemetry.avgProcessingUs} µs / {relay.telemetry.rssMb}MB
              </p>
            </div>
            <div className="rounded-xl bg-[#090B12]/70 p-2">
              <p className="text-[10px] text-slate-400">Active Speaker</p>
              <p className="truncate font-mono text-xs font-semibold text-white">
                {relay.telemetry.activeSpeakerName ?? 'Idle'}
              </p>
            </div>
            <div className="rounded-xl bg-[#090B12]/70 p-2">
              <p className="text-[10px] text-slate-400">Ignored Unauthorized</p>
              <p
                className={`font-mono text-xs font-semibold ${
                  relay.telemetry.ignoredUnauthorizedPackets > 0 ? 'text-[#F5A623]' : 'text-slate-300'
                }`}
              >
                {relay.telemetry.ignoredUnauthorizedPackets}
              </p>
            </div>
            <div className="rounded-xl bg-[#090B12]/70 p-2">
              <p className="text-[10px] text-slate-400">Discord UDP Ping (Src/Out)</p>
              <p className="font-mono text-xs font-semibold text-[#398BE8]">
                {relay.telemetry.sourceUdpPingMs ?? '—'} ms /{' '}
                {relay.telemetry.outputUdpPingMs ?? '—'} ms
              </p>
            </div>
            <div className="rounded-xl bg-[#090B12]/70 p-2">
              <p className="text-[10px] text-slate-400">Packet Cadence</p>
              <p className="font-mono text-xs font-semibold text-slate-200">
                {relay.telemetry.avgInterPacketMs} ms
              </p>
            </div>
          </div>
        </div>
      </div>

      {/* 12-Speaker Mixer */}
      <div className="card-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#F04483] uppercase">
            <Radio className="h-4 w-4" /> 12-Speaker Output Mixer
          </div>
          <span className="text-xs text-slate-400">
            Visual state indicators: Transmitting • Muted • Connecting • Disconnected
          </span>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
          {speakers.map((spk) => {
            const out = relay.outputs.find((o) => o.botId === spk.id);
            const isMuted = spk.isMuted || relay.globalMute;
            const voiceState = out?.voiceState ?? spk.connectionState;
            const isConnecting =
              voiceState === 'connecting' || voiceState === 'reconnecting';
            const isTransmitting = Boolean(out?.transmitting);

            const statusBadge = isMuted
              ? { label: 'Muted', cls: 'bg-[#EF5350]/20 text-[#EF5350] border-[#EF5350]/35' }
              : isConnecting
                ? { label: 'Connecting', cls: 'bg-[#F5A623]/20 text-[#F5A623] border-[#F5A623]/35' }
                : isTransmitting
                  ? { label: 'Transmitting', cls: 'bg-[#20C997]/20 text-[#20C997] border-[#20C997]/40 animate-pulse' }
                  : voiceState === 'voice_ready'
                    ? { label: 'Voice Ready', cls: 'bg-[#398BE8]/20 text-[#398BE8] border-[#398BE8]/35' }
                    : { label: 'Disconnected', cls: 'bg-slate-600/25 text-slate-300 border-slate-500/30' };

            return (
              <div
                key={spk.id}
                className="rounded-xl border border-white/8 bg-[#090B12]/75 p-3.5 text-xs space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate font-semibold text-white">{spk.displayName}</span>
                      {permissions.canEditBotDisplayNames && (
                        <button
                          type="button"
                          onClick={() => onEditBotName(spk)}
                          className="rounded p-0.5 text-slate-400 hover:text-[#398BE8]"
                          title="Edit Display Name"
                        >
                          <Pencil className="h-3 w-3" />
                        </button>
                      )}
                    </div>
                    <p className="truncate font-mono text-[10px] text-slate-400">
                      {spk.discordUsername} ({spk.discordUserId})
                    </p>
                  </div>
                  <span
                    className={`shrink-0 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${statusBadge.cls}`}
                  >
                    {statusBadge.label}
                  </span>
                </div>

                <div className="flex items-center justify-between text-[11px] text-slate-400">
                  <span className="truncate">
                    #{spk.assignedChannelName ?? 'unassigned'} ({out?.activePath ?? 'offline'})
                  </span>
                  <span className="font-mono text-slate-300 shrink-0">
                    {out?.latencyMs ?? 0} ms
                  </span>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!permissions.canOperateBots}
                    onClick={() => void onBotMuteToggle(spk.id, spk.isMuted)}
                    className={`shrink-0 rounded-lg border p-1.5 disabled:opacity-40 ${
                      spk.isMuted
                        ? 'border-[#EF5350]/40 bg-[#EF5350]/15 text-[#EF5350]'
                        : 'border-white/10 bg-white/5 text-slate-200 hover:bg-white/10'
                    }`}
                    title={spk.isMuted ? 'Unmute Speaker' : 'Mute Speaker'}
                  >
                    {spk.isMuted ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
                  </button>
                  <input
                    type="range"
                    min={0}
                    max={200}
                    value={spk.volume}
                    disabled={!permissions.canOperateBots}
                    onChange={(e) => void onBotVolumeChange(spk.id, Number(e.target.value))}
                    className="w-full accent-[#F04483]"
                  />
                  <span className="w-10 text-right font-mono text-[11px] text-slate-200">
                    {spk.volume}%
                  </span>
                  {permissions.canOperateBots && (
                    <button
                      type="button"
                      onClick={() => void onBotReconnect(spk.id)}
                      className="shrink-0 rounded-lg border border-white/10 bg-white/5 p-1.5 text-[#398BE8] hover:bg-[#398BE8]/15"
                      title="Reconnect Speaker Bot"
                    >
                      <RefreshCw className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}
