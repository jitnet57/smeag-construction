import { useEffect, useState } from 'react';
import type { AttendanceRecord, Employee, PayPeriod } from '@brightem/shared';
import { api } from '../api';
import { useI18n } from '../i18n';
import { manilaNow } from '../auth';

// One worker's attendance for every date of a pay period (pick another
// period from the list). Clicking a date jumps the Attendance page to it.

const DOW_KEYS = ['dow.sun', 'dow.mon', 'dow.tue', 'dow.wed', 'dow.thu', 'dow.fri', 'dow.sat'] as const;

function dateList(start: string, end: string): string[] {
  const out: string[] = [];
  const cur = new Date(start + 'T00:00:00Z');
  const last = new Date(end + 'T00:00:00Z');
  while (cur <= last) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

// Decimal hour (16.13) → "16:08"; empty when not recorded.
function clock(h: number | null | undefined): string {
  if (h == null || !Number.isFinite(h)) return '';
  const m = Math.round(h * 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

function span(a: number | null | undefined, b: number | null | undefined): string {
  const x = clock(a);
  const y = clock(b);
  return x || y ? `${x || '—'} – ${y || '—'}` : '';
}

interface Props {
  employee: Employee;
  period: PayPeriod;
  /** Read every crew's attendance (Attendance page: team leaders can open other crews). */
  allCrews?: boolean;
  /** Dates the Attendance page can open (its current pay period). */
  canPick: (date: string) => boolean;
  onPickDate: (date: string) => void;
  onClose: () => void;
}

export default function EmployeeHistoryModal({ employee, period, allCrews, canPick, onPickDate, onClose }: Props) {
  const { t } = useI18n();
  const [periods, setPeriods] = useState<PayPeriod[]>([period]);
  const [periodId, setPeriodId] = useState(period.id);
  const [records, setRecords] = useState<AttendanceRecord[] | null>(null);

  useEffect(() => {
    api.getPeriods().then((list) => {
      const all = list.some((p) => p.id === period.id) ? list : [period, ...list];
      setPeriods([...all].sort((a, b) => b.startDate.localeCompare(a.startDate)));
    });
  }, [period]);

  useEffect(() => {
    let alive = true;
    setRecords(null);
    (allCrews ? api.getAttendanceAllCrews(periodId) : api.getAttendance(periodId))
      .then((list) => alive && setRecords(list.filter((r) => r.employeeId === employee.id)))
      .catch(() => alive && setRecords([]));
    return () => {
      alive = false;
    };
  }, [periodId, employee.id, allCrews]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const cur = periods.find((p) => p.id === periodId) ?? period;
  const today = manilaNow().date;
  const byDate = new Map((records ?? []).map((r) => [r.date, r]));
  const dates = dateList(cur.startDate, cur.endDate);

  const present = (records ?? []).filter((r) => r.status === 'full').length;
  const half = (records ?? []).filter((r) => r.status === 'half').length;
  const absent = dates.filter((d) => d <= today && byDate.get(d)?.status !== 'full' && byDate.get(d)?.status !== 'half').length;
  const otTotal = (records ?? []).reduce((s, r) => s + (r.otHours ?? 0), 0);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-2 sm:p-4" onClick={onClose}>
      <div
        className="w-full max-w-4xl max-h-full flex flex-col bg-white rounded-xl shadow-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 p-4 border-b border-line">
          <div className="min-w-0">
            <div className="text-xs text-muted">{t('att.histTitle')}</div>
            <b className="block text-dark truncate">{employee.name}</b>
            <div className="text-xs text-muted truncate">
              {employee.position} · {employee.crewId}
            </div>
          </div>
          <button type="button" className="btn ghost flex-shrink-0" onClick={onClose}>
            {t('att.histClose')}
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2 px-4 pt-3">
          <select className="border border-line rounded-lg px-3 py-2 text-sm bg-white" value={periodId} onChange={(e) => setPeriodId(e.target.value)}>
            {periods.map((p) => (
              <option key={p.id} value={p.id}>
                {p.startDate} ~ {p.endDate}
              </option>
            ))}
          </select>
          <span className="pill ok">{t('att.histPresent')} {present}</span>
          {half > 0 && <span className="pill half">{t('att.stHalf')} {half}</span>}
          <span className="pill abs">{t('att.stAbsent')} {absent}</span>
          <span className="pill">OT {otTotal.toFixed(1)}h</span>
        </div>

        <div className="overflow-auto p-4">
          {records == null ? (
            <div className="text-sm text-muted py-6 text-center">{t('att.histLoading')}</div>
          ) : (
            <table>
              <thead>
                <tr>
                  <th>{t('att.histDate')}</th>
                  <th className="text-center">CHECK IN</th>
                  <th className="text-center">CHECK OUT</th>
                  <th className="text-center">{t('att.histLunch')}</th>
                  <th className="text-center">OT IN</th>
                  <th className="text-center">OT OUT</th>
                  <th className="text-center">{t('att.histOtH')}</th>
                  <th className="text-center">{t('att.histNight')}</th>
                  <th className="text-center">{t('att.thStatus')}</th>
                </tr>
              </thead>
              <tbody>
                {dates.map((d) => {
                  const r = byDate.get(d);
                  const dow = new Date(d + 'T00:00:00Z').getUTCDay();
                  const future = d > today;
                  const st = r?.status === 'full' ? 'ok' : r?.status === 'half' ? 'half' : 'abs';
                  const label = future && !r
                    ? t('att.histUpcoming')
                    : r?.status === 'full'
                      ? t('att.stNormal')
                      : r?.status === 'half'
                        ? t('att.stHalf')
                        : r
                          ? t('att.stAbsent')
                          : t('att.histNoRecord');
                  return (
                    <tr
                      key={d}
                      className={`${canPick(d) ? 'cursor-pointer' : ''} ${d === today ? 'bg-blue-50' : ''} ${dow === 0 ? 'text-red-600' : ''}`}
                      onClick={() => canPick(d) && onPickDate(d)}
                    >
                      <td className="whitespace-nowrap">
                        {d.slice(5)} ({t(DOW_KEYS[dow])})
                      </td>
                      <td className="text-center">{clock(r?.amIn)}</td>
                      <td className="text-center">{clock(r?.pmOut)}</td>
                      <td className="text-center whitespace-nowrap">{span(r?.breakIn, r?.breakOut)}</td>
                      <td className="text-center">{clock(r?.otIn)}</td>
                      <td className="text-center">{clock(r?.otOut)}</td>
                      <td className="text-center">{r?.otHours ? r.otHours.toFixed(1) : ''}</td>
                      <td className="text-center whitespace-nowrap">{span(r?.nightIn, r?.nightOut)}</td>
                      <td className="text-center">
                        {future && !r ? (
                          <span className="text-xs text-muted">{label}</span>
                        ) : (
                          <span className={`pill ${st}`}>
                            {r?.confirmed && '🔒 '}
                            {label}
                          </span>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
          <div className="note">{t('att.histHint')}</div>
        </div>
      </div>
    </div>
  );
}
