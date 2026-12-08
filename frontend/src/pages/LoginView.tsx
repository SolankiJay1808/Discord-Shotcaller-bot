import { useState, type FormEvent } from 'react';
import { AlertCircle, Lock, LogIn, Radio, ShieldCheck } from 'lucide-react';
import { DemoBadge } from '../components/DemoBadge';

interface LoginViewProps {
  demoMode: boolean;
  oauthConfigured: boolean;
  authError: string | null;
  onLogin: (username: string, password: string) => Promise<void>;
}

const ERROR_MESSAGES: Record<string, string> = {
  guild_membership_required:
    'Discord login denied: your Discord account could not be verified as a member of the configured server.',
  oauth_exchange_failed: 'Discord OAuth2 token exchange failed. Check Client ID, Secret, and Redirect URI.',
  access_denied: 'Discord OAuth2 authorization was cancelled.',
};

export function LoginView({ demoMode, oauthConfigured, authError, onLogin }: LoginViewProps) {
  const [username, setUsername] = useState('admin');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(
    authError ? ERROR_MESSAGES[authError] ?? `OAuth error: ${authError}` : null,
  );

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);
    try {
      await onLogin(username, password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Sign-in failed.');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="subtle-grid-bg flex min-h-screen items-center justify-center bg-[#090B12] p-4">
      <div className="w-full max-w-md rounded-2xl border border-white/10 bg-[#171E2B] p-7 shadow-2xl">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-linear-to-br from-[#398BE8] to-[#F04483] text-white shadow-lg">
              <Radio className="h-5 w-5" />
            </div>
            <div>
              <h1 className="text-lg font-bold text-white">Shotcaller Voice Relay</h1>
              <p className="text-xs text-slate-400">Windows Localhost Control Plane</p>
            </div>
          </div>
          {demoMode && <DemoBadge label="DEMO DATA" />}
        </div>

        <div className="mt-5">
          {oauthConfigured ? (
            <a
              href="/api/auth/discord/login"
              className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#5865F2] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#4752C4]"
            >
              <LogIn className="h-4 w-4" />
              Sign in with Discord OAuth2
            </a>
          ) : (
            <div className="rounded-xl border border-white/10 bg-[#090B12]/70 p-3 text-xs text-slate-400">
              Discord OAuth2 is not configured yet. Sign in as local Super Admin to configure OAuth2
              and Guild Role Assignment in <span className="text-slate-200">Settings</span>.
            </div>
          )}
        </div>

        <div className="my-5 flex items-center gap-3 text-[11px] text-slate-500 uppercase">
          <div className="h-px flex-1 bg-white/10" />
          Local Account Sign-In
          <div className="h-px flex-1 bg-white/10" />
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label htmlFor="login-username" className="block text-xs font-medium text-slate-300">
              Username
            </label>
            <input
              id="login-username"
              type="text"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#090B12] px-3.5 py-2.5 text-sm text-white outline-none transition focus:border-[#398BE8]"
              autoComplete="username"
              required
            />
          </div>

          <div>
            <label htmlFor="login-password" className="block text-xs font-medium text-slate-300">
              Password
            </label>
            <input
              id="login-password"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#090B12] px-3.5 py-2.5 text-sm text-white outline-none transition focus:border-[#398BE8]"
              autoComplete="current-password"
              required
            />
          </div>

          {error && (
            <div className="flex items-start gap-2 rounded-xl border border-[#EF5350]/40 bg-[#EF5350]/10 px-3 py-2 text-xs text-[#EF5350]">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          <button
            type="submit"
            disabled={loading}
            className="flex w-full items-center justify-center gap-2 rounded-xl bg-[#398BE8] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#398BE8]/90 disabled:opacity-50"
          >
            <Lock className="h-4 w-4" />
            {loading ? 'Authenticating...' : 'Sign In'}
          </button>
        </form>

        {demoMode && (
          <div className="mt-5 rounded-xl border border-white/10 bg-[#090B12]/80 p-3.5 text-xs text-slate-300">
            <div className="flex items-center gap-1.5 font-semibold text-[#20C997]">
              <ShieldCheck className="h-4 w-4" />
              Seeded Localhost Accounts (RBAC Verification)
            </div>
            <ul className="mt-2 space-y-1 font-mono text-[11px] text-slate-400">
              <li>admin / admin1234 (SUPER_ADMIN)</li>
              <li>operator_lead / operator1234 (BOT_OPERATOR, edits names)</li>
              <li>operator_basic / operator1234 (BOT_OPERATOR, no rename)</li>
              <li>shotcaller_demo / shotcaller1234 (SHOTCALLER)</li>
              <li>assistant_demo / assistant1234 (ASSISTANT_SHOTCALLER)</li>
              <li>viewer / viewer1234 (VIEWER)</li>
            </ul>
          </div>
        )}
      </div>
    </div>
  );
}
