import { useState, type FormEvent } from 'react';
import { ExternalLink, Info, Pencil, X } from 'lucide-react';
import type { PublicBot } from '../types';

interface EditBotNameModalProps {
  bot: PublicBot;
  onClose: () => void;
  onSave: (botId: string, newDisplayName: string) => Promise<void>;
}

export function EditBotNameModal({ bot, onClose, onSave }: EditBotNameModalProps) {
  const [name, setName] = useState(bot.displayName);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Display Name cannot be empty.');
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await onSave(bot.id, trimmed);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to save Display Name.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 p-4 backdrop-blur-xs">
      <div className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#171E2B] p-6 shadow-2xl">
        <div className="flex items-start justify-between gap-4">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-[#398BE8]/15 text-[#398BE8]">
              <Pencil className="h-4 w-4" />
            </div>
            <div>
              <h3 className="text-base font-semibold text-white">Edit Dashboard Display Name</h3>
              <p className="text-xs text-slate-400">
                {bot.botRole === 'shotcaller' ? 'Shotcaller Listener Bot' : `Speaker Bot #${bot.slotIndex}`}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 transition hover:bg-white/5 hover:text-white"
            aria-label="Close modal"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 space-y-4">
          <div>
            <label htmlFor="displayNameInput" className="block text-xs font-medium text-slate-300">
              Dashboard Display Name (Persisted in SQLite)
            </label>
            <input
              id="displayNameInput"
              type="text"
              maxLength={48}
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="mt-1.5 w-full rounded-xl border border-white/10 bg-[#090B12] px-3.5 py-2.5 text-sm text-white outline-none transition focus:border-[#398BE8]"
              placeholder="e.g. Alpha Squad Relay"
              autoFocus
            />
          </div>

          <div className="rounded-xl border border-[#398BE8]/25 bg-[#398BE8]/8 p-3 text-xs text-slate-300">
            <div className="flex items-start gap-2">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#398BE8]" />
              <div className="space-y-1">
                <p className="font-medium text-white">
                  Local dashboard label only — does not rename the Discord account
                </p>
                <p className="text-slate-400">
                  Actual Discord username remains{' '}
                  <span className="font-mono text-slate-200">{bot.discordUsername}</span> (ID:{' '}
                  <span className="font-mono text-slate-200">{bot.discordUserId}</span>). To rename the
                  Discord bot account itself, update it in the{' '}
                  <a
                    href="https://discord.com/developers/applications"
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 text-[#398BE8] underline underline-offset-2 hover:text-sky-300"
                  >
                    Discord Developer Portal <ExternalLink className="h-3 w-3" />
                  </a>
                  .
                </p>
              </div>
            </div>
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
              className="rounded-xl border border-white/10 px-4 py-2 text-xs font-medium text-slate-300 transition hover:bg-white/5"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={saving}
              className="rounded-xl bg-[#398BE8] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#398BE8]/90 disabled:opacity-50"
            >
              {saving ? 'Saving...' : 'Save Display Name'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
