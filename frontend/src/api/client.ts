import type {
  AccessGroup,
  BulkProgressState,
  ChannelEntry,
  DiscordGuildRole,
  DiscordRoleMapping,
  DiscoveredChannelInfo,
  HandoverRequestEntry,
  HealthResponse,
  PaginatedLogsResponse,
  ProfileCategory,
  ProfilePreviewResult,
  PublicBot,
  PublicOAuthConfigStatus,
  PublicUser,
  RelayProfile,
  RelaySettings,
  RelayStatus,
  UserPermissions,
  UserRole,
} from '../types';

export class ApiError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    credentials: 'include',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers ?? {}),
    },
  });

  const text = await res.text();
  const data = text ? (JSON.parse(text) as Record<string, unknown>) : {};
  if (!res.ok) {
    throw new ApiError(
      res.status,
      typeof data.error === 'string' ? data.error : 'REQUEST_FAILED',
      typeof data.message === 'string' ? data.message : `Request failed with status ${res.status}`,
    );
  }
  return data as T;
}

export interface ActionFeedbackResponse {
  ok?: boolean;
  executed: boolean;
  liveOperation: boolean;
  status?: string;
  message: string;
  error?: string;
  bot?: PublicBot;
  progress?: BulkProgressState;
  relay?: RelayStatus;
  settings?: RelaySettings;
}

