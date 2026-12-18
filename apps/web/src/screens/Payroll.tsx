import { useState, useEffect, useCallback, useRef } from 'react';
import type { PayPeriod, PayslipResult, Employee } from '@brightem/shared';
import { isCustomPeriod, periodForRange, weeklyPeriodFor } from '@brightem/shared';
import { api } from '../api';
import PeriodRangeBoxes from '../components/PeriodRangeBoxes';
import { onDataChanged } from '../offline';
import { useI18n } from '../i18n';
import { downloadCsv } from '../lib/csv';
import PayrollDetailModal from '../components/PayrollDetailModal';

interface Props {
  period: PayPeriod | null;
  periods: PayPeriod[];
  /** Open the OT tab (OT menu) on this pay week, optionally filtered to one worker. */
  onOpenOt?: (period: PayPeriod, search?: string) => void;
  /** Open the Payslip screen on this pay week with this worker selected. */
  onOpenPayslip?: (period: PayPeriod, employeeId: string) => void;
  /** Tell the app which pay week is shown, so Payslip opens on the same week. */
  onPeriodChange?: (period: PayPeriod) => void;
}

const ALL_CREWS = '__ALL__';

// YYYY-MM-DD shifted by n days (UTC math, no timezone drift).
function shiftDate(date: string, n: number): string {
  const d = new Date(date + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

export default function Payroll({ period: initialPeriod, periods, onOpenOt, onOpenPayslip, onPeriodChange }: Props) {
  const { t } = useI18n();
  // The pay week shown here; starts at the app's current period and can be
  // moved week by week (◀ ▶ / arrow keys) or jumped to by typing a date.
  const [period, setPeriod] = useState<PayPeriod | null>(initialPeriod);
  useEffect(() => {
    setPeriod((cur) => cur ?? initialPeriod);
  }, [initialPeriod]);
  const onPeriodChangeRef = useRef(onPeriodChange);
  onPeriodChangeRef.current = onPeriodChange;
  useEffect(() => {
    if (period) onPeriodChangeRef.current?.(period);
  }, [period]);
  const periodIdRef = useRef(period?.id);
  periodIdRef.current = period?.id;

  // Go to the Friday–Thursday pay week containing `date`. Uses the stored
  // period when it exists, otherwise opens it first.
  // Only the latest jump counts: an earlier jump still waiting on
  // ensurePeriod must not land after a later one.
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
    },
    [periods]
  );
  // Open the period start..cut-off chosen in the Start / Cut-off boxes: the
  // Friday–Thursday week when it is exactly one, otherwise a custom period.
  const goToRange = useCallback(
    async (start: string, end: string) => {
      const seq = ++goSeqRef.current;
      const want = periodForRange(start, end);
      const known = periods.find((p) => p.id === want.id);
      let next: PayPeriod = known ?? want;
      if (!known) {
        try {
          next = await api.ensurePeriod(want);
        } catch {
          next = want;
        }
      }
      if (seq !== goSeqRef.current) return;
      setPeriod(next);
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

  const now = new Date();
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
  const isThisWeek = !!period && !isCustomPeriod(period) && period.startDate <= today && today <= period.endDate;

  // ← / → move a week, unless the user is typing in a field.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return;
      if (e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return;
      if (detail) return;
      e.preventDefault();
      stepWeek(e.key === 'ArrowLeft' ? -1 : 1);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });
  const [payslips, setPayslips] = useState<PayslipResult[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [selectedCrew, setSelectedCrew] = useState(ALL_CREWS);
  const [search, setSearch] = useState('');
  const [busy, setBusy] = useState(false);
  // In-progress text for the inline-editable standing fields (canteen debt /
  // adjustment / adjustment deduction), keyed by `${employeeId}:${field}`.
  const [draft, setDraft] = useState<Record<string, string>>({});
  // Row clicked → detail modal
  const [detail, setDetail] = useState<PayslipResult | null>(null);

  useEffect(() => {
    api.getAllEmployees().then(setEmployees);
  }, []);

  const loadPayroll = useCallback(async () => {
    if (!period) return;
    setBusy(true);
    try {
      const data = await api.getPayroll(period.id);
      if (periodIdRef.current !== period.id) return; // moved to another week meanwhile
      setPayslips(data);
    } finally {
      setBusy(false);
    }
  }, [period]);

  useEffect(() => {
    loadPayroll();
  }, [loadPayroll]);

  // Silent refresh when synced attendance arrives (no busy spinner).
  useEffect(() => {
    if (!period) return;
    return onDataChanged(() => {
      api.getPayroll(period.id).then(setPayslips).catch(() => undefined);
    });
  }, [period]);

  // Map employeeId -> employee for name/position/crew lookups
  const empMap = new Map(employees.map((e) => [e.id, e]));

  // --- Inline editing of per-employee standing balances ---------------------
  type StandingField =
    | 'canteenDebt'
    | 'adjustment'
    | 'adjustmentDeduction'
    | 'sssDeduction'
    | 'pagibigDeduction'
    | 'philhealthDeduction'
    | 'sssSalaryLoan'
    | 'sssCalamityLoan'
    | 'pagibigSalaryLoan'
    | 'pagibigCalamityLoan';
  const dkey = (id: string, f: StandingField) => `${id}:${f}`;
  const draftVal = (emp: Employee | undefined, f: StandingField): string => {
    if (!emp) return '';
    const k = dkey(emp.id, f);
    if (k in draft) return draft[k];
    const v = emp[f];
    return v ? String(v) : '';
  };
  const onDraft = (id: string, f: StandingField, val: string) =>
    setDraft((p) => ({ ...p, [dkey(id, f)]: val }));
  const commitField = async (id: string, f: StandingField) => {
    const k = dkey(id, f);
    if (!(k in draft)) return;
    const value = draft[k] === '' ? 0 : Math.max(0, Number(draft[k]) || 0);
    try {
      await api.updateEmployee(id, { [f]: value });
      setEmployees((prev) =>
        prev.map((e) => (e.id === id ? ({ ...e, [f]: value } as Employee) : e))
      );
      setDraft((p) => {
        const n = { ...p };
        delete n[k];
        return n;
      });
      await loadPayroll();
    } catch {
      alert(t('pay.saveError'));
    }
  };

  // Crew list with head counts, derived from real employee data
  const crewCounts = new Map<string, number>();
  employees.forEach((e) => crewCounts.set(e.crewId, (crewCounts.get(e.crewId) ?? 0) + 1));
  const crewList = Array.from(crewCounts.entries())
    .map(([id, count]) => ({ id, count }))
    .sort((a, b) => b.count - a.count);

  // Apply the crew filter and the search box to the payslips actually shown.
  // Search matches name, nickname, ID no., position or crew.
  const q = search.trim().toLowerCase();
  const matchesSearch = (p: PayslipResult) => {
    if (!q) return true;
    const e = empMap.get(p.employeeId);
    return [e?.name, e?.nickname, e?.idNo, e?.position, e?.crewId, p.employeeId].some((v) =>
      (v ?? '').toString().toLowerCase().includes(q)
    );
  };
  const filteredSlips = payslips.filter(
    (p) =>
      (selectedCrew === ALL_CREWS || empMap.get(p.employeeId)?.crewId === selectedCrew) &&
      matchesSearch(p)
  );

  const r2 = (n: number) => Math.round(n * 100) / 100;
  // A payslip deduction line's amount (the 'adjustment' credit is stored
  // negative on the slip; shown positive here like its input column).
  const dl = (p: PayslipResult, key: string) =>
    Math.abs(p.deductions.find((x) => x.key === key)?.amount ?? 0);
  // 13th month pay accrued this period: Basic Pay / 12 (shown only; not added to Net).
  const thirteenth = (p: PayslipResult) =>
    r2((p.earnings.find((x) => x.key === 'basic')?.amount ?? 0) / 12);
  // Calculate totals (over the filtered set so they match the visible rows)
  const totals = filteredSlips.reduce(
    (acc, p) => ({
      employees: acc.employees + 1,
      workedDays: acc.workedDays + p.workedDays,
      grossPay: acc.grossPay + p.grossPay,
      ot: r2(acc.ot + (p.earnings.find((x) => x.key === 'otRegular')?.amount ?? 0)),
      night: r2(acc.night + (p.earnings.find((x) => x.key === 'nightDifferential')?.amount ?? 0)),
      specialHol: r2(acc.specialHol + (p.earnings.find((x) => x.key === 'specialHolidayPay')?.amount ?? 0)),
      legalHol: r2(acc.legalHol + (p.earnings.find((x) => x.key === 'legalHolidayPay')?.amount ?? 0)),
      deductions: acc.deductions + p.totalDeductions,
      netPay: acc.netPay + p.netPay,
      // read from the payslip's own deduction lines, so the sheet's totals
      // are exactly what the printed payslips deduct
      sss: r2(acc.sss + dl(p, 'sssDeduction')),
      phil: r2(acc.phil + dl(p, 'philhealthDeduction')),
      pagibig: r2(acc.pagibig + dl(p, 'pagibigDeduction')),
      sssLoan: r2(acc.sssLoan + dl(p, 'sssSalaryLoan')),
      sssCal: r2(acc.sssCal + dl(p, 'sssCalamityLoan')),
      piLoan: r2(acc.piLoan + dl(p, 'pagibigSalaryLoan')),
      piCal: r2(acc.piCal + dl(p, 'pagibigCalamityLoan')),
      canteen: r2(acc.canteen + dl(p, 'canteen')),
      adjPlus: r2(acc.adjPlus + dl(p, 'adjustment')),
      adjMinus: r2(acc.adjMinus + dl(p, 'adjustmentDeduction')),
      thirteenth: r2(acc.thirteenth + thirteenth(p)),
    }),
    {
      employees: 0,
      workedDays: 0,
      grossPay: 0,
      ot: 0,
      night: 0,
      specialHol: 0,
      legalHol: 0,
      deductions: 0,
      netPay: 0,
      sss: 0,
      phil: 0,
      pagibig: 0,
      sssLoan: 0,
      sssCal: 0,
      piLoan: 0,
      piCal: 0,
      canteen: 0,
      adjPlus: 0,
      adjMinus: 0,
      thirteenth: 0,
    }
  );

  // Mock data if empty
  const displayData =
    payslips.length > 0
      ? filteredSlips
      : [
          {
            employeeId: 'emp-001',
            periodId: period?.id ?? '',
            earnings: [{ key: 'basic', label: 'Basic (6 days)', qty: 6, rate: 540, amount: 3240 }],
            grossPay: 3240,
            deductions: [
              { key: 'sss', label: 'SSS', amount: 67 },
              { key: 'philhealth', label: 'PhilHealth', amount: 45 },
              { key: 'pagibig', label: 'Pag-IBIG', amount: 18 },
            ],
            totalDeductions: 130,
            netPay: 3110,
            workedDays: 6,
            absentDays: 0,
          } as PayslipResult,
        ];

  // A worker's number: its place in the whole week's list (as on the payslip),
  // kept the same when the crew filter or search hides other rows.
  const rowNoMap = new Map(payslips.map((p, i) => [p.employeeId, i + 1]));
  const rowNo = (slip: PayslipResult, idx: number) => rowNoMap.get(slip.employeeId) ?? idx + 1;

  // --- Actions --------------------------------------------------------------
  const amt = (slip: PayslipResult, kind: 'e' | 'd', key: string) =>
    (kind === 'e'
      ? slip.earnings.find((x) => x.key === key)?.amount
      : slip.deductions.find((x) => x.key === key)?.amount) ?? 0;

  // Rates the engine actually used (employee's own value, or the config
  // fallback for incentive) — read from the payslip line, not re-derived.
  const lineRate = (slip: PayslipResult, key: string) =>
    slip.earnings.find((x) => x.key === key)?.rate ?? 0;

  // Holiday premiums, kept apart: special (non-working) day vs legal (regular) holiday
  const specialHolAmt = (slip: PayslipResult) => amt(slip, 'e', 'specialHolidayPay');
  const legalHolAmt = (slip: PayslipResult) => amt(slip, 'e', 'legalHolidayPay');

  const handleExport = () => {
    const header = [
      t('pay.thName'),
      t('pay.thPosition'),
      'Crew',
      t('pay.thWorkDays'),
      'Daily Rate',
      t('pay.thBasic'),
      'OT',
      'Night',
      'Special Holiday',
      'Legal Holiday',
      'Incentive/day',
      'Incentive',
      'Gross',
      'SSS',
      'PhilHealth',
      'Pag-IBIG',
      'SSS Salary Loan',
      'SSS Calamity Loan',
      'Pag-IBIG Salary Loan',
      'Pag-IBIG Calamity Loan',
      'Canteen',
      'Adjustment',
      'Adjustment Deduction',
      'Net',
      '13th Month',
    ];
    const body = displayData.map((slip) => {
      const e = empMap.get(slip.employeeId);
      return [
        e?.name ?? slip.employeeId,
        e?.position ?? 'SKILLED',
        e?.crewId ?? '',
        slip.workedDays,
        lineRate(slip, 'basic') || (e?.ratePerDay ?? 0),
        amt(slip, 'e', 'basic'),
        amt(slip, 'e', 'otRegular'),
        amt(slip, 'e', 'nightDifferential'),
        specialHolAmt(slip),
        legalHolAmt(slip),
        lineRate(slip, 'incentive'),
        amt(slip, 'e', 'incentive'),
        slip.grossPay,
        dl(slip, 'sssDeduction'),
        dl(slip, 'philhealthDeduction'),
        dl(slip, 'pagibigDeduction'),
        dl(slip, 'sssSalaryLoan'),
        dl(slip, 'sssCalamityLoan'),
        dl(slip, 'pagibigSalaryLoan'),
        dl(slip, 'pagibigCalamityLoan'),
        dl(slip, 'canteen'),
        dl(slip, 'adjustment'),
        dl(slip, 'adjustmentDeduction'),
        slip.netPay,
        thirteenth(slip),
      ];
    });
    const totalRow = [
      `${t('pay.total')} (${totals.employees}${t('pay.totalUnit')})`,
      '',
      '',
      totals.workedDays,
      '',
      '',
      totals.ot,
      totals.night,
      totals.specialHol,
      totals.legalHol,
      '',
      '',
      totals.grossPay,
      totals.sss,
      totals.phil,
      totals.pagibig,
      totals.sssLoan,
      totals.sssCal,
      totals.piLoan,
      totals.piCal,
      totals.canteen,
      totals.adjPlus,
      totals.adjMinus,
      totals.netPay,
      totals.thirteenth,
    ];
    const crewTag = selectedCrew === ALL_CREWS ? 'all' : selectedCrew;
    const fname = `payroll_${period?.startDate ?? ''}_${crewTag}.csv`;
    downloadCsv(fname, [header, ...body, totalRow]);
  };

  const handleRecalc = () => {
    loadPayroll();
  };

  const handleApproval = () => {
    if (!period) return;
    const ok = window.confirm(
      `${t('pay.approvalConfirm')}\n\n${t('pay.periodLabel')} ${period.startDate} ~ ${period.endDate}\n${totals.employees}${t('pay.totalUnit')} · ₱ ${Math.round(totals.netPay).toLocaleString()}`
    );
    if (ok) alert(t('pay.approvalRequested'));
  };

  return (
    <div className="w-full">
      {/* Steps */}
      <div className="steps">
        <span className="st done">{t('pay.step1')}</span>
        <span className="st done">{t('pay.step2')}</span>
        <span className="st now">{t('pay.step3')}</span>
        <span className="st">{t('pay.step4')}</span>
        <span className="st">{t('pay.step5')}</span>
      </div>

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
        </div>
        <PeriodRangeBoxes period={period} onApply={goToRange} />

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

        <div className="relative">
          <input
            type="search"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={t('pay.search')}
            aria-label={t('pay.search')}
            className="border border-line rounded-lg px-3 py-2 text-sm bg-white w-56"
          />
        </div>

        <div className="flex-1" />

        <button className="btn gray" onClick={handleExport}>
          {t('pay.excelExport')}
        </button>
        <button className="btn ghost" onClick={handleRecalc} disabled={busy}>
          {busy ? t('pay.recalcBusy') : t('pay.recalc')}
        </button>
        <button className="btn" onClick={handleApproval}>
          {t('pay.requestApproval')}
        </button>
      </div>

      {/* Table */}
      <div className="panel">
        <h3 className="text-sm font-bold text-dark mb-3">
          {t('pay.title')}
        </h3>
        {/* Mobile card view */}
        <div className="md:hidden space-y-3">
          <div className="rounded-xl p-3 text-white bg-gradient-to-br from-primary to-[#255e97]">
            <div className="text-[11px] opacity-80">{t('pay.total')} ({totals.employees}{t('pay.totalUnit')})</div>
            <div className="text-2xl font-extrabold mt-0.5">₱ {totals.netPay.toLocaleString()}</div>
          </div>
          {displayData.map((slip, idx) => {
            const emp = empMap.get(slip.employeeId);
            const deductions = Math.max(0, slip.grossPay - slip.netPay);
            return (
              <div
                key={slip.employeeId}
                className="bg-white border border-line rounded-xl p-3 shadow-sm cursor-pointer active:bg-slate-50"
                onClick={() => setDetail(slip)}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="min-w-0">
                    <div className="font-bold text-sm text-dark truncate">
                      {rowNo(slip, idx)}. {emp?.name ?? slip.employeeId}
                      {onOpenPayslip && period && payslips.length > 0 && (
                        <button
                          type="button"
                          className="ml-1.5 text-xs text-primary"
                          onClick={(e) => {
                            e.stopPropagation(); // not the card's detail modal
                            onOpenPayslip(period, slip.employeeId);
                          }}
                          title={t('pay.openPayslip')}
                          aria-label={t('pay.openPayslip')}
                        >
                          🧾
                        </button>
                      )}
                    </div>
                    <div className="text-xs text-muted truncate">
                      {emp?.position ?? 'SKILLED'} · {t('pay.thDailyRate')} ₱{(lineRate(slip, 'basic') || (emp?.ratePerDay ?? 0)).toLocaleString()} · {t('pay.thIncentiveRate')} ₱{lineRate(slip, 'incentive').toLocaleString()}
                    </div>
                  </div>
                  <div className="text-lg font-extrabold text-dark flex-shrink-0">
                    ₱ {slip.netPay.toLocaleString()}
                  </div>
                </div>
                <div className="flex items-center justify-between mt-2 text-[11px]">
                  <span className="pill">{slip.workedDays}{t('pay.totalUnit')}</span>
                  <span className="text-muted">
                    {t('pay.thGross')} ₱{slip.grossPay.toLocaleString()} · {t('pay.thNet')} 공제 ₱{deductions.toLocaleString()}
                  </span>
                </div>
              </div>
            );
          })}
        </div>

        {/* Desktop table view */}
        <div className="overflow-x-auto hidden md:block">
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th className="freeze-col">{t('pay.thName')}</th>
                <th>{t('pay.thPosition')}</th>
                <th className="text-right">{t('pay.thNet')}</th>
                <th className="text-center">{t('pay.thWorkDays')}</th>
                <th className="text-right">{t('pay.thDailyRate')}</th>
                <th className="text-right">{t('pay.thBasic')}</th>
                <th className="text-right">
                  {onOpenOt && period ? (
                    <button
                      type="button"
                      className="underline decoration-dotted hover:text-primary"
                      onClick={() => onOpenOt(period)}
                      title={t('pay.otOpen')}
                    >
                      {t('pay.thOt')}
                    </button>
                  ) : (
                    t('pay.thOt')
                  )}
                </th>
                <th className="text-right">{t('pay.thNight')}</th>
                <th className="text-right">{t('pay.thSpecialHol')}</th>
                <th className="text-right">{t('pay.thLegalHol')}</th>
                <th className="text-right">{t('pay.thIncentiveRate')}</th>
                <th className="text-right">{t('pay.thIncentive')}</th>
                <th className="text-right">{t('pay.thGross')}</th>
                <th className="text-right">SSS</th>
                <th className="text-right">Phil</th>
                <th className="text-right">Pag-IBIG</th>
                <th className="text-right" title="SSS Salary Loan">SSS Loan</th>
                <th className="text-right" title="SSS Calamity Loan">SSS Calamity</th>
                <th className="text-right" title="Pag-IBIG Salary Loan">PI Loan</th>
                <th className="text-right" title="Pag-IBIG Calamity Loan">PI Calamity</th>
                <th className="text-right">{t('pay.thCanteen')}</th>
                <th className="text-right">{t('pay.thAdjustment')}</th>
                <th className="text-right">{t('pay.thAdjustmentDeduct')}</th>
                <th className="text-right" title="Basic Pay / 12">{t('pay.th13th')}</th>
              </tr>
            </thead>
            <tbody>
              {displayData.map((slip, idx) => (
                <tr
                  key={slip.employeeId}
                  className="cursor-pointer hover:bg-slate-50"
                  onClick={(e) => {
                    // Typing in the inline deduction inputs must not open the modal
                    if ((e.target as HTMLElement).closest('input')) return;
                    setDetail(slip);
                  }}
                >
                  <td>{rowNo(slip, idx)}</td>
                  <td className="freeze-col">
                    {empMap.get(slip.employeeId)?.name ?? slip.employeeId}
                    {onOpenPayslip && period && payslips.length > 0 && (
                      <button
                        type="button"
                        className="ml-1.5 text-xs text-primary underline decoration-dotted hover:font-bold"
                        onClick={(e) => {
                          e.stopPropagation(); // not the row's detail modal
                          onOpenPayslip(period, slip.employeeId);
                        }}
                        title={t('pay.openPayslip')}
                      >
                        🧾
                      </button>
                    )}
                  </td>
                  <td>{empMap.get(slip.employeeId)?.position ?? 'SKILLED'}</td>
                  <td className="text-right font-bold whitespace-nowrap">₱ {slip.netPay.toLocaleString()}</td>
                  <td className="text-center">{slip.workedDays}</td>
                  <td className="text-right">
                    {(lineRate(slip, 'basic') || (empMap.get(slip.employeeId)?.ratePerDay ?? 0)).toLocaleString()}
                  </td>
                  <td className="text-right">
                    {(slip.earnings.find((e) => e.key === 'basic')?.amount ?? 0).toLocaleString()}
                  </td>
                  <td className="text-right">
                    {onOpenOt && period ? (
                      <button
                        type="button"
                        className="underline decoration-dotted text-primary hover:font-bold"
                        onClick={(e) => {
                          e.stopPropagation(); // not the row's detail modal
                          onOpenOt(period, empMap.get(slip.employeeId)?.name ?? '');
                        }}
                        title={t('pay.otOpenWorker')}
                      >
                        {amt(slip, 'e', 'otRegular').toLocaleString()}
                      </button>
                    ) : (
                      amt(slip, 'e', 'otRegular').toLocaleString()
                    )}
                  </td>
                  <td className="text-right">
                    {amt(slip, 'e', 'nightDifferential').toLocaleString()}
                  </td>
                  <td className="text-right">
                    {specialHolAmt(slip).toLocaleString()}
                  </td>
                  <td className="text-right">
                    {legalHolAmt(slip).toLocaleString()}
                  </td>
                  <td className="text-right">{lineRate(slip, 'incentive').toLocaleString()}</td>
                  <td className="text-right">
                    {(slip.earnings.find((e) => e.key === 'incentive')?.amount ?? 0).toLocaleString()}
                  </td>
                  <td className="text-right font-bold">₱ {slip.grossPay.toLocaleString()}</td>
                  <td className="text-right p-0.5">
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={draftVal(empMap.get(slip.employeeId), 'sssDeduction')}
                      onChange={(e) => onDraft(slip.employeeId, 'sssDeduction', e.target.value)}
                      onBlur={() => commitField(slip.employeeId, 'sssDeduction')}
                      className="w-16 rounded border border-line bg-white px-1 py-1 text-right text-sm"
                      placeholder="0"
                    />
                  </td>
                  <td className="text-right p-0.5">
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={draftVal(empMap.get(slip.employeeId), 'philhealthDeduction')}
                      onChange={(e) =>
                        onDraft(slip.employeeId, 'philhealthDeduction', e.target.value)
                      }
                      onBlur={() => commitField(slip.employeeId, 'philhealthDeduction')}
                      className="w-16 rounded border border-line bg-white px-1 py-1 text-right text-sm"
                      placeholder="0"
                    />
                  </td>
                  <td className="text-right p-0.5">
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={draftVal(empMap.get(slip.employeeId), 'pagibigDeduction')}
                      onChange={(e) =>
                        onDraft(slip.employeeId, 'pagibigDeduction', e.target.value)
                      }
                      onBlur={() => commitField(slip.employeeId, 'pagibigDeduction')}
                      className="w-16 rounded border border-line bg-white px-1 py-1 text-right text-sm"
                      placeholder="0"
                    />
                  </td>
                  <td className="text-right p-0.5">
                    <input
                      type="number"
                      min={0}
                      inputMode="decimal"
                      value={draftVal(empMap.get(slip.employeeId), 'sssSalaryLoan')}
                      onChange={(e) => onDraft(slip.employeeId, 'sssSalaryLoan', e.target.value)}
                      onBlur={() => commitField(slip.employeeId, 'sssSalaryLoan')}
                      className="w-16 rounded border border-line bg-white px-1 py-1 text-right text-sm"
                      placeholder="0"
                    />
                  </td>
                  <td className="text-right p-0.5">
                    <input
                      type="number"
                      min={0}
                      inputMode="decimal"
                      value={draftVal(empMap.get(slip.employeeId), 'sssCalamityLoan')}
                      onChange={(e) => onDraft(slip.employeeId, 'sssCalamityLoan', e.target.value)}
                      onBlur={() => commitField(slip.employeeId, 'sssCalamityLoan')}
                      className="w-16 rounded border border-line bg-white px-1 py-1 text-right text-sm"
                      placeholder="0"
                    />
                  </td>
                  <td className="text-right p-0.5">
                    <input
                      type="number"
                      min={0}
                      inputMode="decimal"
                      value={draftVal(empMap.get(slip.employeeId), 'pagibigSalaryLoan')}
                      onChange={(e) => onDraft(slip.employeeId, 'pagibigSalaryLoan', e.target.value)}
                      onBlur={() => commitField(slip.employeeId, 'pagibigSalaryLoan')}
                      className="w-16 rounded border border-line bg-white px-1 py-1 text-right text-sm"
                      placeholder="0"
                    />
                  </td>
                  <td className="text-right p-0.5">
                    <input
                      type="number"
                      min={0}
                      inputMode="decimal"
                      value={draftVal(empMap.get(slip.employeeId), 'pagibigCalamityLoan')}
                      onChange={(e) => onDraft(slip.employeeId, 'pagibigCalamityLoan', e.target.value)}
                      onBlur={() => commitField(slip.employeeId, 'pagibigCalamityLoan')}
                      className="w-16 rounded border border-line bg-white px-1 py-1 text-right text-sm"
                      placeholder="0"
                    />
                  </td>
                  <td className="text-right p-0.5">
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={draftVal(empMap.get(slip.employeeId), 'canteenDebt')}
                      onChange={(e) => onDraft(slip.employeeId, 'canteenDebt', e.target.value)}
                      onBlur={() => commitField(slip.employeeId, 'canteenDebt')}
                      className="w-16 rounded border border-line bg-white px-1 py-1 text-right text-sm"
                      placeholder="0"
                    />
                    {amt(slip, 'd', 'canteen') !== (empMap.get(slip.employeeId)?.canteenDebt ?? 0) && (
                      <div className="text-[10px] text-red-600" title="canteen deducted this run (incl. 2-week canteen charges)">
                        = ₱{amt(slip, 'd', 'canteen').toLocaleString()}
                      </div>
                    )}
                  </td>
                  <td className="text-right p-0.5">
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={draftVal(empMap.get(slip.employeeId), 'adjustment')}
                      onChange={(e) => onDraft(slip.employeeId, 'adjustment', e.target.value)}
                      onBlur={() => commitField(slip.employeeId, 'adjustment')}
                      className="w-16 rounded border border-line bg-white px-1 py-1 text-right text-sm"
                      placeholder="0"
                    />
                  </td>
                  <td className="text-right p-0.5">
                    <input
                      type="number"
                      min={0}
                      inputMode="numeric"
                      value={draftVal(empMap.get(slip.employeeId), 'adjustmentDeduction')}
                      onChange={(e) =>
                        onDraft(slip.employeeId, 'adjustmentDeduction', e.target.value)
                      }
                      onBlur={() => commitField(slip.employeeId, 'adjustmentDeduction')}
                      className="w-16 rounded border border-line bg-white px-1 py-1 text-right text-sm"
                      placeholder="0"
                    />
                  </td>
                  <td className="text-right">{thirteenth(slip).toLocaleString()}</td>
                </tr>
              ))}
              <tr className="totrow">
                <td colSpan={3}>{t('pay.total')} ({totals.employees}{t('pay.totalUnit')})</td>
                <td className="text-right whitespace-nowrap">₱ {totals.netPay.toLocaleString()}</td>
                <td colSpan={3}></td>
                <td className="text-right">₱ {totals.ot.toLocaleString()}</td>
                <td className="text-right">₱ {totals.night.toLocaleString()}</td>
                <td className="text-right">₱ {totals.specialHol.toLocaleString()}</td>
                <td className="text-right">₱ {totals.legalHol.toLocaleString()}</td>
                <td colSpan={2}></td>
                <td className="text-right">₱ {totals.grossPay.toLocaleString()}</td>
                <td className="text-right">₱ {totals.sss.toLocaleString()}</td>
                <td className="text-right">₱ {totals.phil.toLocaleString()}</td>
                <td className="text-right">₱ {totals.pagibig.toLocaleString()}</td>
                <td className="text-right">₱ {totals.sssLoan.toLocaleString()}</td>
                <td className="text-right">₱ {totals.sssCal.toLocaleString()}</td>
                <td className="text-right">₱ {totals.piLoan.toLocaleString()}</td>
                <td className="text-right">₱ {totals.piCal.toLocaleString()}</td>
                <td className="text-right">₱ {totals.canteen.toLocaleString()}</td>
                <td className="text-right">₱ {totals.adjPlus.toLocaleString()}</td>
                <td className="text-right">₱ {totals.adjMinus.toLocaleString()}</td>
                <td className="text-right">₱ {totals.thirteenth.toLocaleString()}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div className="note">
          {t('pay.note')}
        </div>
      </div>

      {detail && (
        <PayrollDetailModal
          slip={payslips.find((p) => p.employeeId === detail.employeeId) ?? detail}
          employee={empMap.get(detail.employeeId)}
          period={period}
          onClose={() => setDetail(null)}
        />
      )}
    </div>
  );
}
