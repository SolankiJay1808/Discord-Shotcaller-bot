import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Copy,
  Layers,
  Pencil,
  Play,
  Plus,
  Trash2,
  X,
} from 'lucide-react';
import { api } from '../api/client';
import { DemoBadge } from '../components/DemoBadge';
import type {
  ProfileCategory,
  ProfilePreviewResult,
  RelayProfile,
  UserPermissions,
} from '../types';

interface ProfilesPageProps {
  permissions: UserPermissions;
  onProfileApplied: () => Promise<void>;
  onNotify: (kind: 'info' | 'success' | 'warning' | 'error', message: string) => void;
}

const CATEGORIES: ProfileCategory[] = ['Raid', 'GvG', 'PvP', 'Practice', 'Custom'];

export function ProfilesPage({
  permissions,
  onProfileApplied,
  onNotify,
}: ProfilesPageProps) {
  const [profiles, setProfiles] = useState<RelayProfile[]>([]);
  const [name, setName] = useState('');
  const [category, setCategory] = useState<ProfileCategory>('Raid');
  const [description, setDescription] = useState('');
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState('');
  const [editCategory, setEditCategory] = useState<ProfileCategory>('Custom');
  const [preview, setPreview] = useState<ProfilePreviewResult | null>(null);
  const [busy, setBusy] = useState(false);

  const loadProfiles = useCallback(async () => {
    const res = await api.listProfiles();
    setProfiles(res.profiles);
  }, []);

  useEffect(() => {
    void loadProfiles();
  }, [loadProfiles]);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setBusy(true);
    try {
      const res = await api.createProfile({
        name: name.trim(),
        category,
        description: description.trim(),
        captureCurrent: true,
      });
      setProfiles((prev) => [res.profile, ...prev]);
      setName('');
      setDescription('');
      onNotify('success', `Created profile "${res.profile.name}" from current setup.`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed creating profile.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveRename = async (id: string) => {
    if (!editName.trim()) return;
    try {
      const res = await api.updateProfile(id, {
        name: editName.trim(),
        category: editCategory,
      });
      setProfiles((prev) => prev.map((p) => (p.id === res.profile.id ? res.profile : p)));
      setEditingId(null);
      onNotify('success', `Updated profile "${res.profile.name}".`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed updating profile.');
    }
  };

  const handleDuplicate = async (id: string) => {
    try {
      const res = await api.duplicateProfile(id);
      setProfiles((prev) => [res.profile, ...prev]);
      onNotify('success', `Duplicated profile as "${res.profile.name}".`);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed duplicating profile.');
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await api.deleteProfile(id);
      setProfiles((prev) => prev.filter((p) => p.id !== id));
      onNotify('warning', 'Profile deleted.');
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed deleting profile.');
    }
  };

  const handlePreviewApply = async (id: string) => {
    try {
      const res = await api.previewProfile(id);
      setPreview(res.preview);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed previewing profile.');
    }
  };

  const handleConfirmApply = async () => {
    if (!preview) return;
    setBusy(true);
    try {
      await api.applyProfile(preview.profileId, true);
      await onProfileApplied();
      onNotify('success', `Applied profile "${preview.profileName}" and persisted to SQLite.`);
      setPreview(null);
    } catch (err) {
      onNotify('error', err instanceof Error ? err.message : 'Failed applying profile.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2.5">
          <Layers className="h-5 w-5 text-[#398BE8]" />
          <h2 className="text-lg font-bold text-white">Configuration Profiles</h2>
        </div>
        <p className="mt-0.5 text-xs text-slate-400">
          Save and restore source channels, 12 speaker assignments, bot enables, and audio settings.
          Loading previews changes and confirms before applying disruptive updates.
        </p>
      </div>

      {permissions.canOperateBots && (
        <form onSubmit={handleCreate} className="card-surface p-5 space-y-3">
          <p className="text-xs font-semibold text-[#398BE8] uppercase">
            Save Current Setup as Profile
          </p>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <input
              type="text"
              required
              maxLength={64}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Profile Name (e.g. Friday Reset Raid)"
              className="rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 text-xs text-white outline-none focus:border-[#398BE8]"
            />
            <select
              value={category}
              onChange={(e) => setCategory(e.target.value as ProfileCategory)}
              className="rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 text-xs text-white outline-none"
            >
              {CATEGORIES.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
            <input
              type="text"
              maxLength={240}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Optional description..."
              className="rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 text-xs text-white outline-none focus:border-[#398BE8]"
            />
          </div>
          <div className="flex justify-end">
            <button
              type="submit"
              disabled={busy}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#398BE8] px-4 py-2 text-xs font-semibold text-white hover:bg-[#398BE8]/90 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" /> Save Profile Snapshot
            </button>
          </div>
        </form>
      )}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        {profiles.map((p) => {
          const isEditing = editingId === p.id;
          const enabledSpeakers = p.config.bots.filter(
            (b) => b.botId !== 'bot-shotcaller' && b.enabled,
          ).length;

          return (
            <div key={p.id} className="card-surface p-5 flex flex-col justify-between gap-4">
              <div>
                <div className="flex items-start justify-between gap-2">
                  {isEditing ? (
                    <div className="flex flex-1 gap-2">
                      <input
                        value={editName}
                        onChange={(e) => setEditName(e.target.value)}
                        className="flex-1 rounded-lg border border-white/15 bg-[#090B12] px-2.5 py-1 text-xs text-white"
                      />
                      <select
                        value={editCategory}
                        onChange={(e) => setEditCategory(e.target.value as ProfileCategory)}
                        className="rounded-lg border border-white/15 bg-[#090B12] px-2 py-1 text-xs text-white"
                      >
                        {CATEGORIES.map((c) => (
                          <option key={c} value={c}>
                            {c}
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => void handleSaveRename(p.id)}
                        className="rounded-lg bg-[#20C997] px-2.5 py-1 text-[11px] font-semibold text-[#090B12]"
                      >
                        Save
                      </button>
                      <button
                        type="button"
                        onClick={() => setEditingId(null)}
                        className="rounded-lg border border-white/10 px-2 py-1 text-[11px] text-slate-300"
                      >
                        Cancel
                      </button>
                    </div>
                  ) : (
                    <>
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-sm font-bold text-white">{p.name}</h3>
                          <span className="rounded-full bg-[#398BE8]/15 px-2 py-0.5 text-[10px] font-semibold text-[#398BE8]">
                            {p.category}
                          </span>
                          {p.isDemo && <DemoBadge label="DEMO" />}
                        </div>
                        {p.description && (
                          <p className="mt-1 text-xs text-slate-400">{p.description}</p>
                        )}
                      </div>
                    </>
                  )}
                </div>

                <div className="mt-3 grid grid-cols-3 gap-2 rounded-xl bg-[#090B12]/70 p-2.5 text-[11px] text-slate-300">
                  <div>
                    <span className="text-slate-500">Mode:</span>{' '}
                    <span className="font-mono">{p.config.relayMode}</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Master Vol:</span>{' '}
                    <span className="font-mono">{p.config.masterVolume}%</span>
                  </div>
                  <div>
                    <span className="text-slate-500">Speakers:</span>{' '}
                    <span className="font-mono">{enabledSpeakers}/12</span>
                  </div>
                </div>
              </div>

              {permissions.canOperateBots && !isEditing && (
                <div className="flex flex-wrap items-center justify-between gap-2 border-t border-white/5 pt-3">
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        setEditingId(p.id);
                        setEditName(p.name);
                        setEditCategory(p.category);
                      }}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
                    >
                      <Pencil className="h-3 w-3" /> Rename/Edit
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDuplicate(p.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-white/10 px-2.5 py-1 text-[11px] text-slate-300 hover:text-white"
                    >
                      <Copy className="h-3 w-3" /> Duplicate
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDelete(p.id)}
                      className="inline-flex items-center gap-1 rounded-lg border border-[#EF5350]/30 px-2.5 py-1 text-[11px] text-[#EF5350] hover:bg-[#EF5350]/10"
                    >
                      <Trash2 className="h-3 w-3" /> Delete
                    </button>
                  </div>

                  <button
                    type="button"
                    onClick={() => void handlePreviewApply(p.id)}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#20C997] px-3 py-1.5 text-xs font-semibold text-[#090B12] hover:bg-[#20C997]/90"
                  >
                    <Play className="h-3.5 w-3.5" /> Preview &amp; Load
                  </button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {/* Preview & Confirmation Modal */}
      {preview && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/75 p-4 backdrop-blur-xs">
          <div className="w-full max-w-xl rounded-2xl border border-white/10 bg-[#171E2B] p-6 shadow-2xl space-y-4">
            <div className="flex items-start justify-between">
              <div>
                <h3 className="text-base font-bold text-white">
                  Preview Profile Load: {preview.profileName}
                </h3>
                <p className="text-xs text-slate-400">
                  {preview.changes.length} change(s) detected •{' '}
                  {preview.disruptiveChangesCount} disruptive connection change(s)
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="rounded-lg p-1 text-slate-400 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {preview.requiresConfirmation && (
              <div className="flex items-start gap-2 rounded-xl border border-[#F5A623]/40 bg-[#F5A623]/10 p-3 text-xs text-[#F5A623]">
                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>
                  Applying this profile changes active channels, shotcaller, or bot enable states.
                  Confirm below to apply changes to SQLite.
                </span>
              </div>
            )}

            <div className="max-h-64 overflow-y-auto space-y-1.5 rounded-xl border border-white/10 bg-[#090B12] p-3 text-xs">
              {preview.changes.length === 0 ? (
                <p className="text-slate-400">Current configuration already matches this profile.</p>
              ) : (
                preview.changes.map((c, idx) => (
                  <div
                    key={`${c.target}-${c.field}-${idx}`}
                    className="flex items-center justify-between gap-2 border-b border-white/5 py-1.5 last:border-0"
                  >
                    <div>
                      <span className="font-medium text-white">{c.target}</span>{' '}
                      <span className="font-mono text-[11px] text-slate-400">.{c.field}</span>
                      {c.disruptive && (
                        <span className="ml-2 rounded bg-[#F5A623]/15 px-1.5 py-0.5 text-[10px] text-[#F5A623]">
                          DISRUPTIVE
                        </span>
                      )}
                    </div>
                    <span className="font-mono text-[11px] text-slate-300">
                      {c.from} → <strong className="text-[#20C997]">{c.to}</strong>
                    </span>
                  </div>
                ))
              )}
            </div>

            <div className="flex justify-end gap-2.5 pt-2">
              <button
                type="button"
                onClick={() => setPreview(null)}
                className="rounded-xl border border-white/10 px-4 py-2 text-xs font-medium text-slate-300 hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void handleConfirmApply()}
                className="rounded-xl bg-[#20C997] px-4 py-2 text-xs font-semibold text-[#090B12] disabled:opacity-50"
              >
                {busy ? 'Applying...' : 'Confirm & Apply Profile'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
