import { useEffect, useState } from 'react';
import type { PayPeriod } from '@brightem/shared';
import { useI18n } from '../i18n';

const ISO = /^\d{4}-\d{2}-\d{2}$/;
const valid = (d: string) => ISO.test(d) && !isNaN(Date.parse(d));

/**
 * Start date / cut-off date boxes for Payroll and Payslip. The boxes show the
 * shown period; editing them and pressing Apply (or Enter) opens the period
 * start..cut-off (a Friday–Thursday week when it is one, otherwise a custom
 * period). Nothing moves while a date is still being typed.
 */
export default function PeriodRangeBoxes({
  period,
  onApply,
}: {
  period: PayPeriod | null;
  onApply: (start: string, end: string) => void;
}) {
  const { t } = useI18n();
  const [start, setStart] = useState(period?.startDate ?? '');
  const [end, setEnd] = useState(period?.endDate ?? '');
  useEffect(() => {
    setStart(period?.startDate ?? '');
    setEnd(period?.endDate ?? '');
  }, [period?.id, period?.startDate, period?.endDate]);

  const changed = !!period && (start !== period.startDate || end !== period.endDate);
  const ok = valid(start) && valid(end) && start <= end;
  const apply = () => {
    if (changed && ok) onApply(start, end);
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter') apply();
    if (e.key === 'Escape' && period) {
      setStart(period.startDate);
      setEnd(period.endDate);
    }
  };

  return (
    <div className="flex items-center gap-1 border border-line rounded-lg px-2 py-1 text-sm bg-white flex-wrap">
      <label className="flex items-center gap-1 whitespace-nowrap">
        <span className="text-gray-500">{t('pay.startDate')}</span>
        <input
          type="date"
          value={start}
          onChange={(e) => setStart(e.target.value)}
          onKeyDown={onKey}
          className="py-1 text-sm bg-transparent"
          aria-label={t('pay.startDate')}
        />
      </label>
      <span className="text-gray-400">~</span>
      <label className="flex items-center gap-1 whitespace-nowrap">
        <span className="text-gray-500">{t('pay.cutoffDate')}</span>
        <input
          type="date"
          value={end}
          min={valid(start) ? start : undefined}
          onChange={(e) => setEnd(e.target.value)}
          onKeyDown={onKey}
          className="py-1 text-sm bg-transparent"
          aria-label={t('pay.cutoffDate')}
        />
      </label>
      <button
        type="button"
        className="ml-1 px-2.5 py-1 rounded bg-blue-700 text-white disabled:opacity-40 disabled:bg-gray-400"
        onClick={apply}
        disabled={!changed || !ok}
        title={valid(start) && valid(end) && start > end ? t('pay.rangeInvalid') : t('pay.applyRange')}
      >
        {t('pay.applyRange')}
      </button>
    </div>
  );
}
