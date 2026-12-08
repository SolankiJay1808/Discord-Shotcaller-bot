import dotenv from 'dotenv';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const BACKEND_ROOT = join(__dirname, '..');
export const DATA_DIR = join(BACKEND_ROOT, 'data');

// Load root .env first, then backend/.env if present (skip during node:test runs)
if (!process.env.NODE_TEST_CONTEXT) {
  dotenv.config({ path: join(BACKEND_ROOT, '..', '.env') });
  dotenv.config({ path: join(BACKEND_ROOT, '.env'), override: true });
}

function cleanEnvValue(raw: string | undefined): string {
  const val = raw?.trim() || '';
  if (!val || val.startsWith('your-')) return '';
  return val;
}

mkdirSync(DATA_DIR, { recursive: true });

function loadOrCreateSecret(envName: string, fileName: string, bytes = 32): string {
  const fromEnv = process.env[envName]?.trim();
  if (fromEnv && fromEnv.length >= 32) {
    return fromEnv;
  }
  const secretPath = join(DATA_DIR, fileName);
  if (existsSync(secretPath)) {
    const existing = readFileSync(secretPath, 'utf8').trim();
    if (existing.length >= 32) return existing;
  }
  const generated = randomBytes(bytes).toString('hex');
  writeFileSync(secretPath, generated, { encoding: 'utf8', mode: 0o600 });
  return generated;
}

const ALLOWED_LOCALHOST_HOSTS = new Set(['127.0.0.1', 'localhost', '::1']);

export function isLoopbackHost(host: string): boolean {
  return ALLOWED_LOCALHOST_HOSTS.has(host.trim().toLowerCase());
}

export function isAllowedLocalRedirectUri(uri: string): boolean {
  try {
    const parsed = new URL(uri);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return false;
    }
    return ALLOWED_LOCALHOST_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

const configuredHost = process.env.HOST?.trim() || '127.0.0.1';
if (!isLoopbackHost(configuredHost) && process.env.ALLOW_NON_LOCALHOST_BIND !== 'true') {
  throw new Error(
    `Refusing to bind to non-localhost host "${configuredHost}". Set ALLOW_NON_LOCALHOST_BIND=true only with a secure reverse proxy / TLS deployment.`,
  );
}

export const config = {
  port: Number(process.env.PORT ?? '3001') || 3001,
  host: configuredHost,
  frontendPort: Number(process.env.FRONTEND_PORT ?? '5173') || 5173,
  dbPath: process.env.SQLITE_PATH?.trim() || join(DATA_DIR, 'shotcaller.sqlite'),
  // Strictly backend-only secrets — NEVER serialized to REST or WS responses
  sessionSecret: loadOrCreateSecret('SESSION_SECRET', '.session.secret'),
  masterEncryptionKeyHex: loadOrCreateSecret('MASTER_ENCRYPTION_KEY', '.master.key'),
  discordClientId: cleanEnvValue(process.env.DISCORD_CLIENT_ID),
  discordClientSecret: cleanEnvValue(process.env.DISCORD_CLIENT_SECRET),
  discordGuildBotToken: cleanEnvValue(process.env.DISCORD_GUILD_BOT_TOKEN),
  discordRedirectUri:
    cleanEnvValue(process.env.DISCORD_REDIRECT_URI) ||
    'http://127.0.0.1:3001/api/auth/discord/callback',
  discordApiBase: process.env.DISCORD_API_BASE?.trim() || 'https://discord.com/api/v10',
  discordOAuthAuthorizeUrl:
    process.env.DISCORD_OAUTH_AUTHORIZE_URL?.trim() || 'https://discord.com/oauth2/authorize',
  sessionCookieName: 'sc_session',
  sessionTtlMs: 1000 * 60 * 60 * 24 * 7, // 7 days
  oauthStateTtlMs: 1000 * 60 * 10, // 10 minutes
  frontendDistDir: join(BACKEND_ROOT, '..', 'frontend', 'dist'),
};
