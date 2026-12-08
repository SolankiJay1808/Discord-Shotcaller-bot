import { createHash, randomUUID } from 'node:crypto';
import * as sqlite from 'node:sqlite';
import { config } from '../config.js';
import { decryptSecret, encryptSecret, hashPassword } from '../security/crypto.js';
import type {
  AccessGroup,
  ActivityLogEntry,
  BotConnectionState,
  ChannelEntry,
  DiscordGuildRole,
  DiscordRoleMapping,
  HandoverPolicy,
  HandoverRequestEntry,
  ProfileCategory,
  PublicBot,
  PublicOAuthConfigStatus,
  PublicUser,
  RelayProfile,
  RelayProfileConfig,
  RelaySettings,
  UserRole,
} from '../types.js';

type SqliteDb = sqlite.DatabaseSync;

const sqliteAny = sqlite as unknown as {
  Database?: new (path: string) => SqliteDb;
  DatabaseSync: new (path: string) => SqliteDb;
};
const DatabaseCtor = sqliteAny.Database ?? sqliteAny.DatabaseSync;

const DEFAULT_SETTINGS: RelaySettings = {
  relayMode: 'opus-passthrough',
  autoReconnect: true,
  globalMute: false,
  masterVolume: 100,
  shotcallerSelfPaused: false,
  activeSourceChannelId: '910000000000000000',
  activeShotcallerUserId: '100000000000000001',
  demoMode: true,
  allowDiscordUsernameEdit: false,
  allowMultipleShotcallers: false,
  allowOperatorVoiceTransmission: false,
  requireDiscordRoleVerification: true,
  allowAssistantShotcaller: true,
  handoverPolicy: 'super_admin_or_shotcaller_approval',
  configuredGuildId: null,
  configuredGuildName: null,
  duplicateDisplayNamePolicy: 'warn',
  allowDuplicateDestinations: false,
};

export class AppDatabase {
  public readonly db: SqliteDb;
  private stateVersion = 0;

  public getStateVersion(): number {
    return this.stateVersion;
  }

  constructor(dbPath: string = config.dbPath) {
    this.db = new DatabaseCtor(dbPath);
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.migrate();
    this.seedDefaultsIfEmpty();
    this.db.exec(
      "UPDATE bots SET connection_state = 'offline', reconnect_attempts = 0 WHERE connection_state != 'offline'",
    );
  }

