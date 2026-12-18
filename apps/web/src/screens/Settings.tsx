import { useState, useEffect } from 'react';
import {
  DEFAULT_EMPLOYEE_FIELDS,
  DEFAULT_OT_MULTIPLIER,
  DEFAULT_SKILLS,
  otMultiplierOf,
  FOREMAN_TEAM_KEY,
  attendanceTimesOf,
  attendanceSchedulesOf,
  hhmmToHour,
  REQUIRED_EMPLOYEE_FIELDS,
  employeeFieldsOf,
  skillsOf,
} from '@brightem/shared';
import type {
  PayrollConfig,
  OvertimeMultipliers,
  NightDifferential,
  SkillDef,
  EmployeeFieldDef,
  EmployeeFieldType,
  AttendanceTimes,
  AttendanceSchedule,
} from '@brightem/shared';
import { api } from '../api';
import { useI18n } from '../i18n';
import { setAttendanceTimes, manilaNow, useAuth, canOverrideTimes } from '../auth';
import { readGps } from '../lib/geo';

// 17.25 → "17:15"
const hourToHhmm = (h: number) => {
  const m = Math.round(h * 60) % (24 * 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
};

// A skill row being edited; `isNew` rows get their key generated on save.
type SkillRow = SkillDef & { isNew?: boolean };
// An employee info field row being edited; `isNew` rows get a key on save.
type FieldRow = EmployeeFieldDef & { isNew?: boolean };

const slug = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');

export default function Settings() {
  const { t } = useI18n();
  const [config, setConfig] = useState<PayrollConfig | null>(null);
  const [siteReading, setSiteReading] = useState(false);
  const [gpsBusy, setGpsBusy] = useState(false);
  const { session } = useAuth();
  const [siteAcc, setSiteAcc] = useState<number | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [skills, setSkills] = useState<SkillRow[]>([]);
  const [fields, setFields] = useState<FieldRow[]>([]);

  useEffect(() => {
    setLoading(true);
    api
      .getConfig()
      .then((data) => {
        setConfig(data);
        setSkills(skillsOf(data).map((sk) => ({ ...sk })));
        setFields(employeeFieldsOf(data).map((f) => ({ ...f })));
      })
      .finally(() => setLoading(false));
  }, []);

  const handleOvertimeChange = (field: keyof OvertimeMultipliers, value: number) => {
    if (!config) return;
    setConfig({
      ...config,
      overtime: {
        ...config.overtime,
        [field]: value,
      },
    });
  };

  const handleNightDiffChange = <K extends keyof NightDifferential>(field: K, value: NightDifferential[K]) => {
    if (!config) return;
    setConfig({
      ...config,
      nightDifferential: {
        ...config.nightDifferential,
        [field]: value,
      },
    });
  };

  // Work schedule columns: index -1 = base times (before any dated schedule),
  // 0.. = dated schedules in the order shown.
  const schedules = config?.attendanceSchedules ?? [];
  const updateAttTimes = (col: number, patch: Partial<AttendanceSchedule>) => {
    if (!config) return;
    if (col < 0) {
      setConfig({ ...config, attendanceTimes: { ...attendanceTimesOf(config), ...patch } });
    } else {
      setConfig({
        ...config,
        attendanceSchedules: schedules.map((sc, i) => (i === col ? { ...sc, ...patch } : sc)),
      });
    }
  };
  const addSchedule = () => {
    if (!config) return;
    // Starts from the latest schedule's times, on the Friday after today
    // (pay weeks run Friday → Thursday).
    const last = schedules.length ? schedules[schedules.length - 1] : attendanceTimesOf(config);
    const d = new Date();
    d.setDate(d.getDate() + ((5 - d.getDay() + 7) % 7 || 7));
    const from = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    setConfig({ ...config, attendanceSchedules: [...schedules, { ...last, from }] });
  };
  const removeSchedule = (col: number) => {
    if (!config || !confirm(t('set.schedRemoveConfirm'))) return;
    setConfig({ ...config, attendanceSchedules: schedules.filter((_, i) => i !== col) });
  };

  const updateSkill = (i: number, patch: Partial<SkillDef>) =>
    setSkills((prev) => prev.map((sk, j) => (j === i ? { ...sk, ...patch } : sk)));

  const moveSkill = (i: number, dir: -1 | 1) =>
    setSkills((prev) => {
      const j = i + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const removeSkill = (i: number) => {
    if (!skills[i].isNew && !window.confirm(t('set.skillDeleteConfirm'))) return;
    setSkills((prev) => prev.filter((_, j) => j !== i));
  };

  const addSkill = () =>
    setSkills((prev) => [...prev, { key: '', header: '', en: '', ko: '', isNew: true }]);

  const resetSkills = () => {
    if (!window.confirm(t('set.skillResetConfirm'))) return;
    setSkills(DEFAULT_SKILLS.map((sk) => ({ ...sk })));
  };

  // Validate the skill list and give new rows a stable, unique key.
  const finalizeSkills = (): SkillDef[] | null => {
    const rows = skills.map((sk) => ({
      ...sk,
      header: sk.header.trim().toUpperCase(),
      en: sk.en.trim(),
      ko: sk.ko.trim(),
    }));
    if (rows.some((sk) => !sk.header && !sk.en && !sk.ko)) {
      alert(t('set.skillNeedName'));
      return null;
    }
    const heads = rows.map((sk) => sk.header).filter(Boolean);
    const dup = heads.find((h, i) => heads.indexOf(h) !== i);
    if (dup) {
      alert(`${t('set.skillDupHeader')}: ${dup}`);
      return null;
    }
    const used = new Set<string>([FOREMAN_TEAM_KEY, ...rows.filter((sk) => !sk.isNew).map((sk) => sk.key)]);
    return rows.map(({ isNew, ...sk }) => {
      if (!isNew) return sk;
      const base = slug(sk.header || sk.en) || 'skill';
      let key = base;
      for (let n = 2; used.has(key); n++) key = `${base}_${n}`;
      used.add(key);
      return { ...sk, key };
    });
  };

  // --- Employee info fields ------------------------------------------------
  const updateField = (i: number, patch: Partial<EmployeeFieldDef>) =>
    setFields((prev) => prev.map((f, j) => (j === i ? { ...f, ...patch } : f)));

  const moveField = (i: number, dir: -1 | 1) =>
    setFields((prev) => {
      const j = i + dir;
      if (j < 0 || j >= prev.length) return prev;
      const next = [...prev];
      [next[i], next[j]] = [next[j], next[i]];
      return next;
    });

  const removeField = (i: number) => {
    if (!fields[i].isNew && !window.confirm(t('set.fieldDeleteConfirm'))) return;
    setFields((prev) => prev.filter((_, j) => j !== i));
  };

  const addField = () =>
    setFields((prev) => [
      ...prev,
      { key: '', en: '', ko: '', visible: true, builtin: false, type: 'text', isNew: true },
    ]);

  const resetFields = () => {
    if (!window.confirm(t('set.fieldResetConfirm'))) return;
    setFields(DEFAULT_EMPLOYEE_FIELDS.map((f) => ({ ...f })));
  };

  const finalizeFields = (): EmployeeFieldDef[] | null => {
    const rows = fields.map((f) => ({ ...f, en: f.en.trim(), ko: f.ko.trim() }));
    if (rows.some((f) => !f.en && !f.ko)) {
      alert(t('set.fieldNeedName'));
      return null;
    }
    const used = new Set<string>([
      ...DEFAULT_EMPLOYEE_FIELDS.map((f) => f.key),
      ...rows.filter((f) => !f.isNew).map((f) => f.key),
    ]);
    return rows.map(({ isNew, ...f }) => {
      if (!isNew) return f;
      const base = `c_${slug(f.en) || 'field'}`;
      let key = base;
      for (let n = 2; used.has(key); n++) key = `${base}_${n}`;
      used.add(key);
      return { ...f, key };
    });
  };

  const handleSave = async () => {
    if (!config) return;
    const finalSkills = finalizeSkills();
    if (!finalSkills) return;
    const finalFields = finalizeFields();
    if (!finalFields) return;
    const dates = schedules.map((sc) => sc.from);
    if (dates.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))) {
      alert(t('set.schedNeedDate'));
      return;
    }
    if (new Set(dates).size !== dates.length) {
      alert(t('set.schedDupDate'));
      return;
    }
    setSaving(true);
    try {
      // The GPS unlock is switched on its own (Attendance / this panel): keep
      // the value saved on the server, not the one this page loaded.
      const live = await api.getConfig().catch(() => null);
      const next = {
        ...config,
        gpsUnlock: live ? live.gpsUnlock ?? null : config.gpsUnlock ?? null,
        attendanceTimes: attendanceTimesOf(config),
        attendanceSchedules: attendanceSchedulesOf(config),
        skills: finalSkills,
        employeeFields: finalFields,
      };
      await api.updateConfig(next);
      setAttendanceTimes(next);
      setConfig(next);
      setSkills(finalSkills.map((sk) => ({ ...sk })));
      setFields(finalFields.map((f) => ({ ...f })));
      alert(t('set.saved'));
    } catch (error) {
      alert(t('set.saveError'));
    } finally {
      setSaving(false);
    }
  };

  if (loading) {
    return <div className="text-center text-gray-500 py-8">{t('set.loading')}</div>;
  }

  if (!config) {
    return (
      <div className="text-center text-gray-500 py-8">{t('set.loadError')}</div>
    );
  }

  return (
    <div className="w-full max-w-4xl">
      {/* Overtime & Holiday Multipliers */}
      <div className="panel">
        <h3 className="text-sm font-bold text-dark mb-3">
          <span className="inline-block w-1 h-4 bg-primary rounded mr-2" />
          {t('set.otTitle')}
        </h3>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>{t('set.thType')}</th>
                <th className="text-center">{t('set.thMultiplier')}</th>
                <th>{t('set.thCondition')}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>{t('set.regularOt')}</td>
                <td className="text-center">
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={Number.isNaN(config.overtime.regularMultiplier) ? '' : config.overtime.regularMultiplier ?? DEFAULT_OT_MULTIPLIER}
                    onChange={(e) => handleOvertimeChange('regularMultiplier', parseFloat(e.target.value))}
                    className="border border-line rounded px-2 py-1 w-24 text-center"
                  />
                  <span className="ml-1 text-xs text-gray-500">×</span>
                </td>
                <td>{t('set.regularOtCond')}</td>
              </tr>
              <tr>
                <td>{t('set.drd')}</td>
                <td className="text-center">
                  <input
                    type="number"
                    step="0.01"
                    value={config.overtime.restDay}
                    onChange={(e) => handleOvertimeChange('restDay', parseFloat(e.target.value))}
                    className="border border-line rounded px-2 py-1 w-20 text-center"
                  />
                </td>
                <td>{t('set.drdCond')}</td>
              </tr>
              <tr>
                <td>{t('set.specialHoliday')}</td>
                <td className="text-center">
                  <input
                    type="number"
                    step="0.01"
                    value={config.overtime.specialHoliday}
                    onChange={(e) => handleOvertimeChange('specialHoliday', parseFloat(e.target.value))}
                    className="border border-line rounded px-2 py-1 w-20 text-center"
                  />
                </td>
                <td>{t('set.specialHolidayCond')}</td>
              </tr>
              <tr>
                <td>{t('set.legalHoliday')}</td>
                <td className="text-center">
                  <input
                    type="number"
                    step="0.01"
                    value={config.overtime.legalHoliday}
                    onChange={(e) => handleOvertimeChange('legalHoliday', parseFloat(e.target.value))}
                    className="border border-line rounded px-2 py-1 w-20 text-center"
                  />
                </td>
                <td>{t('set.legalHolidayCond')}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="note">
          {t('set.otNote')}
        </div>
      </div>

      {/* Statutory Deductions */}
      <div className="panel">
        <h3 className="text-sm font-bold text-dark mb-3">
          <span className="inline-block w-1 h-4 bg-primary rounded mr-2" />
          {t('set.statutoryTitle')}
        </h3>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th>{t('set.thItem')}</th>
                <th>{t('set.thMethod')}</th>
                <th>{t('set.thRemark')}</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>
                  <b>SSS</b>
                </td>
                <td>{t('set.sssMethod')}</td>
                <td>
                  <div className="banner" style={{ margin: 0, padding: '4px 8px', fontSize: '10px' }}>
                    {t('set.clientProvide')}
                  </div>
                </td>
              </tr>
              <tr>
                <td>
                  <b>PhilHealth</b>
                </td>
                <td>{t('set.rateMethod')}</td>
                <td>
                  <div className="banner" style={{ margin: 0, padding: '4px 8px', fontSize: '10px' }}>
                    {t('set.clientProvide')}
                  </div>
                </td>
              </tr>
              <tr>
                <td>
                  <b>Pag-IBIG</b>
                </td>
                <td>{t('set.rateMethod')}</td>
                <td>
                  <div className="banner" style={{ margin: 0, padding: '4px 8px', fontSize: '10px' }}>
                    {t('set.clientProvide')}
                  </div>
                </td>
              </tr>
              <tr>
                <td>
                  <b>{t('set.loan')}</b>
                </td>
                <td>{t('set.loanMethod')}</td>
                <td>{t('set.loanRemark')}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="note">
          {t('set.statutoryNote')}
        </div>
      </div>

      {/* Work schedule by start date */}
      {(() => {
        const cols: { col: number; from: string | null; at: AttendanceTimes }[] = [
          { col: -1, from: null, at: attendanceTimesOf(config) },
          ...schedules.map((sc, i) => ({ col: i, from: sc.from, at: { ...attendanceTimesOf(config), ...sc } })),
        ];
        const today = manilaNow().date;
        const inEffect = attendanceSchedulesOf(config).filter((sc) => sc.from <= today).pop()?.from ?? null;
        const timeRow = (label: string, key: 'checkIn' | 'checkOut' | 'lunchStart' | 'lunchEnd' | 'otButtonsFrom', cond?: string) => (
          <tr key={key}>
            <td className="whitespace-nowrap">{label}</td>
            {cols.map((c) => (
              <td key={c.col} className="text-center">
                <input
                  type="time"
                  aria-label={`${label} ${c.from ?? t('set.schedBase')}`}
                  value={c.at[key] ?? ''}
                  onChange={(e) => e.target.value && updateAttTimes(c.col, { [key]: e.target.value })}
                  className="border border-line rounded px-2 py-1 w-28 text-center"
                />
              </td>
            ))}
            <td className="text-xs text-muted min-w-[12rem]">{cond}</td>
          </tr>
        );
        return (
          <div className="panel">
            <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
              <h3 className="text-sm font-bold text-dark">
                <span className="inline-block w-1 h-4 bg-primary rounded mr-2" />
                {t('set.schedTitle')}
              </h3>
              <button type="button" className="btn ghost !py-1 text-xs" onClick={addSchedule}>
                + {t('set.schedAdd')}
              </button>
            </div>
            <div className="overflow-x-auto">
              <table>
                <thead>
                  <tr>
                    <th>{t('set.schedFrom')}</th>
                    {cols.map((c) => (
                      <th key={c.col} className="text-center align-top">
                        {c.from == null ? (
                          <div className="py-1">{t('set.schedBase')}</div>
                        ) : (
                          <div className="flex items-center justify-center gap-1">
                            <input
                              type="date"
                              aria-label={t('set.schedFrom')}
                              value={c.from}
                              onChange={(e) => updateAttTimes(c.col, { from: e.target.value })}
                              className="border border-line rounded px-1 py-1 w-36 text-center font-normal"
                            />
                            <button
                              type="button"
                              title={t('set.schedRemove')}
                              aria-label={t('set.schedRemove')}
                              onClick={() => removeSchedule(c.col)}
                              className="text-muted hover:text-red-600 px-1"
                            >
                              ✕
                            </button>
                          </div>
                        )}
                        {c.from === inEffect && (
                          <div className="text-[11px] font-normal text-green-700">{t('set.schedNow')}</div>
                        )}
                      </th>
                    ))}
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {timeRow(t('set.attCheckIn'), 'checkIn', t('set.attCheckInCond'))}
                  {timeRow(t('set.schedLunchStart'), 'lunchStart', t('set.schedLunchCond'))}
                  {timeRow(t('set.schedLunchEnd'), 'lunchEnd')}
                  {timeRow(t('set.attCheckOut'), 'checkOut', t('set.schedCheckOutCond'))}
                  <tr>
                    <td className="whitespace-nowrap">{t('set.attGrace')}</td>
                    {cols.map((c) => (
                      <td key={c.col} className="text-center whitespace-nowrap">
                        <input
                          type="number"
                          min={0}
                          max={240}
                          step={1}
                          aria-label={`${t('set.attGrace')} ${c.from ?? t('set.schedBase')}`}
                          value={c.at.checkOutGraceMin}
                          onChange={(e) =>
                            updateAttTimes(c.col, { checkOutGraceMin: Math.max(0, Math.round(Number(e.target.value) || 0)) })
                          }
                          className="border border-line rounded px-2 py-1 w-16 text-center"
                        />{' '}
                        <span className="text-xs text-muted">
                          → {hourToHhmm(hhmmToHour(c.at.checkOut) + c.at.checkOutGraceMin / 60)}
                        </span>
                      </td>
                    ))}
                    <td className="text-xs text-muted">{t('set.schedGraceCond')}</td>
                  </tr>
                  {timeRow(t('set.otButtonsFrom'), 'otButtonsFrom', t('set.otButtonsFromCond'))}
                </tbody>
              </table>
            </div>
            <div className="note">{t('set.schedNote')}</div>
            <div className="note">{t('set.attNote')}</div>
          </div>
        );
      })()}

      {/* Overtime & night shift */}
      {(() => {
        const nd = config.nightDifferential;
        const paidAsOt = nd.paidAsOvertime !== false;
        return (
          <div className="panel">
            <h3 className="text-sm font-bold text-dark mb-3">
              <span className="inline-block w-1 h-4 bg-primary rounded mr-2" />
              {t('set.shiftTitle')}
            </h3>
            <div className="overflow-x-auto">
              <table>
                <tbody>
                  <tr>
                    <td>{t('set.otCount')}</td>
                    <td className="text-center whitespace-nowrap">{t('set.otRateFormula')} × {otMultiplierOf(config)}</td>
                    <td>{t('set.otCountCond')}</td>
                  </tr>
                  <tr>
                    <td>{t('set.nightStart')}</td>
                    <td className="text-center">
                      <input
                        type="time"
                        value={hourToHhmm(nd.windowStart)}
                        onChange={(e) => e.target.value && handleNightDiffChange('windowStart', hhmmToHour(e.target.value))}
                        className="border border-line rounded px-2 py-1 w-28 text-center"
                      />
                    </td>
                    <td rowSpan={2}>{t('set.nightWindowCond')}</td>
                  </tr>
                  <tr>
                    <td>{t('set.nightEnd')}</td>
                    <td className="text-center">
                      <input
                        type="time"
                        value={hourToHhmm(nd.windowEnd)}
                        onChange={(e) => e.target.value && handleNightDiffChange('windowEnd', hhmmToHour(e.target.value))}
                        className="border border-line rounded px-2 py-1 w-28 text-center"
                      />
                    </td>
                  </tr>
                  <tr>
                    <td>{t('set.nightDiff')}</td>
                    <td className="text-center">
                      <input
                        type="number"
                        step="0.01"
                        min={0}
                        value={nd.ratePct}
                        onChange={(e) => handleNightDiffChange('ratePct', parseFloat(e.target.value))}
                        className="border border-line rounded px-2 py-1 w-20 text-center"
                      />
                    </td>
                    <td>{t('set.nightRateCond')}</td>
                  </tr>
                  <tr>
                    <td>{t('set.nightPaidAsOt')}</td>
                    <td className="text-center">
                      <input
                        type="checkbox"
                        checked={paidAsOt}
                        onChange={(e) => handleNightDiffChange('paidAsOvertime', e.target.checked)}
                        className="h-4 w-4"
                      />
                    </td>
                    <td>{t(paidAsOt ? 'set.nightPaidAsOtOn' : 'set.nightPaidAsOtOff')}</td>
                  </tr>
                </tbody>
              </table>
            </div>
            <div className="note">{t('set.shiftNote')}</div>
          </div>
        );
      })()}

      {/* Site location: GPS check-in / check-out */}
      <div className="panel">
        <h3 className="text-sm font-bold text-dark mb-3">
          <span className="inline-block w-1 h-4 bg-primary rounded mr-2" />
          {t('set.siteTitle')}
        </h3>
        <div className="note mb-3">{t('set.siteNote')}</div>
        {canOverrideTimes(session) && (() => {
          const unlocked = config.gpsUnlock?.date === manilaNow().date;
          const toggle = async (unlock: boolean) => {
            if (!unlock && !confirm(t('att.gpsLockConfirm'))) return;
            setGpsBusy(true);
            try {
              await api.setGpsUnlock(unlock);
              setConfig((c) => c && { ...c, gpsUnlock: unlock ? { date: manilaNow().date, by: session?.displayName } : null });
            } catch (e) {
              alert(String((e as Error)?.message ?? e));
            } finally {
              setGpsBusy(false);
            }
          };
          return (
            <div className={`flex flex-wrap items-center gap-2 text-sm font-bold rounded-lg px-3 py-2 mb-3 ${unlocked ? 'bg-amber-50 text-amber-800' : 'bg-gray-50 text-dark'}`}>
              {unlocked
                ? <>🔓 {t('att.gpsUnlockedBanner').replace('{by}', config.gpsUnlock?.by ?? '—')}</>
                : <>🔒 {t('set.gpsLockedNow')}</>}
              <button className={`btn ${unlocked ? 'ghost' : ''} !py-1 !px-2 text-xs`} disabled={gpsBusy} onClick={() => toggle(!unlocked)}>
                {unlocked ? `🔒 ${t('att.gpsLockAgain')}` : `🔓 ${t('att.gpsUnlockToday')}`}
              </button>
            </div>
          );
        })()}
        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            className="btn"
            disabled={siteReading}
            onClick={async () => {
              setSiteReading(true);
              try {
                const fix = await readGps(20000);
                setSiteAcc(fix.acc);
                setConfig((c) => c && {
                  ...c,
                  siteLocation: { lat: fix.lat, lng: fix.lng, radiusM: c.siteLocation?.radiusM ?? 50 },
                });
              } catch (e) {
                alert(t(e === 'denied' ? 'att.gpsDenied' : 'att.gpsOff'));
              } finally {
                setSiteReading(false);
              }
            }}
          >
            {siteReading ? t('set.siteReading') : t('set.siteUseHere')}
          </button>
          <label className="flex items-center gap-2 text-sm">
            {t('set.siteRadius')}
            <input
              type="number"
              min={10}
              step={5}
              value={config.siteLocation?.radiusM ?? 50}
              disabled={!config.siteLocation}
              onChange={(e) => config.siteLocation && setConfig({
                ...config,
                siteLocation: { ...config.siteLocation, radiusM: Math.max(10, Math.round(Number(e.target.value) || 50)) },
              })}
              className="border border-line rounded px-2 py-1 w-20 text-center"
            />
            m
          </label>
          {config.siteLocation && (
            <button type="button" className="btn ghost" onClick={() => {
              const { siteLocation: _, ...rest } = config;
              setConfig(rest);
              setSiteAcc(null);
            }}>
              {t('set.siteClear')}
            </button>
          )}
        </div>
        <div className="text-xs text-muted mt-2">
          {config.siteLocation ? (
            <>
              <a
                className="underline"
                target="_blank"
                rel="noreferrer"
                href={`https://maps.google.com/?q=${config.siteLocation.lat},${config.siteLocation.lng}`}
              >
                {config.siteLocation.lat.toFixed(6)}, {config.siteLocation.lng.toFixed(6)}
              </a>
              {siteAcc != null && <> · {t('set.siteAcc').replace('{a}', String(siteAcc))}</>}
            </>
          ) : t('set.siteNone')}
        </div>
      </div>

      {/* Incentive Configuration */}
      <div className="panel">
        <h3 className="text-sm font-bold text-dark mb-3">
          <span className="inline-block w-1 h-4 bg-primary rounded mr-2" />
          {t('set.otherTitle')}
        </h3>
        <div className="space-y-3">
          <div>
            <label className="block text-sm font-bold text-dark mb-1">
              {t('set.incentiveRate')}
            </label>
            <div className="flex gap-2">
              <input
                type="number"
                value={config.incentiveDailyRate}
                onChange={(e) =>
                  setConfig({ ...config, incentiveDailyRate: parseFloat(e.target.value) })
                }
                className="border border-line rounded px-3 py-2 w-32"
              />
              <span className="text-sm text-muted pt-2">{t('set.perWorkedDay')}</span>
            </div>
          </div>
          <div>
            <label className="block text-sm font-bold text-dark mb-1">
              {t('set.stdHours')}
            </label>
            <div className="flex gap-2">
              <input
                type="number"
                value={config.standardHoursPerDay}
                onChange={(e) =>
                  setConfig({ ...config, standardHoursPerDay: parseFloat(e.target.value) })
                }
                className="border border-line rounded px-3 py-2 w-32"
              />
              <span className="text-sm text-muted pt-2">{t('set.hours')}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Skill catalog */}
      <div className="panel">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-bold text-dark">
            <span className="inline-block w-1 h-4 bg-primary rounded mr-2" />
            {t('set.skillsTitle')} ({skills.length})
          </h3>
          <div className="flex gap-2">
            <button type="button" className="btn ghost" onClick={resetSkills}>
              {t('set.skillReset')}
            </button>
            <button type="button" className="btn gray" onClick={addSkill}>
              {t('set.skillAdd')}
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th className="text-center">#</th>
                <th>{t('set.skillHeader')}</th>
                <th>{t('set.skillEn')}</th>
                <th>{t('set.skillKo')}</th>
                <th>{t('set.skillKey')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {skills.map((sk, i) => (
                <tr key={sk.isNew ? `new-${i}` : sk.key}>
                  <td className="text-center text-muted">{i + 1}</td>
                  <td>
                    <input
                      type="text"
                      value={sk.header}
                      onChange={(e) => updateSkill(i, { header: e.target.value })}
                      className="border border-line rounded px-2 py-1 w-40 uppercase"
                      placeholder="CARPENTER"
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      value={sk.en}
                      onChange={(e) => updateSkill(i, { en: e.target.value })}
                      className="border border-line rounded px-2 py-1 w-36"
                    />
                  </td>
                  <td>
                    <input
                      type="text"
                      value={sk.ko}
                      onChange={(e) => updateSkill(i, { ko: e.target.value })}
                      className="border border-line rounded px-2 py-1 w-28"
                    />
                  </td>
                  <td className="text-xs text-muted whitespace-nowrap">
                    {sk.isNew ? slug(sk.header || sk.en) || '—' : sk.key}
                  </td>
                  <td className="whitespace-nowrap text-right">
                    <button
                      type="button"
                      className="btn ghost px-2"
                      title={t('set.skillUp')}
                      disabled={i === 0}
                      onClick={() => moveSkill(i, -1)}
                    >
                      ↑
                    </button>
                    <button
                      type="button"
                      className="btn ghost px-2"
                      title={t('set.skillDown')}
                      disabled={i === skills.length - 1}
                      onClick={() => moveSkill(i, 1)}
                    >
                      ↓
                    </button>
                    <button
                      type="button"
                      className="btn ghost px-2 text-red-600"
                      title={t('set.skillDelete')}
                      onClick={() => removeSkill(i)}
                    >
                      ✕
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="note">{t('set.skillsNote')}</div>
      </div>

      {/* Employee info fields */}
      <div className="panel">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-bold text-dark">
            <span className="inline-block w-1 h-4 bg-primary rounded mr-2" />
            {t('set.fieldsTitle')} ({fields.length})
          </h3>
          <div className="flex gap-2">
            <button type="button" className="btn ghost" onClick={resetFields}>
              {t('set.skillReset')}
            </button>
            <button type="button" className="btn gray" onClick={addField}>
              {t('set.fieldAdd')}
            </button>
          </div>
        </div>
        <div className="overflow-x-auto">
          <table>
            <thead>
              <tr>
                <th className="text-center">#</th>
                <th>{t('set.skillKo')}</th>
                <th>{t('set.skillEn')}</th>
                <th>{t('set.fieldType')}</th>
                <th className="text-center">{t('set.fieldVisible')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {fields.map((f, i) => {
                const required = f.builtin && REQUIRED_EMPLOYEE_FIELDS.includes(f.key);
                return (
                  <tr key={f.isNew ? `new-${i}` : f.key} className={f.visible ? '' : 'opacity-60'}>
                    <td className="text-center text-muted">{i + 1}</td>
                    <td>
                      <input
                        type="text"
                        value={f.ko}
                        onChange={(e) => updateField(i, { ko: e.target.value })}
                        className="border border-line rounded px-2 py-1 w-32"
                      />
                    </td>
                    <td>
                      <input
                        type="text"
                        value={f.en}
                        onChange={(e) => updateField(i, { en: e.target.value })}
                        className="border border-line rounded px-2 py-1 w-36"
                      />
                    </td>
                    <td className="whitespace-nowrap">
                      {f.builtin ? (
                        <span className="text-xs text-muted">{t('set.fieldBuiltin')}</span>
                      ) : (
                        <select
                          value={f.type ?? 'text'}
                          onChange={(e) =>
                            updateField(i, { type: e.target.value as EmployeeFieldType })
                          }
                          className="border border-line rounded px-2 py-1 bg-white"
                        >
                          <option value="text">{t('set.fieldTypeText')}</option>
                          <option value="number">{t('set.fieldTypeNumber')}</option>
                          <option value="date">{t('set.fieldTypeDate')}</option>
                        </select>
                      )}
                    </td>
                    <td className="text-center">
                      <input
                        type="checkbox"
                        checked={f.visible}
                        disabled={required}
                        title={required ? t('set.fieldRequired') : undefined}
                        onChange={(e) => updateField(i, { visible: e.target.checked })}
                      />
                    </td>
                    <td className="whitespace-nowrap text-right">
                      <button
                        type="button"
                        className="btn ghost px-2"
                        title={t('set.skillUp')}
                        disabled={i === 0}
                        onClick={() => moveField(i, -1)}
                      >
                        ↑
                      </button>
                      <button
                        type="button"
                        className="btn ghost px-2"
                        title={t('set.skillDown')}
                        disabled={i === fields.length - 1}
                        onClick={() => moveField(i, 1)}
                      >
                        ↓
                      </button>
                      <button
                        type="button"
                        className="btn ghost px-2 text-red-600"
                        title={f.builtin ? t('set.fieldBuiltinNoDelete') : t('set.skillDelete')}
                        disabled={f.builtin}
                        onClick={() => removeField(i)}
                      >
                        ✕
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="note">{t('set.fieldsNote')}</div>
      </div>

      {/* Save Button — floats at the right edge, vertically centred, so it
          stays on screen while scrolling */}
      <div className="fixed right-4 top-1/2 -translate-y-1/2 z-40 flex flex-col gap-2">
        <button
          onClick={handleSave}
          disabled={saving}
          className="btn shadow-lg"
        >
          {saving ? t('set.saving') : t('set.save')}
        </button>
      </div>
    </div>
  );
}
