import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  Play,
  RefreshCw,
  RotateCw,
  Search,
  Square,
  Trash2,
} from 'lucide-react';
import { BotCard } from '../components/BotCard';
import { BotDetailsPanel } from '../components/BotDetailsPanel';
import { DemoBadge } from '../components/DemoBadge';
import type { BulkProgressState, PublicBot, UserPermissions } from '../types';

interface BotsPageProps {
  bots: PublicBot[];
  bulkProgress: BulkProgressState;
  permissions: UserPermissions;
  onEditName: (bot: PublicBot) => void;
  onOpenTokenModal: (bot: PublicBot) => void;
  onUpdateConfig: (botId: string, patch: { enabled?: boolean; volume?: number }) => Promise<void>;
  onChangeDiscordUsername: (botId: string, username: string, confirmed: boolean) => Promise<void>;
  onBotAction: (
    botId: string,
    action: 'start' | 'stop' | 'restart' | 'reconnect' | 'mute' | 'unmute',
  ) => Promise<void>;
  onBulkAction: (
    action:
      | 'start-all'
      | 'stop-all'
      | 'restart-all'
      | 'start-selected'
      | 'stop-selected'
      | 'reconnect-failed',
    botIds?: string[],
  ) => Promise<void>;
  onResetAll?: () => Promise<void>;
}

