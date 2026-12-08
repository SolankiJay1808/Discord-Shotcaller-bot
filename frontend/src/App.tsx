import { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  Bell,
  Bot,
  CheckCircle2,
  Hash,
  Layers,
  LayoutDashboard,
  LogOut,
  Menu,
  Radio,
  ScrollText,
  Settings,
  Users,
  Wifi,
  WifiOff,
  X,
} from 'lucide-react';
import { io } from 'socket.io-client';
import { api, ApiError } from './api/client';
import { BotTokenModal } from './components/BotTokenModal';
import { DemoBadge } from './components/DemoBadge';
import { EditBotNameModal } from './components/EditBotNameModal';
import { BotsPage } from './pages/BotsPage';
import { ChannelsPage } from './pages/ChannelsPage';
import { LoginView } from './pages/LoginView';
import { LogsPage } from './pages/LogsPage';
import { OverviewPage } from './pages/OverviewPage';
import { ProfilesPage } from './pages/ProfilesPage';
import { RelayPage } from './pages/RelayPage';
import { SettingsPage } from './pages/SettingsPage';
import { UsersPage } from './pages/UsersPage';
import type {
  ActivityLogEntry,
  BulkProgressState,
  HandoverRequestEntry,
  HealthResponse,
  NavSection,
  OperatorNotification,
  PublicBot,
  PublicUser,
  RelaySettings,
  RelayStatus,
  UserPermissions,
  UserRole,
} from './types';

interface ToastBanner {
  id: number;
  kind: 'info' | 'success' | 'warning' | 'error';
  message: string;
}

const EMPTY_BULK: BulkProgressState = {
  active: false,
  action: null,
  total: 0,
  completed: 0,
  succeeded: 0,
  failed: 0,
  errors: [],
};

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'bots', label: 'Bot Management', icon: Bot },
  { id: 'relay', label: 'Voice Relay', icon: Radio },
  { id: 'profiles', label: 'Profiles', icon: Layers },
  { id: 'channels', label: 'Channel Management', icon: Hash },
  { id: 'users', label: 'User Management', icon: Users },
  { id: 'logs', label: 'Activity Logs', icon: ScrollText },
  { id: 'settings', label: 'Settings', icon: Settings },
];

