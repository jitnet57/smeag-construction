import { useState, useEffect, useRef, useCallback } from 'react';
import { createPortal } from 'react-dom';
import type { PayPeriod, Employee, PayslipResult } from '@brightem/shared';
import { weeklyPeriodFor } from '@brightem/shared';
import { api } from '../api';
import { useI18n } from '../i18n';
import PayrollDetailModal from '../components/PayrollDetailModal';

interface Props {
  period: PayPeriod | null;
  periods: PayPeriod[];
}

const ALL_CREWS = '__ALL__';

interface PrintItem {
  emp: Employee;
  slip: PayslipResult;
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

const peso = (n: number) => `₱ ${n.toLocaleString()}`;

function SlipCard({
  emp,
  slip,
  period,
  compact,
  onOpen,
}: {
  emp: Employee;
  slip: PayslipResult;
  period: PayPeriod | null;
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
  const workerNo = emp.idNo?.trim() || '—';
  // Overtime hours for the period (engine meta, else the OT earnings line).
  const otHours =
    slip.meta?.totalOtHours ?? slip.earnings.find((l) => l.key === 'otRegular')?.qty ?? 0;
  const hrs = (n: number) => `${Math.round(n * 100) / 100}h`;
  const rows = Math.max(slip.earnings.length, slip.deductions.length);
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
            <b>₱ {emp.ratePerDay}</b>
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
                const e = slip.earnings[i];
                const d = slip.deductions[i];
                return (
                  <tr key={i}>
                    <td>
                      {e?.label}
                      {e?.key === 'otRegular' && e.qty != null && (
                        <span style={{ color: 'var(--muted)' }}> ({hrs(e.qty)})</span>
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

export default function Payslip({ period: initialPeriod, periods }: Props) {
  const { t } = useI18n();
  // The pay week shown here; starts at the app's current period and can be
  // moved week by week (◀ ▶ / arrow keys), reset to this week, or jumped to
  // by typing a date.
  const [period, setPeriod] = useState<PayPeriod | null>(initialPeriod);
  useEffect(() => {
    setPeriod((cur) => cur ?? initialPeriod);
  }, [initialPeriod]);
  const [dateInput, setDateInput] = useState(initialPeriod?.startDate ?? '');
  useEffect(() => {
    if (period) setDateInput(period.startDate);
  }, [period]);

  // Go to the Friday–Thursday pay week containing `date`. Uses the stored
  // period when it exists, otherwise opens it first.
  const goToDate = useCallback(
    async (date: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || isNaN(Date.parse(date))) return;
      const wk = weeklyPeriodFor(date);
      const known =
        periods.find((p) => p.startDate <= date && date <= p.endDate) ??
        periods.find((p) => p.id === wk.id);
      if (known) return setPeriod(known);
      try {
        setPeriod(await api.ensurePeriod(wk));
      } catch {
        setPeriod(wk);
      }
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

  useEffect(() => {
    api.getEmployees().then((data) => {
      setEmployees(data);
      if (data.length > 0) setSelectedIds([data[0].id]);
    });
  }, []);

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
    if (selectedCrew === ALL_CREWS) return;
    setSelectedIds((prev) =>
      prev.filter((id) => employees.find((e) => e.id === id)?.crewId === selectedCrew)
    );
  }, [selectedCrew, employees]);

  // Payslips are per period: reset the cache when the period changes.
  const requestedRef = useRef<Set<string>>(new Set());
  const periodIdRef = useRef(period?.id);
  periodIdRef.current = period?.id;
  useEffect(() => {
    setSlips({});
    requestedRef.current = new Set();
  }, [period?.id]);

  // Fetch payslips for selected workers not loaded yet.
  useEffect(() => {
    if (!period) return;
    const missing = selectedIds.filter((id) => !requestedRef.current.has(id));
    if (!missing.length) return;
    missing.forEach((id) => requestedRef.current.add(id));
    const periodId = period.id;
    Promise.all(
      missing.map((id) =>
        api
          .getPayslip(id, periodId)
          .then((s) => [id, s] as const)
          .catch(() => null)
      )
    ).then((res) => {
      if (periodIdRef.current !== periodId) return; // period changed meanwhile
      const add: Record<string, PayslipResult> = {};
      res.forEach((r) => {
        if (r) add[r[0]] = r[1];
      });
      if (Object.keys(add).length) setSlips((prev) => ({ ...prev, ...add }));
    });
  }, [selectedIds, period]);

  const loadedSelected: PrintItem[] = selectedEmployees
    .filter((e) => slips[e.id])
    .map((e) => ({ emp: e, slip: slips[e.id] }));

  const printSelected = () => {
    if (loadedSelected.length) setPrintSlips(loadedSelected);
  };

  const printBatch = async () => {
    if (!period || batchLoading) return;
    setBatchLoading(true);
    try {
      const rows = await api.getPayroll(period.id);
      const byId = new Map(rows.map((r) => [r.employeeId, r]));
      const items = visibleEmployees
        .filter((e) => byId.has(e.id))
        .map((e) => ({ emp: e, slip: byId.get(e.id)! }));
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
            type="date"
            value={dateInput}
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
      {selectedEmployees.length === 0 ? (
        <div className="text-sm py-10 text-center" style={{ color: 'var(--muted)' }}>
          {t('slip.noneSelected')}
        </div>
      ) : (
        <div className="flex flex-col gap-4">
          {loadedSelected.map(({ emp, slip }) => (
            <SlipCard
              key={emp.id}
              emp={emp}
              slip={slip}
              period={period}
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
                {page.map(({ emp: e, slip: s }) => (
                  <SlipCard key={e.id} emp={e} slip={s} period={period} compact />
                ))}
              </div>
            ))}
          </div>,
          document.body
        )}
    </div>
  );
}