  private tableHasColumn(table: string, col: string): boolean {
    const cols = this.db.prepare(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>;
    return cols.some((c) => c.name === col);
  }

  private migrate(): void {
    const existingUsersSql = this.db
      .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'users'")
      .get() as { sql?: string } | undefined;

    if (existingUsersSql?.sql && !existingUsersSql.sql.includes('BOT_OPERATOR')) {
      this.db.exec('PRAGMA foreign_keys = OFF;');
      this.db.exec(`
        BEGIN TRANSACTION;
        CREATE TABLE users_v2 (
          id TEXT PRIMARY KEY,
          username TEXT NOT NULL UNIQUE,
          password_hash TEXT NOT NULL,
          discord_user_id TEXT,
          discord_avatar_url TEXT,
          discord_guild_id TEXT,
          discord_role_ids_json TEXT NOT NULL DEFAULT '[]',
          guild_member_verified INTEGER NOT NULL DEFAULT 0,
          auth_source TEXT NOT NULL DEFAULT 'local',
          role TEXT NOT NULL CHECK(role IN ('SUPER_ADMIN', 'BOT_OPERATOR', 'SHOTCALLER', 'ASSISTANT_SHOTCALLER', 'VIEWER')),
          can_edit_bot_names INTEGER NOT NULL DEFAULT 0,
          is_shotcaller_authorized INTEGER NOT NULL DEFAULT 0,
          assistant_handover_authorized INTEGER NOT NULL DEFAULT 0,
          is_demo INTEGER NOT NULL DEFAULT 1,
          created_at TEXT NOT NULL
        );
        INSERT INTO users_v2 (
          id, username, password_hash, discord_user_id, role,
          can_edit_bot_names, is_shotcaller_authorized, is_demo, created_at
        )
        SELECT
          id, username, password_hash, discord_user_id,
          CASE WHEN role = 'OPERATOR' THEN 'BOT_OPERATOR' ELSE role END,
          can_edit_bot_names, is_shotcaller_authorized, is_demo, created_at
        FROM users;
        DROP TABLE users;
        ALTER TABLE users_v2 RENAME TO users;
        COMMIT;
      `);
      this.db.exec('PRAGMA foreign_keys = ON;');
    }

    this.db.exec(`
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        discord_user_id TEXT,
        discord_avatar_url TEXT,
        discord_guild_id TEXT,
        discord_role_ids_json TEXT NOT NULL DEFAULT '[]',
        guild_member_verified INTEGER NOT NULL DEFAULT 0,
        auth_source TEXT NOT NULL DEFAULT 'local',
        role TEXT NOT NULL CHECK(role IN ('SUPER_ADMIN', 'BOT_OPERATOR', 'SHOTCALLER', 'ASSISTANT_SHOTCALLER', 'VIEWER')),
        can_edit_bot_names INTEGER NOT NULL DEFAULT 0,
        is_shotcaller_authorized INTEGER NOT NULL DEFAULT 0,
        assistant_handover_authorized INTEGER NOT NULL DEFAULT 0,
        is_demo INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL,
        oauth_access_token_ciphertext TEXT,
        expires_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        FOREIGN KEY (user_id) REFERENCES users(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS oauth_states (
        state TEXT PRIMARY KEY,
        redirect_after_login TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS backend_secrets (
        key TEXT PRIMARY KEY,
        value_ciphertext TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS discord_guild_roles (
        guild_id TEXT NOT NULL,
        role_id TEXT NOT NULL,
        name TEXT NOT NULL,
        color INTEGER NOT NULL DEFAULT 0,
        position INTEGER NOT NULL DEFAULT 0,
        permissions TEXT NOT NULL DEFAULT '0',
        managed INTEGER NOT NULL DEFAULT 0,
        hoist INTEGER NOT NULL DEFAULT 0,
        mentionable INTEGER NOT NULL DEFAULT 0,
        fetched_at TEXT NOT NULL,
        PRIMARY KEY (guild_id, role_id)
      );

      CREATE TABLE IF NOT EXISTS discord_role_mappings (
        id TEXT PRIMARY KEY,
        guild_id TEXT NOT NULL,
        role_id TEXT NOT NULL,
        role_name TEXT NOT NULL,
        access_group TEXT NOT NULL CHECK(access_group IN ('BOT_OPERATOR', 'SHOTCALLER', 'ASSISTANT_SHOTCALLER')),
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE (guild_id, role_id, access_group)
      );

      CREATE TABLE IF NOT EXISTS bots (
        id TEXT PRIMARY KEY,
        slot_index INTEGER NOT NULL UNIQUE,
        bot_role TEXT NOT NULL CHECK(bot_role IN ('shotcaller', 'speaker')),
        display_name TEXT NOT NULL,
        discord_username TEXT NOT NULL,
        discord_user_id TEXT NOT NULL,
        token_ciphertext TEXT,
        token_fingerprint TEXT,
        token_verified_at TEXT,
        enabled INTEGER NOT NULL DEFAULT 1,
        connection_state TEXT NOT NULL DEFAULT 'offline',
        last_error TEXT,
        reconnect_attempts INTEGER NOT NULL DEFAULT 0,
        assigned_guild_id TEXT,
        assigned_guild_name TEXT,
        assigned_channel_id TEXT,
        assigned_channel_name TEXT,
        volume INTEGER NOT NULL DEFAULT 100,
        is_muted INTEGER NOT NULL DEFAULT 0,
        last_connected_at TEXT,
        updated_at TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS channels (
        id TEXT PRIMARY KEY,
        guild_id TEXT NOT NULL,
        guild_name TEXT NOT NULL,
        channel_id TEXT NOT NULL,
        channel_name TEXT NOT NULL,
        channel_role TEXT NOT NULL CHECK(channel_role IN ('source', 'destination')),
        assigned_bot_id TEXT,
        is_demo INTEGER NOT NULL DEFAULT 1,
        FOREIGN KEY (assigned_bot_id) REFERENCES bots(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS profiles (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        category TEXT NOT NULL CHECK(category IN ('Raid', 'GvG', 'PvP', 'Practice', 'Custom')),
        description TEXT NOT NULL DEFAULT '',
        config_json TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS handover_requests (
        id TEXT PRIMARY KEY,
        requester_user_id TEXT NOT NULL,
        requester_username TEXT NOT NULL,
        requester_discord_id TEXT,
        status TEXT NOT NULL CHECK(status IN ('pending', 'approved', 'denied')),
        policy TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT,
        resolved_by TEXT
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value_json TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS activity_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        timestamp TEXT NOT NULL,
        actor_user_id TEXT,
        actor_username TEXT NOT NULL,
        action TEXT NOT NULL,
        target TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('info', 'success', 'warning', 'error')),
        message TEXT NOT NULL,
        is_demo INTEGER NOT NULL DEFAULT 0
      );
    `);

    if (!this.tableHasColumn('sessions', 'oauth_access_token_ciphertext')) {
      this.db.exec('ALTER TABLE sessions ADD COLUMN oauth_access_token_ciphertext TEXT;');
    }
    if (!this.tableHasColumn('bots', 'token_fingerprint')) {
      this.db.exec('ALTER TABLE bots ADD COLUMN token_fingerprint TEXT;');
    }
    if (!this.tableHasColumn('bots', 'token_verified_at')) {
      this.db.exec('ALTER TABLE bots ADD COLUMN token_verified_at TEXT;');
    }
    if (!this.tableHasColumn('bots', 'enabled')) {
      this.db.exec('ALTER TABLE bots ADD COLUMN enabled INTEGER NOT NULL DEFAULT 1;');
    }
    if (!this.tableHasColumn('bots', 'last_error')) {
      this.db.exec('ALTER TABLE bots ADD COLUMN last_error TEXT;');
    }
    if (!this.tableHasColumn('bots', 'reconnect_attempts')) {
      this.db.exec('ALTER TABLE bots ADD COLUMN reconnect_attempts INTEGER NOT NULL DEFAULT 0;');
    }
  }

  private seedDefaultsIfEmpty(): void {
    const now = new Date().toISOString();
    const userCount = (this.db.prepare('SELECT COUNT(*) AS cnt FROM users').get() as { cnt: number }).cnt;

    if (userCount === 0) {
      const insertUser = this.db.prepare(`
        INSERT INTO users (
          id, username, password_hash, discord_user_id, role,
          can_edit_bot_names, is_shotcaller_authorized, assistant_handover_authorized, is_demo, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      const envAdminPw = process.env.ADMIN_PASSWORD?.trim();
      const defaultAdminPassword =
        envAdminPw && envAdminPw !== 'change-me-local-admin-password' ? envAdminPw : 'admin1234';
      insertUser.run('usr-admin', 'admin', hashPassword(defaultAdminPassword), '100000000000000001', 'SUPER_ADMIN', 1, 1, 1, 1, now);
      insertUser.run('usr-op-named', 'operator_lead', hashPassword('operator1234'), '100000000000000002', 'BOT_OPERATOR', 1, 0, 0, 1, now);
      insertUser.run('usr-op-basic', 'operator_basic', hashPassword('operator1234'), '100000000000000003', 'BOT_OPERATOR', 0, 0, 0, 1, now);
      insertUser.run('usr-shotcaller', 'shotcaller_demo', hashPassword('shotcaller1234'), '100000000000000004', 'SHOTCALLER', 0, 1, 0, 1, now);
      insertUser.run('usr-assistant', 'assistant_demo', hashPassword('assistant1234'), '100000000000000005', 'ASSISTANT_SHOTCALLER', 0, 0, 0, 1, now);
      insertUser.run('usr-viewer', 'viewer', hashPassword('viewer1234'), null, 'VIEWER', 0, 0, 0, 1, now);
    }

    const botCount = (this.db.prepare('SELECT COUNT(*) AS cnt FROM bots').get() as { cnt: number }).cnt;
    if (botCount === 0) {
      this.seedDefaultBots(now);
    }

    const channelCount = (this.db.prepare('SELECT COUNT(*) AS cnt FROM channels').get() as { cnt: number }).cnt;
    if (channelCount === 0) {
      this.seedDefaultChannels();
    }

    const settingsCount = (this.db.prepare('SELECT COUNT(*) AS cnt FROM settings').get() as { cnt: number }).cnt;
    if (settingsCount === 0) {
      this.db
        .prepare('INSERT INTO settings (key, value_json, updated_at) VALUES (?, ?, ?)')
        .run('relay_settings', JSON.stringify(DEFAULT_SETTINGS), now);
    }

    const profileCount = (this.db.prepare('SELECT COUNT(*) AS cnt FROM profiles').get() as { cnt: number }).cnt;
    if (profileCount === 0) {
      const bots = this.listBots();
      const baseConfig: RelayProfileConfig = {
        relayMode: 'opus-passthrough',
        masterVolume: 100,
        globalMute: false,
        activeSourceChannelId: '910000000000000000',
        activeShotcallerUserId: '100000000000000001',
        bots: bots.map((b) => ({
          botId: b.id,
          enabled: b.enabled,
          volume: b.volume,
          isMuted: b.isMuted,
          assignedGuildId: b.assignedGuildId,
          assignedGuildName: b.assignedGuildName,
          assignedChannelId: b.assignedChannelId,
          assignedChannelName: b.assignedChannelName,
        })),
      };

      this.db
        .prepare(
          `INSERT INTO profiles (id, name, category, description, config_json, is_demo, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          'prof-raid-demo',
          'Full 12-Squad Raid (Demo)',
          'Raid',
          'Demo baseline profile routing Command Source Alpha to all 12 Speaker Bots at 100% Opus passthrough.',
          JSON.stringify(baseConfig),
          now,
          now,
        );

      const pvpConfig: RelayProfileConfig = {
        ...baseConfig,
        masterVolume: 90,
        bots: baseConfig.bots.map((b, idx) =>
          idx > 4 ? { ...b, enabled: false, isMuted: true } : b,
        ),
      };
      this.db
        .prepare(
          `INSERT INTO profiles (id, name, category, description, config_json, is_demo, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, 1, ?, ?)`,
        )
        .run(
          'prof-pvp-demo',
          '4-Squad PvP Roam (Demo)',
          'PvP',
          'Demo compact profile enabling Shotcaller + Speakers 1–4 with 90% master volume.',
          JSON.stringify(pvpConfig),
          now,
          now,
        );
    }

    const logCount = (this.db.prepare('SELECT COUNT(*) AS cnt FROM activity_logs').get() as { cnt: number }).cnt;
    if (logCount === 0) {
      this.addLog({
        actorUserId: null,
        actorUsername: 'system',
        action: 'SYSTEM_INIT',
        target: 'SQLite',
        status: 'info',
        message: 'Application initialized with SQLite persistence (Phase 5 profiles, handover & Socket.IO enabled).',
        isDemo: true,
      });
    }
  }

  private seedDefaultBots(now: string): void {
    const insertBot = this.db.prepare(`
      INSERT INTO bots (
        id, slot_index, bot_role, display_name, discord_username, discord_user_id,
        token_ciphertext, enabled, connection_state, assigned_guild_id, assigned_guild_name,
        assigned_channel_id, assigned_channel_name, volume, is_muted, last_connected_at, updated_at, is_demo
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    insertBot.run(
      'bot-shotcaller', 0, 'shotcaller', 'Command Source Alpha', 'demo-shotcaller-listener',
      '120000000000000000', null, 'offline', '900000000000000001', 'Demo Coalition Server',
      '910000000000000000', 'Command-Bridge-Source', 100, 0, null, now, 1,
    );

    const squadLabels = [
      'Alpha Squad Relay', 'Bravo Squad Relay', 'Charlie Squad Relay', 'Delta Squad Relay',
      'Echo Squad Relay', 'Foxtrot Squad Relay', 'Vanguard Relay', 'Flank West Relay',
      'Flank East Relay', 'Artillery Relay', 'Recon Relay', 'Reserve Relay',
    ];

    for (let i = 1; i <= 12; i++) {
      const padded = String(i).padStart(2, '0');
      insertBot.run(
        `bot-speaker-${i}`, i, 'speaker', squadLabels[i - 1] ?? `Speaker Relay ${padded}`,
        `demo-speaker-${padded}`, `1200000000000000${padded}`, null, 'offline',
        '900000000000000001', 'Demo Coalition Server', `9100000000000000${padded}`,
        `Squad-${padded}-Comms`, 100, 0, null, now, 1,
      );
    }
  }

  private seedDefaultChannels(): void {
    const insertChannel = this.db.prepare(`
      INSERT INTO channels (id, guild_id, guild_name, channel_id, channel_name, channel_role, assigned_bot_id, is_demo)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    insertChannel.run('ch-source-1', '900000000000000001', 'Demo Coalition Server', '910000000000000000', 'Command-Bridge-Source', 'source', 'bot-shotcaller', 1);
    for (let i = 1; i <= 12; i++) {
      const padded = String(i).padStart(2, '0');
      insertChannel.run(`ch-dest-${i}`, '900000000000000001', 'Demo Coalition Server', `9100000000000000${padded}`, `Squad-${padded}-Comms`, 'destination', `bot-speaker-${i}`, 1);
    }
  }

  /**
   * Factory reset for credentials, guild roles, channel assignments, handover state, and relay settings.
   * Preserves local user accounts, active sessions, and audit logs.
   */
  public resetAllTokensAndConfig(): { bots: PublicBot[]; settings: RelaySettings } {
    const now = new Date().toISOString();
    this.db.exec('BEGIN TRANSACTION;');
    try {
      this.db.exec('DELETE FROM backend_secrets;');
      this.db.exec('DELETE FROM discord_guild_roles;');
      this.db.exec('DELETE FROM discord_role_mappings;');
      this.db.exec('DELETE FROM handover_requests;');
      this.db.exec('DELETE FROM bots;');
      this.db.exec('DELETE FROM channels;');
      this.seedDefaultBots(now);
      this.seedDefaultChannels();
      this.db
        .prepare('UPDATE settings SET value_json = ?, updated_at = ? WHERE key = ?')
        .run(JSON.stringify(DEFAULT_SETTINGS), now, 'relay_settings');
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
    this.stateVersion += 1;
    return {
      bots: this.listBots(),
      settings: this.getSettings(),
    };
  }

  // --- Backend-only encrypted secret storage ---
  public setBackendSecret(key: string, plaintext: string): void {
    const now = new Date().toISOString();
    if (!plaintext) {
      this.db.prepare('DELETE FROM backend_secrets WHERE key = ?').run(key);
      return;
    }
    const encrypted = encryptSecret(plaintext);
    this.db
      .prepare(
        `INSERT INTO backend_secrets (key, value_ciphertext, updated_at) VALUES (?, ?, ?)
         ON CONFLICT(key) DO UPDATE SET value_ciphertext = excluded.value_ciphertext, updated_at = excluded.updated_at`,
      )
      .run(key, encrypted, now);
  }

  public getBackendSecret(key: string): string | null {
    const row = this.db.prepare('SELECT value_ciphertext FROM backend_secrets WHERE key = ?').get(key) as
      | { value_ciphertext: string }
      | undefined;
    if (!row) return null;
    try {
      return decryptSecret(row.value_ciphertext);
    } catch {
      return null;
    }
  }

  public getOAuthRuntimeSecrets(): {
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    guildBotToken: string;
    guildBotTokenSource: 'dedicated' | 'bot_fallback' | 'none';
  } {
    const dedicatedGuildToken =
      this.getBackendSecret('discord_guild_bot_token') || config.discordGuildBotToken;
    if (dedicatedGuildToken) {
      return {
        clientId: this.getBackendSecret('discord_client_id') || config.discordClientId,
        clientSecret: this.getBackendSecret('discord_client_secret') || config.discordClientSecret,
        redirectUri: this.getBackendSecret('discord_redirect_uri') || config.discordRedirectUri,
        guildBotToken: dedicatedGuildToken,
        guildBotTokenSource: 'dedicated',
      };
    }

    // Fallback to any already-registered official bot token (Shotcaller first, then Speakers)
    let fallbackBotToken = '';
    for (const bot of this.listBots()) {
      if (!bot.hasToken) continue;
      const pt = this.getBotTokenPlaintext(bot.id);
      if (pt) {
        fallbackBotToken = pt;
        break;
      }
    }

    return {
      clientId: this.getBackendSecret('discord_client_id') || config.discordClientId,
      clientSecret: this.getBackendSecret('discord_client_secret') || config.discordClientSecret,
      redirectUri: this.getBackendSecret('discord_redirect_uri') || config.discordRedirectUri,
      guildBotToken: fallbackBotToken,
      guildBotTokenSource: fallbackBotToken ? 'bot_fallback' : 'none',
    };
  }

  public getPublicOAuthStatus(): PublicOAuthConfigStatus {
    const secrets = this.getOAuthRuntimeSecrets();
    const settings = this.getSettings();
    return {
      configured: Boolean(secrets.clientId && secrets.clientSecret && secrets.redirectUri),
      clientId: secrets.clientId,
      hasClientSecret: Boolean(secrets.clientSecret),
      redirectUri: secrets.redirectUri,
      hasGuildBotToken: Boolean(secrets.guildBotToken),
      configuredGuildId: settings.configuredGuildId,
      configuredGuildName: settings.configuredGuildName,
    };
  }

  // --- Settings ---
  public getSettings(): RelaySettings {
    const row = this.db.prepare('SELECT value_json FROM settings WHERE key = ?').get('relay_settings') as
      | { value_json: string }
      | undefined;
    if (!row) return { ...DEFAULT_SETTINGS };
    return { ...DEFAULT_SETTINGS, ...(JSON.parse(row.value_json) as Partial<RelaySettings>) };
  }

  public updateSettings(patch: Partial<RelaySettings>): RelaySettings {
    const current = this.getSettings();
    const next: RelaySettings = { ...current, ...patch };
    this.db
      .prepare('UPDATE settings SET value_json = ?, updated_at = ? WHERE key = ?')
      .run(JSON.stringify(next), new Date().toISOString(), 'relay_settings');
    this.stateVersion += 1;
    return next;
  }

  // --- Profiles ---
  public listProfiles(): RelayProfile[] {
    const rows = this.db
      .prepare('SELECT * FROM profiles ORDER BY updated_at DESC, name ASC')
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapProfileRow(r));
  }

  public getProfileById(id: string): RelayProfile | null {
    const row = this.db.prepare('SELECT * FROM profiles WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapProfileRow(row) : null;
  }

  public createProfile(input: {
    id?: string;
    name: string;
    category: ProfileCategory;
    description: string;
    config: RelayProfileConfig;
    isDemo?: boolean;
  }): RelayProfile {
    const id = input.id ?? `prof-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO profiles (id, name, category, description, config_json, is_demo, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, input.name, input.category, input.description,
        JSON.stringify(input.config), input.isDemo ? 1 : 0, now, now,
      );
    return this.getProfileById(id)!;
  }

  public updateProfile(
    id: string,
    patch: {
      name?: string;
      category?: ProfileCategory;
      description?: string;
      config?: RelayProfileConfig;
    },
  ): RelayProfile | null {
    const existing = this.getProfileById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE profiles SET name = ?, category = ?, description = ?, config_json = ?, updated_at = ? WHERE id = ?`,
      )
      .run(
        patch.name ?? existing.name,
        patch.category ?? existing.category,
        patch.description ?? existing.description,
        JSON.stringify(patch.config ?? existing.config),
        now,
        id,
      );
    return this.getProfileById(id);
  }

  public deleteProfile(id: string): RelayProfile | null {
    const existing = this.getProfileById(id);
    if (!existing) return null;
    this.db.prepare('DELETE FROM profiles WHERE id = ?').run(id);
    return existing;
  }

  private mapProfileRow(r: Record<string, unknown>): RelayProfile {
    return {
      id: String(r.id),
      name: String(r.name),
      category: r.category as ProfileCategory,
      description: String(r.description ?? ''),
      config: JSON.parse(String(r.config_json)) as RelayProfileConfig,
      isDemo: Boolean(r.is_demo),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  // --- Handover Requests ---
  public createHandoverRequest(input: {
    requesterUserId: string;
    requesterUsername: string;
    requesterDiscordId: string | null;
    status: HandoverRequestEntry['status'];
    policy: HandoverPolicy;
    resolvedBy?: string | null;
  }): HandoverRequestEntry {
    const id = `ho-${randomUUID().slice(0, 8)}`;
    const now = new Date().toISOString();
    const resolvedAt = input.status === 'pending' ? null : now;
    this.db
      .prepare(
        `INSERT INTO handover_requests (
          id, requester_user_id, requester_username, requester_discord_id,
          status, policy, created_at, resolved_at, resolved_by
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        id, input.requesterUserId, input.requesterUsername, input.requesterDiscordId,
        input.status, input.policy, now, resolvedAt, input.resolvedBy ?? null,
      );
    return this.getHandoverRequestById(id)!;
  }

  public getHandoverRequestById(id: string): HandoverRequestEntry | null {
    const row = this.db.prepare('SELECT * FROM handover_requests WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapHandoverRow(row) : null;
  }

  public listHandoverRequests(limit = 20): HandoverRequestEntry[] {
    const rows = this.db
      .prepare('SELECT * FROM handover_requests ORDER BY created_at DESC LIMIT ?')
      .all(limit) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapHandoverRow(r));
  }

  public resolveHandoverRequest(
    id: string,
    status: 'approved' | 'denied',
    resolvedBy: string,
  ): HandoverRequestEntry | null {
    const now = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE handover_requests SET status = ?, resolved_at = ?, resolved_by = ? WHERE id = ?')
      .run(status, now, resolvedBy, id);
    if (res.changes === 0) return null;
    return this.getHandoverRequestById(id);
  }

  private mapHandoverRow(r: Record<string, unknown>): HandoverRequestEntry {
    return {
      id: String(r.id),
      requesterUserId: String(r.requester_user_id),
      requesterUsername: String(r.requester_username),
      requesterDiscordId: r.requester_discord_id ? String(r.requester_discord_id) : null,
      status: r.status as HandoverRequestEntry['status'],
      policy: r.policy as HandoverPolicy,
      createdAt: String(r.created_at),
      resolvedAt: r.resolved_at ? String(r.resolved_at) : null,
      resolvedBy: r.resolved_by ? String(r.resolved_by) : null,
    };
  }

  // --- Discord Guild Roles & Role Mappings ---
  public saveGuildRoles(
    guildId: string,
    roles: Omit<DiscordGuildRole, 'guildId' | 'fetchedAt'>[],
  ): DiscordGuildRole[] {
    const now = new Date().toISOString();
    this.db.exec('BEGIN TRANSACTION;');
    try {
      this.db.prepare('DELETE FROM discord_guild_roles WHERE guild_id = ?').run(guildId);
      const stmt = this.db.prepare(`
        INSERT INTO discord_guild_roles (
          guild_id, role_id, name, color, position, permissions, managed, hoist, mentionable, fetched_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of roles) {
        stmt.run(
          guildId, r.roleId, r.name, r.color, r.position, r.permissions,
          r.managed ? 1 : 0, r.hoist ? 1 : 0, r.mentionable ? 1 : 0, now,
        );
      }
      this.db.exec('COMMIT;');
    } catch (err) {
      this.db.exec('ROLLBACK;');
      throw err;
    }
    return this.listGuildRoles(guildId);
  }

  public listGuildRoles(guildId: string): DiscordGuildRole[] {
    const rows = this.db
      .prepare('SELECT * FROM discord_guild_roles WHERE guild_id = ? ORDER BY position DESC, name ASC')
      .all(guildId) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      guildId: String(r.guild_id),
      roleId: String(r.role_id),
      name: String(r.name),
      color: Number(r.color),
      position: Number(r.position),
      permissions: String(r.permissions),
      managed: Boolean(r.managed),
      hoist: Boolean(r.hoist),
      mentionable: Boolean(r.mentionable),
      fetchedAt: String(r.fetched_at),
    }));
  }

  public listRoleMappings(guildId?: string | null): DiscordRoleMapping[] {
    const rows = guildId
      ? (this.db
          .prepare('SELECT * FROM discord_role_mappings WHERE guild_id = ? ORDER BY access_group ASC, role_name ASC')
          .all(guildId) as Array<Record<string, unknown>>)
      : (this.db
          .prepare('SELECT * FROM discord_role_mappings ORDER BY guild_id ASC, access_group ASC, role_name ASC')
          .all() as Array<Record<string, unknown>>);
    return rows.map((r) => this.mapRoleMappingRow(r));
  }

  public upsertRoleMapping(input: {
    id: string;
    guildId: string;
    roleId: string;
    roleName: string;
    accessGroup: AccessGroup;
    enabled: boolean;
  }): DiscordRoleMapping {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO discord_role_mappings (id, guild_id, role_id, role_name, access_group, enabled, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(guild_id, role_id, access_group) DO UPDATE SET
           role_name = excluded.role_name,
           enabled = excluded.enabled,
           updated_at = excluded.updated_at`,
      )
      .run(input.id, input.guildId, input.roleId, input.roleName, input.accessGroup, input.enabled ? 1 : 0, now, now);
    const row = this.db
      .prepare('SELECT * FROM discord_role_mappings WHERE guild_id = ? AND role_id = ? AND access_group = ?')
      .get(input.guildId, input.roleId, input.accessGroup) as Record<string, unknown>;
    this.stateVersion += 1;
    return this.mapRoleMappingRow(row);
  }

  public updateRoleMappingEnabled(id: string, enabled: boolean): DiscordRoleMapping | null {
    const res = this.db
      .prepare('UPDATE discord_role_mappings SET enabled = ?, updated_at = ? WHERE id = ?')
      .run(enabled ? 1 : 0, new Date().toISOString(), id);
    if (res.changes === 0) return null;
    this.stateVersion += 1;
    const row = this.db.prepare('SELECT * FROM discord_role_mappings WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapRoleMappingRow(row) : null;
  }

  public deleteRoleMapping(id: string): DiscordRoleMapping | null {
    const existing = this.db.prepare('SELECT * FROM discord_role_mappings WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    if (!existing) return null;
    this.db.prepare('DELETE FROM discord_role_mappings WHERE id = ?').run(id);
    this.stateVersion += 1;
    return this.mapRoleMappingRow(existing);
  }

  private mapRoleMappingRow(r: Record<string, unknown>): DiscordRoleMapping {
    return {
      id: String(r.id),
      guildId: String(r.guild_id),
      roleId: String(r.role_id),
      roleName: String(r.role_name),
      accessGroup: r.access_group as AccessGroup,
      enabled: Boolean(r.enabled),
      createdAt: String(r.created_at),
      updatedAt: String(r.updated_at),
    };
  }

  // --- OAuth State ---
  public createOAuthState(state: string, redirectAfterLogin: string, expiresAt: number): void {
    this.db
      .prepare('INSERT INTO oauth_states (state, redirect_after_login, expires_at) VALUES (?, ?, ?)')
      .run(state, redirectAfterLogin, expiresAt);
  }

  public consumeOAuthState(state: string): { redirectAfterLogin: string } | null {
    const row = this.db.prepare('SELECT * FROM oauth_states WHERE state = ?').get(state) as
      | { state: string; redirect_after_login: string; expires_at: number }
      | undefined;
    if (!row) return null;
    this.db.prepare('DELETE FROM oauth_states WHERE state = ?').run(state);
    if (row.expires_at < Date.now()) return null;
    return { redirectAfterLogin: row.redirect_after_login };
  }

  // --- Bots & Encrypted Bot Token Secrets ---
  public listBots(): PublicBot[] {
    const rows = this.db.prepare('SELECT * FROM bots ORDER BY slot_index ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapBotRow(r));
  }

  public getBotById(id: string): PublicBot | null {
    const row = this.db.prepare('SELECT * FROM bots WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapBotRow(row) : null;
  }

  public findDuplicateDisplayName(displayName: string, excludeBotId: string): PublicBot | null {
    const target = displayName.trim().toLowerCase();
    return (
      this.listBots().find(
        (b) => b.id !== excludeBotId && b.displayName.trim().toLowerCase() === target,
      ) ?? null
    );
  }

  public findDuplicateDestinationBot(channelId: string, excludeBotId: string): PublicBot | null {
    return (
      this.listBots().find(
        (b) =>
          b.id !== excludeBotId &&
          b.botRole === 'speaker' &&
          b.assignedChannelId === channelId,
      ) ?? null
    );
  }

  public updateBotDisplayName(id: string, displayName: string): PublicBot | null {
    const now = new Date().toISOString();
    const res = this.db
      .prepare('UPDATE bots SET display_name = ?, updated_at = ? WHERE id = ?')
      .run(displayName, now, id);
    if (res.changes === 0) return null;
    this.stateVersion += 1;
    return this.getBotById(id);
  }

  public setBotToken(
    id: string,
    plaintextToken: string,
    verifiedIdentity?: { discordUserId: string; discordUsername: string },
  ): PublicBot | null {
    const existing = this.getBotById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const cipher = encryptSecret(plaintextToken);
    const fingerprint = `sha256:${createHash('sha256').update(plaintextToken).digest('hex').slice(0, 8)}`;

    this.db
      .prepare(
        `UPDATE bots SET
          token_ciphertext = ?, token_fingerprint = ?, token_verified_at = ?,
          discord_user_id = ?, discord_username = ?, last_error = NULL,
          is_demo = 0, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        cipher,
        fingerprint,
        verifiedIdentity ? now : existing.tokenVerifiedAt,
        verifiedIdentity?.discordUserId ?? existing.discordUserId,
        verifiedIdentity?.discordUsername ?? existing.discordUsername,
        now,
        id,
      );
    this.stateVersion += 1;
    return this.getBotById(id);
  }

  public clearBotToken(id: string): PublicBot | null {
    const existing = this.getBotById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE bots SET
          token_ciphertext = NULL, token_fingerprint = NULL, token_verified_at = NULL,
          connection_state = 'offline', last_error = NULL, reconnect_attempts = 0, updated_at = ?
         WHERE id = ?`,
      )
      .run(now, id);
    this.stateVersion += 1;
    return this.getBotById(id);
  }

  public getBotTokenPlaintext(id: string): string | null {
    const row = this.db.prepare('SELECT token_ciphertext FROM bots WHERE id = ?').get(id) as
      | { token_ciphertext: string | null }
      | undefined;
    if (!row?.token_ciphertext) return null;
    try {
      return decryptSecret(row.token_ciphertext);
    } catch {
      return null;
    }
  }

  public updateBotRuntimeState(
    id: string,
    patch: {
      connectionState?: BotConnectionState;
      discordUserId?: string;
      discordUsername?: string;
      lastConnectedAt?: string | null;
      lastError?: string | null;
      reconnectAttempts?: number;
      tokenVerifiedAt?: string | null;
      isDemo?: boolean;
    },
  ): PublicBot | null {
    const existing = this.getBotById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE bots SET
          connection_state = ?, discord_user_id = ?, discord_username = ?,
          last_connected_at = ?, last_error = ?, reconnect_attempts = ?,
          token_verified_at = ?, is_demo = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.connectionState ?? existing.connectionState,
        patch.discordUserId ?? existing.discordUserId,
        patch.discordUsername ?? existing.discordUsername,
        patch.lastConnectedAt !== undefined ? patch.lastConnectedAt : existing.lastConnectedAt,
        patch.lastError !== undefined ? patch.lastError : existing.lastError,
        patch.reconnectAttempts ?? existing.reconnectAttempts,
        patch.tokenVerifiedAt !== undefined ? patch.tokenVerifiedAt : existing.tokenVerifiedAt,
        patch.isDemo !== undefined ? (patch.isDemo ? 1 : 0) : existing.isDemo ? 1 : 0,
        now,
        id,
      );
    this.stateVersion += 1;
    return this.getBotById(id);
  }

  public updateBotConfig(
    id: string,
    patch: {
      enabled?: boolean;
      volume?: number;
      isMuted?: boolean;
      assignedGuildId?: string | null;
      assignedGuildName?: string | null;
      assignedChannelId?: string | null;
      assignedChannelName?: string | null;
    },
  ): PublicBot | null {
    const existing = this.getBotById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    this.db
      .prepare(
        `UPDATE bots SET
          enabled = ?, volume = ?, is_muted = ?, assigned_guild_id = ?, assigned_guild_name = ?,
          assigned_channel_id = ?, assigned_channel_name = ?, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        patch.enabled !== undefined ? (patch.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
        patch.volume ?? existing.volume,
        patch.isMuted !== undefined ? (patch.isMuted ? 1 : 0) : existing.isMuted ? 1 : 0,
        patch.assignedGuildId !== undefined ? patch.assignedGuildId : existing.assignedGuildId,
        patch.assignedGuildName !== undefined ? patch.assignedGuildName : existing.assignedGuildName,
        patch.assignedChannelId !== undefined ? patch.assignedChannelId : existing.assignedChannelId,
        patch.assignedChannelName !== undefined ? patch.assignedChannelName : existing.assignedChannelName,
        now,
        id,
      );
    this.stateVersion += 1;
    return this.getBotById(id);
  }

  private mapBotRow(r: Record<string, unknown>): PublicBot {
    return {
      id: String(r.id),
      slotIndex: Number(r.slot_index),
      botRole: r.bot_role as PublicBot['botRole'],
      displayName: String(r.display_name),
      discordUsername: String(r.discord_username),
      discordUserId: String(r.discord_user_id),
      hasToken: Boolean(r.token_ciphertext),
      tokenFingerprint: r.token_fingerprint ? String(r.token_fingerprint) : null,
      tokenVerifiedAt: r.token_verified_at ? String(r.token_verified_at) : null,
      enabled: Boolean(r.enabled ?? 1),
      connectionState: r.connection_state as PublicBot['connectionState'],
      lastError: r.last_error ? String(r.last_error) : null,
      reconnectAttempts: Number(r.reconnect_attempts ?? 0),
      assignedGuildId: r.assigned_guild_id ? String(r.assigned_guild_id) : null,
      assignedGuildName: r.assigned_guild_name ? String(r.assigned_guild_name) : null,
      assignedChannelId: r.assigned_channel_id ? String(r.assigned_channel_id) : null,
      assignedChannelName: r.assigned_channel_name ? String(r.assigned_channel_name) : null,
      volume: Number(r.volume),
      isMuted: Boolean(r.is_muted),
      lastConnectedAt: r.last_connected_at ? String(r.last_connected_at) : null,
      updatedAt: String(r.updated_at),
      isDemo: Boolean(r.is_demo),
    };
  }

  public listChannels(): ChannelEntry[] {
    const rows = this.db.prepare('SELECT * FROM channels ORDER BY channel_role DESC, id ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => ({
      id: String(r.id),
      guildId: String(r.guild_id),
      guildName: String(r.guild_name),
      channelId: String(r.channel_id),
      channelName: String(r.channel_name),
      channelRole: r.channel_role as ChannelEntry['channelRole'],
      assignedBotId: r.assigned_bot_id ? String(r.assigned_bot_id) : null,
      isDemo: Boolean(r.is_demo),
    }));
  }

