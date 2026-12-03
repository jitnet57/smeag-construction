import { useEffect, useState } from 'react';
import type { AttendanceRecord, Employee, EmployeeSkill } from '@brightem/shared';
import { api } from '../api';
import { useI18n } from '../i18n';
import { useSkills } from '../lib/skills';

// Workers present on one date (any status other than "absent"), grouped by
// crew (팀별) or by each worker's top-rated skill (능력별). Opened from a bar
// of the Dashboard's daily-manpower chart.

type Mode = 'crew' | 'skill';

interface Props {
  date: string;
  label: string; // e.g. "12/1 Tue"
  records: AttendanceRecord[]; // that date's records (already crew-filtered)
  employees: Employee[];
  onClose: () => void;
}

interface Row {
  emp: Employee;
  rec: AttendanceRecord;
  topSkill: string | null;
  topLevel: number;
}

const NO_SKILL = '__none__';

function clock(h: number | null | undefined): string {
  if (h == null || !Number.isFinite(h)) return '';
  const m = Math.round(h * 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

export default function DayWorkersModal({ date, label, records, employees, onClose }: Props): JSX.Element {
  const { lang } = useI18n();
  const { keys: skillOrder, label: skillLabel } = useSkills();
  const [mode, setMode] = useState<Mode>('crew');
  const [skills, setSkills] = useState<EmployeeSkill[]>([]);

  useEffect(() => {
    api.getEmployeeSkills().then(setSkills).catch(() => undefined);
  }, []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const ko = lang === 'ko';
  const empById = new Map(employees.map((e) => [e.id, e]));

  // Each worker's best skill (highest level; ties → catalog order).
  const skillRank = new Map(skillOrder.map((k, i) => [k, i]));
  const best = new Map<string, { key: string; level: number }>();
  skills.forEach((s) => {
    if (s.level <= 0 || !skillRank.has(s.skillKey)) return;
    const cur = best.get(s.employeeId);
    if (
      !cur ||
      s.level > cur.level ||
      (s.level === cur.level && skillRank.get(s.skillKey)! < skillRank.get(cur.key)!)
    ) {
      best.set(s.employeeId, { key: s.skillKey, level: s.level });
    }
  });

  const rows: Row[] = records
    .filter((r) => r.date === date && r.status !== 'absent' && empById.has(r.employeeId))
    .map((rec) => {
      const emp = empById.get(rec.employeeId)!;
      const b = best.get(emp.id);
      return { emp, rec, topSkill: b?.key ?? null, topLevel: b?.level ?? 0 };
    });

  const halfCount = rows.filter((r) => r.rec.status === 'half').length;

  // Group rows.
  const groups = new Map<string, Row[]>();
  rows.forEach((r) => {
    const key = mode === 'crew' ? r.emp.crewId : r.topSkill ?? NO_SKILL;
    const list = groups.get(key) ?? [];
    list.push(r);
    groups.set(key, list);
  });
  const groupList = Array.from(groups.entries())
    .map(([key, list]) => ({
      key,
      list: list.sort((a, b) =>
        mode === 'skill' ? b.topLevel - a.topLevel || a.emp.name.localeCompare(b.emp.name) : a.emp.name.localeCompare(b.emp.name)
      ),
    }))
    .sort((a, b) => {
      if (a.key === NO_SKILL) return 1;
      if (b.key === NO_SKILL) return -1;
      if (mode === 'skill') return (skillRank.get(a.key) ?? 99) - (skillRank.get(b.key) ?? 99);
      return b.list.length - a.list.length || a.key.localeCompare(b.key);
    });

  const groupTitle = (key: string) =>
    mode === 'crew' ? key : key === NO_SKILL ? (ko ? '스킬 미등록' : 'No skill rated') : skillLabel(key);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-3" onClick={onClose}>
      <div
        className="bg-white rounded-xl shadow-xl w-full max-w-2xl max-h-[85vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 px-4 pt-4 pb-3 border-b border-line">
          <div>
            <div className="text-base font-bold text-dark">
              {label} · {ko ? '출근자' : 'Present workers'}
            </div>
            <div className="text-xs text-muted mt-0.5">
              {ko ? `총 ${rows.length}명` : `${rows.length} total`}
              {halfCount > 0 && (ko ? ` (반일 ${halfCount}명 포함)` : ` (incl. ${halfCount} half-day)`)}
            </div>
          </div>
          <button className="text-muted text-xl leading-none px-2" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="flex gap-1.5 px-4 pt-3">
          {(['crew', 'skill'] as Mode[]).map((m) => (
            <button
              key={m}
              onClick={() => setMode(m)}
              className={`px-3 py-1.5 rounded-lg text-sm border ${
                mode === m ? 'bg-primary text-white border-primary' : 'bg-white text-dark border-line'
              }`}
            >
              {m === 'crew' ? (ko ? '팀별' : 'By crew') : ko ? '능력별' : 'By skill'}
            </button>
          ))}
        </div>
        {mode === 'skill' && (
          <p className="text-xs text-muted px-4 pt-2">
            {ko
              ? '멀티 스킬 점수가 가장 높은 기술 기준으로 분류합니다 (괄호 안은 점수).'
              : 'Grouped by each worker’s highest-rated skill (score in brackets).'}
          </p>
        )}

        <div className="overflow-y-auto px-4 py-3 space-y-3">
          {groupList.length === 0 && (
            <div className="text-sm text-muted text-center py-6">{ko ? '출근자가 없습니다.' : 'No one present.'}</div>
          )}
          {groupList.map((g) => (
            <div key={g.key} className="border border-line rounded-lg">
              <div className="flex items-center justify-between px-3 py-2 bg-slate-50 rounded-t-lg">
                <span className="text-sm font-bold text-dark">{groupTitle(g.key)}</span>
                <span className="text-xs font-bold text-primary">
                  {g.list.length}
                  {ko ? '명' : ''}
                </span>
              </div>
              <div className="flex flex-wrap gap-1.5 p-2.5">
                {g.list.map((r) => {
                  const inAt = clock(r.rec.amIn ?? r.rec.pmIn);
                  const sub =
                    mode === 'crew'
                      ? r.topSkill
                        ? `${skillLabel(r.topSkill)} ${r.topLevel}`
                        : ''
                      : r.emp.crewId + (r.topLevel ? ` (${r.topLevel})` : '');
                  return (
                    <div
                      key={r.emp.id}
                      className={`text-xs rounded-md border px-2 py-1 ${
                        r.rec.status === 'half' ? 'border-amber-300 bg-amber-50' : 'border-line bg-white'
                      }`}
                      title={r.emp.name}
                    >
                      <span className="font-medium text-dark">{r.emp.nickname || r.emp.name}</span>
                      {sub && <span className="text-muted"> · {sub}</span>}
                      {inAt && <span className="text-muted"> · {inAt}</span>}
                      {r.rec.status === 'half' && (
                        <span className="text-amber-700"> · {ko ? '반일' : 'half'}</span>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
