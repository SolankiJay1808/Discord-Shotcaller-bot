export type NavSection =
  | 'overview'
  | 'bots'
  | 'relay'
  | 'profiles'
  | 'channels'
  | 'users'
  | 'logs'
  | 'settings';

export type UserRole =
  | 'SUPER_ADMIN'
  | 'BOT_OPERATOR'
  | 'SHOTCALLER'
  | 'ASSISTANT_SHOTCALLER'
  | 'VIEWER';

export type AccessGroup = 'BOT_OPERATOR' | 'SHOTCALLER' | 'ASSISTANT_SHOTCALLER';

export type HandoverPolicy =
  | 'super_admin_or_shotcaller_approval'
  | 'automatic_request'
  | 'manual_only';

export type DuplicateDisplayNamePolicy = 'warn' | 'block' | 'allow';

export type ProfileCategory = 'Raid' | 'GvG' | 'PvP' | 'Practice' | 'Custom';

export type RelayEngineState = 'stopped' | 'starting' | 'running' | 'paused' | 'error';

export type SourceCaptureState = 'idle' | 'listening' | 'receiving' | 'paused' | 'error';

export type StageHealth = 'idle' | 'healthy' | 'degraded' | 'paused' | 'error';

export interface PublicUser {
  id: string;
  username: string;
  discordUserId: string | null;
  discordAvatarUrl: string | null;
  discordGuildId: string | null;
  discordRoleIds: string[];
  guildMemberVerified: boolean;
  authSource: 'local' | 'discord_oauth';
  role: UserRole;
  canEditBotNames: boolean;
  isShotcallerAuthorized: boolean;
  assistantHandoverAuthorized: boolean;
  isDemo: boolean;
  createdAt: string;
}

export interface UserPermissions {
  canOperateBots: boolean;
  canEditBotDisplayNames: boolean;
  canControlRelay: boolean;
  canTransmitVoice: boolean;
  canPauseOwnTransmission: boolean;
  canRequestHandover: boolean;
  canApproveHandover: boolean;
  canAssignChannels: boolean;
  canManageUsers: boolean;
  canManageSettings: boolean;
  canManageRoleMappings: boolean;
  canManageSecrets: boolean;
  canViewLogs: boolean;
  effectiveGroups: string[];
}

export type BotConnectionState =
  | 'offline'
  | 'connecting'
  | 'online'
  | 'voice_ready'
  | 'reconnecting'
  | 'error';

export interface PublicBot {
  id: string;
  slotIndex: number;
  botRole: 'shotcaller' | 'speaker';
  displayName: string;
  discordUsername: string;
  discordUserId: string;
  hasToken: boolean;
  tokenFingerprint: string | null;
  tokenVerifiedAt: string | null;
  enabled: boolean;
  connectionState: BotConnectionState;
  lastError: string | null;
  reconnectAttempts: number;
  assignedGuildId: string | null;
  assignedGuildName: string | null;
  assignedChannelId: string | null;
  assignedChannelName: string | null;
  volume: number;
  isMuted: boolean;
  lastConnectedAt: string | null;
  updatedAt: string;
  isDemo: boolean;
}

export interface BulkProgressState {
  active: boolean;
  action: string | null;
  total: number;
  completed: number;
  succeeded: number;
  failed: number;
  errors: Array<{ botId: string; displayName: string; error: string }>;
}

export interface ChannelEntry {
  id: string;
  guildId: string;
  guildName: string;
  channelId: string;
  channelName: string;
  channelRole: 'source' | 'destination';
  assignedBotId: string | null;
  isDemo: boolean;
}

export interface DiscoveredChannelInfo {
  guildId: string;
  guildName: string;
  channelId: string;
  channelName: string;
  channelType: 'voice' | 'stage';
  permissionsVerified: boolean;
  canView: boolean;
  canConnect: boolean;
  canSpeak: boolean;
  sourceBotId?: string;
}

export interface DiscordGuildRole {
  guildId: string;
  roleId: string;
  name: string;
  color: number;
  position: number;
  permissions: string;
  managed: boolean;
  hoist: boolean;
  mentionable: boolean;
  fetchedAt: string;
}