  // --- Users & Sessions ---
  public listUsers(): PublicUser[] {
    const rows = this.db.prepare('SELECT * FROM users ORDER BY created_at ASC').all() as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapUserRow(r));
  }

  public getUserById(id: string): PublicUser | null {
    const row = this.db.prepare('SELECT * FROM users WHERE id = ?').get(id) as
      | Record<string, unknown>
      | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  public findUserByDiscordId(discordUserId: string): PublicUser | null {
    const row = this.db
      .prepare('SELECT * FROM users WHERE discord_user_id = ?')
      .get(discordUserId) as Record<string, unknown> | undefined;
    return row ? this.mapUserRow(row) : null;
  }

  public findUserAuthByUsername(username: string): { user: PublicUser; passwordHash: string } | null {
    const row = this.db.prepare('SELECT * FROM users WHERE username = ?').get(username) as
      | Record<string, unknown>
      | undefined;
    if (!row) return null;
    return { user: this.mapUserRow(row), passwordHash: String(row.password_hash) };
  }

  public createUser(input: {
    id: string;
    username: string;
    password: string;
    discordUserId: string | null;
    role: UserRole;
    canEditBotNames: boolean;
    isShotcallerAuthorized: boolean;
    assistantHandoverAuthorized?: boolean;
  }): PublicUser {
    const now = new Date().toISOString();
    this.db
      .prepare(
        `INSERT INTO users (
          id, username, password_hash, discord_user_id, auth_source, role,
          can_edit_bot_names, is_shotcaller_authorized, assistant_handover_authorized, is_demo, created_at
        ) VALUES (?, ?, ?, ?, 'local', ?, ?, ?, ?, 0, ?)`,
      )
      .run(
        input.id, input.username, hashPassword(input.password), input.discordUserId,
        input.role, input.canEditBotNames ? 1 : 0, input.isShotcallerAuthorized ? 1 : 0,
        input.assistantHandoverAuthorized ? 1 : 0, now,
      );
    this.stateVersion += 1;
    return this.getUserById(input.id)!;
  }

  public upsertDiscordUser(input: {
    discordUserId: string;
    username: string;
    avatarUrl: string | null;
    guildId: string | null;
    discordRoleIds: string[];
    guildMemberVerified: boolean;
    defaultRole?: UserRole;
  }): PublicUser {
    const existing = this.findUserByDiscordId(input.discordUserId);
    const now = new Date().toISOString();
    const roleIdsJson = JSON.stringify(input.discordRoleIds);

    if (existing) {
      this.db
        .prepare(
          `UPDATE users SET
            username = ?, discord_avatar_url = ?, discord_guild_id = ?,
            discord_role_ids_json = ?, guild_member_verified = ?,
            auth_source = CASE WHEN id = 'usr-admin' THEN auth_source ELSE 'discord_oauth' END
           WHERE id = ?`,
        )
        .run(
          existing.id === 'usr-admin' ? existing.username : input.username,
          input.avatarUrl, input.guildId, roleIdsJson, input.guildMemberVerified ? 1 : 0, existing.id,
        );
      this.stateVersion += 1;
      return this.getUserById(existing.id)!;
    }

    const id = `usr-dc-${input.discordUserId}`;
    const collision = this.findUserAuthByUsername(input.username);
    const safeUsername = collision ? `${input.username}#${input.discordUserId.slice(-4)}` : input.username;
    this.db
      .prepare(
        `INSERT INTO users (
          id, username, password_hash, discord_user_id, discord_avatar_url,
          discord_guild_id, discord_role_ids_json, guild_member_verified, auth_source,
          role, can_edit_bot_names, is_shotcaller_authorized, assistant_handover_authorized, is_demo, created_at
        ) VALUES (?, ?, '!discord-oauth-only!', ?, ?, ?, ?, ?, 'discord_oauth', ?, 0, 0, 0, 0, ?)`,
      )
      .run(
        id, safeUsername, input.discordUserId, input.avatarUrl, input.guildId,
        roleIdsJson, input.guildMemberVerified ? 1 : 0, input.defaultRole ?? 'VIEWER', now,
      );
    this.stateVersion += 1;
    return this.getUserById(id)!;
  }

  public updateUserPermissions(
    id: string,
    patch: {
      role?: UserRole;
      canEditBotNames?: boolean;
      isShotcallerAuthorized?: boolean;
      assistantHandoverAuthorized?: boolean;
      discordUserId?: string | null;
    },
  ): PublicUser | null {
    const existing = this.getUserById(id);
    if (!existing) return null;
    this.db
      .prepare(
        `UPDATE users SET
          role = ?, can_edit_bot_names = ?, is_shotcaller_authorized = ?,
          assistant_handover_authorized = ?, discord_user_id = ?
         WHERE id = ?`,
      )
      .run(
        patch.role ?? existing.role,
        patch.canEditBotNames !== undefined ? (patch.canEditBotNames ? 1 : 0) : existing.canEditBotNames ? 1 : 0,
        patch.isShotcallerAuthorized !== undefined
          ? patch.isShotcallerAuthorized ? 1 : 0
          : existing.isShotcallerAuthorized ? 1 : 0,
        patch.assistantHandoverAuthorized !== undefined
          ? patch.assistantHandoverAuthorized ? 1 : 0
          : existing.assistantHandoverAuthorized ? 1 : 0,
        patch.discordUserId !== undefined ? patch.discordUserId : existing.discordUserId,
        id,
      );
    this.stateVersion += 1;
    return this.getUserById(id);
  }

  private mapUserRow(r: Record<string, unknown>): PublicUser {
    let roleIds: string[] = [];
    try {
      roleIds = JSON.parse(String(r.discord_role_ids_json ?? '[]')) as string[];
    } catch {
      roleIds = [];
    }
    const rawRole = String(r.role);
    const normalizedRole: UserRole =
      rawRole === 'OPERATOR' ? 'BOT_OPERATOR' : (rawRole as UserRole);

    return {
      id: String(r.id),
      username: String(r.username),
      discordUserId: r.discord_user_id ? String(r.discord_user_id) : null,
      discordAvatarUrl: r.discord_avatar_url ? String(r.discord_avatar_url) : null,
      discordGuildId: r.discord_guild_id ? String(r.discord_guild_id) : null,
      discordRoleIds: Array.isArray(roleIds) ? roleIds : [],
      guildMemberVerified: Boolean(r.guild_member_verified),
      authSource: r.auth_source === 'discord_oauth' ? 'discord_oauth' : 'local',
      role: normalizedRole,
      canEditBotNames: Boolean(r.can_edit_bot_names),
      isShotcallerAuthorized: Boolean(r.is_shotcaller_authorized),
      assistantHandoverAuthorized: Boolean(r.assistant_handover_authorized),
      isDemo: Boolean(r.is_demo),
      createdAt: String(r.created_at),
    };
  }

  public createSession(
    sessionId: string,
    userId: string,
    expiresAt: number,
    oauthAccessToken?: string | null,
  ): void {
    const tokenCipher = oauthAccessToken ? encryptSecret(oauthAccessToken) : null;
    this.db
      .prepare(
        'INSERT INTO sessions (id, user_id, oauth_access_token_ciphertext, expires_at, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .run(sessionId, userId, tokenCipher, expiresAt, Date.now());
  }

  public getSessionUser(sessionId: string): PublicUser | null {
    const row = this.db
      .prepare(
        `SELECT s.expires_at, u.* FROM sessions s
         JOIN users u ON u.id = s.user_id
         WHERE s.id = ?`,
      )
      .get(sessionId) as Record<string, unknown> | undefined;
    if (!row) return null;
    if (Number(row.expires_at) < Date.now()) {
      this.deleteSession(sessionId);
      return null;
    }
    return this.mapUserRow(row);
  }

  public deleteSession(sessionId: string): void {
    this.db.prepare('DELETE FROM sessions WHERE id = ?').run(sessionId);
  }

  public addLog(entry: {
    actorUserId: string | null;
    actorUsername: string;
    action: string;
    target: string;
    status: ActivityLogEntry['status'];
    message: string;
    isDemo?: boolean;
  }): ActivityLogEntry {
    const timestamp = new Date().toISOString();
    const res = this.db
      .prepare(
        `INSERT INTO activity_logs (timestamp, actor_user_id, actor_username, action, target, status, message, is_demo)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        timestamp, entry.actorUserId, entry.actorUsername, entry.action,
        entry.target, entry.status, entry.message, entry.isDemo ? 1 : 0,
      );

    return {
      id: Number(res.lastInsertRowid),
      timestamp,
      actorUserId: entry.actorUserId,
      actorUsername: entry.actorUsername,
      action: entry.action,
      target: entry.target,
      status: entry.status,
      message: entry.message,
      isDemo: Boolean(entry.isDemo),
    };
  }

  public listLogs(limit = 100): ActivityLogEntry[] {
    return this.queryLogs({ page: 1, pageSize: limit }).logs;
  }

  public queryLogs(params: {
    page?: number;
    pageSize?: number;
    status?: string;
    search?: string;
  }): {
    logs: ActivityLogEntry[];
    total: number;
    page: number;
    pageSize: number;
    totalPages: number;
  } {
    const pageSize = Math.min(Math.max(1, params.pageSize ?? 25), 500);
    const page = Math.max(1, params.page ?? 1);
    const clauses: string[] = [];
    const args: Array<string | number> = [];

    if (params.status && params.status !== 'all') {
      clauses.push('status = ?');
      args.push(params.status);
    }
    if (params.search && params.search.trim().length > 0) {
      const q = `%${params.search.trim().toLowerCase()}%`;
      clauses.push('(LOWER(action) LIKE ? OR LOWER(message) LIKE ? OR LOWER(actor_username) LIKE ? OR LOWER(target) LIKE ?)');
      args.push(q, q, q, q);
    }

    const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
    const total = (
      this.db.prepare(`SELECT COUNT(*) AS cnt FROM activity_logs ${where}`).get(...args) as {
        cnt: number;
      }
    ).cnt;
    const totalPages = Math.max(1, Math.ceil(total / pageSize));
    const safePage = Math.min(page, totalPages);
    const offset = (safePage - 1) * pageSize;

    const rows = this.db
      .prepare(`SELECT * FROM activity_logs ${where} ORDER BY id DESC LIMIT ? OFFSET ?`)
      .all(...args, pageSize, offset) as Array<Record<string, unknown>>;

    return {
      logs: rows.map((r) => ({
        id: Number(r.id),
        timestamp: String(r.timestamp),
        actorUserId: r.actor_user_id ? String(r.actor_user_id) : null,
        actorUsername: String(r.actor_username),
        action: String(r.action),
        target: String(r.target),
        status: r.status as ActivityLogEntry['status'],
        message: String(r.message),
        isDemo: Boolean(r.is_demo),
      })),
      total,
      page: safePage,
      pageSize,
      totalPages,
    };
  }

  public close(): void {
    this.db.close();
  }
}