export const api = {
  health: () => request<HealthResponse>('/api/health'),
  oauthStatus: () =>
    request<{
      oauthConfigured: boolean;
      configuredGuildId: string | null;
      configuredGuildName: string | null;
    }>('/api/auth/oauth-status'),
  me: () => request<{ user: PublicUser; permissions: UserPermissions }>('/api/auth/me'),
  login: (username: string, password: string) =>
    request<{ user: PublicUser; permissions: UserPermissions }>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    }),
  logout: () => request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' }),

  listBots: () =>
    request<{ bots: PublicBot[]; total: number; bulkProgress: BulkProgressState }>('/api/bots'),
  getBot: (id: string) => request<{ bot: PublicBot }>(`/api/bots/${encodeURIComponent(id)}`),
  registerBotToken: (id: string, token: string) =>
    request<ActionFeedbackResponse>(`/api/bots/${encodeURIComponent(id)}/token`, {
      method: 'PUT',
      body: JSON.stringify({ token }),
    }),
  removeBotToken: (id: string) =>
    request<{ ok: boolean; bot: PublicBot }>(`/api/bots/${encodeURIComponent(id)}/token`, {
      method: 'DELETE',
    }),
  renameBotDisplay: (id: string, displayName: string) =>
    request<{ bot: PublicBot; duplicateWarning: string | null }>(
      `/api/bots/${encodeURIComponent(id)}/display-name`,
      {
        method: 'PATCH',
        body: JSON.stringify({ displayName }),
      },
    ),
  changeDiscordUsername: (id: string, username: string, confirmed: boolean) =>
    request<{ ok: boolean; bot: PublicBot; message: string }>(
      `/api/bots/${encodeURIComponent(id)}/discord-username`,
      {
        method: 'POST',
        body: JSON.stringify({ username, confirmed }),
      },
    ),
  updateBotConfig: (
    id: string,
    patch: { enabled?: boolean; volume?: number; isMuted?: boolean },
  ) =>
    request<{ bot: PublicBot }>(`/api/bots/${encodeURIComponent(id)}/config`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  botAction: (
    id: string,
    action: 'start' | 'stop' | 'restart' | 'reconnect' | 'mute' | 'unmute',
  ) =>
    request<ActionFeedbackResponse>(`/api/bots/${encodeURIComponent(id)}/action`, {
      method: 'POST',
      body: JSON.stringify({ action }),
    }),
  bulkBotAction: (
    action:
      | 'start-all'
      | 'stop-all'
      | 'restart-all'
      | 'start-selected'
      | 'stop-selected'
      | 'reconnect-failed',
    botIds?: string[],
  ) =>
    request<ActionFeedbackResponse>('/api/bots/bulk', {
      method: 'POST',
      body: JSON.stringify({ action, botIds }),
    }),

  relayStatus: () => request<{ relay: RelayStatus }>('/api/relay/status'),
  relayStart: () => request<ActionFeedbackResponse>('/api/relay/start', { method: 'POST' }),
  relayStop: () => request<ActionFeedbackResponse>('/api/relay/stop', { method: 'POST' }),
  relayPause: () => request<ActionFeedbackResponse>('/api/relay/pause', { method: 'POST' }),
  relayResume: () => request<ActionFeedbackResponse>('/api/relay/resume', { method: 'POST' }),
  relayGlobalMute: (muted: boolean) =>
    request<ActionFeedbackResponse>('/api/relay/global-mute', {
      method: 'POST',
      body: JSON.stringify({ muted }),
    }),
  relayMasterVolume: (volume: number) =>
    request<ActionFeedbackResponse>('/api/relay/master-volume', {
      method: 'POST',
      body: JSON.stringify({ volume }),
    }),
  ownTransmission: (paused: boolean) =>
    request<{ executed: boolean; paused: boolean; relay?: RelayStatus; message: string }>(
      '/api/relay/own-transmission',
      {
        method: 'POST',
        body: JSON.stringify({ paused }),
      },
    ),

  listHandoverRequests: () =>
    request<{ requests: HandoverRequestEntry[] }>('/api/relay/handover/requests'),
  requestHandover: () =>
    request<{
      requested: boolean;
      autoGranted: boolean;
      request?: HandoverRequestEntry;
      message: string;
    }>('/api/relay/handover/request', { method: 'POST' }),
  resolveHandover: (payload: {
    requestId?: string;
    decision?: 'approved' | 'denied';
    userId?: string;
    authorized?: boolean;
  }) =>
    request<{ user: PublicUser; request?: HandoverRequestEntry | null; relay: RelayStatus }>(
      '/api/relay/handover/approve',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),

  listChannels: () => request<{ channels: ChannelEntry[] }>('/api/channels'),
  discoverChannels: () =>
    request<{
      liveAvailable: boolean;
      guilds: Array<{ guildId: string; guildName: string }>;
      channels: DiscoveredChannelInfo[];
      message: string;
    }>('/api/channels/discover'),
  assignChannel: (payload: {
    botId: string;
    guildId: string;
    guildName: string;
    channelId: string;
    channelName: string;
  }) =>
    request<{ bot: PublicBot }>('/api/channels/assignment', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  listProfiles: () => request<{ profiles: RelayProfile[] }>('/api/profiles'),
  createProfile: (payload: {
    name: string;
    category: ProfileCategory;
    description: string;
    captureCurrent?: boolean;
  }) =>
    request<{ profile: RelayProfile }>('/api/profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateProfile: (
    id: string,
    payload: {
      name?: string;
      category?: ProfileCategory;
      description?: string;
      captureCurrent?: boolean;
    },
  ) =>
    request<{ profile: RelayProfile }>(`/api/profiles/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  duplicateProfile: (id: string, name?: string) =>
    request<{ profile: RelayProfile }>(`/api/profiles/${encodeURIComponent(id)}/duplicate`, {
      method: 'POST',
      body: JSON.stringify({ name }),
    }),
  deleteProfile: (id: string) =>
    request<{ ok: boolean }>(`/api/profiles/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
  previewProfile: (id: string) =>
    request<{ preview: ProfilePreviewResult }>(`/api/profiles/${encodeURIComponent(id)}/preview`, {
      method: 'POST',
    }),
  applyProfile: (id: string, confirmed: boolean) =>
    request<{
      applied: boolean;
      profile: RelayProfile;
      settings: RelaySettings;
      relay: RelayStatus;
      bots: PublicBot[];
    }>(`/api/profiles/${encodeURIComponent(id)}/apply`, {
      method: 'POST',
      body: JSON.stringify({ confirmed }),
    }),

  listUsers: () => request<{ users: PublicUser[] }>('/api/users'),
  createUser: (payload: {
    username: string;
    password: string;
    discordUserId: string | null;
    role: UserRole;
    canEditBotNames: boolean;
    isShotcallerAuthorized: boolean;
    assistantHandoverAuthorized?: boolean;
  }) =>
    request<{ user: PublicUser }>('/api/users', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  updateUser: (
    id: string,
    patch: {
      role?: UserRole;
      canEditBotNames?: boolean;
      isShotcallerAuthorized?: boolean;
      assistantHandoverAuthorized?: boolean;
      discordUserId?: string | null;
    },
  ) =>
    request<{ user: PublicUser }>(`/api/users/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  listLogs: (params?: { page?: number; pageSize?: number; status?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.page) qs.set('page', String(params.page));
    if (params?.pageSize) qs.set('pageSize', String(params.pageSize));
    if (params?.status && params.status !== 'all') qs.set('status', params.status);
    if (params?.search?.trim()) qs.set('search', params.search.trim());
    return request<PaginatedLogsResponse>(`/api/logs?${qs.toString()}`);
  },
  getSettings: () => request<{ settings: RelaySettings }>('/api/settings'),
  updateSettings: (patch: Partial<RelaySettings>) =>
    request<{ settings: RelaySettings; relay: RelayStatus }>('/api/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),
  resetAllTokensAndConfig: () =>
    request<{
      ok: boolean;
      bots: PublicBot[];
      settings: RelaySettings;
      relay: RelayStatus;
      oauth: PublicOAuthConfigStatus;
      message: string;
    }>('/api/settings/reset-all', {
      method: 'POST',
      body: JSON.stringify({ confirmed: true }),
    }),

  getOAuthConfig: () => request<{ config: PublicOAuthConfigStatus }>('/api/discord/oauth-config'),
  saveOAuthConfig: (payload: {
    clientId: string;
    clientSecret?: string;
    redirectUri: string;
    guildBotToken?: string;
    configuredGuildId?: string | null;
    configuredGuildName?: string | null;
  }) =>
    request<{ config: PublicOAuthConfigStatus }>('/api/discord/oauth-config', {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),
  fetchGuildRoles: (guildId: string) =>
    request<{
      guild: { id: string; name: string };
      roles: DiscordGuildRole[];
      settings: RelaySettings;
    }>(`/api/discord/guilds/${encodeURIComponent(guildId)}/fetch-roles`, {
      method: 'POST',
    }),
  listGuildRoles: (guildId: string) =>
    request<{ roles: DiscordGuildRole[] }>(
      `/api/discord/guilds/${encodeURIComponent(guildId)}/roles`,
    ),
  listRoleMappings: (guildId?: string | null) =>
    request<{ mappings: DiscordRoleMapping[] }>(
      guildId ? `/api/discord/role-mappings?guildId=${encodeURIComponent(guildId)}` : '/api/discord/role-mappings',
    ),
  saveRoleMapping: (payload: {
    guildId: string;
    roleId: string;
    roleName: string;
    accessGroup: AccessGroup;
    enabled: boolean;
  }) =>
    request<{ mapping: DiscordRoleMapping }>('/api/discord/role-mappings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  toggleRoleMapping: (id: string, enabled: boolean) =>
    request<{ mapping: DiscordRoleMapping }>(
      `/api/discord/role-mappings/${encodeURIComponent(id)}`,
      {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      },
    ),
  deleteRoleMapping: (id: string) =>
    request<{ ok: boolean }>(`/api/discord/role-mappings/${encodeURIComponent(id)}`, {
      method: 'DELETE',
    }),
};
