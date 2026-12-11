import { useEffect, useState } from 'react';
import type { AttendanceRecord, Employee, PayPeriod, PayrollConfig, PayslipLine, PayslipResult } from '@brightem/shared';
import { lateMinutesOf } from '@brightem/shared';
import { api } from '../api';
import { applyExtras } from '../lib/payExtras';
import { useI18n } from '../i18n';

// Breakdown of one worker's payroll row: every earnings / deduction line the
// engine produced (qty × rate = amount) plus that worker's daily attendance
// in the pay period. Opened by clicking a row on the Payroll sheet.

interface Props {
  slip: PayslipResult;
  employee: Employee | undefined;
  period: PayPeriod | null;
  // Line to highlight (e.g. the amount the user clicked on a payslip).
  highlightKey?: string;
  onClose: () => void;
}

function clock(h: number | null | undefined): string {
  if (h == null || !Number.isFinite(h)) return '';
  const m = Math.round(h * 60);
  return `${String(Math.floor(m / 60) % 24).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

const peso = (n: number) => `₱ ${(Math.round(n * 100) / 100).toLocaleString()}`;
const num = (n: number | undefined) => (n == null ? '' : (Math.round(n * 100) / 100).toLocaleString());

const WEEKDAYS_KO = ['일', '월', '화', '수', '목', '금', '토'];
const WEEKDAYS_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

export default function PayrollDetailModal({ slip, employee, period, highlightKey, onClose }: Props): JSX.Element {
  const { lang } = useI18n();
  const ko = lang === 'ko';
  const [records, setRecords] = useState<AttendanceRecord[] | null>(null);
  const [config, setConfig] = useState<PayrollConfig | null>(null);

  useEffect(() => {
    if (!period) {
      setRecords([]);
      return;
    }
    let alive = true;
    // OT / night / late are mostly not stored on the row: the payroll works
    // them out from the check-in / check-out / OT / night shift times and the
    // OT tab entries. Run the same step here so the table shows what was paid.
    Promise.all([
      api.getAttendance(period.id),
      api.getConfig(),
      api.getHolidays().catch(() => []),
      api.getDailyEntries(period.startDate, period.endDate).catch(() => []),
    ])
      .then(([rows, cfg, holidays, entries]) => {
        if (!alive) return;
        const mine = rows
          .filter((r) => r.employeeId === slip.employeeId)
          .sort((a, b) => a.date.localeCompare(b.date));
        const x = applyExtras(slip.employeeId, period, mine, {}, cfg, { holidays, entries });
        setConfig(cfg);
        setRecords(x.attendance);
      })
      .catch(() => alive && setRecords([]));
    return () => {
      alive = false;
    };
  }, [period, slip.employeeId]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const dayLabel = (iso: string) => {
    const d = new Date(`${iso}T00:00:00`);
    const wd = (ko ? WEEKDAYS_KO : WEEKDAYS_EN)[d.getDay()];
    return `${d.getMonth() + 1}/${d.getDate()} ${wd}`;
  };

  const statusLabel = (s: AttendanceRecord['status']) =>
    s === 'full' ? (ko ? '출근' : 'Full') : s === 'half' ? (ko ? '반일' : 'Half') : ko ? '결근' : 'Absent';

  const statusClass = (s: AttendanceRecord['status']) =>
    s === 'full'
      ? 'bg-green-100 text-green-700'
      : s === 'half'
        ? 'bg-amber-100 text-amber-700'
        : 'bg-red-100 text-red-600';

  const range = (a?: number | null, b?: number | null) =>
    a == null && b == null ? '' : `${clock(a) || '—'}~${clock(b) || '—'}`;

  const lineTable = (lines: PayslipLine[], total: number, title: string, tone: 'plus' | 'minus') => (
    <div>
      <div className="text-sm font-bold text-dark mb-1.5">{title}</div>
      <table className="w-full text-sm">
        <thead>
          <tr>
            <th className="text-left">{ko ? '항목' : 'Item'}</th>
            <th className="text-right">{ko ? '수량' : 'Qty'}</th>
            <th className="text-right">{ko ? '단가' : 'Rate'}</th>
            <th className="text-right">{ko ? '금액' : 'Amount'}</th>
          </tr>
        </thead>
        <tbody>
          {lines.length === 0 && (
            <tr>
              <td colSpan={4} className="text-center text-muted">
                {ko ? '없음' : 'None'}
              </td>
            </tr>
          )}
          {lines.map((l) => (
            <tr
              key={l.key}
              className={`${l.amount === 0 ? 'text-muted' : ''} ${l.key === highlightKey ? 'bg-yellow-100 font-bold' : ''}`}
            >
              <td>{l.label}</td>
              <td className="text-right">{num(l.qty)}</td>
              <td className="text-right">{num(l.rate)}</td>
              <td className={`text-right ${l.amount !== 0 && tone === 'minus' ? 'text-red-600' : ''}`}>
                {peso(l.amount)}
              </td>
            </tr>
          ))}
          <tr className="totrow">
            <td colSpan={3}>{ko ? '합계' : 'Total'}</td>
            <td className="text-right">{peso(total)}</td>
          </tr>
        </tbody>
      </table>
    </div>
  );

  const worked = (records ?? []).filter((r) => r.status !== 'absent');
  const otTotal = worked.reduce((s, r) => s + (r.otHours ?? 0), 0);
  const nightTotal = worked.reduce((s, r) => s + (r.nightHours ?? 0), 0);
  const lateOf = (r: AttendanceRecord) => lateMinutesOf(r, config);
  const lateTotal = worked.reduce((s, r) => s + lateOf(r), 0);

  return (
    <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/40 p-3" onClick={onClose}>
      <div
        className="bg-white rounded-xl shadow-xl w-full max-w-3xl max-h-[90vh] flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-start justify-between gap-3 px-4 pt-4 pb-3 border-b border-line">
          <div className="min-w-0">
            <div className="text-base font-bold text-dark truncate">{employee?.name ?? slip.employeeId}</div>
            <div className="text-xs text-muted mt-0.5">
              {employee?.position ?? 'SKILLED'}
              {employee?.crewId ? ` · ${employee.crewId}` : ''}
              {period ? ` · ${period.startDate} ~ ${period.endDate}` : ''}
            </div>
          </div>
          <button className="text-muted text-xl leading-none px-2" onClick={onClose} aria-label="Close">
            ×
          </button>
        </div>

        <div className="overflow-y-auto px-4 py-3 space-y-4">
          {/* Summary */}
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2">
            {[
              { k: ko ? '근무일' : 'Work days', v: `${slip.workedDays}` },
              { k: ko ? '총지급' : 'Gross', v: peso(slip.grossPay) },
              { k: ko ? '공제' : 'Deductions', v: peso(slip.totalDeductions) },
              { k: ko ? '실지급' : 'Net', v: peso(slip.netPay), strong: true },
            ].map((c) => (
              <div
                key={c.k}
                className={`rounded-lg border px-3 py-2 ${c.strong ? 'bg-primary text-white border-primary' : 'border-line'}`}
              >
                <div className={`text-[11px] ${c.strong ? 'opacity-80' : 'text-muted'}`}>{c.k}</div>
                <div className="text-base font-extrabold">{c.v}</div>
              </div>
            ))}
          </div>

          {/* Earnings / deductions */}
          <div className="grid md:grid-cols-2 gap-4">
            {lineTable(slip.earnings, slip.grossPay, ko ? '지급 내역' : 'Earnings', 'plus')}
            {lineTable(slip.deductions, slip.totalDeductions, ko ? '공제 내역' : 'Deductions', 'minus')}
          </div>

          {/* Daily attendance */}
          <div>
            <div className="flex items-baseline justify-between gap-2 mb-1.5">
              <div className="text-sm font-bold text-dark">{ko ? '일별 출근 기록' : 'Daily attendance'}</div>
              {records && records.length > 0 && (
                <div className="text-xs text-muted">
                  OT {num(otTotal)}h · {ko ? '야간' : 'Night'} {num(nightTotal)}h · {ko ? '지각' : 'Late'}{' '}
                  {lateTotal}
                  {ko ? '분' : 'm'}
                </div>
              )}
            </div>
            {records === null ? (
              <div className="text-sm text-muted text-center py-4">{ko ? '불러오는 중…' : 'Loading…'}</div>
            ) : records.length === 0 ? (
              <div className="text-sm text-muted text-center py-4">
                {ko ? '이 기간 출근 기록이 없습니다.' : 'No attendance in this period.'}
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr>
                      <th className="text-left">{ko ? '날짜' : 'Date'}</th>
                      <th className="text-center">{ko ? '상태' : 'Status'}</th>
                      <th className="text-center">{ko ? '출근~퇴근' : 'In~Out'}</th>
                      <th className="text-center">{ko ? '점심' : 'Lunch'}</th>
                      <th className="text-right">OT</th>
                      <th className="text-right">{ko ? '야간' : 'Night'}</th>
                      <th className="text-right">{ko ? '지각' : 'Late'}</th>
                      <th className="text-left">{ko ? '비고' : 'Note'}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {records.map((r) => {
                      const notes: string[] = [];
                      if (r.holiday) notes.push(r.holiday === 'legal' ? (ko ? '법정공휴일' : 'Legal hol.') : ko ? '특별공휴일' : 'Special hol.');
                      if (r.isRestDay) notes.push(ko ? '휴무일 근무' : 'Rest day');
                      if (r.confirmed) notes.push(ko ? '확정' : 'Confirmed');
                      return (
                        <tr key={r.date}>
                          <td className="whitespace-nowrap">{dayLabel(r.date)}</td>
                          <td className="text-center">
                            <span className={`px-2 py-0.5 rounded text-xs ${statusClass(r.status)}`}>
                              {statusLabel(r.status)}
                            </span>
                          </td>
                          <td className="text-center whitespace-nowrap">{range(r.amIn, r.pmOut ?? r.amOut)}</td>
                          <td className="text-center whitespace-nowrap">{range(r.breakIn, r.breakOut)}</td>
                          <td className="text-right">{r.otHours ? `${num(r.otHours)}h` : ''}</td>
                          <td className="text-right">{r.nightHours ? `${num(r.nightHours)}h` : ''}</td>
                          <td className="text-right">{lateOf(r) ? `${lateOf(r)}${ko ? '분' : 'm'}` : ''}</td>
                          <td className="text-xs text-muted">{notes.join(' · ')}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
