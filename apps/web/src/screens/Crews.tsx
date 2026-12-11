import { useState, useEffect } from 'react';
import type { Crew, Employee } from '@brightem/shared';
import { api } from '../api';
import { authApi, phoneLast4, useAuth } from '../auth';
import type { Account } from '../auth';
import { useI18n } from '../i18n';

// Crew management: add a crew, rename it / set its foreman, delete an empty one.
// The crew code (crews.id) is what worker tags show, so it is the name in
// capitals and is fixed once created (employees reference it).

const PROTECTED = ['UNASSIGNED'];
const toCode = (name: string) => name.trim().toUpperCase().replace(/\s+/g, ' ');

type Form = { id: string | null; name: string; foreman: string };

// Crew login = the crew's team-leader account; workers' leaders sign in with
// its 4-digit code (phone login). Username/password login gets a random
// password nobody needs.
const loginUser = (crewId: string) =>
  `tl.${crewId.toLowerCase().replace(/[^a-z0-9._@+-]+/g, '-').replace(/^-|-$/g, '')}`;
const randomPw = () => {
  const a = new Uint8Array(12);
  crypto.getRandomValues(a);
  return Array.from(a, (b) => b.toString(36).padStart(2, '0')).join('').slice(0, 16);
};

export default function Crews(): JSX.Element {
  const { t } = useI18n();
  const { session } = useAuth();
  const isAdmin = session?.role === 'admin';
  const token = session?.token ?? '';
  const [accounts, setAccounts] = useState<Account[]>([]);
  const [crews, setCrews] = useState<Crew[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [form, setForm] = useState<Form | null>(null);
  const [saving, setSaving] = useState(false);

  const load = () => {
    api.getCrews().then(setCrews).catch(() => undefined);
    api.getAllEmployees().then(setEmployees).catch(() => undefined);
    if (isAdmin) authApi.list(token).then(setAccounts).catch(() => undefined);
  };
  useEffect(load, []);

  const countOf = (id: string) => {
    const all = employees.filter((e) => e.crewId === id);
    return { active: all.filter((e) => e.active).length, total: all.length };
  };

  const save = async () => {
    if (!form) return;
    const name = form.name.trim();
    if (!name) {
      alert(t('crew.nameRequired'));
      return;
    }
    setSaving(true);
    try {
      if (form.id) {
        await api.updateCrew(form.id, { name, foreman: form.foreman.trim() || null });
      } else {
        const id = toCode(name);
        if (crews.some((c) => c.id.toUpperCase() === id)) {
          alert(t('crew.exists'));
          return;
        }
        await api.createCrew({ id, name: id, foreman: form.foreman.trim() || null });
      }
      setForm(null);
      load();
    } catch {
      alert(t('crew.error'));
    } finally {
      setSaving(false);
    }
  };

  // The active team-leader account of a crew (its login), if any.
  const loginOf = (crewId: string) =>
    accounts.find((a) => a.role === 'team_leader' && a.active && a.crewId === crewId) ?? null;

  // Create or change a crew's 4-digit login code.
  const setCode = async (c: Crew) => {
    const acc = loginOf(c.id);
    const raw = window.prompt(
      t('crew.codePrompt').replace('{name}', c.name),
      acc ? phoneLast4(acc.phone) : ''
    );
    if (raw == null) return;
    const code = raw.trim();
    if (!/^\d{4}$/.test(code)) {
      alert(t('crew.codeInvalid'));
      return;
    }
    const username = acc?.username ?? loginUser(c.id);
    if (
      accounts.some((a) => a.active && a.username !== username && phoneLast4(a.phone) === code)
    ) {
      alert(t('acct.phoneDup'));
      return;
    }
    const existing = acc ?? accounts.find((a) => a.username === username);
    try {
      await authApi.save(token, {
        username,
        displayName: existing?.displayName || `${c.name} (Team Leader)`,
        role: 'team_leader',
        crewId: c.id,
        phone: code,
        // new account: a random password (only the code is used); existing: keep it
        password: existing ? '' : randomPw(),
        active: true,
      });
      load();
    } catch (e) {
      alert(`${t('crew.error')}\n${(e as Error).message ?? e}`);
    }
  };

  const removeCode = async (c: Crew) => {
    const acc = loginOf(c.id);
    if (!acc) return;
    if (!window.confirm(t('crew.codeDeleteConfirm').replace('{name}', c.name))) return;
    try {
      await authApi.remove(token, acc.username);
      load();
    } catch (e) {
      alert(`${t('crew.error')}\n${(e as Error).message ?? e}`);
    }
  };

  const remove = async (c: Crew) => {
    const n = countOf(c.id).total;
    if (n > 0) {
      alert(t('crew.notEmpty').replace('{n}', String(n)));
      return;
    }
    if (!window.confirm(t('crew.deleteConfirm').replace('{name}', c.name))) return;
    try {
      const acc = isAdmin ? loginOf(c.id) : null;
      if (acc) await authApi.remove(token, acc.username);
      await api.deleteCrew(c.id);
      load();
    } catch {
      alert(t('crew.error'));
    }
  };

  const inputCls = 'w-full rounded-lg border border-line px-3 py-2 text-sm';
  const editable = api.canEditCrews;

  return (
    <div className="w-full">
      <div className="flex gap-2 items-center mb-3.5">
        <div className="flex-1" />
        {editable && (
          <button className="btn" onClick={() => setForm({ id: null, name: '', foreman: '' })}>
            {t('crew.add')}
          </button>
        )}
      </div>
      {!editable && <div className="note mb-3">{t('crew.readOnly')}</div>}
      {editable && !isAdmin && <div className="note mb-3">{t('crew.codeAdminOnly')}</div>}

      {form && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => !saving && setForm(null)}
        >
          <div
            className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-4 text-base font-bold text-dark">
              {form.id ? t('crew.editTitle') : t('crew.addTitle')}
            </h3>
            <div className="space-y-3">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-muted">{t('crew.name')}</span>
                <input
                  autoFocus
                  value={form.name}
                  placeholder={t('crew.namePh')}
                  onChange={(e) => setForm({ ...form, name: e.target.value })}
                  className={inputCls}
                />
                {!form.id && form.name.trim() && (
                  <span className="mt-1 inline-block crewtag">{toCode(form.name)}</span>
                )}
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-muted">{t('crew.foreman')}</span>
                <input
                  value={form.foreman}
                  onChange={(e) => setForm({ ...form, foreman: e.target.value })}
                  className={inputCls}
                />
              </label>
              {!form.id && <p className="text-xs text-muted">{t('crew.idNote')}</p>}
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                className="rounded-lg border border-line px-4 py-2 text-sm"
                disabled={saving}
                onClick={() => setForm(null)}
              >
                {t('emp.cancel')}
              </button>
              <button className="btn" disabled={saving} onClick={save}>
                {saving ? t('emp.saving') : t('emp.save')}
              </button>
            </div>
          </div>
        </div>
      )}

      <div className="panel">
        <h3 className="text-sm font-bold text-dark mb-3">
          {t('crew.listTitle')} ({crews.length})
        </h3>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>{t('crew.name')}</th>
                <th>{t('crew.foreman')}</th>
                <th className="text-right">{t('crew.workers')}</th>
                {isAdmin && <th>{t('crew.code')}</th>}
                {editable && <th className="text-center">{t('emp.thActions')}</th>}
              </tr>
            </thead>
            <tbody>
              {crews.map((c) => {
                const n = countOf(c.id);
                return (
                  <tr key={c.id}>
                    <td>
                      <span className="crewtag">{c.id}</span>
                      {c.name !== c.id && <span className="ml-2">{c.name}</span>}
                    </td>
                    <td>{c.foreman || '—'}</td>
                    <td className="text-right">
                      {n.active}
                      {n.total > n.active && (
                        <span className="text-xs text-muted"> (+{n.total - n.active} 🗄)</span>
                      )}
                    </td>
                    {isAdmin && (
                      <td>
                        {PROTECTED.includes(c.id) ? (
                          '—'
                        ) : (
                          <div className="flex items-center gap-1.5">
                            {loginOf(c.id) ? (
                              <>
                                <span className="font-mono font-bold tracking-widest">
                                  {phoneLast4(loginOf(c.id)!.phone) || '—'}
                                </span>
                                <span className="text-xs text-muted">{loginOf(c.id)!.username}</span>
                                <button
                                  onClick={() => setCode(c)}
                                  className="rounded-lg border border-line px-2 py-0.5 text-xs font-semibold text-primary hover:bg-gray-50"
                                >
                                  {t('emp.edit')}
                                </button>
                                <button
                                  onClick={() => removeCode(c)}
                                  className="rounded-lg border border-red-300 px-2 py-0.5 text-xs font-semibold text-red-600 hover:bg-red-50"
                                >
                                  {t('emp.delete')}
                                </button>
                              </>
                            ) : (
                              <button
                                onClick={() => setCode(c)}
                                className="rounded-lg border border-line px-2 py-0.5 text-xs font-semibold text-primary hover:bg-gray-50"
                              >
                                {t('crew.codeCreate')}
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    )}
                    {editable && (
                      <td className="text-center">
                        <div className="flex items-center justify-center gap-1.5">
                          <button
                            onClick={() => setForm({ id: c.id, name: c.name, foreman: c.foreman ?? '' })}
                            className="rounded-lg border border-line px-2.5 py-1 text-xs font-semibold text-primary hover:bg-gray-50"
                          >
                            {t('emp.edit')}
                          </button>
                          {!PROTECTED.includes(c.id) && (
                            <button
                              onClick={() => remove(c)}
                              className="rounded-lg border border-red-300 px-2.5 py-1 text-xs font-semibold text-red-600 hover:bg-red-50"
                            >
                              {t('emp.delete')}
                            </button>
                          )}
                        </div>
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
