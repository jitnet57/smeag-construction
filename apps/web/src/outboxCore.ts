// ============================================================================
// OUTBOX CORE — shared by the page (offline.ts) and the service worker (sw.ts)
// ----------------------------------------------------------------------------
// The IndexedDB store of queued writes and the code that replays them to the
// server. Runs in both places, so no DOM, window or localStorage here.
//
// Replays are serialised with a Web Lock, so the page and the service worker
// (Background Sync, app closed) never send the same queued write twice.
// ============================================================================

export const DB_NAME = 'brightem-offline';
export const CACHE = 'cache';
export const OUTBOX = 'outbox';
/** Rows a service-worker sync could not send; the page moves them to its red badge. */
export const FAILED = 'failed';
/** Background Sync tag: "send the outbox when the phone is back online". */
export const SYNC_TAG = 'brightem-outbox';
/** Message the service worker posts to open pages after a background sync. */
export const SYNC_MESSAGE = 'brightem:outbox-synced';
const LOCK = 'brightem-outbox';

// ---- IndexedDB (tiny promise wrapper) --------------------------------------
let _db: Promise<IDBDatabase> | null = null;
export function db(): Promise<IDBDatabase> {
  if (_db) return _db;
  _db = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 2);
    req.onupgradeneeded = () => {
      const d = req.result;
      if (!d.objectStoreNames.contains(CACHE)) d.createObjectStore(CACHE);
      if (!d.objectStoreNames.contains(OUTBOX)) d.createObjectStore(OUTBOX, { autoIncrement: true });
      if (!d.objectStoreNames.contains(FAILED)) d.createObjectStore(FAILED, { autoIncrement: true });
    };
    req.onsuccess = () => {
      const d = req.result;
      // A newer app version (page or service worker) wants to upgrade: let it.
      d.onversionchange = () => {
        d.close();
        _db = null;
      };
      resolve(d);
    };
    req.onerror = () => {
      _db = null;
      reject(req.error);
    };
  });
  return _db;
}

export function tx<T>(
  store: string,
  mode: IDBTransactionMode,
  fn: (s: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  return db().then(
    (d) =>
      new Promise<T>((resolve, reject) => {
        const t = d.transaction(store, mode);
        const r = fn(t.objectStore(store));
        t.oncomplete = () => resolve(r.result);
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error);
      })
  );
}

// ---- types ------------------------------------------------------------------
export type Row = Record<string, unknown>;

export type StoredBody =
  | { kind: 'none' }
  | { kind: 'text'; text: string }
  | { kind: 'form'; entries: Array<[string, string | Blob, string?]> }
  | { kind: 'blob'; blob: Blob };

export interface OutboxEntry {
  key?: number;
  url: string;
  method: string;
  headers: Record<string, string>;
  body: StoredBody;
  table: string | null; // REST table, null for storage
  at: number;
  /** App-level intent from the INTENT_HEADER (never sent to the server). */
  intent?: string;
}

/** One line of the red "not synced" badge. */
export interface FailedItem {
  url: string;
  method: string;
  status: number;
  error: string;
  row?: Row;
  at: number;
}

export function failedItem(e: OutboxEntry, status: number, text: string): FailedItem {
  return { url: e.url, method: e.method, status, error: text.slice(0, 500), at: e.at };
}
export function skippedItems(e: OutboxEntry, rows: Row[], reason: string): FailedItem[] {
  return rows.map((row) => ({ url: e.url, method: e.method, status: 409, error: reason, row, at: e.at }));
}

// ---- outbox -----------------------------------------------------------------
export async function outboxAll(): Promise<OutboxEntry[]> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const out: OutboxEntry[] = [];
    const t = d.transaction(OUTBOX, 'readonly');
    const req = t.objectStore(OUTBOX).openCursor();
    req.onsuccess = () => {
      const c = req.result;
      if (!c) return;
      out.push({ ...(c.value as OutboxEntry), key: c.key as number });
      c.continue();
    };
    t.oncomplete = () => resolve(out);
    t.onerror = () => reject(t.error);
  });
}
export const outboxAdd = (e: OutboxEntry) => tx(OUTBOX, 'readwrite', (s) => s.add(e));
export const outboxDel = (k: number) => tx(OUTBOX, 'readwrite', (s) => s.delete(k));
export const outboxPut = (k: number, e: OutboxEntry) =>
  tx(OUTBOX, 'readwrite', (s) => s.put({ ...e, key: undefined }, k));
export const outboxCount = () => tx<number>(OUTBOX, 'readonly', (s) => s.count());

/** Save badge lines written by the service worker (the page picks them up). */
export async function failedAdd(items: FailedItem[]): Promise<void> {
  for (const it of items) await tx(FAILED, 'readwrite', (s) => s.add(it));
}
/** Take (and remove) every badge line the service worker saved. */
export async function failedTakeAll(): Promise<FailedItem[]> {
  const d = await db();
  return new Promise((resolve, reject) => {
    const t = d.transaction(FAILED, 'readwrite');
    const s = t.objectStore(FAILED);
    const req = s.getAll();
    t.oncomplete = () => resolve(req.result as FailedItem[]);
    t.onerror = () => reject(t.error);
    req.onsuccess = () => s.clear();
  });
}

// ---- bodies -----------------------------------------------------------------
export function restoreBody(b: StoredBody): BodyInit | undefined {
  if (b.kind === 'none') return undefined;
  if (b.kind === 'text') return b.text;
  if (b.kind === 'blob') return b.blob;
  const fd = new FormData();
  for (const [k, v, name] of b.entries) {
    if (typeof v === 'string') fd.append(k, v);
    else fd.append(k, v, name);
  }
  return fd;
}