export function App() {
  const [nav, setNav] = useState<NavSection>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [health, setHealth] = useState<HealthResponse | null>(null);
  const [oauthConfigured, setOAuthConfigured] = useState(false);
  const [authError] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('authError');
  });
  const [user, setUser] = useState<PublicUser | null>(null);
  const [permissions, setPermissions] = useState<UserPermissions | null>(null);
  const [bots, setBots] = useState<PublicBot[]>([]);
  const [bulkProgress, setBulkProgress] = useState<BulkProgressState>(EMPTY_BULK);
  const [relay, setRelay] = useState<RelayStatus | null>(null);
  const [settings, setSettings] = useState<RelaySettings | null>(null);
  const [users, setUsers] = useState<PublicUser[]>([]);
  const [logs, setLogs] = useState<ActivityLogEntry[]>([]);
  const [handoverRequests, setHandoverRequests] = useState<HandoverRequestEntry[]>([]);
  const [notifications, setNotifications] = useState<OperatorNotification[]>([]);
  const [showNotifPanel, setShowNotifPanel] = useState(false);
  const [wsConnected, setWsConnected] = useState(false);
  const [editingBot, setEditingBot] = useState<PublicBot | null>(null);
  const [tokenBot, setTokenBot] = useState<PublicBot | null>(null);
  const [toast, setToast] = useState<ToastBanner | null>(null);

  const showToast = useCallback((kind: ToastBanner['kind'], message: string) => {
    setToast({ id: Date.now(), kind, message });
  }, []);

  const loadWorkspaceData = useCallback(async () => {
    const [botsRes, relayRes, settingsRes, usersRes, logsRes, hoRes] = await Promise.all([
      api.listBots(),
      api.relayStatus(),
      api.getSettings(),
      api.listUsers(),
      api.listLogs({ page: 1, pageSize: 25 }),
      api.listHandoverRequests(),
    ]);
    setBots(botsRes.bots);
    if (botsRes.bulkProgress) setBulkProgress(botsRes.bulkProgress);
    setRelay(relayRes.relay);
    setSettings(settingsRes.settings);
    setUsers(usersRes.users);
    setLogs(logsRes.logs);
    setHandoverRequests(hoRes.requests);
  }, []);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const [h, oauth] = await Promise.all([api.health(), api.oauthStatus()]);
        if (active) {
          setHealth(h);
          setOAuthConfigured(oauth.oauthConfigured);
        }
        const me = await api.me();
        if (!active) return;
        setUser(me.user);
        setPermissions(me.permissions);
        await loadWorkspaceData();
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) {
          if (active) setUser(null);
        }
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
    };
  }, [loadWorkspaceData]);

  // Authenticated Socket.IO real-time channel
  useEffect(() => {
    if (!user) {
      setWsConnected(false);
      return;
    }

    const socket = io({
      path: '/socket.io',
      withCredentials: true,
      transports: ['websocket', 'polling'],
    });

    socket.on('connect', () => setWsConnected(true));
    socket.on('disconnect', () => setWsConnected(false));

    socket.on('bot:updated', (updatedBot: PublicBot) => {
      setBots((prev) => prev.map((b) => (b.id === updatedBot.id ? updatedBot : b)));
    });
    socket.on('bot:bulk_progress', (progress: BulkProgressState) => {
      setBulkProgress(progress);
    });
    socket.on('relay:updated', (nextRelay: RelayStatus) => {
      setRelay(nextRelay);
    });
    socket.on('settings:updated', (nextSettings: RelaySettings) => {
      setSettings(nextSettings);
    });
    socket.on('log:created', (entry: ActivityLogEntry) => {
      setLogs((prev) =>
        prev.some((l) => l.id === entry.id) ? prev : [entry, ...prev].slice(0, 50),
      );
    });
    socket.on('handover:updated', (reqEntry: HandoverRequestEntry) => {
      setHandoverRequests((prev) => {
        const without = prev.filter((r) => r.id !== reqEntry.id);
        return [reqEntry, ...without];
      });
    });
    socket.on('operator:notification', (notif: OperatorNotification) => {
      setNotifications((prev) => [notif, ...prev].slice(0, 30));
      showToast(notif.severity, `${notif.title}: ${notif.message}`);
    });

    return () => {
      socket.disconnect();
    };
  }, [user, showToast]);

  const handleLogin = async (username: string, password: string) => {
    const res = await api.login(username, password);
    setUser(res.user);
    setPermissions(res.permissions);
    await loadWorkspaceData();
  };

  const handleLogout = async () => {
    await api.logout();
    setUser(null);
    setPermissions(null);
    setBots([]);
  };

  const handleSaveDisplayName = async (botId: string, newName: string) => {
    const { bot, duplicateWarning } = await api.renameBotDisplay(botId, newName);
    setBots((prev) => prev.map((b) => (b.id === bot.id ? bot : b)));
    const [relayRes, logsRes] = await Promise.all([
      api.relayStatus(),
      api.listLogs({ page: 1, pageSize: 25 }),
    ]);
    setRelay(relayRes.relay);
    setLogs(logsRes.logs);
    if (duplicateWarning) {
      showToast('warning', `${duplicateWarning} Saved "${bot.displayName}" to SQLite.`);
    } else {
      showToast(
        'success',
        `Saved local Display Name "${bot.displayName}" to SQLite (Discord username "${bot.discordUsername}" unchanged).`,
      );
    }
  };

  const handleRegisterBotToken = async (botId: string, token: string) => {
    const res = await api.registerBotToken(botId, token);
    if (res.bot) {
      setBots((prev) => prev.map((b) => (b.id === res.bot!.id ? res.bot! : b)));
    }
    showToast('success', res.message);
  };

  const handleRemoveBotToken = async (botId: string) => {
    const res = await api.removeBotToken(botId);
    setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)));
    showToast('warning', `Removed token for "${res.bot.displayName}".`);
  };

  const handleChangeDiscordUsername = async (
    botId: string,
    username: string,
    confirmed: boolean,
  ) => {
    const res = await api.changeDiscordUsername(botId, username, confirmed);
    setBots((prev) => prev.map((b) => (b.id === res.bot.id ? res.bot : b)));
    showToast('success', res.message);
  };

  const handleBulkAction = async (
    action:
      | 'start-all'
      | 'stop-all'
      | 'restart-all'
      | 'start-selected'
      | 'stop-selected'
      | 'reconnect-failed',
    botIds?: string[],
  ) => {
    try {
      const res = await api.bulkBotAction(action, botIds);
      if (res.progress) setBulkProgress(res.progress);
      showToast(res.executed ? 'success' : 'warning', res.message);
      const [botsRes, logsRes] = await Promise.all([
        api.listBots(),
        api.listLogs({ page: 1, pageSize: 25 }),
      ]);
      setBots(botsRes.bots);
      setLogs(logsRes.logs);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Bulk action failed.');
    }
  };

  const handleBotAction = async (
    botId: string,
    action: 'start' | 'stop' | 'restart' | 'reconnect' | 'mute' | 'unmute',
  ) => {
    try {
      const res = await api.botAction(botId, action);
      if (res.bot) {
        setBots((prev) => prev.map((b) => (b.id === res.bot!.id ? res.bot! : b)));
      }
      showToast(res.ok ? 'success' : 'warning', res.message);
      const logsRes = await api.listLogs({ page: 1, pageSize: 25 });
      setLogs(logsRes.logs);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Bot action failed.');
    }
  };

  const handleUpdateBotConfig = async (
    botId: string,
    patch: { enabled?: boolean; volume?: number },
  ) => {
    try {
      const { bot } = await api.updateBotConfig(botId, patch);
      setBots((prev) => prev.map((b) => (b.id === bot.id ? bot : b)));
      showToast('success', `Saved configuration for "${bot.displayName}" in SQLite.`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed updating bot config.');
    }
  };

  const handleRelayStart = async () => {
    try {
      const res = await api.relayStart();
      if (res.relay) setRelay(res.relay);
      showToast(res.executed ? 'success' : 'warning', res.message);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Start Relay failed.');
    }
  };

  const handleRelayStop = async () => {
    try {
      const res = await api.relayStop();
      if (res.relay) setRelay(res.relay);
      showToast(res.executed ? 'success' : 'warning', res.message);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Stop Relay failed.');
    }
  };

  const handleRelayPause = async () => {
    try {
      const res = await api.relayPause();
      if (res.relay) setRelay(res.relay);
      showToast('info', res.message);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Pause Relay failed.');
    }
  };

  const handleRelayResume = async () => {
    try {
      const res = await api.relayResume();
      if (res.relay) setRelay(res.relay);
      showToast('success', res.message);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Resume Relay failed.');
    }
  };

  const handleGlobalMute = async (muted: boolean) => {
    try {
      const res = await api.relayGlobalMute(muted);
      if (res.relay) setRelay(res.relay);
      if (res.settings) setSettings(res.settings);
      showToast('success', res.message);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Global Mute toggle failed.');
    }
  };

  const handleMasterVolume = async (volume: number) => {
    try {
      const res = await api.relayMasterVolume(volume);
      if (res.relay) setRelay(res.relay);
      if (res.settings) setSettings(res.settings);
      showToast('success', res.message);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Master Volume update failed.');
    }
  };

  const handleResolveHandover = async (requestId: string, decision: 'approved' | 'denied') => {
    try {
      const res = await api.resolveHandover({ requestId, decision });
      if (res.relay) setRelay(res.relay);
      const [hoRes, usersRes] = await Promise.all([api.listHandoverRequests(), api.listUsers()]);
      setHandoverRequests(hoRes.requests);
      setUsers(usersRes.users);
      showToast(
        decision === 'approved' ? 'success' : 'warning',
        `Handover ${decision} for "${res.user.username}".`,
      );
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed resolving handover.');
    }
  };

  const handleAssignChannel = async (payload: {
    botId: string;
    guildId: string;
    guildName: string;
    channelId: string;
    channelName: string;
  }) => {
    try {
      const { bot } = await api.assignChannel(payload);
      setBots((prev) => prev.map((b) => (b.id === bot.id ? bot : b)));
      showToast('success', `Saved channel assignment for "${bot.displayName}".`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Failed assigning channel.');
    }
  };

  const handleCreateUser = async (payload: {
    username: string;
    password: string;
    discordUserId: string | null;
    role: UserRole;
    canEditBotNames: boolean;
    isShotcallerAuthorized: boolean;
    assistantHandoverAuthorized?: boolean;
  }) => {
    const res = await api.createUser(payload);
    setUsers((prev) => [...prev, res.user]);
    showToast('success', `Created user "${res.user.username}" (${res.user.role}).`);
  };

  const handleUpdateUser = async (
    id: string,
    patch: {
      role?: UserRole;
      canEditBotNames?: boolean;
      isShotcallerAuthorized?: boolean;
      assistantHandoverAuthorized?: boolean;
    },
  ) => {
    try {
      const res = await api.updateUser(id, patch);
      setUsers((prev) => prev.map((u) => (u.id === res.user.id ? res.user : u)));
      showToast('success', `Updated permissions for "${res.user.username}".`);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'User update failed.');
    }
  };

  const handleSaveSettings = async (patch: Partial<RelaySettings>) => {
    try {
      const res = await api.updateSettings(patch);
      setSettings(res.settings);
      setRelay(res.relay);
      const me = await api.me();
      setPermissions(me.permissions);
      showToast('success', 'Settings persisted in SQLite.');
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Saving settings failed.');
    }
  };

  const handleResetAllTokensAndConfig = async () => {
    try {
      const res = await api.resetAllTokensAndConfig();
      setBots(res.bots);
      setSettings(res.settings);
      setRelay(res.relay);
      setOAuthConfigured(res.oauth.configured);
      await loadWorkspaceData();
      showToast('success', res.message);
    } catch (err) {
      showToast('error', err instanceof Error ? err.message : 'Full reset failed.');
      throw err;
    }
  };

  if (loading) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-[#090B12] text-sm text-slate-400">
        Loading localhost control plane...
      </div>
    );
  }

  if (!user || !permissions) {
    return (
      <LoginView
        demoMode={health?.demoMode ?? true}
        oauthConfigured={oauthConfigured}
        authError={authError}
        onLogin={handleLogin}
      />
    );
  }

  return (
    <div className="subtle-grid-bg flex min-h-screen bg-[#090B12] text-[#E6ECF5]">
      <aside
        className={`fixed inset-y-0 left-0 z-40 flex w-64 flex-col border-r border-white/8 bg-[#101522] transition-transform lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex items-center justify-between border-b border-white/8 px-5 py-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-linear-to-br from-[#398BE8] to-[#F04483] text-white">
              <Radio className="h-4 w-4" />
            </div>
            <div>
              <p className="text-sm font-bold text-white leading-tight">Shotcaller Relay</p>
              <p className="text-[11px] text-slate-400">13-Bot Voice Matrix</p>
            </div>
          </div>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            className="rounded-lg p-1 text-slate-400 lg:hidden"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 p-3">
          {NAV_ITEMS.map((item) => {
            const Icon = item.icon;
            const active = nav === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => {
                  setNav(item.id);
                  setMobileMenuOpen(false);
                }}
                className={`flex w-full items-center gap-3 rounded-xl px-3.5 py-2.5 text-xs font-medium transition ${
                  active
                    ? 'bg-[#398BE8]/15 text-white border border-[#398BE8]/35'
                    : 'text-slate-400 hover:bg-white/5 hover:text-slate-100 border border-transparent'
                }`}
              >
                <Icon className={`h-4 w-4 ${active ? 'text-[#398BE8]' : 'text-slate-400'}`} />
                {item.label}
              </button>
            );
          })}
        </nav>

        <div className="border-t border-white/8 p-4 text-xs space-y-2.5">
          <div className="flex items-center justify-between text-slate-400">
            <span>Backend Health</span>
            <span className="inline-flex items-center gap-1 text-[#20C997]">
              <CheckCircle2 className="h-3.5 w-3.5" />
              {health?.ok ? 'Healthy' : 'Error'}
            </span>
          </div>
          <div className="flex items-center justify-between text-slate-400">
            <span>Socket.IO</span>
            <span
              className={`inline-flex items-center gap-1 ${
                wsConnected ? 'text-[#20C997]' : 'text-[#F5A623]'
              }`}
            >
              {wsConnected ? <Wifi className="h-3.5 w-3.5" /> : <WifiOff className="h-3.5 w-3.5" />}
              {wsConnected ? 'Connected' : 'Reconnecting'}
            </span>
          </div>
          <div className="rounded-xl bg-[#090B12] p-2.5 space-y-1.5">
            <div className="flex items-center justify-between gap-1">
              <span className="truncate font-medium text-white">{user.username}</span>
              <span className="shrink-0 rounded bg-[#398BE8]/15 px-1.5 py-0.5 font-mono text-[10px] text-[#398BE8]">
                {permissions.effectiveGroups.join('+')}
              </span>
            </div>
            <button
              type="button"
              onClick={() => void handleLogout()}
              className="flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/10 py-1.5 text-[11px] text-slate-300 transition hover:bg-white/5"
            >
              <LogOut className="h-3 w-3" /> Sign Out
            </button>
          </div>
        </div>
      </aside>

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="sticky top-0 z-30 flex items-center justify-between gap-4 border-b border-white/8 bg-[#090B12]/90 px-5 py-3.5 backdrop-blur-md">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="rounded-lg border border-white/10 p-1.5 text-slate-300 lg:hidden"
            >
              <Menu className="h-4 w-4" />
            </button>
            <h1 className="text-sm font-semibold text-white">
              {NAV_ITEMS.find((i) => i.id === nav)?.label}
            </h1>
            {bots.some((b) => b.isDemo) && <DemoBadge label="DEMO SLOTS PRESENT" />}
          </div>

          <div className="flex items-center gap-3 text-xs text-slate-400">
            <div className="relative">
              <button
                type="button"
                onClick={() => setShowNotifPanel((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-[#101522] px-2.5 py-1.5 text-xs text-slate-200 hover:border-[#398BE8]/50"
              >
                <Bell className="h-3.5 w-3.5 text-[#F5A623]" />
                <span>Alerts ({notifications.length})</span>
              </button>
              {showNotifPanel && (
                <div className="absolute right-0 mt-2 w-80 rounded-2xl border border-white/10 bg-[#171E2B] p-3 shadow-2xl z-50">
                  <div className="flex items-center justify-between border-b border-white/10 pb-2 mb-2">
                    <span className="font-semibold text-white">Operator Notifications</span>
                    <button
                      type="button"
                      onClick={() => setNotifications([])}
                      className="text-[11px] text-slate-400 hover:text-white"
                    >
                      Clear
                    </button>
                  </div>
                  <div className="max-h-64 overflow-y-auto space-y-2">
                    {notifications.length === 0 ? (
                      <p className="text-[11px] text-slate-400 py-2">
                        No disconnect, source loss, or handover notifications yet.
                      </p>
                    ) : (
                      notifications.map((n) => (
                        <div key={n.id} className="rounded-xl bg-[#090B12] p-2.5 text-[11px]">
                          <p className="font-semibold text-white">{n.title}</p>
                          <p className="text-slate-300 mt-0.5">{n.message}</p>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              )}
            </div>

            <span className="hidden sm:inline-flex items-center gap-1.5">
              <Activity className="h-3.5 w-3.5 text-[#398BE8]" />
              Node {health?.nodeVersion ?? '—'}
            </span>
          </div>
        </header>

        {toast && (
          <div className="px-5 pt-4">
            <div
              className={`flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 text-xs ${
                toast.kind === 'success'
                  ? 'border-[#20C997]/40 bg-[#20C997]/12 text-[#20C997]'
                  : toast.kind === 'warning'
                    ? 'border-[#F5A623]/40 bg-[#F5A623]/12 text-[#F5A623]'
                    : toast.kind === 'error'
                      ? 'border-[#EF5350]/40 bg-[#EF5350]/12 text-[#EF5350]'
                      : 'border-[#398BE8]/40 bg-[#398BE8]/12 text-[#398BE8]'
              }`}
            >
              <span>{toast.message}</span>
              <button type="button" onClick={() => setToast(null)} className="opacity-75 hover:opacity-100">
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}

        <main className="flex-1 p-5 lg:p-7">
          {nav === 'overview' && relay && (
            <OverviewPage
              bots={bots}
              relay={relay}
              logs={logs}
              permissions={permissions}
              onBulkAction={(a) => handleBulkAction(a)}
              onRelayStart={handleRelayStart}
              onRelayStop={handleRelayStop}
              onGlobalMute={handleGlobalMute}
              onNavigate={setNav}
            />
          )}
          {nav === 'bots' && (
            <BotsPage
              bots={bots}
              bulkProgress={bulkProgress}
              permissions={permissions}
              onEditName={(bot) => setEditingBot(bot)}
              onOpenTokenModal={(bot) => setTokenBot(bot)}
              onUpdateConfig={handleUpdateBotConfig}
              onChangeDiscordUsername={handleChangeDiscordUsername}
              onBotAction={handleBotAction}
              onBulkAction={handleBulkAction}
              onResetAll={handleResetAllTokensAndConfig}
            />
          )}
          {nav === 'relay' && relay && (
            <RelayPage
              bots={bots}
              relay={relay}
              handoverRequests={handoverRequests}
              permissions={permissions}
              onRelayStart={handleRelayStart}
              onRelayStop={handleRelayStop}
              onRelayPause={handleRelayPause}
              onRelayResume={handleRelayResume}
              onGlobalMute={handleGlobalMute}
              onMasterVolume={handleMasterVolume}
              onBotMuteToggle={(botId, currentlyMuted) =>
                handleBotAction(botId, currentlyMuted ? 'unmute' : 'mute')
              }
              onBotVolumeChange={(botId, volume) => handleUpdateBotConfig(botId, { volume })}
              onBotReconnect={(botId) => handleBotAction(botId, 'reconnect')}
              onEditBotName={(bot) => setEditingBot(bot)}
              onResolveHandover={handleResolveHandover}
              onNotify={showToast}
            />
          )}
          {nav === 'profiles' && (
            <ProfilesPage
              permissions={permissions}
              onProfileApplied={loadWorkspaceData}
              onNotify={showToast}
            />
          )}
          {nav === 'channels' && (
            <ChannelsPage
              bots={bots}
              permissions={permissions}
              onAssignChannel={handleAssignChannel}
              onNotify={showToast}
            />
          )}
          {nav === 'users' && (
            <UsersPage
              users={users}
              currentUser={user}
              permissions={permissions}
              onCreateUser={handleCreateUser}
              onUpdateUser={handleUpdateUser}
            />
          )}
          {nav === 'logs' && <LogsPage latestLiveEventId={logs[0]?.id} />}
          {nav === 'settings' && settings && (
            <SettingsPage
              settings={settings}
              permissions={permissions}
              onSaveSettings={handleSaveSettings}
              onResetAll={handleResetAllTokensAndConfig}
              onNotify={showToast}
            />
          )}
        </main>
      </div>

      {editingBot && (
        <EditBotNameModal
          bot={editingBot}
          onClose={() => setEditingBot(null)}
          onSave={handleSaveDisplayName}
        />
      )}

      {tokenBot && (
        <BotTokenModal
          bot={tokenBot}
          onClose={() => setTokenBot(null)}
          onRegisterToken={handleRegisterBotToken}
          onRemoveToken={handleRemoveBotToken}
        />
      )}
    </div>
  );
}

export default App;
