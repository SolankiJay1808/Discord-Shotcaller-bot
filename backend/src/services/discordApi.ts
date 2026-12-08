import { config } from '../config.js';

export interface DiscordUserProfile {
  id: string;
  username: string;
  global_name?: string | null;
  avatar?: string | null;
}

export interface DiscordApiRole {
  id: string;
  name: string;
  color: number;
  position: number;
  permissions: string;
  managed: boolean;
  hoist: boolean;
  mentionable: boolean;
}

export interface DiscordGuildInfo {
  id: string;
  name: string;
  icon: string | null;
}

export interface DiscordGuildMember {
  user?: DiscordUserProfile;
  roles: string[];
  nick?: string | null;
}

export class DiscordApiError extends Error {
  constructor(
    public readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = 'DiscordApiError';
  }
}

async function discordFetch<T>(
  path: string,
  init: RequestInit,
): Promise<T> {
  const url = `${config.discordApiBase}${path}`;
  const res = await fetch(url, init);
  const text = await res.text();
  let body: Record<string, unknown> | unknown[] = {};
  try {
    body = text ? (JSON.parse(text) as Record<string, unknown> | unknown[]) : {};
  } catch {
    body = {};
  }

  if (!res.ok) {
    const msg =
      !Array.isArray(body) && typeof body.message === 'string'
        ? body.message
        : `Discord API returned HTTP ${res.status}`;
    if (res.status === 429 && !Array.isArray(body) && typeof body.retry_after === 'number') {
      throw new DiscordApiError(429, `Discord rate limited (${body.retry_after}s): ${msg}`);
    }
    throw new DiscordApiError(res.status, msg);
  }

  return body as T;
}

export async function exchangeDiscordOAuthCode(params: {
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
}): Promise<{ access_token: string; token_type: string; scope: string; expires_in: number }> {
  const form = new URLSearchParams({
    client_id: params.clientId,
    client_secret: params.clientSecret,
    grant_type: 'authorization_code',
    code: params.code,
    redirect_uri: params.redirectUri,
  });

  return discordFetch('/oauth2/token', {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: form.toString(),
  });
}

export async function fetchDiscordCurrentUser(accessToken: string): Promise<DiscordUserProfile> {
  return discordFetch('/users/@me', {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export async function fetchOAuthGuildMember(
  accessToken: string,
  guildId: string,
): Promise<DiscordGuildMember> {
  return discordFetch(`/users/@me/guilds/${encodeURIComponent(guildId)}/member`, {
    headers: { Authorization: `Bearer ${accessToken}` },
  });
}

export async function fetchGuildWithBotToken(
  botToken: string,
  guildId: string,
): Promise<DiscordGuildInfo> {
  return discordFetch(`/guilds/${encodeURIComponent(guildId)}`, {
    headers: { Authorization: `Bot ${botToken}` },
  });
}

export async function fetchGuildRolesWithBotToken(
  botToken: string,
  guildId: string,
): Promise<DiscordApiRole[]> {
  return discordFetch(`/guilds/${encodeURIComponent(guildId)}/roles`, {
    headers: { Authorization: `Bot ${botToken}` },
  });
}

export async function fetchGuildMemberWithBotToken(
  botToken: string,
  guildId: string,
  userId: string,
): Promise<DiscordGuildMember> {
  return discordFetch(
    `/guilds/${encodeURIComponent(guildId)}/members/${encodeURIComponent(userId)}`,
    {
      headers: { Authorization: `Bot ${botToken}` },
    },
  );
}
