import {
  AlertCircle,
  Headphones,
  KeyRound,
  Mic,
  Pencil,
  Play,
  Radio,
  RefreshCw,
  Server,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { PublicBot } from '../types';
import { ConnectionStatePill, DemoBadge } from './DemoBadge';

interface BotCardProps {
  bot: PublicBot;
  selected: boolean;
  canSelect: boolean;
  canEditDisplayName: boolean;
  canOperateBots: boolean;
  canManageSecrets: boolean;
  onToggleSelect: (botId: string) => void;
  onEditName: (bot: PublicBot) => void;
  onOpenTokenModal: (bot: PublicBot) => void;
  onBotAction: (
    botId: string,
    action: 'start' | 'stop' | 'restart' | 'reconnect' | 'mute' | 'unmute',
  ) => Promise<void>;
  onOpenDetails: (bot: PublicBot) => void;
}

export function BotCard({
  bot,
  selected,
  canSelect,
  canEditDisplayName,
  canOperateBots,
  canManageSecrets,
  onToggleSelect,
  onEditName,
  onOpenTokenModal,
  onBotAction,
  onOpenDetails,
}: BotCardProps) {
  const isShotcaller = bot.botRole === 'shotcaller';

  return (
    <div
      className={`card-surface flex flex-col justify-between p-4 ${
        isShotcaller ? 'border-[#398BE8]/35 bg-linear-to-br from-[#171E2B] to-[#131A29]' : ''
      } ${selected ? 'ring-1 ring-[#398BE8]' : ''}`}
    >
      <div>
        <div className="flex items-start justify-between gap-2">
          <div className="flex items-center gap-2.5 min-w-0">
            {canSelect && (
              <input
                type="checkbox"
                checked={selected}
                onChange={() => onToggleSelect(bot.id)}
                className="h-3.5 w-3.5 shrink-0 accent-[#398BE8]"
                aria-label={`Select ${bot.displayName}`}
              />
            )}
            <div
              className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                isShotcaller
                  ? 'bg-[#398BE8]/15 text-[#398BE8]'
                  : 'bg-[#F04483]/12 text-[#F04483]'
              }`}
            >
              {isShotcaller ? <Mic className="h-4 w-4" /> : <Radio className="h-4 w-4" />}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="truncate text-sm font-semibold text-white">{bot.displayName}</span>
                {bot.isDemo && <DemoBadge label="DEMO" />}
                {!bot.enabled && (
                  <span className="rounded bg-slate-600/30 px-1.5 py-0.5 text-[10px] text-slate-300">
                    DISABLED
                  </span>
                )}
              </div>
              <p className="truncate text-xs text-slate-400">
                Discord: <span className="font-mono text-slate-300">{bot.discordUsername}</span>
              </p>
            </div>
          </div>

          {canEditDisplayName && (
            <button
              type="button"
              onClick={() => onEditName(bot)}
              className="inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[11px] font-medium text-slate-200 transition hover:border-[#398BE8]/50 hover:bg-[#398BE8]/15 hover:text-white"
              title="Edit local dashboard Display Name"
            >
              <Pencil className="h-3 w-3" />
              Edit Name
            </button>
          )}
        </div>

        <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
          <ConnectionStatePill state={bot.connectionState} isDemo={bot.isDemo} />
          <span className="text-[11px] font-mono text-slate-400">ID: {bot.discordUserId}</span>
        </div>

        {bot.lastError && (
          <div className="mt-2.5 flex items-start gap-1.5 rounded-xl border border-[#EF5350]/35 bg-[#EF5350]/10 px-2.5 py-1.5 text-[11px] text-[#EF5350]">
            <AlertCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
            <span className="line-clamp-2">{bot.lastError}</span>
          </div>
        )}

        <div className="mt-3 space-y-1.5 rounded-xl bg-[#090B12]/70 p-2.5 text-xs">
          <div className="flex items-center justify-between gap-2 text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <Server className="h-3.5 w-3.5 text-slate-500" />
              Server / Channel
            </span>
            <span className="truncate font-medium text-slate-200">
              {bot.assignedGuildName ?? 'Unassigned'} / #{bot.assignedChannelName ?? 'none'}
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              {bot.isMuted ? (
                <VolumeX className="h-3.5 w-3.5 text-[#EF5350]" />
              ) : (
                <Volume2 className="h-3.5 w-3.5 text-[#20C997]" />
              )}
              Volume &amp; Token
            </span>
            <span className="font-mono text-slate-200">
              {bot.volume}% {bot.isMuted ? '(Muted)' : ''} •{' '}
              <span className={bot.hasToken ? 'text-[#20C997]' : 'text-[#F5A623]'}>
                {bot.hasToken ? 'Token Set' : 'No Token'}
              </span>
            </span>
          </div>
          <div className="flex items-center justify-between gap-2 text-slate-400">
            <span className="inline-flex items-center gap-1.5">
              <Headphones className="h-3.5 w-3.5 text-slate-500" />
              Last Connected
            </span>
            <span className="font-mono text-slate-300">
              {bot.lastConnectedAt ? new Date(bot.lastConnectedAt).toLocaleTimeString() : 'Never'}
            </span>
          </div>
        </div>
      </div>

      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-2.5">
        <div className="flex items-center gap-1">
          {canOperateBots && (
            <>
              <button
                type="button"
                onClick={() => void onBotAction(bot.id, 'start')}
                className="rounded-lg bg-[#20C997]/15 p-1.5 text-[#20C997] hover:bg-[#20C997]/25"
                title="Start Bot"
              >
                <Play className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void onBotAction(bot.id, 'stop')}
                className="rounded-lg bg-[#EF5350]/15 p-1.5 text-[#EF5350] hover:bg-[#EF5350]/25"
                title="Stop Bot"
              >
                <Square className="h-3.5 w-3.5" />
              </button>
              <button
                type="button"
                onClick={() => void onBotAction(bot.id, 'reconnect')}
                className="rounded-lg bg-[#398BE8]/15 p-1.5 text-[#398BE8] hover:bg-[#398BE8]/25"
                title="Reconnect Bot"
              >
                <RefreshCw className="h-3.5 w-3.5" />
              </button>
            </>
          )}
          {canManageSecrets && (
            <button
              type="button"
              onClick={() => onOpenTokenModal(bot)}
              className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2 py-1 text-[11px] text-slate-300 hover:border-[#F5A623]/50 hover:text-white"
              title="Register / Rotate Bot Token"
            >
              <KeyRound className="h-3 w-3 text-[#F5A623]" /> Token
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => onOpenDetails(bot)}
          className="text-xs font-medium text-[#398BE8] transition hover:text-sky-300"
        >
          Details →
        </button>
      </div>
    </div>
  );
}