export function bodyRows(e: OutboxEntry): Row[] {
  if (e.body.kind !== 'text') return [];
  try {
    const v = JSON.parse(e.body.text);
    return Array.isArray(v) ? v : v && typeof v === 'object' ? [v] : [];
  } catch {
    return [];
  }
}

export function rowsText(e: OutboxEntry, rows: Row[], wasArray: boolean): { url: string; body: StoredBody } {
  const u = new URL(e.url);
  if (u.searchParams.has('columns')) {
    const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))];
    u.searchParams.set('columns', cols.map((c) => `"${c}"`).join(','));
  }
  return { url: u.toString(), body: { kind: 'text', text: JSON.stringify(wasArray ? rows : rows[0]) } };
}

/**
 * Confirmed attendance is final: an attendance upsert never overwrites a row
 * the server already holds as confirmed (e.g. a team leader's offline edit
 * that syncs after the admin confirmed that day). Those rows are dropped and
 * reported through `onSkipped` (red badge). Only an explicit admin unlock
 * (intent 'unlock') may change a confirmed row. Returns null when nothing is
 * left to send. Throws on network failure.
 */
export async function dropConfirmedAttendance(
  e: OutboxEntry,
  fetchFn: typeof fetch,
  onSkipped: (items: FailedItem[]) => void | Promise<void>
): Promise<OutboxEntry | null> {
  // 'locked-partial': lunch times or a first check-out on a confirmed day.
  // The database trigger (_attendance_lock) allows exactly those fields and
  // rejects anything else, so the row is sent as is.
  if (e.table !== 'attendance' || e.method !== 'POST' || e.intent === 'unlock' || e.intent === 'locked-partial') return e;
  if (e.body.kind !== 'text') return e;
  const rows = bodyRows(e);
  if (!rows.length) return e;
  const list = (vals: unknown[]) => `in.(${[...new Set(vals.map((v) => `"${String(v)}"`))].join(',')})`;
  const q = new URL(e.url);
  q.search = '';
  q.searchParams.set('select', 'employee_id,date,confirmed');
  q.searchParams.set('confirmed', 'is.true');
  q.searchParams.set('employee_id', list(rows.map((r) => r.employee_id)));
  q.searchParams.set('date', list(rows.map((r) => r.date)));
  const headers = { ...e.headers };
  delete headers['content-type'];
  delete headers['prefer'];
  const res = await fetchFn(q.toString(), { headers });
  if (!res.ok) return e; // guard unavailable — let the server decide
  const locked = new Set(
    ((await res.json()) as Row[])
      .filter((r) => r.confirmed === true) // double-check the server's filter
      .map((r) => `${r.employee_id}|${r.date}`)
  );
  const keep = rows.filter((r) => !locked.has(`${r.employee_id}|${r.date}`));
  if (keep.length === rows.length) return e;
  await onSkipped(
    skippedItems(e, rows.filter((r) => locked.has(`${r.employee_id}|${r.date}`)), 'attendance already confirmed')
  );
  if (!keep.length) return null;
  const wasArray = e.body.text.trimStart().startsWith('[');
  return { ...e, ...rowsText(e, keep, wasArray) };
}

// ---- replay -----------------------------------------------------------------
export interface ReplayHooks {
  fetch: typeof fetch;
  /** The server answered "no" (4xx): the write is dropped and reported. */
  onFailed: (items: FailedItem[]) => void | Promise<void>;
  /** Rows deliberately not sent (confirmed attendance). */
  onSkipped: (items: FailedItem[]) => void | Promise<void>;
  /** A pass over a non-empty outbox starts. */
  onStart?: () => void;
  /** The server answered (network is up). */
  onUp?: () => void;
  /** An entry left the outbox. */
  onProgress?: () => void | Promise<void>;
}
export interface ReplayResult {
  /** The outbox is empty. */
  done: boolean;
  /** Writes that reached the server (or were resolved) — screens should reload. */
  sent: number;
  /** Stopped because the network is down (vs. a temporary server error). */
  networkDown: boolean;
}

/** Run `fn` holding the outbox lock (page and service worker share it). */
function withLock<T>(fn: () => Promise<T>): Promise<T> {
  const locks = (typeof navigator !== 'undefined' ? navigator : undefined) as
    | { locks?: { request: (name: string, cb: () => Promise<T>) => Promise<T> } }
    | undefined;
  return locks?.locks ? locks.locks.request(LOCK, fn) : fn();
}

/** Replay queued writes in order until the outbox is empty or sending stops. */
export function replayOutbox(h: ReplayHooks): Promise<ReplayResult> {
  return withLock(async () => {
    let sent = 0;
    // Loop so writes queued while a sync is running go out in the same pass.
    for (;;) {
      const entries = await outboxAll();
      if (!entries.length) return { done: true, sent, networkDown: false };
      h.onStart?.();
      for (const e of entries) {
        let res: Response;
        try {
          const send = await dropConfirmedAttendance(e, h.fetch, h.onSkipped);
          if (!send) {
            await outboxDel(e.key!);
            await h.onProgress?.();
            sent++; // the screen should reload to show the locked rows
            continue;
          }
          res = await h.fetch(send.url, {
            method: send.method,
            headers: send.headers,
            body: restoreBody(send.body),
          });
        } catch {
          return { done: false, sent, networkDown: true };
        }
        h.onUp?.();
        if (res.status >= 500 || res.status === 429) {
          return { done: false, sent, networkDown: false }; // transient — keep it and retry later
        }
        if (!res.ok) await h.onFailed([failedItem(e, res.status, await res.text().catch(() => ''))]);
        else sent++;
        await outboxDel(e.key!);
        await h.onProgress?.();
      }
    }
  });
}
