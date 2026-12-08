import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  KeyRound,
  Lock,
  Plus,
  RefreshCw,
  Save,
  Shield,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api } from '../api/client';
import type {
  AccessGroup,
  DiscordGuildRole,
  DiscordRoleMapping,
  DuplicateDisplayNamePolicy,
  HandoverPolicy,
  PublicOAuthConfigStatus,
  RelaySettings,
  UserPermissions,
} from '../types';

interface SettingsPageProps {
  settings: RelaySettings;
  permissions: UserPermissions;
  onSaveSettings: (patch: Partial<RelaySettings>) => Promise<void>;
  onResetAll?: () => Promise<void>;
  onNotify: (kind: 'info' | 'success' | 'warning' | 'error', message: string) => void;
}

const ACCESS_GROUPS: Array<{ value: AccessGroup; label: string }> = [
  { value: 'SHOTCALLER', label: 'Shotcaller' },
  { value: 'ASSISTANT_SHOTCALLER', label: 'Assistant Shotcaller' },
  { value: 'BOT_OPERATOR', label: 'Bot Operator' },
];

function formatRoleColor(colorInt: number): string {
  if (!colorInt) return '#64748B';
  return `#${colorInt.toString(16).padStart(6, '0')}`;
}

export function SettingsPage({
  settings,
  permissions,
  onSaveSettings,
  onResetAll,
  onNotify,
}: SettingsPageProps) {
  const [relayMode, setRelayMode] = useState(settings.relayMode);
  const [autoReconnect, setAutoReconnect] = useState(settings.autoReconnect);
  const [globalMute, setGlobalMute] = useState(settings.globalMute);
  const [activeSourceChannelId, setActiveSourceChannelId] = useState(
    settings.activeSourceChannelId ?? '',
  );
  const [activeShotcallerUserId, setActiveShotcallerUserId] = useState(
    settings.activeShotcallerUserId ?? '',
  );
  const [allowMultipleShotcallers, setAllowMultipleShotcallers] = useState(
    settings.allowMultipleShotcallers,
  );
  const [allowOperatorVoiceTransmission, setAllowOperatorVoiceTransmission] = useState(
    settings.allowOperatorVoiceTransmission,
  );
  const [requireDiscordRoleVerification, setRequireDiscordRoleVerification] = useState(
    settings.requireDiscordRoleVerification,
  );
  const [allowAssistantShotcaller, setAllowAssistantShotcaller] = useState(
    settings.allowAssistantShotcaller,
  );
  const [handoverPolicy, setHandoverPolicy] = useState<HandoverPolicy>(settings.handoverPolicy);
  const [duplicateDisplayNamePolicy, setDuplicateDisplayNamePolicy] =
    useState<DuplicateDisplayNamePolicy>(settings.duplicateDisplayNamePolicy);
  const [savingSettings, setSavingSettings] = useState(false);

  // Discord OAuth & Role Assignment state (Super Admin only)
  const [oauthStatus, setOAuthStatus] = useState<PublicOAuthConfigStatus | null>(null);
  const [clientId, setClientId] = useState('');
  const [clientSecret, setClientSecret] = useState('');
  const [redirectUri, setRedirectUri] = useState('http://127.0.0.1:3001/api/auth/discord/callback');
  const [guildBotToken, setGuildBotToken] = useState('');
  const [guildId, setGuildId] = useState(settings.configuredGuildId ?? '');
  const [guildName, setGuildName] = useState(settings.configuredGuildName ?? '');
  const [guildRoles, setGuildRoles] = useState<DiscordGuildRole[]>([]);
  const [mappings, setMappings] = useState<DiscordRoleMapping[]>([]);
  const [selectedRoleId, setSelectedRoleId] = useState('');
  const [selectedAccessGroup, setSelectedAccessGroup] = useState<AccessGroup>('SHOTCALLER');
  const [savingOAuth, setSavingOAuth] = useState(false);
  const [fetchingRoles, setFetchingRoles] = useState(false);
  const [confirmingReset, setConfirmingReset] = useState(false);
  const [resettingAll, setResettingAll] = useState(false);

  useEffect(() => {
    setRelayMode(settings.relayMode);
    setAutoReconnect(settings.autoReconnect);
    setGlobalMute(settings.globalMute);
    setActiveSourceChannelId(settings.activeSourceChannelId ?? '');
    setActiveShotcallerUserId(settings.activeShotcallerUserId ?? '');
    setAllowMultipleShotcallers(settings.allowMultipleShotcallers);
    setAllowOperatorVoiceTransmission(settings.allowOperatorVoiceTransmission);
    setRequireDiscordRoleVerification(settings.requireDiscordRoleVerification);
    setAllowAssistantShotcaller(settings.allowAssistantShotcaller);
    setHandoverPolicy(settings.handoverPolicy);
    setDuplicateDisplayNamePolicy(settings.duplicateDisplayNamePolicy);
    setGuildId(settings.configuredGuildId ?? '');
    setGuildName(settings.configuredGuildName ?? '');
  }, [settings]);

  const loadRoleAssignmentData = useCallback(async () => {
    if (!permissions.canManageRoleMappings) return;
    try {
      const [cfgRes, mapRes] = await Promise.all([api.getOAuthConfig(), api.listRoleMappings()]);
      setOAuthStatus(cfgRes.config);
      setClientId(cfgRes.config.clientId);
      setRedirectUri(cfgRes.config.redirectUri);
      if (cfgRes.config.configuredGuildId) {
        setGuildId(cfgRes.config.configuredGuildId);
        setGuildName(cfgRes.config.configuredGuildName ?? '');
        const rolesRes = await api.listGuildRoles(cfgRes.config.configuredGuildId);
        setGuildRoles(rolesRes.roles);
        if (rolesRes.roles[0]) {
          setSelectedRoleId(rolesRes.roles[0].roleId);
        }
      }
      setMappings(mapRes.mappings);
    } catch {
      // Non-admin or initial load fallback
    }
  }, [permissions.canManageRoleMappings]);

  useEffect(() => {
    void loadRoleAssignmentData();
  }, [loadRoleAssignmentData]);

  const handleSaveGeneral = async (e: FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    try {
      await onSaveSettings({
        relayMode,
        autoReconnect,
        globalMute,
        activeSourceChannelId: activeSourceChannelId.trim() || null,
        activeShotcallerUserId: activeShotcallerUserId.trim() || null,
        allowMultipleShotcallers,
        allowOperatorVoiceTransmission,
        requireDiscordRoleVerification,
        allowAssistantShotcaller,
        handoverPolicy,
        duplicateDisplayNamePolicy,
      });
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSaveOAuth = async (e: FormEvent) => {
    e.preventDefault();
    setSavingOAuth(true);
    try {
      const res = await api.saveOAuthConfig({
        clientId: clientId.trim(),
        clientSecret: clientSecret.trim() || undefined,
        redirectUri: redirectUri.trim(),
        guildBotToken: guildBotToken.trim() || undefined,
        configuredGuildId: guildId.trim() || null,
        configuredGuildName: guildName.trim() || null,
      });
      setOAuthStatus(res.config);
      setClientSecret('');
      setGuildBotToken('');
      onNotify(
        'success',
        'Saved encrypted Discord OAuth2 & guild lookup secrets on the backend.',
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed saving OAuth config.');
    } finally {
      setSavingOAuth(false);
    }
  };

  const handleFetchGuildRoles = async () => {
    const trimmedGuildId = guildId.trim();
    if (!trimmedGuildId) {
      onNotify('warning', 'Enter a Discord Server (Guild) ID first.');
      return;
    }
    setFetchingRoles(true);
    try {
      // Save unsaved OAuth/Guild Token inputs first if the user entered them before clicking Retrieve
      if (guildBotToken.trim() || (clientId.trim() && redirectUri.trim())) {
        const saved = await api.saveOAuthConfig({
          clientId: clientId.trim() || oauthStatus?.clientId || 'pending-client-id',
          clientSecret: clientSecret.trim() || undefined,
          redirectUri:
            redirectUri.trim() ||
            oauthStatus?.redirectUri ||
            'http://localhost:5173/api/auth/discord/callback',
          guildBotToken: guildBotToken.trim() || undefined,
          configuredGuildId: trimmedGuildId,
          configuredGuildName: guildName.trim() || null,
        });
        setOAuthStatus(saved.config);
        setClientSecret('');
        setGuildBotToken('');
      }
      const res = await api.fetchGuildRoles(trimmedGuildId);
      setGuildName(res.guild.name);
      setGuildRoles(res.roles);
      if (res.roles[0]) {
        setSelectedRoleId(res.roles[0].roleId);
      }
      onNotify('success', `Retrieved ${res.roles.length} roles from "${res.guild.name}".`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed retrieving Discord roles.');
    } finally {
      setFetchingRoles(false);
    }
  };

  const handleAddMapping = async () => {
    const targetGuildId = guildId.trim();
    const role = guildRoles.find((r) => r.roleId === selectedRoleId);
    if (!targetGuildId || !role) {
      onNotify('warning', 'Retrieve and select a Discord role first.');
      return;
    }
    try {
      const res = await api.saveRoleMapping({
        guildId: targetGuildId,
        roleId: role.roleId,
        roleName: role.name,
        accessGroup: selectedAccessGroup,
        enabled: true,
      });
      setMappings((prev) => {
        const withoutDup = prev.filter((m) => m.id !== res.mapping.id);
        return [...withoutDup, res.mapping];
      });
      onNotify(
        'success',
        `Assigned Discord role "${role.name}" to ${selectedAccessGroup} in SQLite.`,
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed saving role mapping.');
    }
  };

  const handleToggleMapping = async (mapping: DiscordRoleMapping) => {
    try {
      const res = await api.toggleRoleMapping(mapping.id, !mapping.enabled);
      setMappings((prev) => prev.map((m) => (m.id === res.mapping.id ? res.mapping : m)));
      onNotify(
        'info',
        `${res.mapping.enabled ? 'Enabled' : 'Disabled'} mapping "${res.mapping.roleName}".`,
      );
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed toggling role mapping.');
    }
  };

  const handleDeleteMapping = async (id: string) => {
    try {
      await api.deleteRoleMapping(id);
      setMappings((prev) => prev.filter((m) => m.id !== id));
      onNotify('warning', 'Removed Discord role mapping from SQLite.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed deleting role mapping.');
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h2 className="text-lg font-bold text-white">Settings &amp; Discord Role Assignment</h2>
        <p className="mt-0.5 text-xs text-slate-400">
          Configure Discord OAuth2, map Discord server roles to access groups, and enforce voice
          security policies in SQLite.
        </p>
      </div>

      {/* Section 1: Discord OAuth2 & Role Assignment (Super Admin Only) */}
      {permissions.canManageRoleMappings ? (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
          <form onSubmit={handleSaveOAuth} className="card-surface p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#398BE8] uppercase">
                <KeyRound className="h-4 w-4" /> Discord OAuth2 &amp; Guild Lookup
              </div>
              <span
                className={`rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                  oauthStatus?.configured
                    ? 'bg-[#20C997]/15 text-[#20C997]'
                    : 'bg-[#F5A623]/15 text-[#F5A623]'
                }`}
              >
                {oauthStatus?.configured ? 'OAuth Configured' : 'OAuth Pending'}
              </span>
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Discord OAuth2 Client ID
                </label>
                <input
                  type="text"
                  value={clientId}
                  onChange={(e) => setClientId(e.target.value)}
                  placeholder="Application Client ID"
                  className="mt-1 w-full rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 font-mono text-xs text-white outline-none focus:border-[#398BE8]"
                  required
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">
                  OAuth2 Client Secret{' '}
                  {oauthStatus?.hasClientSecret && (
                    <span className="text-[#20C997]">(Stored on backend)</span>
                  )}
                </label>
                <input
                  type="password"
                  value={clientSecret}
                  onChange={(e) => setClientSecret(e.target.value)}
                  placeholder={
                    oauthStatus?.hasClientSecret
                      ? '•••••••• (leave blank to keep)'
                      : 'Enter Client Secret'
                  }
                  className="mt-1 w-full rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 font-mono text-xs text-white outline-none focus:border-[#398BE8]"
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-300">
                Validated Localhost Redirect URI
              </label>
              <input
                type="url"
                value={redirectUri}
                onChange={(e) => setRedirectUri(e.target.value)}
                className="mt-1 w-full rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 font-mono text-xs text-white outline-none focus:border-[#398BE8]"
                required
              />
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Discord Server (Guild) ID
                </label>
                <input
                  type="text"
                  value={guildId}
                  onChange={(e) => setGuildId(e.target.value)}
                  placeholder="e.g. 123456789012345678"
                  className="mt-1 w-full rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 font-mono text-xs text-white outline-none focus:border-[#398BE8]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-300">
                  Guild Lookup Bot Token{' '}
                  {oauthStatus?.hasGuildBotToken && (
                    <span className="text-[#20C997]">(Stored on backend)</span>
                  )}
                </label>
                <input
                  type="password"
                  value={guildBotToken}
                  onChange={(e) => setGuildBotToken(e.target.value)}
                  placeholder={
                    oauthStatus?.hasGuildBotToken
                      ? '•••••••• (leave blank to keep)'
                      : 'Official Bot Token'
                  }
                  className="mt-1 w-full rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 font-mono text-xs text-white outline-none focus:border-[#398BE8]"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 pt-1">
              <button
                type="submit"
                disabled={savingOAuth}
                className="inline-flex items-center gap-1.5 rounded-xl bg-[#398BE8] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#398BE8]/90 disabled:opacity-50"
              >
                <Save className="h-3.5 w-3.5" />
                {savingOAuth ? 'Saving...' : 'Save OAuth & Bot Config'}
              </button>
              <button
                type="button"
                disabled={fetchingRoles}
                onClick={() => void handleFetchGuildRoles()}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#20C997]/40 bg-[#20C997]/15 px-4 py-2 text-xs font-semibold text-[#20C997] transition hover:bg-[#20C997]/25 disabled:opacity-50"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${fetchingRoles ? 'animate-spin' : ''}`} />
                {fetchingRoles ? 'Fetching...' : 'Retrieve Server Roles'}
              </button>
            </div>
          </form>

          {/* Discord Role Assignment */}
          <div className="card-surface p-6 space-y-4">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F04483] uppercase">
                <Shield className="h-4 w-4" /> Settings → Discord Role Assignment
              </div>
              {guildName && (
                <span className="text-xs text-slate-300">
                  Server: <strong className="text-white">{guildName}</strong>
                </span>
              )}
            </div>

            <p className="text-xs text-slate-400">
              Assign multiple Discord roles to access groups. Users holding multiple assigned roles
              receive the union of those permissions, subject to policy settings below.
            </p>

            <div className="flex flex-wrap gap-2">
              <select
                value={selectedRoleId}
                onChange={(e) => setSelectedRoleId(e.target.value)}
                className="min-w-44 flex-1 rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 text-xs text-white outline-none"
              >
                {guildRoles.length === 0 ? (
                  <option value="">No guild roles retrieved yet</option>
                ) : (
                  guildRoles.map((r) => (
                    <option key={r.roleId} value={r.roleId}>
                      {r.name} ({r.roleId})
                    </option>
                  ))
                )}
              </select>

              <select
                value={selectedAccessGroup}
                onChange={(e) => setSelectedAccessGroup(e.target.value as AccessGroup)}
                className="rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 text-xs text-white outline-none"
              >
                {ACCESS_GROUPS.map((g) => (
                  <option key={g.value} value={g.value}>
                    {g.label}
                  </option>
                ))}
              </select>

              <button
                type="button"
                onClick={() => void handleAddMapping()}
                disabled={guildRoles.length === 0}
                className="inline-flex items-center gap-1 rounded-xl bg-[#F04483] px-3.5 py-2 text-xs font-semibold text-white transition hover:bg-[#F04483]/90 disabled:opacity-40"
              >
                <Plus className="h-3.5 w-3.5" /> Assign Role
              </button>
            </div>

            {/* Saved Mappings */}
            <div className="space-y-2 max-h-44 overflow-y-auto pr-1">
              {mappings.length === 0 ? (
                <p className="rounded-xl border border-white/5 bg-[#090B12]/70 p-3 text-xs text-slate-400">
                  No Discord role mappings configured yet.
                </p>
              ) : (
                mappings.map((m) => (
                  <div
                    key={m.id}
                    className="flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#090B12]/70 px-3 py-2 text-xs"
                  >
                    <div className="min-w-0">
                      <span className="font-medium text-white">{m.roleName}</span>
                      <span className="ml-2 font-mono text-[10px] text-slate-400">{m.roleId}</span>
                      <span className="ml-2 rounded bg-[#398BE8]/15 px-1.5 py-0.5 text-[10px] font-semibold text-[#398BE8]">
                        {m.accessGroup}
                      </span>
                    </div>
                    <div className="flex items-center gap-1.5 shrink-0">
                      <button
                        type="button"
                        onClick={() => void handleToggleMapping(m)}
                        className={`rounded-lg px-2 py-1 text-[10px] font-semibold ${
                          m.enabled
                            ? 'bg-[#20C997]/15 text-[#20C997]'
                            : 'bg-slate-500/20 text-slate-400'
                        }`}
                      >
                        {m.enabled ? 'Enabled' : 'Disabled'}
                      </button>
                      <button
                        type="button"
                        onClick={() => void handleDeleteMapping(m.id)}
                        className="rounded-lg p-1 text-slate-400 hover:bg-[#EF5350]/15 hover:text-[#EF5350]"
                        aria-label="Remove role mapping"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            {/* Retrieved Role Metadata Preview */}
            {guildRoles.length > 0 && (
              <div className="rounded-xl border border-white/5 bg-[#090B12]/70 p-3">
                <p className="text-[11px] font-semibold text-slate-300 mb-2">
                  Retrieved Guild Roles Metadata ({guildRoles.length})
                </p>
                <div className="max-h-36 overflow-y-auto space-y-1 text-[11px]">
                  {guildRoles.map((r) => (
                    <div
                      key={r.roleId}
                      className="flex items-center justify-between gap-2 border-b border-white/5 py-1 last:border-0"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className="h-2.5 w-2.5 shrink-0 rounded-full"
                          style={{ backgroundColor: formatRoleColor(r.color) }}
                        />
                        <span className="truncate text-slate-200">{r.name}</span>
                      </div>
                      <div className="flex items-center gap-2 shrink-0 font-mono text-[10px] text-slate-400">
                        <span>pos:{r.position}</span>
                        {r.managed && <span className="text-[#F5A623]">managed</span>}
                        <span>{r.roleId}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="card-surface p-4 text-xs text-slate-400">
          Only <strong className="text-white">Super Admins</strong> can view or modify Discord OAuth2
          settings and server role assignments.
        </div>
      )}

      {/* Section 2: Security Policy & Relay Settings */}
      <form onSubmit={handleSaveGeneral} className="card-surface p-6 space-y-5 max-w-3xl">
        <h3 className="text-sm font-semibold text-white">
          Security Policies, Handover &amp; Audio Pipeline Settings
        </h3>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="relay-mode" className="block text-xs font-medium text-slate-300">
              Audio Forwarding Pipeline Mode
            </label>
            <select
              id="relay-mode"
              disabled={!permissions.canManageSettings}
              value={relayMode}
              onChange={(e) => setRelayMode(e.target.value as RelaySettings['relayMode'])}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#090B12] px-3.5 py-2.5 text-xs text-white outline-none focus:border-[#398BE8] disabled:opacity-50"
            >
              <option value="opus-passthrough">opus-passthrough (Recommended)</option>
              <option value="opus-player">opus-player (StreamType.Opus AudioPlayer)</option>
              <option value="decode-reencode">decode-reencode (PCM DSP fallback)</option>
            </select>
          </div>

          <div>
            <label htmlFor="handover-policy" className="block text-xs font-medium text-slate-300">
              Assistant Shotcaller Handover Policy
            </label>
            <select
              id="handover-policy"
              disabled={!permissions.canManageSettings}
              value={handoverPolicy}
              onChange={(e) => setHandoverPolicy(e.target.value as HandoverPolicy)}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#090B12] px-3.5 py-2.5 text-xs text-white outline-none focus:border-[#398BE8] disabled:opacity-50"
            >
              <option value="super_admin_or_shotcaller_approval">
                Super Admin or Active Shotcaller Approval
              </option>
              <option value="automatic_request">Automatic on Handover Request</option>
              <option value="manual_only">Manual Super Admin Assignment Only</option>
            </select>
          </div>

          <div>
            <label htmlFor="dup-name-policy" className="block text-xs font-medium text-slate-300">
              Duplicate Dashboard Display Name Policy
            </label>
            <select
              id="dup-name-policy"
              disabled={!permissions.canManageSettings}
              value={duplicateDisplayNamePolicy}
              onChange={(e) =>
                setDuplicateDisplayNamePolicy(e.target.value as DuplicateDisplayNamePolicy)
              }
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#090B12] px-3.5 py-2.5 text-xs text-white outline-none focus:border-[#398BE8] disabled:opacity-50"
            >
              <option value="warn">Warn administrator but allow (Default)</option>
              <option value="block">Block duplicate Display Names (409)</option>
              <option value="allow">Allow silently (internal IDs remain unique)</option>
            </select>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
          <div>
            <label htmlFor="source-ch-id" className="block text-xs font-medium text-slate-300">
              Active Source Voice Channel ID
            </label>
            <input
              id="source-ch-id"
              type="text"
              disabled={!permissions.canManageSettings}
              value={activeSourceChannelId}
              onChange={(e) => setActiveSourceChannelId(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#090B12] px-3.5 py-2.5 font-mono text-xs text-white outline-none focus:border-[#398BE8] disabled:opacity-50"
            />
          </div>
          <div>
            <label htmlFor="shotcaller-uid" className="block text-xs font-medium text-slate-300">
              Active Shotcaller Discord User ID
            </label>
            <input
              id="shotcaller-uid"
              type="text"
              disabled={!permissions.canManageSettings}
              value={activeShotcallerUserId}
              onChange={(e) => setActiveShotcallerUserId(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#090B12] px-3.5 py-2.5 font-mono text-xs text-white outline-none focus:border-[#398BE8] disabled:opacity-50"
            />
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 pt-1 text-xs text-slate-300">
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              disabled={!permissions.canManageSettings}
              checked={requireDiscordRoleVerification}
              onChange={(e) => setRequireDiscordRoleVerification(e.target.checked)}
              className="accent-[#398BE8]"
            />
            Require Discord role/guild verification (Default ON)
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              disabled={!permissions.canManageSettings}
              checked={allowMultipleShotcallers}
              onChange={(e) => setAllowMultipleShotcallers(e.target.checked)}
              className="accent-[#398BE8]"
            />
            Allow multiple concurrent Shotcallers (Default OFF)
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              disabled={!permissions.canManageSettings}
              checked={allowOperatorVoiceTransmission}
              onChange={(e) => setAllowOperatorVoiceTransmission(e.target.checked)}
              className="accent-[#398BE8]"
            />
            Allow Bot Operator voice transmission (Default OFF)
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              disabled={!permissions.canManageSettings}
              checked={allowAssistantShotcaller}
              onChange={(e) => setAllowAssistantShotcaller(e.target.checked)}
              className="accent-[#398BE8]"
            />
            Enable Assistant Shotcaller handover role
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              disabled={!permissions.canManageSettings}
              checked={autoReconnect}
              onChange={(e) => setAutoReconnect(e.target.checked)}
              className="accent-[#398BE8]"
            />
            Automatic voice disconnect recovery
          </label>
          <label className="flex items-center gap-2.5 cursor-pointer">
            <input
              type="checkbox"
              disabled={!permissions.canManageSettings}
              checked={globalMute}
              onChange={(e) => setGlobalMute(e.target.checked)}
              className="accent-[#F04483]"
            />
            Global Mute all 12 Speaker outputs
          </label>
        </div>

        {permissions.canManageSettings && (
          <div className="pt-2">
            <button
              type="submit"
              disabled={savingSettings}
              className="inline-flex items-center gap-2 rounded-xl bg-[#398BE8] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#398BE8]/90 disabled:opacity-50"
            >
              <Save className="h-3.5 w-3.5" />
              {savingSettings ? 'Saving...' : 'Save Settings to SQLite'}
            </button>
          </div>
        )}
      </form>

      <div className="card-surface p-5 max-w-3xl">
        <div className="flex items-start gap-3 text-xs">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#20C997]" />
          <div className="space-y-1">
            <p className="font-semibold text-white flex items-center gap-1.5">
              <Lock className="h-3.5 w-3.5 text-[#398BE8]" />
              Secret &amp; Token Isolation Policy
            </p>
            <p className="text-slate-400">
              Discord bot tokens, OAuth2 client secrets, OAuth user access tokens, HMAC session
              secrets, and AES-256-GCM encryption keys remain encrypted/stored exclusively on the
              backend and are never returned in REST or WebSocket payloads.
            </p>
          </div>
        </div>
      </div>

      {permissions.canManageSecrets && permissions.canManageSettings && onResetAll && (
        <div className="rounded-2xl border border-[#EF5350]/40 bg-[#EF5350]/8 p-5 max-w-3xl space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <p className="text-xs font-semibold text-[#EF5350] uppercase">
                Danger Zone — Reset All Tokens &amp; Configuration
              </p>
              <p className="mt-1 text-xs text-slate-300">
                Stops the relay and all bots, wipes all 13 Discord bot tokens, OAuth2/guild lookup
                secrets, fetched guild roles, role mappings, and channel assignments, and restores
                default relay settings.
              </p>
            </div>
            {!confirmingReset && (
              <button
                type="button"
                disabled={resettingAll}
                onClick={() => setConfirmingReset(true)}
                className="inline-flex items-center gap-1.5 rounded-xl border border-[#EF5350]/50 bg-[#EF5350]/20 px-4 py-2 text-xs font-semibold text-[#EF5350] hover:bg-[#EF5350]/30 disabled:opacity-50"
              >
                <Trash2 className="h-3.5 w-3.5" /> Reset All Tokens &amp; Config
              </button>
            )}
          </div>

          {confirmingReset && (
            <div className="flex flex-wrap items-center gap-2.5 pt-1 text-xs">
              <button
                type="button"
                disabled={resettingAll}
                onClick={() => {
                  setResettingAll(true);
                  void (async () => {
                    try {
                      await onResetAll();
                      setClientSecret('');
                      setGuildBotToken('');
                      setGuildRoles([]);
                      setMappings([]);
                      setSelectedRoleId('');
                      await loadRoleAssignmentData();
                      setConfirmingReset(false);
                    } finally {
                      setResettingAll(false);
                    }
                  })();
                }}
                className="rounded-xl bg-[#EF5350] px-4 py-2 font-semibold text-white hover:bg-[#EF5350]/90 disabled:opacity-50"
              >
                {resettingAll ? 'Resetting Everything...' : 'Confirm Full Reset'}
              </button>
              <button
                type="button"
                disabled={resettingAll}
                onClick={() => setConfirmingReset(false)}
                className="rounded-xl border border-white/15 bg-white/5 px-4 py-2 text-slate-200 hover:bg-white/10"
              >
                Cancel
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