export function BotsPage({
  bots,
  bulkProgress,
  permissions,
  onEditName,
  onOpenTokenModal,
  onUpdateConfig,
  onChangeDiscordUsername,
  onBotAction,
  onBulkAction,
  onResetAll,
}: BotsPageProps) {
  const [selectedBotId, setSelectedBotId] = useState<string | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [query, setQuery] = useState('');
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resetting, setResetting] = useState(false);

  const handleConfirmReset = async () => {
    if (!onResetAll) return;
    setResetting(true);
    try {
      await onResetAll();
      setConfirmingReset(false);
    } finally {
      setResetting(false);
    }
  };

  const selectedBot = useMemo(
    () => (selectedBotId ? bots.find((b) => b.id === selectedBotId) ?? null : null),
    [bots, selectedBotId],
  );

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return bots;
    return bots.filter(
      (b) =>
        b.displayName.toLowerCase().includes(q) ||
        b.discordUsername.toLowerCase().includes(q) ||
        b.discordUserId.includes(q) ||
        (b.assignedChannelName ?? '').toLowerCase().includes(q),
    );
  }, [bots, query]);

  const toggleSelect = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id],
    );
  };

  if (selectedBot) {
    return (
      <BotDetailsPanel
        bot={selectedBot}
        canEditDisplayName={permissions.canEditBotDisplayNames}
        canOperateBots={permissions.canOperateBots}
        canManageSecrets={permissions.canManageSecrets}
        onBack={() => setSelectedBotId(null)}
        onEditName={onEditName}
        onOpenTokenModal={onOpenTokenModal}
        onUpdateConfig={onUpdateConfig}
        onChangeDiscordUsername={onChangeDiscordUsername}
        onBotAction={onBotAction}
      />
    );
  }

  const shotcallerBots = filtered.filter((b) => b.botRole === 'shotcaller');
  const speakerBots = filtered.filter((b) => b.botRole === 'speaker');
  const anyDemo = bots.some((b) => b.isDemo);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-lg font-bold text-white">Bot Management (1 Shotcaller + 12 Speakers)</h2>
            {anyDemo && <DemoBadge label="PARTIAL DEMO" />}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Dashboard Display Names persist in SQLite independently of official Discord bot accounts.
          </p>
        </div>

        <div className="relative w-full sm:w-72">
          <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-slate-500" />
          <input
            type="text"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Filter by display name, ID, channel..."
            className="w-full rounded-xl border border-white/10 bg-[#101522] py-2 pr-3 pl-9 text-xs text-white outline-none focus:border-[#398BE8]"
          />
        </div>
      </div>

      {/* Bulk Lifecycle Toolbar */}
      {permissions.canOperateBots && (
        <div className="card-surface p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={bulkProgress.active}
                onClick={() => void onBulkAction('start-all')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#20C997]/15 border border-[#20C997]/40 px-3 py-1.5 text-xs font-semibold text-[#20C997] hover:bg-[#20C997]/25 disabled:opacity-40"
              >
                <Play className="h-3.5 w-3.5" /> Start All
              </button>
              <button
                type="button"
                disabled={bulkProgress.active}
                onClick={() => void onBulkAction('stop-all')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#EF5350]/15 border border-[#EF5350]/40 px-3 py-1.5 text-xs font-semibold text-[#EF5350] hover:bg-[#EF5350]/25 disabled:opacity-40"
              >
                <Square className="h-3.5 w-3.5" /> Stop All
              </button>
              <button
                type="button"
                disabled={bulkProgress.active}
                onClick={() => void onBulkAction('restart-all')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#398BE8]/15 border border-[#398BE8]/40 px-3 py-1.5 text-xs font-semibold text-[#398BE8] hover:bg-[#398BE8]/25 disabled:opacity-40"
              >
                <RotateCw className="h-3.5 w-3.5" /> Restart All
              </button>
              <button
                type="button"
                disabled={bulkProgress.active}
                onClick={() => void onBulkAction('reconnect-failed')}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#F5A623]/15 border border-[#F5A623]/40 px-3 py-1.5 text-xs font-semibold text-[#F5A623] hover:bg-[#F5A623]/25 disabled:opacity-40"
              >
                <RefreshCw className="h-3.5 w-3.5" /> Reconnect Failed
              </button>
              <div className="mx-1 hidden h-6 w-px bg-white/10 sm:block" />
              <button
                type="button"
                disabled={bulkProgress.active || selectedIds.length === 0}
                onClick={() => void onBulkAction('start-selected', selectedIds)}
                className="rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10 disabled:opacity-40"
              >
                Start Selected ({selectedIds.length})
              </button>
              <button
                type="button"
                disabled={bulkProgress.active || selectedIds.length === 0}
                onClick={() => void onBulkAction('stop-selected', selectedIds)}
                className="rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-white hover:bg-white/10 disabled:opacity-40"
              >
                Stop Selected ({selectedIds.length})
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <button
                type="button"
                onClick={() => setSelectedIds(speakerBots.map((b) => b.id))}
                className="text-slate-300 hover:text-white underline underline-offset-2"
              >
                Select 12 Speakers
              </button>
              {selectedIds.length > 0 && (
                <button
                  type="button"
                  onClick={() => setSelectedIds([])}
                  className="text-slate-400 hover:text-white"
                >
                  Clear
                </button>
              )}
              {permissions.canManageSecrets && onResetAll && !confirmingReset && (
                <button
                  type="button"
                  disabled={bulkProgress.active || resetting}
                  onClick={() => setConfirmingReset(true)}
                  className="ml-2 inline-flex items-center gap-1.5 rounded-xl border border-[#EF5350]/45 bg-[#EF5350]/12 px-3 py-1.5 text-xs font-semibold text-[#EF5350] hover:bg-[#EF5350]/20 disabled:opacity-40"
                >
                  <Trash2 className="h-3.5 w-3.5" /> Reset All Tokens &amp; Config
                </button>
              )}
            </div>
          </div>

          {confirmingReset && (
            <div className="rounded-xl border border-[#EF5350]/50 bg-[#EF5350]/10 p-3 flex flex-wrap items-center justify-between gap-3 text-xs">
              <p className="text-slate-200">
                <strong className="text-[#EF5350]">Confirm Full Reset:</strong> This stops all bots
                and the relay, deletes all 13 bot tokens, OAuth/guild secrets, role mappings, and
                channel assignments, and restores default settings.
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => void handleConfirmReset()}
                  className="rounded-lg bg-[#EF5350] px-3 py-1.5 font-semibold text-white hover:bg-[#EF5350]/90 disabled:opacity-50"
                >
                  {resetting ? 'Resetting...' : 'Yes, Reset Everything'}
                </button>
                <button
                  type="button"
                  disabled={resetting}
                  onClick={() => setConfirmingReset(false)}
                  className="rounded-lg border border-white/15 bg-white/5 px-3 py-1.5 text-slate-200 hover:bg-white/10"
                >
                  Cancel
                </button>
              </div>
            </div>
          )}

          {bulkProgress.total > 0 && (
            <div className="rounded-xl border border-white/10 bg-[#090B12]/70 p-3 text-xs space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-white">
                  Bulk Operation ({bulkProgress.action}): {bulkProgress.completed}/{bulkProgress.total}{' '}
                  {bulkProgress.active ? '(In Progress...)' : '(Complete)'}
                </span>
                <span className="font-mono text-slate-300">
                  <span className="text-[#20C997]">{bulkProgress.succeeded} ok</span> •{' '}
                  <span className="text-[#EF5350]">{bulkProgress.failed} failed</span>
                </span>
              </div>
              <div className="h-1.5 w-full overflow-hidden rounded-full bg-white/10">
                <div
                  className="h-full bg-[#398BE8] transition-all"
                  style={{
                    width: `${Math.round((bulkProgress.completed / Math.max(1, bulkProgress.total)) * 100)}%`,
                  }}
                />
              </div>
              {bulkProgress.errors.length > 0 && (
                <div className="max-h-24 overflow-y-auto space-y-1 pt-1 text-[11px] text-[#EF5350]">
                  {bulkProgress.errors.map((e) => (
                    <div key={e.botId} className="flex items-center gap-1.5">
                      <AlertTriangle className="h-3 w-3 shrink-0" />
                      <span>
                        <strong>{e.displayName}:</strong> {e.error}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {shotcallerBots.length > 0 && (
        <section className="space-y-3">
          <h3 className="text-xs font-semibold tracking-wider text-[#398BE8] uppercase">
            Shotcaller Listener Bot (Slot 0)
          </h3>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
            {shotcallerBots.map((bot) => (
              <BotCard
                key={bot.id}
                bot={bot}
                selected={selectedIds.includes(bot.id)}
                canSelect={permissions.canOperateBots}
                canEditDisplayName={permissions.canEditBotDisplayNames}
                canOperateBots={permissions.canOperateBots}
                canManageSecrets={permissions.canManageSecrets}
                onToggleSelect={toggleSelect}
                onEditName={onEditName}
                onOpenTokenModal={onOpenTokenModal}
                onBotAction={onBotAction}
                onOpenDetails={(b) => setSelectedBotId(b.id)}
              />
            ))}
          </div>
        </section>
      )}

      <section className="space-y-3">
        <h3 className="text-xs font-semibold tracking-wider text-[#F04483] uppercase">
          Speaker Output Bots (Slots 1–12)
        </h3>
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
          {speakerBots.map((bot) => (
            <BotCard
              key={bot.id}
              bot={bot}
              selected={selectedIds.includes(bot.id)}
              canSelect={permissions.canOperateBots}
              canEditDisplayName={permissions.canEditBotDisplayNames}
              canOperateBots={permissions.canOperateBots}
              canManageSecrets={permissions.canManageSecrets}
              onToggleSelect={toggleSelect}
              onEditName={onEditName}
              onOpenTokenModal={onOpenTokenModal}
              onBotAction={onBotAction}
              onOpenDetails={(b) => setSelectedBotId(b.id)}
            />
          ))}
        </div>
      </section>
    </div>
  );
}
