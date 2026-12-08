import { useState, type FormEvent } from 'react';
import {
  ArrowLeft,
  ExternalLink,
  KeyRound,
  Pencil,
  Play,
  RefreshCw,
  RotateCw,
  ShieldAlert,
  Square,
  Volume2,
  VolumeX,
} from 'lucide-react';
import type { PublicBot } from '../types';
import { ConnectionStatePill, DemoBadge } from './DemoBadge';

interface BotDetailsPanelProps {
  bot: PublicBot;
  canEditDisplayName: boolean;
  canOperateBots: boolean;
  canManageSecrets: boolean;
  onBack: () => void;
  onEditName: (bot: PublicBot) => void;
  onOpenTokenModal: (bot: PublicBot) => void;
  onUpdateConfig: (botId: string, patch: { enabled?: boolean; volume?: number }) => Promise<void>;
  onChangeDiscordUsername: (botId: string, username: string, confirmed: boolean) => Promise<void>;
  onBotAction: (
    botId: string,
    action: 'start' | 'stop' | 'restart' | 'reconnect' | 'mute' | 'unmute',
  ) => Promise<void>;
}

export function BotDetailsPanel({
  bot,
  canEditDisplayName,
  canOperateBots,
  canManageSecrets,
  onBack,
  onEditName,
  onOpenTokenModal,
  onUpdateConfig,
  onChangeDiscordUsername,
  onBotAction,
}: BotDetailsPanelProps) {
  const [volumeDraft, setVolumeDraft] = useState(bot.volume);
  const [busy, setBusy] = useState(false);
  const [newDiscordUsername, setNewDiscordUsername] = useState('');
  const [confirmDiscordRename, setConfirmDiscordRename] = useState(false);
  const [usernameError, setUsernameError] = useState<string | null>(null);

  const handleSaveVolume = async () => {
    setBusy(true);
    try {
      await onUpdateConfig(bot.id, { volume: volumeDraft });
    } finally {
      setBusy(false);
    }
  };

  const handleDiscordRenameSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setUsernameError(null);
    if (!confirmDiscordRename) {
      setUsernameError('Please check the confirmation box first.');
      return;
    }
    setBusy(true);
    try {
      await onChangeDiscordUsername(bot.id, newDiscordUsername.trim(), true);
      setNewDiscordUsername('');
      setConfirmDiscordRename(false);
    } catch (err) {
      setUsernameError(err instanceof Error ? err.message : 'Failed changing Discord username.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button
          type="button"
          onClick={onBack}
          className="inline-flex items-center gap-2 rounded-xl border border-white/10 bg-[#171E2B] px-3 py-2 text-xs font-medium text-slate-200 transition hover:border-[#398BE8]/40"
        >
          <ArrowLeft className="h-4 w-4" />
          Back to All 13 Bots
        </button>

        <div className="flex items-center gap-2">
          {bot.isDemo && <DemoBadge label="DEMO DATA" />}
          <ConnectionStatePill state={bot.connectionState} isDemo={bot.isDemo} />
        </div>
      </div>

      <div className="card-surface p-6">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b border-white/10 pb-5">
          <div>
            <p className="text-xs font-semibold tracking-wider text-[#398BE8] uppercase">
              {bot.botRole === 'shotcaller'
                ? 'Central Bot Details • Shotcaller Listener (Slot 0)'
                : `Central Bot Details • Speaker Bot #${bot.slotIndex}`}
            </p>
            <div className="mt-1 flex flex-wrap items-center gap-3">
              <h2 className="text-2xl font-bold text-white">{bot.displayName}</h2>
              {canEditDisplayName && (
                <button
                  type="button"
                  onClick={() => onEditName(bot)}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-[#398BE8] px-3 py-1.5 text-xs font-semibold text-white transition hover:bg-[#398BE8]/90"
                >
                  <Pencil className="h-3.5 w-3.5" />
                  Edit Name
                </button>
              )}
              {canManageSecrets && (
                <button
                  type="button"
                  onClick={() => onOpenTokenModal(bot)}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/15 px-3 py-1.5 text-xs font-semibold text-[#F5A623] transition hover:bg-[#F5A623]/25"
                >
                  <KeyRound className="h-3.5 w-3.5" />
                  {bot.hasToken ? 'Rotate Token' : 'Register Bot Token'}
                </button>
              )}
            </div>
            <p className="mt-1 text-xs text-slate-400">
              Internal ID: <span className="font-mono text-slate-200">{bot.id}</span> • Dashboard
              Display Name is stored in SQLite and synced immediately across all views.
            </p>
          </div>

          {canOperateBots && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => void onBotAction(bot.id, 'start')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#20C997]/40 bg-[#20C997]/12 px-3 py-2 text-xs font-medium text-[#20C997] transition hover:bg-[#20C997]/20"
              >
                <Play className="h-3.5 w-3.5" /> Start
              </button>
              <button
                type="button"
                onClick={() => void onBotAction(bot.id, 'restart')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#398BE8]/40 bg-[#398BE8]/12 px-3 py-2 text-xs font-medium text-[#398BE8] transition hover:bg-[#398BE8]/20"
              >
                <RotateCw className="h-3.5 w-3.5" /> Restart
              </button>
              <button
                type="button"
                onClick={() => void onBotAction(bot.id, 'reconnect')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/12 px-3 py-2 text-xs font-medium text-[#F5A623] transition hover:bg-[#F5A623]/20"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Reconnect
              </button>
              <button
                type="button"
                onClick={() => void onBotAction(bot.id, 'stop')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#EF5350]/40 bg-[#EF5350]/12 px-3 py-2 text-xs font-medium text-[#EF5350] transition hover:bg-[#EF5350]/20"
              >
                <Square className="h-3.5 w-3.5" /> Stop
              </button>
              <button
                type="button"
                onClick={() => void onBotAction(bot.id, bot.isMuted ? 'unmute' : 'mute')}
                className="inline-flex items-center gap-1.5 rounded-xl border border-white/10 bg-white/5 px-3 py-2 text-xs font-medium text-slate-200 transition hover:bg-white/10"
              >
                {bot.isMuted ? <Volume2 className="h-3.5 w-3.5" /> : <VolumeX className="h-3.5 w-3.5" />}
                {bot.isMuted ? 'Unmute' : 'Mute'}
              </button>
            </div>
          )}
        </div>

        <div className="mt-5 grid grid-cols-1 gap-4 md:grid-cols-2">
          <div className="rounded-xl border border-white/5 bg-[#090B12]/70 p-4 space-y-2.5 text-xs">
            <h3 className="font-semibold text-slate-200">Discord Identity &amp; Assignment</h3>
            <div className="flex justify-between">
              <span className="text-slate-400">Actual Discord Username</span>
              <span className="font-mono text-white">{bot.discordUsername}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Discord User ID</span>
              <span className="font-mono text-white">{bot.discordUserId}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Assigned Server</span>
              <span className="text-white">{bot.assignedGuildName ?? 'Unassigned'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Assigned Channel</span>
              <span className="text-white">#{bot.assignedChannelName ?? 'none'}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Encrypted Token</span>
              <span className="inline-flex items-center gap-1 text-slate-300">
                <KeyRound className="h-3 w-3 text-[#F5A623]" />
                {bot.hasToken
                  ? `Stored (${bot.tokenFingerprint ?? 'encrypted'})`
                  : 'Not Configured'}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-400">Last Connection</span>
              <span className="font-mono text-slate-300">
                {bot.lastConnectedAt ? new Date(bot.lastConnectedAt).toLocaleString() : 'Never connected'}
              </span>
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="text-slate-400">Slot Enabled</span>
              <input
                type="checkbox"
                checked={bot.enabled}
                disabled={!canOperateBots}
                onChange={(e) => void onUpdateConfig(bot.id, { enabled: e.target.checked })}
                className="accent-[#20C997]"
              />
            </div>
          </div>

          <div className="rounded-xl border border-white/5 bg-[#090B12]/70 p-4 space-y-4 text-xs">
            <div>
              <h3 className="font-semibold text-slate-200">Output Volume Preference (SQLite)</h3>
              <p className="mt-0.5 text-slate-400">
                Persisted locally. Non-100% volume scaling engages PCM DSP path during voice relay.
              </p>
              <div className="mt-3 flex items-center gap-3">
                <input
                  type="range"
                  min={0}
                  max={200}
                  value={volumeDraft}
                  disabled={!canOperateBots || busy}
                  onChange={(e) => setVolumeDraft(Number(e.target.value))}
                  className="w-full accent-[#398BE8]"
                />
                <span className="w-12 text-right font-mono text-sm text-white">{volumeDraft}%</span>
                {canOperateBots && (
                  <button
                    type="button"
                    disabled={busy || volumeDraft === bot.volume}
                    onClick={() => void handleSaveVolume()}
                    className="rounded-lg bg-[#398BE8] px-3 py-1.5 text-xs font-semibold text-white hover:bg-[#398BE8]/90 disabled:opacity-40"
                  >
                    Save
                  </button>
                )}
              </div>
            </div>

            <div className="rounded-xl border border-[#F5A623]/30 bg-[#F5A623]/8 p-3 space-y-2.5">
              <div className="flex items-start gap-2">
                <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-[#F5A623]" />
                <div className="space-y-1">
                  <p className="font-medium text-white">Optional: Change Actual Discord Username</p>
                  <p className="text-slate-300">
                    Discord strictly rate-limits bot username changes (~2/hour). Prefer updating bot
                    usernames in the{' '}
                    <a
                      href="https://discord.com/developers/applications"
                      target="_blank"
                      rel="noreferrer"
                      className="inline-flex items-center gap-1 text-[#398BE8] underline underline-offset-2"
                    >
                      Discord Developer Portal <ExternalLink className="h-3 w-3" />
                    </a>
                    .
                  </p>
                </div>
              </div>

              {canManageSecrets && (
                <form onSubmit={handleDiscordRenameSubmit} className="space-y-2 pt-1">
                  <div className="flex gap-2">
                    <input
                      type="text"
                      minLength={2}
                      maxLength={32}
                      value={newDiscordUsername}
                      onChange={(e) => setNewDiscordUsername(e.target.value)}
                      placeholder="New Discord username (bot must be online)"
                      className="flex-1 rounded-lg border border-white/10 bg-[#090B12] px-2.5 py-1.5 text-xs text-white outline-none focus:border-[#F5A623]"
                    />
                    <button
                      type="submit"
                      disabled={busy || bot.connectionState !== 'online' || !newDiscordUsername.trim()}
                      className="rounded-lg bg-[#F5A623] px-3 py-1.5 text-xs font-semibold text-[#090B12] disabled:opacity-40"
                    >
                      Apply
                    </button>
                  </div>
                  <label className="flex items-center gap-2 text-[11px] text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={confirmDiscordRename}
                      onChange={(e) => setConfirmDiscordRename(e.target.checked)}
                      className="accent-[#F5A623]"
                    />
                    I confirm I want to call Discord PATCH /users/@me (2/hr rate limit)
                  </label>
                  {usernameError && <p className="text-[11px] text-[#EF5350]">{usernameError}</p>}
                </form>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
