import { useState, type FormEvent } from 'react';
import { KeyRound, ShieldCheck, Trash2, X } from 'lucide-react';
import type { PublicBot } from '../types';

interface BotTokenModalProps {
  bot: PublicBot;
  onClose: () => void;
  onRegisterToken: (botId: string, token: string) => Promise<void>;
  onRemoveToken: (botId: string) => Promise<void>;
}

export function BotTokenModal({
  bot,
  onClose,
  onRegisterToken,
  onRemoveToken,
}: BotTokenModalProps) {
  const [token, setToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = token.trim();
    if (trimmed.length < 20) {
      setError('Enter a valid official Discord bot application token.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await onRegisterToken(bot.id, trimmed);
      setToken('');
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Credential validation failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRemove = async () => {
    setBusy(true);
    setError(null);
    try {
      await onRemoveToken(bot.id);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed removing token.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#171E2B] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#F5A623]/15 text-[#F5A623]">
              <KeyRound className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-white">
                Register Official Discord Bot Token
              </h3>
              <p className="text-xs text-slate-400">
                {bot.displayName} ({bot.id})
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-white/5 hover:text-white"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div className="rounded-xl border border-[#20C997]/25 bg-[#20C997]/8 p-3 text-xs text-slate-300">
            <div className="flex items-start gap-2">
              <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-[#20C997]" />
              <div>
                <p className="font-medium text-white">
                  Real Discord Verification &amp; Encrypted Backend Storage
                </p>
                <p className="mt-0.5 text-slate-400">
                  Submitting validates the token via a real Discord Gateway login, captures the
                  official bot&apos;s Discord ID &amp; username, encrypts the token with
                  AES-256-GCM using an external key, and never returns the raw token to the
                  browser.
                </p>
              </div>
            </div>
          </div>

          {bot.hasToken && (
            <div className="flex items-center justify-between rounded-xl border border-white/10 bg-[#090B12]/70 px-3 py-2 text-xs">
              <span className="text-slate-300">
                Current Token: <span className="font-mono text-[#20C997]">Configured</span> (
                <span className="font-mono text-slate-400">{bot.tokenFingerprint}</span>)
              </span>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleRemove()}
                className="inline-flex items-center gap-1 rounded-lg bg-[#EF5350]/15 px-2.5 py-1 text-[11px] font-semibold text-[#EF5350] hover:bg-[#EF5350]/25"
              >
                <Trash2 className="h-3 w-3" /> Clear Token
              </button>
            </div>
          )}

          <div>
            <label htmlFor="botTokenInput" className="block text-xs font-medium text-slate-300">
              Official Discord Bot Application Token
            </label>
            <input
              id="botTokenInput"
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste official Discord Bot Token (never user tokens)"
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#090B12] px-3.5 py-2.5 font-mono text-xs text-white outline-none focus:border-[#398BE8]"
              autoComplete="off"
              autoFocus
            />
          </div>

          {error && (
            <div className="rounded-xl border border-[#EF5350]/40 bg-[#EF5350]/10 px-3 py-2 text-xs text-[#EF5350]">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2.5 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-white/10 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busy}
              className="rounded-xl bg-[#398BE8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#398BE8]/90 disabled:opacity-50"
            >
              {busy ? 'Verifying with Discord...' : 'Validate & Save Encrypted Token'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
