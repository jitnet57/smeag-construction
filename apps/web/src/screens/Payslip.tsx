import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import type { PayPeriod, Employee, PayslipLine, PayslipResult } from '@brightem/shared';
import { weeklyPeriodFor } from '@brightem/shared';
import { api } from '../api';
import { onDataChanged } from '../offline';
import { useI18n } from '../i18n';
import PayrollDetailModal from '../components/PayrollDetailModal';

interface Props {
  period: PayPeriod | null;
  periods: PayPeriod[];
  /** Tell the app which pay week is shown, so Payroll opens on the same week. */
  onPeriodChange?: (period: PayPeriod) => void;
  /** Open with this worker selected (from the Payroll sheet). */
  initialEmployeeId?: string | null;
}

const ALL_CREWS = '__ALL__';

interface PrintItem {
  emp: Employee;
  slip: PayslipResult;
  /** The worker's row number in the Payroll sheet for this week. */
  no?: number;
}

function chunk<T>(arr: T[], n: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n));
  return out;
}

// YYYY-MM-DD shifted by n days (UTC math, no timezone drift).
function shiftDate(date: string, n: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

// Today's date (local time) as YYYY-MM-DD.
function todayStr(): string {
  const d = new Date();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${d.getFullYear()}-${m}-${day}`;
}

// Row numbers as the Payroll sheet lists them: the order of api.getPayroll.
export function payrollNumbers(rows: PayslipResult[]): Record<string, number> {
  const out: Record<string, number> = {};
  rows.forEach((r, i) => (out[r.employeeId] = i + 1));
  return out;
}

const peso = (n: number) => `₱ ${n.toLocaleString()}`;

function SlipCard({
  emp,
  slip,
  period,
  no,
  compact,
  onOpen,
}: {
  emp: Employee;
  slip: PayslipResult;
  period: PayPeriod | null;
  /** Row number in the Payroll sheet (same week), shown like the Excel slip. */
  no?: number;
  compact?: boolean;
  // Clicking an amount opens the detail breakdown (key = the clicked line).
  onOpen?: (lineKey?: string) => void;
}) {
  const { t } = useI18n();
  // An amount: clickable on screen (opens details), plain text when printing.
  const amt = (n: number, lineKey?: string, bold?: boolean) => {
    const text = bold ? <b>{peso(n)}</b> : peso(n);
    if (!onOpen) return text;
    return (
      <button
        type="button"
        className="slip-amt"
        onClick={() => onOpen(lineKey)}
        title={t('slip.showDetail')}
      >
        {text}
      </button>
    );
  };
  // The worker's number on the Payroll sheet (1, 2, 3 … as listed there).
  const workerNo = no ? String(no) : '—';
  // Overtime hours for the period (engine meta, else the OT earnings line).
  const otHours =
    slip.meta?.totalOtHours ?? slip.earnings.find((l) => l.key === 'otRegular')?.qty ?? 0;
  const hrs = (n: number) => `${Math.round(n * 100) / 100}h`;
  // OT and both holiday lines always appear on the slip (₱0 when none), in
  // the engine's order, so workers can see each one.
  const ALWAYS: Record<string, string> = {
    otRegular: 'OT on Reg Day',
    specialHolidayPay: 'Special Holiday Pay',
    legalHolidayPay: 'Legal Holiday Pay',
  };
  const ORDER = ['basic', 'otRegular', 'incentive', 'drdPay', 'specialHolidayPay', 'legalHolidayPay', 'nightDifferential', 'absentLwop', 'lateUndertime'];
  const earnings: PayslipLine[] = [];
  for (const key of ORDER) {
    const line = slip.earnings.find((l) => l.key === key);
    if (line) earnings.push(line);
    else if (ALWAYS[key]) earnings.push({ key, label: ALWAYS[key], qty: 0, amount: 0 });
  }
  for (const l of slip.earnings) if (!ORDER.includes(l.key)) earnings.push(l);
  const days = (n: number) => `${Math.round(n * 100) / 100}${t('slip.daysUnit')}`;
  const rows = Math.max(earnings.length, slip.deductions.length);
  return (
    <div className={compact ? 'slip slip-compact' : 'slip'}>
      <div className="slip-header">
        <div className="slip-header-top">
          <b>BRIGHTEM REALTY CORP.</b>
          <span className="slip-no">
            {t('slip.workerNo')} <b>{workerNo}</b>
          </span>
        </div>
        <div>Datag, Maribago, Lapu-Lapu City, Cebu · PAYSLIP</div>
      </div>
      <div className="slip-body">
        <div className="grid2">
          <div>
            <span>{t('slip.name')}</span>
            <b>
              {emp.name} <span className="slip-no-inline">#{workerNo}</span>
            </b>
          </div>
          <div>
            <span>{t('slip.position')}</span>
            <b>{emp.position}</b>
          </div>
          <div>
            <span>{t('slip.crew')}</span>
            <b>{emp.crewId}</b>
          </div>
          <div>
            <span>{t('slip.dailyRate')}</span>
            <b>₱ {(slip.earnings.find((l) => l.key === 'basic')?.rate || emp.ratePerDay).toLocaleString()}</b>
          </div>
          <div>
            <span>{t('slip.payPeriod')}</span>
            <b>
              {period?.startDate.slice(5)} ~ {period?.endDate.slice(5)}
            </b>
          </div>
          <div>
            <span>{t('slip.payDate')}</span>
            <b>{period?.payDate}</b>
          </div>
          <div>
            <span>{t('slip.otHours')}</span>
            <b>{hrs(otHours)}</b>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="text-sm">
            <thead>
              <tr>
                <th>{t('slip.earnings')}</th>
                <th className="text-right">{t('slip.amount')}</th>
                <th>{t('slip.deductions')}</th>
                <th className="text-right">{t('slip.amount')}</th>
              </tr>
            </thead>
            <tbody>
              {Array.from({ length: rows }, (_, i) => {
                const e = earnings[i];
                const d = slip.deductions[i];
                return (
                  <tr key={i}>
                    <td>
                      {e?.label}
                      {e?.key === 'otRegular' && e.qty != null && (
                        <span style={{ color: 'var(--muted)' }}> ({hrs(e.qty)})</span>
                      )}
                      {(e?.key === 'specialHolidayPay' || e?.key === 'legalHolidayPay') && e.qty != null && (
                        <span style={{ color: 'var(--muted)' }}> ({days(e.qty)})</span>
                      )}
                    </td>
                    <td className="text-right">{e ? amt(e.amount, e.key) : ''}</td>
                    <td>{d?.label}</td>
                    <td className="text-right">{d ? amt(d.amount, d.key) : ''}</td>
                  </tr>
                );
              })}
              <tr>
                <td style={{ color: 'var(--muted)' }}>{t('slip.gross')}</td>
                <td className="text-right">{amt(slip.grossPay, undefined, true)}</td>
                <td style={{ color: 'var(--muted)' }}>{t('slip.totalDeduct')}</td>
                <td className="text-right">{amt(slip.totalDeductions, undefined, true)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="net">
          <span>{t('slip.netPay')}</span>
          {onOpen ? (
            <button type="button" className="slip-amt" onClick={() => onOpen()} title={t('slip.showDetail')}>
              <b>{peso(slip.netPay)}</b>
            </button>
          ) : (
            <b>{peso(slip.netPay)}</b>
          )}
        </div>
      </div>
    </div>
  );
}

export default function Payslip({ period: initialPeriod, periods, onPeriodChange, initialEmployeeId }: Props) {
  const { t } = useI18n();
  // The pay week shown here; starts at the app's current period and can be
  // moved week by week (◀ ▶ / arrow keys), reset to this week, or jumped to
  // by typing a date.
  const [period, setPeriod] = useState<PayPeriod | null>(initialPeriod);
  useEffect(() => {
    setPeriod((cur) => cur ?? initialPeriod);
  }, [initialPeriod]);
  const [dateInput, setDateInput] = useState(initialPeriod?.startDate ?? '');
  // The date box shows the week's start, except while it is being typed in:
  // snapping it mid-typing would change the month / day under the cursor.
  const dateBoxRef = useRef<HTMLInputElement>(null);
  const dateBoxFocused = () => !!dateBoxRef.current && document.activeElement === dateBoxRef.current;
  useEffect(() => {
    if (period && !dateBoxFocused()) setDateInput(period.startDate);
  }, [period]);
  const onPeriodChangeRef = useRef(onPeriodChange);
  onPeriodChangeRef.current = onPeriodChange;
  useEffect(() => {
    if (period) onPeriodChangeRef.current?.(period);
  }, [period]);

  // Go to the Friday–Thursday pay week containing `date`. Uses the stored
  // period when it exists, otherwise opens it first.
  // Only the latest jump counts: typing a date fires a change per segment
  // (year / month / day), and an earlier jump still waiting on ensurePeriod
  // must not land after a later one. Once the date box is left it shows
  // the shown week's start again (onBlur).
  const goSeqRef = useRef(0);
  const goToDate = useCallback(
    async (date: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) return;
      const seq = ++goSeqRef.current;
      const wk = weeklyPeriodFor(date);
      const known =
        periods.find((p) => p.startDate <= date && date <= p.endDate) ??
        periods.find((p) => p.id === wk.id);
      let next: PayPeriod = known ?? wk;
      if (!known) {
        try {
          next = await api.ensurePeriod(wk);
        } catch {
          next = wk;
        }
      }
      if (seq !== goSeqRef.current) return;
      setPeriod(next);
      if (!dateBoxFocused()) setDateInput(next.startDate);
    },
    [periods]
  );
  const stepWeek = useCallback(
    (dir: -1 | 1) => {
      if (!period) return;
      goToDate(dir < 0 ? shiftDate(period.startDate, -1) : shiftDate(period.endDate, 1));
    },
    [period, goToDate]
  );
  const today = todayStr();
  const isThisWeek = !!period && period.startDate <= today && today <= period.endDate;
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  // Payslips fetched for the current period, keyed by employee id.
  const [slips, setSlips] = useState<Record<string, PayslipResult>>({});
  // Each worker's row number in the Payroll sheet for this week.
  const [rowNo, setRowNo] = useState<Record<string, number>>({});
  const [selectedCrew, setSelectedCrew] = useState(ALL_CREWS);
  const [printSlips, setPrintSlips] = useState<PrintItem[] | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [search, setSearch] = useState('');
  const pickerRef = useRef<HTMLDivElement>(null);
  // Detail breakdown popup (opened by clicking an amount on a payslip).
  const [detail, setDetail] = useState<{ empId: string; lineKey?: string } | null>(null);

  // ← / → move a week, unless the user is typing in a field or a popup is open.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (pickerOpen || printSlips || detail) return;
      e.preventDefault();
      stepWeek(e.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Close the picker when clicking outside it.
  useEffect(() => {
    if (!pickerOpen) return;
    const onDown = (ev: MouseEvent) => {
      if (pickerRef.current && !pickerRef.current.contains(ev.target as Node)) setPickerOpen(false);
    };
    document.addEventListener('mousedown', onDown);
    return () => document.removeEventListener('mousedown', onDown);
  }, [pickerOpen]);

  // Once the print sheets are rendered, open the print dialog; clean up afterwards.
  useEffect(() => {
    if (!printSlips) return;
    document.body.classList.add('slips-mode');
    const done = () => {
      document.body.classList.remove('slips-mode');
      setPrintSlips(null);
    };
    window.addEventListener('afterprint', done, { once: true });
    const id = window.setTimeout(() => window.print(), 50);
    return () => {
      window.clearTimeout(id);
      window.removeEventListener('afterprint', done);
      document.body.classList.remove('slips-mode');
    };
  }, [printSlips]);

  // Every worker, archived ones included: a worker archived later still has
  // a payslip for the weeks they worked (same rule as the Payroll sheet).
  const [allEmployees, setAllEmployees] = useState<Employee[]>([]);
  useEffect(() => {
    api.getAllEmployees().then(setAllEmployees).catch(() => undefined);
  }, []);
  // The workers listed here are exactly the Payroll sheet's rows for the week.
  useEffect(() => {
    const ids = new Set(Object.keys(slips));
    setEmployees(allEmployees.filter((e) => ids.has(e.id)));
  }, [allEmployees, slips]);
  // First load: pick the worker sent from Payroll, else the first one.
  const pickedRef = useRef(false);
  useEffect(() => {
    if (pickedRef.current || !employees.length) return;
    pickedRef.current = true;
    const want = initialEmployeeId && employees.find((e) => e.id === initialEmployeeId);
    setSelectedIds([want ? want.id : employees[0].id]);
  }, [employees, initialEmployeeId]);

  // Crew list for the filter dropdown.
  const crewCounts = new Map<string, number>();
  employees.forEach((e) => crewCounts.set(e.crewId, (crewCounts.get(e.crewId) ?? 0) + 1));
  const crewList = Array.from(crewCounts.entries())
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => b.count - a.count);

  // Employees shown in the picker, narrowed by the selected crew.
  const visibleEmployees =
    selectedCrew === ALL_CREWS
      ? employees
      : employees.filter((e) => e.crewId === selectedCrew);

  const q = search.trim().toLowerCase();
  const pickerEmployees = q
    ? visibleEmployees.filter(
        (e) => e.name.toLowerCase().includes(q) || (e.idNo ?? '').toLowerCase().includes(q)
      )
    : visibleEmployees;

  const selectedSet = new Set(selectedIds);
  // Selected workers, in the same order as the employee list.
  const selectedEmployees = employees.filter((e) => selectedSet.has(e.id));

  const toggle = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  const selectAllShown = () =>
    setSelectedIds((prev) => Array.from(new Set([...prev, ...pickerEmployees.map((e) => e.id)])));
  const clearShown = () => {
    const shown = new Set(pickerEmployees.map((e) => e.id));
    setSelectedIds((prev) => prev.filter((id) => !shown.has(id)));
  };

  // Changing the crew filter keeps only workers of that crew selected.
  useEffect(() => {
    if (selectedCrew === ALL_CREWS || !employees.length) return; // not while a week reloads
    setSelectedIds((prev) =>
      prev.filter((id) => employees.find((e) => e.id === id)?.crewId === selectedCrew)
    );
  }, [selectedCrew, employees]);

  // Payslips for the whole week come from the same call as the Payroll sheet
  // (api.getPayroll), so both screens always show the same numbers. Reloaded
  // when the week changes and whenever data may have changed (sync, focus,
  // every 30 s), so edits made in Payroll / OT / Attendance show up here.
  const periodIdRef = useRef(period?.id);
  periodIdRef.current = period?.id;
  const [loading, setLoading] = useState(false);
  const loadSlips = useCallback(async () => {
    if (!period) return;
    const periodId = period.id;
    const rows = await api.getPayroll(periodId);
    if (periodIdRef.current !== periodId) return; // moved to another week meanwhile
    const next: Record<string, PayslipResult> = {};
    rows.forEach((r) => (next[r.employeeId] = r));
    setSlips(next);
    setRowNo(payrollNumbers(rows));
  }, [period]);
  useEffect(() => {
    setSlips({});
    setRowNo({});
    setLoading(true);
    loadSlips()
      .catch(() => undefined)
      .finally(() => setLoading(false));
  }, [loadSlips]);
  useEffect(() => {
    if (!period) return;
    return onDataChanged(() => {
      loadSlips().catch(() => undefined);
    });
  }, [period, loadSlips]);

  const loadedSelected: PrintItem[] = selectedEmployees
    .filter((e) => slips[e.id])
    .map((e) => ({ emp: e, slip: slips[e.id], no: rowNo[e.id] }));

  const printSelected = () => {
    if (loadedSelected.length) setPrintSlips(loadedSelected);
  };

  const printBatch = async () => {
    if (!period || batchLoading) return;
    setBatchLoading(true);
    try {
      // fresh numbers for printing
      const rows = await api.getPayroll(period.id);
      const byId = new Map(rows.map((r) => [r.employeeId, r]));
      const nos = payrollNumbers(rows);
      const items = visibleEmployees
        .filter((e) => byId.has(e.id))
        .map((e) => ({ emp: e, slip: byId.get(e.id)!, no: nos[e.id] }));
      if (items.length) setPrintSlips(items);
    } finally {
      setBatchLoading(false);
    }
  };

  return (
    <div className="w-full">
      {/* Toolbar */}
      <div className="flex gap-2 items-center flex-wrap mb-3.5">
        <div className="flex items-center gap-1 border border-line rounded-lg px-1.5 py-1 text-sm bg-white">
          <button
            type="button"
            className="px-2 py-1 rounded hover:bg-gray-100"
            onClick={() => stepWeek(-1)}
            disabled={!period}
            title={t('pay.prevWeek')}
            aria-label={t('pay.prevWeek')}
          >
            ◀
          </button>
          <span className="px-1 whitespace-nowrap">
            {t('pay.periodLabel')} {period?.startDate} ~ {period?.endDate}
          </span>
          <button
            type="button"
            className="px-2 py-1 rounded hover:bg-gray-100"
            onClick={() => stepWeek(1)}
            disabled={!period}
            title={t('pay.nextWeek')}
            aria-label={t('pay.nextWeek')}
          >
            ▶
          </button>
          <button
            type="button"
            className="px-2 py-1 rounded hover:bg-gray-100 border-l border-line ml-1 disabled:opacity-40"
            onClick={() => goToDate(today)}
            disabled={isThisWeek}
            title={t('pay.thisWeek')}
          >
            {t('pay.thisWeek')}
          </button>
          <input
            ref={dateBoxRef}
            type="date"
            value={dateInput}
            onBlur={() => period && setDateInput(period.startDate)}
            onChange={(e) => {
              setDateInput(e.target.value);
              goToDate(e.target.value);
            }}
            className="border-l border-line pl-2 ml-1 py-1 text-sm bg-transparent"
            title={t('pay.jumpToDate')}
            aria-label={t('pay.jumpToDate')}
          />
        </div>

        <select
          value={selectedCrew}
          onChange={(e) => setSelectedCrew(e.target.value)}
          className="border border-line rounded-lg px-3 py-2 text-sm bg-white"
        >
          <option value={ALL_CREWS}>{t('pay.allCrews')}</option>
          {crewList.map((c) => (
            <option key={c.id} value={c.id}>
              {c.id} ({c.count})
            </option>
          ))}
        </select>

        {/* Worker multi-select */}
        <div className="relative" ref={pickerRef}>
          <button
            type="button"
            onClick={() => setPickerOpen((o) => !o)}
            className="border border-line rounded-lg px-3 py-2 text-sm bg-white min-w-[220px] text-left flex items-center justify-between gap-2"
          >
            <span className="truncate">
              {selectedIds.length === 0
                ? t('slip.selectWorkers')
                : selectedIds.length === 1
                  ? `${t('slip.worker')} ${selectedEmployees[0]?.name ?? ''}`
                  : `${selectedIds.length} ${t('slip.selectedCount')}`}
            </span>
            <span aria-hidden>▾</span>
          </button>
          {pickerOpen && (
            <div className="absolute z-30 mt-1 w-[320px] max-w-[90vw] bg-white border border-line rounded-lg shadow-lg">
              <div className="p-2 border-b border-line">
                <input
                  autoFocus
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder={t('slip.search')}
                  className="w-full border border-line rounded-md px-2 py-1.5 text-sm"
                />
                <div className="flex gap-2 mt-2 text-xs">
                  <button type="button" className="btn gray" onClick={selectAllShown}>
                    {t('slip.selectAll')} ({pickerEmployees.length})
                  </button>
                  <button type="button" className="btn gray" onClick={clearShown}>
                    {t('slip.clear')}
                  </button>
                </div>
              </div>
              <ul className="max-h-[360px] overflow-y-auto py-1">
                {pickerEmployees.map((e) => (
                  <li key={e.id}>
                    <label className="flex items-center gap-2 px-3 py-1.5 text-sm cursor-pointer hover:bg-gray-100">
                      <input
                        type="checkbox"
                        checked={selectedSet.has(e.id)}
                        onChange={() => toggle(e.id)}
                      />
                      <span className="flex-1 truncate">{e.name}</span>
                      <span className="text-xs" style={{ color: 'var(--muted)' }}>
                        {e.crewId}
                      </span>
                    </label>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex-1" />

        <button className="btn gray" onClick={printBatch} disabled={batchLoading || !period}>
          {batchLoading ? '…' : `${t('slip.batchPdf')} (${visibleEmployees.length})`}
        </button>
        <button className="btn" onClick={printSelected} disabled={!loadedSelected.length}>
          {selectedIds.length > 1
            ? `${t('slip.printSelected')} (${loadedSelected.length})`
            : t('slip.printPdf')}
        </button>
      </div>

      {/* Payslip cards (screen) — one per selected worker */}
      {loading && Object.keys(slips).length === 0 ? (
        <div className="text-sm py-10 text-center" style={{ color: 'var(--muted)' }}>…</div>
      ) : selectedEmployees.length === 0 ? (
        <div className="text-sm py-10 text-center" style={{ color: 'var(--muted)' }}>
          {t('slip.noneSelected')}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {loadedSelected.map(({ emp, slip, no }) => (
            <SlipCard
              key={emp.id}
              emp={emp}
              slip={slip}
              period={period}
              no={no}
              onOpen={(lineKey) => setDetail({ empId: emp.id, lineKey })}
            />
          ))}
          {loadedSelected.length < selectedEmployees.length && (
            <div className="text-sm text-center" style={{ color: 'var(--muted)' }}>…</div>
          )}
        </div>
      )}
      {detail && slips[detail.empId] && (
        <PayrollDetailModal
          slip={slips[detail.empId]}
          employee={employees.find((e) => e.id === detail.empId)}
          period={period}
          highlightKey={detail.lineKey}
          onClose={() => setDetail(null)}
        />
      )}
      {/* Print-only sheets: 4 payslips per page (2×2) */}
      {printSlips &&
        createPortal(
          <div className="slip-print">
            {chunk(printSlips, 4).map((page, pi) => (
              <div className="slip-page" key={pi}>
                {page.map(({ emp: e, slip: s, no }) => (
                  <SlipCard key={e.id} emp={e} slip={s} period={period} no={no} compact />
                ))}
              </div>
            ))}
          </div>,
          document.body
        )}
    </div>
  );
}
