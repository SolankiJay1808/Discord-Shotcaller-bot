import { useState } from 'react';
import { Hash, RefreshCw, Save, ShieldCheck } from 'lucide-react';
import { api } from '../api/client';
import { DemoBadge } from '../components/DemoBadge';
import type { DiscoveredChannelInfo, PublicBot, UserPermissions } from '../types';

interface ChannelsPageProps {
  bots: PublicBot[];
  permissions: UserPermissions;
  onAssignChannel: (payload: {
    botId: string;
    guildId: string;
    guildName: string;
    channelId: string;
    channelName: string;
  }) => Promise<void>;
  onNotify: (kind: 'info' | 'success' | 'warning' | 'error', message: string) => void;
}

export function ChannelsPage({
  bots,
  permissions,
  onAssignChannel,
  onNotify,
}: ChannelsPageProps) {
  const [editingBotId, setEditingBotId] = useState<string | null>(null);
  const [guildName, setGuildName] = useState('');
  const [guildId, setGuildId] = useState('');
  const [channelName, setChannelName] = useState('');
  const [channelId, setChannelId] = useState('');
  const [saving, setSaving] = useState(false);
  const [discovering, setDiscovering] = useState(false);
  const [discovered, setDiscovered] = useState<DiscoveredChannelInfo[]>([]);

  const startEdit = (bot: PublicBot) => {
    setEditingBotId(bot.id);
    setGuildName(bot.assignedGuildName ?? '');
    setGuildId(bot.assignedGuildId ?? '');
    setChannelName(bot.assignedChannelName ?? '');
    setChannelId(bot.assignedChannelId ?? '');
  };

  const handleDiscover = async () => {
    setDiscovering(true);
    try {
      const res = await api.discoverChannels();
      setDiscovered(res.channels);
      onNotify(res.liveAvailable ? 'success' : 'warning', res.message);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Channel discovery failed.');
    } finally {
      setDiscovering(false);
    }
  };

  const applyDiscoveredSelection = (selectedChannelId: string) => {
    const found = discovered.find((d) => d.channelId === selectedChannelId);
    if (!found) return;
    setGuildId(found.guildId);
    setGuildName(found.guildName);
    setChannelId(found.channelId);
    setChannelName(found.channelName);
  };

  const saveEdit = async (botId: string) => {
    setSaving(true);
    try {
      await onAssignChannel({
        botId,
        guildId: guildId.trim(),
        guildName: guildName.trim(),
        channelId: channelId.trim(),
        channelName: channelName.trim(),
      });
      setEditingBotId(null);
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="flex items-center gap-2.5">
            <h2 className="text-lg font-bold text-white">Channel Management</h2>
            {bots.some((b) => b.isDemo) && <DemoBadge label="DEMO SLOTS" />}
          </div>
          <p className="mt-0.5 text-xs text-slate-400">
            Assign 1 source channel and up to 12 unique destination channels. Validates Connect/Speak
            permissions when bots are online and prevents duplicate destinations.
          </p>
        </div>

        {permissions.canAssignChannels && (
          <button
            type="button"
            disabled={discovering}
            onClick={() => void handleDiscover()}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#398BE8]/40 bg-[#398BE8]/15 px-3.5 py-2 text-xs font-semibold text-[#398BE8] hover:bg-[#398BE8]/25 disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${discovering ? 'animate-spin' : ''}`} />
            {discovering ? 'Discovering...' : 'Retrieve Discord Voice Channels'}
          </button>
        )}
      </div>

      {discovered.length > 0 && (
        <div className="card-surface p-4 text-xs space-y-2">
          <div className="flex items-center gap-2 font-semibold text-[#20C997]">
            <ShieldCheck className="h-4 w-4" />
            Retrieved {discovered.length} Discord Voice Channel(s)
          </div>
          <div className="flex flex-wrap gap-2">
            {discovered.map((ch) => (
              <span
                key={`${ch.guildId}:${ch.channelId}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#090B12] px-2.5 py-1 text-[11px]"
              >
                <span className="text-white">{ch.guildName}</span> / #{ch.channelName}
                <span
                  className={`font-mono text-[10px] ${
                    ch.canConnect && ch.canSpeak ? 'text-[#20C997]' : 'text-[#EF5350]'
                  }`}
                >
                  [{ch.canConnect ? 'Connect' : 'NoConnect'} {ch.canSpeak ? 'Speak' : 'NoSpeak'}]
                </span>
              </span>
            ))}
          </div>
        </div>
      )}

      <div className="card-surface overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 bg-[#101522] text-[11px] text-slate-400 uppercase">
            <tr>
              <th className="px-4 py-3">Bot Display Name</th>
              <th className="px-4 py-3">Role</th>
              <th className="px-4 py-3">Assigned Server</th>
              <th className="px-4 py-3">Assigned Channel</th>
              <th className="px-4 py-3 text-right">Action</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {bots.map((bot) => {
              const isEditing = editingBotId === bot.id;
              return (
                <tr key={bot.id} className="hover:bg-white/[0.02]">
                  <td className="px-4 py-3 font-medium text-white">{bot.displayName}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        bot.botRole === 'shotcaller'
                          ? 'bg-[#398BE8]/15 text-[#398BE8]'
                          : 'bg-[#F04483]/15 text-[#F04483]'
                      }`}
                    >
                      {bot.botRole === 'shotcaller' ? 'SOURCE' : `SPEAKER #${bot.slotIndex}`}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-slate-300">
                    {isEditing ? (
                      <div className="space-y-1.5">
                        {discovered.length > 0 && (
                          <select
                            onChange={(e) => applyDiscoveredSelection(e.target.value)}
                            defaultValue=""
                            className="w-full rounded-lg border border-[#398BE8]/40 bg-[#090B12] px-2 py-1 text-xs text-white"
                          >
                            <option value="" disabled>
                              Pick discovered Discord channel...
                            </option>
                            {discovered.map((d) => (
                              <option key={d.channelId} value={d.channelId}>
                                {d.guildName} / #{d.channelName}
                              </option>
                            ))}
                          </select>
                        )}
                        <div className="flex gap-1.5">
                          <input
                            value={guildName}
                            onChange={(e) => setGuildName(e.target.value)}
                            placeholder="Guild Name"
                            className="w-36 rounded-lg border border-white/15 bg-[#090B12] px-2 py-1 text-xs text-white"
                          />
                          <input
                            value={guildId}
                            onChange={(e) => setGuildId(e.target.value)}
                            placeholder="Guild ID"
                            className="w-36 rounded-lg border border-white/15 bg-[#090B12] px-2 py-1 font-mono text-xs text-white"
                          />
                        </div>
                      </div>
                    ) : (
                      <span>
                        {bot.assignedGuildName}{' '}
                        <span className="font-mono text-[11px] text-slate-500">
                          ({bot.assignedGuildId})
                        </span>
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-slate-200">
                    {isEditing ? (
                      <div className="flex gap-1.5">
                        <input
                          value={channelName}
                          onChange={(e) => setChannelName(e.target.value)}
                          placeholder="Channel Name"
                          className="w-36 rounded-lg border border-white/15 bg-[#090B12] px-2 py-1 text-xs text-white"
                        />
                        <input
                          value={channelId}
                          onChange={(e) => setChannelId(e.target.value)}
                          placeholder="Channel ID"
                          className="w-36 rounded-lg border border-white/15 bg-[#090B12] px-2 py-1 font-mono text-xs text-white"
                        />
                      </div>
                    ) : (
                      <span className="inline-flex items-center gap-1">
                        <Hash className="h-3.5 w-3.5 text-slate-500" />
                        {bot.assignedChannelName}
                        <span className="font-mono text-[11px] text-slate-500">
                          ({bot.assignedChannelId})
                        </span>
                      </span>
                    )}
                  </td>
                  <td className="px-4 py-3 text-right">
                    {permissions.canAssignChannels &&
                      (isEditing ? (
                        <div className="inline-flex gap-1.5">
                          <button
                            type="button"
                            disabled={saving}
                            onClick={() => void saveEdit(bot.id)}
                            className="inline-flex items-center gap-1 rounded-lg bg-[#20C997] px-2.5 py-1 text-[11px] font-semibold text-[#090B12]"
                          >
                            <Save className="h-3 w-3" /> Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setEditingBotId(null)}
                            className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-slate-300"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => startEdit(bot)}
                          className="rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:border-[#398BE8]/50 hover:text-white"
                        >
                          Edit Assignment
                        </button>
                      ))}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
