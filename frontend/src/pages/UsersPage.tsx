import { useState, type FormEvent } from 'react';
import { Shield, UserPlus } from 'lucide-react';
import { DemoBadge } from '../components/DemoBadge';
import type { PublicUser, UserPermissions, UserRole } from '../types';

interface UsersPageProps {
  users: PublicUser[];
  currentUser: PublicUser;
  permissions: UserPermissions;
  onCreateUser: (payload: {
    username: string;
    password: string;
    discordUserId: string | null;
    role: UserRole;
    canEditBotNames: boolean;
    isShotcallerAuthorized: boolean;
    assistantHandoverAuthorized?: boolean;
  }) => Promise<void>;
  onUpdateUser: (
    id: string,
    patch: {
      role?: UserRole;
      canEditBotNames?: boolean;
      isShotcallerAuthorized?: boolean;
      assistantHandoverAuthorized?: boolean;
    },
  ) => Promise<void>;
}

const ROLE_OPTIONS: UserRole[] = [
  'SUPER_ADMIN',
  'BOT_OPERATOR',
  'SHOTCALLER',
  'ASSISTANT_SHOTCALLER',
  'VIEWER',
];

export function UsersPage({
  users,
  currentUser,
  permissions,
  onCreateUser,
  onUpdateUser,
}: UsersPageProps) {
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [discordUserId, setDiscordUserId] = useState('');
  const [role, setRole] = useState<UserRole>('BOT_OPERATOR');
  const [canEditBotNames, setCanEditBotNames] = useState(false);
  const [isShotcallerAuthorized, setIsShotcallerAuthorized] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleCreate = async (e: FormEvent) => {
    e.preventDefault();
    setCreating(true);
    setError(null);
    try {
      await onCreateUser({
        username: username.trim(),
        password,
        discordUserId: discordUserId.trim() || null,
        role,
        canEditBotNames,
        isShotcallerAuthorized,
      });
      setUsername('');
      setPassword('');
      setDiscordUserId('');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create user.');
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <div className="flex items-center gap-2.5">
          <h2 className="text-lg font-bold text-white">User Management &amp; RBAC</h2>
          <DemoBadge label="BACKEND ENFORCED" />
        </div>
        <p className="mt-0.5 text-xs text-slate-400">
          Permissions are computed server-side from local role + verified Discord server role
          mappings.
          {!permissions.canManageUsers && ' Only Super Admins can create or edit user roles.'}
        </p>
      </div>

      {permissions.canManageUsers && (
        <form onSubmit={handleCreate} className="card-surface p-5 space-y-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-[#398BE8] uppercase">
            <UserPlus className="h-4 w-4" /> Add Local Dashboard User
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <input
              type="text"
              required
              minLength={2}
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="Username"
              className="rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 text-xs text-white outline-none focus:border-[#398BE8]"
            />
            <input
              type="password"
              required
              minLength={6}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Password (min 6 chars)"
              className="rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 text-xs text-white outline-none focus:border-[#398BE8]"
            />
            <input
              type="text"
              value={discordUserId}
              onChange={(e) => setDiscordUserId(e.target.value)}
              placeholder="Discord User ID (optional)"
              className="rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 font-mono text-xs text-white outline-none focus:border-[#398BE8]"
            />
            <select
              value={role}
              onChange={(e) => setRole(e.target.value as UserRole)}
              className="rounded-xl border border-white/10 bg-[#090B12] px-3 py-2 text-xs text-white outline-none focus:border-[#398BE8]"
            >
              {ROLE_OPTIONS.map((r) => (
                <option key={r} value={r}>
                  {r}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap gap-5 text-xs text-slate-300">
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={canEditBotNames}
                  onChange={(e) => setCanEditBotNames(e.target.checked)}
                  className="accent-[#398BE8]"
                />
                Allow editing bot Display Names
              </label>
              <label className="inline-flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={isShotcallerAuthorized}
                  onChange={(e) => setIsShotcallerAuthorized(e.target.checked)}
                  className="accent-[#F04483]"
                />
                Authorized Shotcaller Voice Speaker
              </label>
            </div>

            <button
              type="submit"
              disabled={creating}
              className="rounded-xl bg-[#398BE8] px-4 py-2 text-xs font-semibold text-white transition hover:bg-[#398BE8]/90 disabled:opacity-50"
            >
              {creating ? 'Creating...' : 'Create User'}
            </button>
          </div>
          {error && <p className="text-xs text-[#EF5350]">{error}</p>}
        </form>
      )}

      <div className="card-surface overflow-x-auto">
        <table className="w-full text-left text-xs">
          <thead className="border-b border-white/10 bg-[#101522] text-[11px] text-slate-400 uppercase">
            <tr>
              <th className="px-4 py-3">User &amp; Auth Source</th>
              <th className="px-4 py-3">Discord User / Guild</th>
              <th className="px-4 py-3">Base App Role</th>
              <th className="px-4 py-3">Edit Names</th>
              <th className="px-4 py-3">Assistant Handover</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-white/5">
            {users.map((u) => (
              <tr key={u.id} className="hover:bg-white/[0.02]">
                <td className="px-4 py-3">
                  <div className="flex items-center gap-2">
                    <Shield className="h-3.5 w-3.5 text-[#398BE8]" />
                    <span className="font-medium text-white">{u.username}</span>
                    <span className="rounded bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-slate-300">
                      {u.authSource}
                    </span>
                    {u.isDemo && <DemoBadge label="SEEDED" />}
                    {u.id === currentUser.id && (
                      <span className="rounded bg-[#20C997]/15 px-1.5 py-0.5 text-[10px] text-[#20C997]">
                        YOU
                      </span>
                    )}
                  </div>
                </td>
                <td className="px-4 py-3 font-mono text-[11px] text-slate-300">
                  <div>{u.discordUserId ?? '—'}</div>
                  {u.discordRoleIds.length > 0 && (
                    <div className="text-[10px] text-[#20C997]">
                      {u.discordRoleIds.length} verified roles
                    </div>
                  )}
                </td>
                <td className="px-4 py-3">
                  {permissions.canManageUsers && u.id !== currentUser.id ? (
                    <select
                      value={u.role}
                      onChange={(e) => void onUpdateUser(u.id, { role: e.target.value as UserRole })}
                      className="rounded-lg border border-white/10 bg-[#090B12] px-2 py-1 text-xs text-white"
                    >
                      {ROLE_OPTIONS.map((r) => (
                        <option key={r} value={r}>
                          {r}
                        </option>
                      ))}
                    </select>
                  ) : (
                    <span className="font-mono text-slate-200">{u.role}</span>
                  )}
                </td>
                <td className="px-4 py-3">
                  <input
                    type="checkbox"
                    checked={u.role === 'SUPER_ADMIN' || u.canEditBotNames}
                    disabled={!permissions.canManageUsers || u.role === 'SUPER_ADMIN'}
                    onChange={(e) =>
                      void onUpdateUser(u.id, { canEditBotNames: e.target.checked })
                    }
                    className="accent-[#398BE8]"
                  />
                </td>
                <td className="px-4 py-3">
                  <input
                    type="checkbox"
                    checked={u.assistantHandoverAuthorized}
                    disabled={!permissions.canManageUsers}
                    onChange={(e) =>
                      void onUpdateUser(u.id, { assistantHandoverAuthorized: e.target.checked })
                    }
                    className="accent-[#F04483]"
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
