import { useState, useEffect } from 'react';
import { createPortal } from 'react-dom';
import type { PayPeriod, Employee, PayslipResult } from '@brightem/shared';
import { api } from '../api';
import { useI18n } from '../i18n';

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

const peso = (n: number) => `₱ ${n.toLocaleString()}`;

function SlipCard({
  emp,
  slip,
  period,
  compact,
}: {
  emp: Employee;
  slip: PayslipResult;
  period: PayPeriod | null;
  compact?: boolean;
}) {
  const { t } = useI18n();
  const workerNo = emp.idNo?.trim() || '—';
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
                    <td>{e?.label}</td>
                    <td className="text-right">{e ? peso(e.amount) : ''}</td>
                    <td>{d?.label}</td>
                    <td className="text-right">{d ? peso(d.amount) : ''}</td>
                  </tr>
                );
              })}
              <tr>
                <td style={{ color: 'var(--muted)' }}>{t('slip.gross')}</td>
                <td className="text-right">
                  <b>{peso(slip.grossPay)}</b>
                </td>
                <td style={{ color: 'var(--muted)' }}>{t('slip.totalDeduct')}</td>
                <td className="text-right">
                  <b>{peso(slip.totalDeductions)}</b>
                </td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="net">
          <span>{t('slip.netPay')}</span>
          <b>{peso(slip.netPay)}</b>
        </div>
      </div>
    </div>
  );
}

export default function Payslip({ period }: Props) {
  const { t } = useI18n();
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [selectedEmployee, setSelectedEmployee] = useState<Employee | null>(null);
  const [payslip, setPayslip] = useState<PayslipResult | null>(null);
  const [selectedCrew, setSelectedCrew] = useState(ALL_CREWS);
  const [printSlips, setPrintSlips] = useState<PrintItem[] | null>(null);
  const [batchLoading, setBatchLoading] = useState(false);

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
      if (data.length > 0) {
        setSelectedEmployee(data[1]); // Default to second employee
      }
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

  // Keep the selected worker consistent with the crew filter.
  useEffect(() => {
    if (selectedCrew === ALL_CREWS) return;
    if (selectedEmployee && selectedEmployee.crewId !== selectedCrew) {
      const first = employees.find((e) => e.crewId === selectedCrew);
      if (first) setSelectedEmployee(first);
    }
  }, [selectedCrew, selectedEmployee, employees]);

  useEffect(() => {
    if (selectedEmployee && period) {
      api.getPayslip(selectedEmployee.id, period.id).then((data) => {
        setPayslip(data);
      });
    }
  }, [selectedEmployee, period]);

  const emp = selectedEmployee || {
    id: 'abadilla-jeffrey',
    name: 'ABADILLA, JEFFREY',
    nickname: 'JEFFREY',
    crewId: 'JUNIE',
    position: 'SKILLED',
    ratePerDay: 540,
    active: true,
  } as Employee;

  const slip = payslip || {
    employeeId: emp.id,
    periodId: period?.id ?? '',
    earnings: [
      { key: 'basic', label: 'Basic (6 days)', qty: 6, rate: 540, amount: 3240 },
      { key: 'ot', label: 'OT (2h)', qty: 2, rate: 67.5, amount: 135 },
      { key: 'night', label: 'Night Differential', amount: 27 },
      { key: 'incentive', label: 'Incentive', amount: 0 },
    ],
    grossPay: 3402,
    deductions: [
      { key: 'sss', label: 'SSS', amount: 67 },
      { key: 'philhealth', label: 'PhilHealth', amount: 45 },
      { key: 'pagibig', label: 'Pag-IBIG', amount: 18 },
      { key: 'canteen', label: 'Canteen', amount: 0 },
    ],
    totalDeductions: 130,
    netPay: 3272,
    workedDays: 6,
    absentDays: 0,
  } as PayslipResult;

  const printOne = () => setPrintSlips([{ emp, slip }]);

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

        <select
          value={selectedEmployee?.id ?? ''}
          onChange={(e) => {
            const emp = employees.find((x) => x.id === e.target.value);
            if (emp) setSelectedEmployee(emp);
          }}
          className="border border-line rounded-lg px-3 py-2 text-sm bg-white"
        >
          {visibleEmployees.map((e) => (
            <option key={e.id} value={e.id}>
              {t('slip.worker')} {e.name}
            </option>
          ))}
        </select>

        <div className="flex-1" />

        <button className="btn gray" onClick={printBatch} disabled={batchLoading || !period}>
          {batchLoading ? '…' : `${t('slip.batchPdf')} (${visibleEmployees.length})`}
        </button>
        <button className="btn" onClick={printOne}>{t('slip.printPdf')}</button>
      </div>

      {/* Payslip Card (screen) */}
      <SlipCard emp={emp} slip={slip} period={period} />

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
