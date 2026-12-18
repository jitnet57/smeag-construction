import { useState, useEffect } from 'react';
import type { Crew, Employee } from '@brightem/shared';
import { api } from '../api';
import { authApi, phoneLast4, useAuth } from '../auth';
import type { Account } from '../auth';
import { useI18n } from '../i18n';
import { useEmployeeFields } from '../lib/employeeFields';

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

  // Crew login editor: 4-digit code and/or password of the team-leader account.
  const [login, setLogin] = useState<{ crew: Crew; code: string; password: string } | null>(null);
  const openLogin = (c: Crew) => {
    const acc = loginOf(c.id);
    setLogin({ crew: c, code: acc ? phoneLast4(acc.phone) : '', password: '' });
  };

  const saveLogin = async () => {
    if (!login) return;
    const c = login.crew;
    const acc = loginOf(c.id);
    const code = login.code.trim();
    const password = login.password;
    if (code && !/^\d{4}$/.test(code)) {
      alert(t('crew.codeInvalid'));
      return;
    }
    if (password && password.length < 6) {
      alert(t('acct.pwShort'));
      return;
    }
    if (!acc && !code && !password) {
      alert(t('crew.loginNeedOne'));
      return;
    }
    const username = acc?.username ?? loginUser(c.id);
    if (
      code &&
      accounts.some((a) => a.active && a.username !== username && phoneLast4(a.phone) === code)
    ) {
      alert(t('acct.phoneDup'));
      return;
    }
    const existing = acc ?? accounts.find((a) => a.username === username);
    setSaving(true);
    try {
      await authApi.save(token, {
        username,
        displayName: existing?.displayName || `${c.name} (Team Leader)`,
        role: 'team_leader',
        crewId: c.id,
        phone: code,
        // blank: existing keeps its password; a new account gets a random one
        password: password || (existing ? '' : randomPw()),
        active: true,
      });
      setLogin(null);
      load();
    } catch (e) {
      alert(`${t('crew.error')}\n${(e as Error).message ?? e}`);
    } finally {
      setSaving(false);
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

  // Quick "add worker to this crew" (full details stay on the Employees screen).
  const [worker, setWorker] = useState<{
    crew: Crew;
    name: string;
    nickname: string;
    position: Employee['position'];
    rate: string;
  } | null>(null);

  const saveWorker = async () => {
    if (!worker) return;
    const name = worker.name.trim();
    if (!name) {
      alert(t('emp.nameRequired'));
      return;
    }
    setSaving(true);
    try {
      await api.createEmployee({
        name,
        nickname: worker.nickname.trim() || undefined,
        crewId: worker.crew.id,
        position: worker.position,
        ratePerDay: Math.max(0, Math.floor(Number(worker.rate) || 0)),
      });
      setWorker(null);
      load();
    } catch {
      alert(t('emp.addError'));
    } finally {
      setSaving(false);
    }
  };

  // Read-only member list of one crew ("View").
  const [view, setView] = useState<{ crew: Crew; showInactive: boolean } | null>(null);
  const viewMembers = view
    ? employees
        .filter((e) => e.crewId === view.crew.id && (view.showInactive || e.active))
        .sort((a, b) => Number(b.active) - Number(a.active) || a.name.localeCompare(b.name))
    : [];
  const viewCount = view ? countOf(view.crew.id) : { active: 0, total: 0 };

  // One worker's info card, opened by clicking a row of the member list.
  const [detail, setDetail] = useState<Employee | null>(null);
  const { fields, label: fieldLabel } = useEmployeeFields();
  const detailValue = (e: Employee, key: string, builtin: boolean): string => {
    if (!builtin) return e.custom?.[key] || '—';
    if (key === 'crewId') return crews.find((c) => c.id === e.crewId)?.name ?? e.crewId ?? '—';
    const v = (e as unknown as Record<string, unknown>)[key];
    if (v === undefined || v === null || v === '') return '—';
    if (typeof v === 'number') return v.toLocaleString();
    return String(v);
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

      {worker && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => !saving && setWorker(null)}
        >
          <div
            className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-4 text-base font-bold text-dark">
              {t('emp.addTitle')} <span className="ml-1 crewtag">{worker.crew.id}</span>
            </h3>
            <div className="space-y-3">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-muted">{t('emp.thName')}</span>
                <input
                  autoFocus
                  value={worker.name}
                  placeholder="DELA CRUZ , JUAN"
                  onChange={(e) => setWorker({ ...worker, name: e.target.value })}
                  className={inputCls}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-muted">{t('emp.fNickname')}</span>
                <input
                  value={worker.nickname}
                  onChange={(e) => setWorker({ ...worker, nickname: e.target.value })}
                  className={inputCls}
                />
              </label>
              <div className="flex gap-2">
                <label className="block flex-1">
                  <span className="mb-1 block text-xs font-semibold text-muted">{t('emp.thPosition')}</span>
                  <select
                    value={worker.position}
                    onChange={(e) =>
                      setWorker({ ...worker, position: e.target.value as Employee['position'] })
                    }
                    className={inputCls}
                  >
                    <option value="SKILLED">SKILLED</option>
                    <option value="LABOR">LABOR</option>
                  </select>
                </label>
                <label className="block flex-1">
                  <span className="mb-1 block text-xs font-semibold text-muted">{t('emp.fRate')}</span>
                  <input
                    type="number"
                    min={0}
                    value={worker.rate}
                    onChange={(e) => setWorker({ ...worker, rate: e.target.value })}
                    onKeyDown={(e) => e.key === 'Enter' && saveWorker()}
                    className={inputCls}
                  />
                </label>
              </div>
              <p className="text-xs text-muted">{t('crew.addWorkerNote')}</p>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                className="rounded-lg border border-line px-4 py-2 text-sm"
                disabled={saving}
                onClick={() => setWorker(null)}
              >
                {t('emp.cancel')}
              </button>
              <button className="btn" disabled={saving} onClick={saveWorker}>
                {saving ? t('emp.saving') : t('emp.save')}
              </button>
            </div>
          </div>
        </div>
      )}

      {view && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => setView(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-2xl flex-col rounded-xl bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-3 flex items-center gap-2">
              <h3 className="flex-1 text-base font-bold text-dark">
                {t('crew.membersTitle').replace('{name}', view.crew.name)}{' '}
                <span className="text-sm font-normal text-muted">({viewCount.active})</span>
              </h3>
              {viewCount.total > viewCount.active && (
                <label className="flex items-center gap-1.5 text-xs text-muted">
                  <input
                    type="checkbox"
                    checked={view.showInactive}
                    onChange={(e) => setView({ ...view, showInactive: e.target.checked })}
                  />
                  {t('crew.showInactive').replace('{n}', String(viewCount.total - viewCount.active))}
                </label>
              )}
            </div>
            <div className="overflow-auto">
              {viewMembers.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted">{t('crew.noMembers')}</p>
              ) : (
                <table>
                  <thead>
                    <tr>
                      <th className="text-right">#</th>
                      <th>{t('emp.thName')}</th>
                      <th>{t('emp.thNickname')}</th>
                      <th>{t('emp.thPosition')}</th>
                      <th className="text-right">{t('emp.thDailyRate')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {viewMembers.map((e, i) => (
                      <tr
                        key={e.id}
                        className={`cursor-pointer hover:bg-blue-50 ${e.active ? '' : 'text-muted'}`}
                        onClick={() => setDetail(e)}
                      >
                        <td className="text-right">{i + 1}</td>
                        <td>
                          <span className="text-primary underline-offset-2 hover:underline">{e.name}</span>
                          {!e.active && (
                            <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs">
                              {t('crew.inactive')}
                            </span>
                          )}
                        </td>
                        <td>{e.nickname || '—'}</td>
                        <td>{e.position}</td>
                        <td className="text-right">{e.ratePerDay.toLocaleString()}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>
            <div className="mt-4 flex justify-end">
              <button className="rounded-lg border border-line px-4 py-2 text-sm" onClick={() => setView(null)}>
                {t('photo.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {detail && (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/40 p-4"
          onClick={() => setDetail(null)}
        >
          <div
            className="flex max-h-[85vh] w-full max-w-md flex-col rounded-xl bg-white p-5 shadow-xl"
            onClick={(ev) => ev.stopPropagation()}
          >
            <div className="mb-4 flex items-start gap-3">
              <div className="h-20 w-16 shrink-0 overflow-hidden rounded border border-line bg-gray-50">
                {detail.photoUrl ? (
                  <img src={detail.photoUrl} alt="" className="h-full w-full object-cover" />
                ) : (
                  <span className="flex h-full items-center justify-center text-2xl text-muted">👤</span>
                )}
              </div>
              <div className="min-w-0 flex-1">
                <h3 className="text-base font-bold text-dark">{detail.name}</h3>
                {detail.nickname && <div className="text-sm text-muted">{detail.nickname}</div>}
                {!detail.active && (
                  <span className="mt-1 inline-block rounded bg-gray-100 px-1.5 py-0.5 text-xs text-muted">
                    {t('crew.inactive')}
                  </span>
                )}
              </div>
            </div>
            <div className="overflow-auto">
              <table>
                <tbody>
                  {fields
                    .filter((f) => f.visible && f.key !== 'photo' && f.key !== 'name')
                    .map((f) => (
                      <tr key={f.key}>
                        <th className="w-2/5 whitespace-nowrap bg-transparent text-left text-xs font-semibold text-muted">
                          {fieldLabel(f)}
                        </th>
                        <td>{detailValue(detail, f.key, f.builtin)}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            <div className="mt-4 flex justify-end">
              <button className="rounded-lg border border-line px-4 py-2 text-sm" onClick={() => setDetail(null)}>
                {t('photo.close')}
              </button>
            </div>
          </div>
        </div>
      )}

      {login && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4"
          onClick={() => !saving && setLogin(null)}
        >
          <div
            className="w-full max-w-sm rounded-xl bg-white p-5 shadow-xl"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="mb-4 text-base font-bold text-dark">
              {t('crew.loginTitle').replace('{name}', login.crew.name)}
            </h3>
            <div className="space-y-3">
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-muted">{t('auth.username')}</span>
                <input
                  readOnly
                  value={loginOf(login.crew.id)?.username ?? loginUser(login.crew.id)}
                  className={`${inputCls} bg-gray-50 text-muted`}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-muted">{t('crew.codeLabel')}</span>
                <input
                  autoFocus
                  inputMode="numeric"
                  maxLength={4}
                  value={login.code}
                  onChange={(e) => setLogin({ ...login, code: e.target.value.replace(/\D/g, '') })}
                  className={`${inputCls} font-mono tracking-widest`}
                />
              </label>
              <label className="block">
                <span className="mb-1 block text-xs font-semibold text-muted">
                  {loginOf(login.crew.id) ? t('acct.newPassword') : t('crew.pwLabel')}
                </span>
                <input
                  type="password"
                  autoComplete="new-password"
                  value={login.password}
                  placeholder={loginOf(login.crew.id) ? t('acct.keepPassword') : t('crew.pwNew')}
                  onChange={(e) => setLogin({ ...login, password: e.target.value })}
                  onKeyDown={(e) => e.key === 'Enter' && saveLogin()}
                  className={inputCls}
                />
                <span className="mt-1 block text-xs text-muted">{t('acct.pwShort')}</span>
              </label>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button
                className="rounded-lg border border-line px-4 py-2 text-sm"
                disabled={saving}
                onClick={() => setLogin(null)}
              >
                {t('emp.cancel')}
              </button>
              <button className="btn" disabled={saving} onClick={saveLogin}>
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
                <th className="text-center">{t('emp.thActions')}</th>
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
                                  onClick={() => openLogin(c)}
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
                                onClick={() => openLogin(c)}
                                className="rounded-lg border border-line px-2 py-0.5 text-xs font-semibold text-primary hover:bg-gray-50"
                              >
                                {t('crew.codeCreate')}
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    )}
                    <td className="text-center">
                      <div className="flex items-center justify-center gap-1.5">
                        <button
                          onClick={() => setView({ crew: c, showInactive: false })}
                          className="rounded-lg border border-line px-2.5 py-1 text-xs font-semibold text-primary hover:bg-gray-50"
                        >
                          {t('crew.view')}
                        </button>
                        {editable && (
                          <>
                          <button
                            onClick={() =>
                              setWorker({ crew: c, name: '', nickname: '', position: 'SKILLED', rate: '582' })
                            }
                            className="rounded-lg border border-line px-2.5 py-1 text-xs font-semibold text-primary hover:bg-gray-50"
                          >
                            {t('crew.addWorker')}
                          </button>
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
                          </>
                        )}
                      </div>
                    </td>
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
