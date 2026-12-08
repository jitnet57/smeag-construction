import { useState, useEffect, useCallback } from 'react';
import { api, type TrashItem } from '../api';
import { useI18n, type TKey } from '../i18n';

// Trash bin: deleted employees, tasks, material requests, stock items, room
// photos and holidays can be restored (with the records that went with them)
// or deleted for good. Items are kept for 30 days (20261215_trash_bin.sql).

const KIND: Record<string, { icon: string; label: TKey }> = {
  employees: { icon: '👷', label: 'trash.kind.employees' },
  tasks: { icon: '📋', label: 'trash.kind.tasks' },
  material_requests: { icon: '📦', label: 'trash.kind.material_requests' },
  material_stock: { icon: '🧱', label: 'trash.kind.material_stock' },
  room_photos: { icon: '📷', label: 'trash.kind.room_photos' },
  holidays: { icon: '📅', label: 'trash.kind.holidays' },
};
const KEEP_DAYS = 30;

export default function Trash() {
  const { t, lang } = useI18n();
  const [items, setItems] = useState<TrashItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState<number | 'all' | null>(null);
  const [filter, setFilter] = useState<string>('all');

  const load = useCallback(async () => {
    setLoading(true);
    setError('');
    try {
      setItems(await api.getTrash());
    } catch (e: any) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  function errText(e: any): string {
    const msg = String(e?.message ?? e ?? '');
    if (/TRASH_EXISTS/.test(msg)) return t('trash.exists');
    if (/TRASH_FORBIDDEN/.test(msg)) return t('trash.forbidden');
    if (/app_trash_|does not exist|PGRST202/.test(msg)) return t('trash.notInstalled');
    return `${t('trash.error')} ${msg}`;
  }

  const run = async (key: number | 'all', fn: () => Promise<void>) => {
    setBusy(key);
    setError('');
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(null);
    }
  };

  const restore = (it: TrashItem) => run(it.id, () => api.restoreTrash(it.id));
  const purge = (it: TrashItem) => {
    if (!confirm(t('trash.purgeConfirm').replace('{name}', it.label || t(KIND[it.table]?.label ?? 'trash.title')))) return;
    run(it.id, () => api.purgeTrash(it.id));
  };
  const emptyAll = () => {
    if (!confirm(t('trash.emptyConfirm').replace('{n}', String(items.length)))) return;
    run('all', () => api.purgeTrash());
  };

  const kinds = Array.from(new Set(items.map((i) => i.table)));
  const shown = filter === 'all' ? items : items.filter((i) => i.table === filter);

  const when = (iso: string) =>
    new Date(iso).toLocaleString(lang === 'ko' ? 'ko-KR' : 'en-PH', {
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  const daysLeft = (iso: string) =>
    Math.max(0, KEEP_DAYS - Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000));

  return (
    <div className="w-full">
      <div className="flex items-start justify-between gap-3 mb-3.5">
        <div>
          <h2 className="text-base font-bold text-dark">{t('trash.title')}</h2>
          <p className="text-sm text-muted mt-0.5">{t('trash.intro').replace('{days}', String(KEEP_DAYS))}</p>
        </div>
        {items.length > 0 && (
          <button className="btn gray flex-shrink-0" disabled={busy !== null} onClick={emptyAll}>
            {t('trash.empty')}
          </button>
        )}
      </div>

      {!api.hasTrash && <div className="card text-sm text-muted">{t('trash.unsupported')}</div>}

      {error && <div className="mb-3 text-sm text-red-600">{error}</div>}

      {kinds.length > 1 && (
        <div className="flex flex-wrap gap-2 mb-3">
          {['all', ...kinds].map((k) => (
            <button
              key={k}
              className={`text-xs px-3 py-1 rounded-full border ${
                filter === k ? 'bg-primary text-white border-primary' : 'bg-white text-gray-700 border-line'
              }`}
              onClick={() => setFilter(k)}
            >
              {k === 'all' ? t('trash.all') : `${KIND[k]?.icon ?? ''} ${t(KIND[k]?.label ?? 'trash.title')}`} (
              {k === 'all' ? items.length : items.filter((i) => i.table === k).length})
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="p-6 text-center text-gray-500">{t('app.loading')}</div>
      ) : shown.length === 0 ? (
        api.hasTrash && <div className="card text-center text-sm text-muted py-10">🗑 {t('trash.none')}</div>
      ) : (
        <div className="bg-white border border-line rounded-xl divide-y divide-line">
          {shown.map((it) => {
            const kind = KIND[it.table];
            return (
              <div key={it.id} className="flex flex-wrap items-center gap-3 px-4 py-3">
                <div className="text-xl w-7 text-center">{kind?.icon ?? '🗑'}</div>
                <div className="flex-1 min-w-[180px]">
                  <div className="text-sm font-semibold text-dark">
                    {it.label || '—'}
                    <span className="ml-2 text-xs font-normal text-muted">
                      {t(kind?.label ?? 'trash.title')}
                    </span>
                  </div>
                  <div className="text-xs text-muted mt-0.5">
                    {t('trash.deletedBy')
                      .replace('{who}', it.deletedBy || '—')
                      .replace('{when}', when(it.deletedAt))}
                    {it.childCount > 0 && ` · ${t('trash.related').replace('{n}', String(it.childCount))}`}
                    {` · ${t('trash.daysLeft').replace('{n}', String(daysLeft(it.deletedAt)))}`}
                  </div>
                </div>
                <div className="flex gap-2">
                  <button
                    className="text-xs px-3 py-1.5 rounded-md bg-green-600 text-white font-semibold disabled:opacity-40"
                    disabled={busy !== null}
                    onClick={() => restore(it)}
                  >
                    ↩ {t('trash.restore')}
                  </button>
                  <button
                    className="text-xs px-3 py-1.5 rounded-md text-red-600 hover:bg-red-50 disabled:opacity-40"
                    disabled={busy !== null}
                    onClick={() => purge(it)}
                  >
                    {t('trash.purge')}
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