export interface DiscordRoleMapping {
  id: string;
  guildId: string;
  roleId: string;
  roleName: string;
  accessGroup: AccessGroup;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface PublicOAuthConfigStatus {
  configured: boolean;
  clientId: string;
  hasClientSecret: boolean;
  redirectUri: string;
  hasGuildBotToken: boolean;
  configuredGuildId: string | null;
  configuredGuildName: string | null;
}

export interface RelaySettings {
  relayMode: 'opus-passthrough' | 'opus-player' | 'decode-reencode';
  autoReconnect: boolean;
  globalMute: boolean;
  masterVolume: number;
  shotcallerSelfPaused: boolean;
  activeSourceChannelId: string | null;
  activeShotcallerUserId: string | null;
  demoMode: boolean;
  allowDiscordUsernameEdit: boolean;
  allowMultipleShotcallers: boolean;
  allowOperatorVoiceTransmission: boolean;
  requireDiscordRoleVerification: boolean;
  allowAssistantShotcaller: boolean;
  handoverPolicy: HandoverPolicy;
  configuredGuildId: string | null;
  configuredGuildName: string | null;
  duplicateDisplayNamePolicy: DuplicateDisplayNamePolicy;
  allowDuplicateDestinations: boolean;
}

export interface SpeakerOutputTelemetry {
  botId: string;
  slotIndex: number;
  displayName: string;
  voiceState: BotConnectionState;
  activePath: 'opus-passthrough' | 'dsp-gain' | 'muted' | 'offline';
  transmitting: boolean;
  effectiveVolume: number;
  isMuted: boolean;
  packetsSent: number;
  packetsDropped: number;
  latencyMs: number;
  lastError: string | null;
}

export interface RelayTelemetry {
  sourceCaptureState: SourceCaptureState;
  activeSpeakerUserId: string | null;
  activeSpeakerName: string | null;
  packetsReceived: number;
  packetsForwarded: number;
  packetsDropped: number;
  ignoredUnauthorizedPackets: number;
  lastIgnoredSpeakerId: string | null;
  lastIgnoredReason: string | null;
  avgProcessingUs: number;
  maxProcessingUs: number;
  avgInterPacketMs: number;
  sourceUdpPingMs: number | null;
  outputUdpPingMs: number | null;
  rssMb: number;
  startedAt: string | null;
}

export interface RelayStatus {
  status: 'idle' | 'blocked_demo_mode' | 'active' | 'paused' | 'error';
  engineState: RelayEngineState;
  liveGatewayAvailable: boolean;
  isDemo: boolean;
  globalMute: boolean;
  masterVolume: number;
  shotcallerSelfPaused: boolean;
  relayMode: RelaySettings['relayMode'];
  sourceGuildName: string | null;
  sourceChannelId: string | null;
  sourceChannelName: string | null;
  activeShotcallerUserId: string | null;
  activeShotcallerName: string | null;
  activeOutputs: number;
  maxOutputs: number;
  message: string;
  stages: {
    sourceCapture: StageHealth;
    centralRelay: StageHealth;
    outputDispatch: StageHealth;
  };
  telemetry: RelayTelemetry;
  outputs: SpeakerOutputTelemetry[];
}

export interface ActivityLogEntry {
  id: number;
  timestamp: string;
  actorUserId: string | null;
  actorUsername: string;
  action: string;
  target: string;
  status: 'info' | 'success' | 'warning' | 'error';
  message: string;
  isDemo: boolean;
}

export interface PaginatedLogsResponse {
  logs: ActivityLogEntry[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

export interface BotProfileAssignment {
  botId: string;
  enabled: boolean;
  volume: number;
  isMuted: boolean;
  assignedGuildId: string | null;
  assignedGuildName: string | null;
  assignedChannelId: string | null;
  assignedChannelName: string | null;
}

export interface RelayProfileConfig {
  relayMode: RelaySettings['relayMode'];
  masterVolume: number;
  globalMute: boolean;
  activeSourceChannelId: string | null;
  activeShotcallerUserId: string | null;
  bots: BotProfileAssignment[];
}

export interface RelayProfile {
  id: string;
  name: string;
  category: ProfileCategory;
  description: string;
  config: RelayProfileConfig;
  isDemo: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ProfileDiffItem {
  target: string;
  field: string;
  from: string;
  to: string;
  disruptive: boolean;
}

export interface ProfilePreviewResult {
  profileId: string;
  profileName: string;
  relayActive: boolean;
  disruptiveChangesCount: number;
  requiresConfirmation: boolean;
  changes: ProfileDiffItem[];
}

export interface HandoverRequestEntry {
  id: string;
  requesterUserId: string;
  requesterUsername: string;
  requesterDiscordId: string | null;
  status: 'pending' | 'approved' | 'denied';
  policy: HandoverPolicy;
  createdAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
}

export interface OperatorNotification {
  id: string;
  timestamp: string;
  kind: 'disconnect' | 'reconnect_failed' | 'source_loss' | 'destination_loss' | 'handover' | 'info';
  severity: 'info' | 'warning' | 'error' | 'success';
  title: string;
  message: string;
  botId?: string;
}

export interface HealthResponse {
  ok: boolean;
  service: string;
  phase: number;
  nodeVersion: string;
  sqliteConnected: boolean;
  demoMode: boolean;
  liveDiscordGatewayEnabled: boolean;
  configuredBots?: number;
  onlineBots?: number;
  timestamp: string;
}
