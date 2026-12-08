import {
  Activity,
  AlertTriangle,
  Bot,
  Mic,
  Play,
  Radio,
  RefreshCw,
  RotateCw,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { DemoBadge } from '../components/DemoBadge';
import type {
  ActivityLogEntry,
  NavSection,
  PublicBot,
  RelayStatus,
  UserPermissions,
} from '../types';

interface OverviewPageProps {
  bots: PublicBot[];
  relay: RelayStatus;
  logs: ActivityLogEntry[];
  permissions: UserPermissions;
  onBulkAction: (action: 'start-all' | 'stop-all' | 'restart-all' | 'reconnect-failed') => Promise<void>;
  onRelayStart: () => Promise<void>;
  onRelayStop: () => Promise<void>;
  onGlobalMute: (muted: boolean) => Promise<void>;
  onNavigate: (section: NavSection) => void;
}

export function OverviewPage({
  bots,
  relay,
  logs,
  permissions,
  onBulkAction,
  onRelayStart,
  onRelayStop,
  onGlobalMute,
  onNavigate,
}: OverviewPageProps) {
  const onlineCount = bots.filter(
    (b) => b.connectionState === 'online' || b.connectionState === 'voice_ready',
  ).length;
  const offlineCount = bots.length - onlineCount;
  const connectedChannels = bots.filter((b) => b.connectionState === 'voice_ready').length;
  const shotcallerBot = bots.find((b) => b.botRole === 'shotcaller');
  const controlsDisabled = !permissions.canOperateBots;

  return (
    <div className="space-y-6">
      <div className="rounded-2xl border border-[#F5A623]/35 bg-[#F5A623]/10 p-4 text-xs text-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-[#F5A623]" />
            <div>
              <p className="font-semibold text-white">
                Phase 1 Localhost Foundation — Demo Bot &amp; Channel Data Active
              </p>
              <p className="mt-0.5 text-slate-300">
                All 13 bot slots (1 Shotcaller + 12 Speakers) and channel rows below are clearly
                marked Demo Data persisted in SQLite. Control buttons validate backend RBAC and
                API contracts honestly without simulating fake Discord connections.
              </p>
            </div>
          </div>
          <DemoBadge label="DEMO MODE" />
        </div>
      </div>

      {/* KPI Metrics Row */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
        <div className="card-surface p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Registered Bots</span>
            <Bot className="h-4 w-4 text-[#398BE8]" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-bold text-white">{bots.length}</span>
            <DemoBadge label="1 SC + 12 SPK" />
          </div>
          <p className="mt-2 text-xs text-slate-400">
            Online: <span className="font-mono text-[#20C997]">{onlineCount}</span> • Offline:{' '}
            <span className="font-mono text-slate-300">{offlineCount}</span>
          </p>
        </div>

        <div className="card-surface p-5">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Connected Voice Channels</span>
            <Radio className="h-4 w-4 text-[#F04483]" />
          </div>
          <div className="mt-2 flex items-baseline justify-between">
            <span className="text-2xl font-bold text-white">{connectedChannels} / 13</span>
            <span className="rounded-full bg-slate-500/15 px-2 py-0.5 text-[11px] font-medium text-slate-300">
              Engine: {relay.engineState}
            </span>
          </div>
          <p className="mt-2 truncate text-xs text-slate-400">
            Source:{' '}
            <span className="font-medium text-slate-200">
              #{shotcallerBot?.assignedChannelName ?? relay.sourceChannelName ?? 'Unassigned'}
            </span>
          </p>
        </div>

        <div className="card-surface p-5 sm:col-span-2 xl:col-span-1">
          <div className="flex items-center justify-between">
            <span className="text-xs font-medium text-slate-400">Relay &amp; Active Shotcaller</span>
            <Mic className="h-4 w-4 text-[#20C997]" />
          </div>
          <div className="mt-2 flex items-center justify-between gap-2">
            <span className="text-lg font-bold text-white">
              {relay.globalMute
                ? 'Global Muted'
                : relay.engineState === 'running'
                  ? 'Relay Active'
                  : relay.engineState === 'paused'
                    ? 'Relay Paused'
                    : 'Standby'}
            </span>
            <span className="rounded-full border border-[#398BE8]/40 bg-[#398BE8]/15 px-2.5 py-0.5 text-[11px] font-medium text-[#398BE8]">
              {relay.relayMode}
            </span>
          </div>
          <p className="mt-2 truncate text-xs text-slate-400">
            Listener Bot:{' '}
            <span className="font-medium text-white">
              {shotcallerBot?.displayName ?? 'Unconfigured'}
            </span>{' '}
            • Speaker:{' '}
            <span className="font-mono text-slate-300">
              {relay.activeShotcallerName ?? 'None'}
            </span>
          </p>
        </div>
      </div>

      {/* Control Plane */}
      <div className="card-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-white/10 pb-3.5">
          <div>
            <h2 className="text-sm font-semibold text-white">Bot &amp; Voice Relay Controls</h2>
            <p className="text-xs text-slate-400">
              Backend RBAC-enforced controls. Global Mute persists in SQLite; Discord connection
              actions report honest Phase 1 status.
            </p>
          </div>
          {controlsDisabled && (
            <span className="rounded-lg border border-[#EF5350]/30 bg-[#EF5350]/10 px-2.5 py-1 text-[11px] text-[#EF5350]">
              Read-only role ({`VIEWER`})
            </span>
          )}
        </div>

        <div className="mt-4 flex flex-wrap gap-2.5">
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={() => void onBulkAction('start-all')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#20C997]/15 border border-[#20C997]/40 px-3.5 py-2 text-xs font-semibold text-[#20C997] transition hover:bg-[#20C997]/25 disabled:opacity-40"
          >
            <Play className="h-3.5 w-3.5" /> Start All
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={() => void onBulkAction('stop-all')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#EF5350]/15 border border-[#EF5350]/40 px-3.5 py-2 text-xs font-semibold text-[#EF5350] transition hover:bg-[#EF5350]/25 disabled:opacity-40"
          >
            <Square className="h-3.5 w-3.5" /> Stop All
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={() => void onBulkAction('restart-all')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#398BE8]/15 border border-[#398BE8]/40 px-3.5 py-2 text-xs font-semibold text-[#398BE8] transition hover:bg-[#398BE8]/25 disabled:opacity-40"
          >
            <RotateCw className="h-3.5 w-3.5" /> Restart All
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={() => void onBulkAction('reconnect-failed')}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#F5A623]/15 border border-[#F5A623]/40 px-3.5 py-2 text-xs font-semibold text-[#F5A623] transition hover:bg-[#F5A623]/25 disabled:opacity-40"
          >
            <RefreshCw className="h-3.5 w-3.5" /> Reconnect Failed Bots
          </button>

          <div className="mx-1 hidden h-8 w-px bg-white/10 sm:block" />

          <button
            type="button"
            disabled={controlsDisabled}
            onClick={() => void onRelayStart()}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#398BE8] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#398BE8]/90 disabled:opacity-40"
          >
            <Radio className="h-3.5 w-3.5" /> Start Relay
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={() => void onRelayStop()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/5 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-white/10 disabled:opacity-40"
          >
            <Square className="h-3.5 w-3.5" /> Stop Relay
          </button>
          <button
            type="button"
            disabled={controlsDisabled}
            onClick={() => void onGlobalMute(!relay.globalMute)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition disabled:opacity-40 ${
              relay.globalMute
                ? 'border-[#F04483]/60 bg-[#F04483]/20 text-[#F04483]'
                : 'border-white/15 bg-white/5 text-slate-200 hover:bg-white/10'
            }`}
          >
            {relay.globalMute ? <VolumeX className="h-3.5 w-3.5" /> : <Volume2 className="h-3.5 w-3.5" />}
            {relay.globalMute ? 'Global Mute: ON' : 'Global Mute: OFF'}
          </button>
        </div>
      </div>

      {/* Recent Activity & Fleet Summary */}
      <div className="grid grid-cols-1 gap-5 lg:grid-cols-2">
        <div className="card-surface p-5">
          <div className="flex items-center justify-between">
            <h3 className="text-sm font-semibold text-white">Bot Fleet Snapshot (13 Slots)</h3>
            <button
              type="button"
              onClick={() => onNavigate('bots')}
              className="text-xs font-medium text-[#398BE8] hover:underline"
            >
              Manage Bots →
            </button>
          </div>
          <div className="mt-3 divide-y divide-white/5 max-h-72 overflow-y-auto pr-1">
            {bots.map((b) => (
              <div key={b.id} className="flex items-center justify-between py-2 text-xs">
                <div className="min-w-0">
                  <span className="font-medium text-white">{b.displayName}</span>
                  <span className="ml-2 font-mono text-[11px] text-slate-400">
                    ({b.discordUsername})
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-slate-400">
                  #{b.assignedChannelName ?? 'none'}
                </span>
              </div>
            ))}
          </div>
        </div>

        <div className="card-surface p-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="h-4 w-4 text-[#398BE8]" />
              <h3 className="text-sm font-semibold text-white">Recent Activity</h3>
            </div>
            <button
              type="button"
              onClick={() => onNavigate('logs')}
              className="text-xs font-medium text-[#398BE8] hover:underline"
            >
              All Logs →
            </button>
          </div>
          <div className="mt-3 space-y-2 max-h-72 overflow-y-auto pr-1">
            {logs.slice(0, 8).map((log) => (
              <div
                key={log.id}
                className="rounded-xl border border-white/5 bg-[#090B12]/70 px-3 py-2 text-xs"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-[11px] font-semibold text-[#398BE8]">
                    {log.action}
                  </span>
                  <span className="font-mono text-[10px] text-slate-500">
                    {new Date(log.timestamp).toLocaleTimeString()}
                  </span>
                </div>
                <p className="mt-1 text-slate-300">{log.message}</p>
              </div>
            ))}
          </div>
        </div>
      </div>
    </div>
  );
}
