// BRIGHTEM service worker — lets the app open with no internet.
//   page (navigation)        network first, falls back to the cached index.html
//   /assets/* (hashed files) cache first
//   other same-origin files  stale-while-revalidate
//   Supabase public photos   cache first (so photos seen once show offline)
// Data (Supabase REST) is NOT handled here — see src/offline.ts — except:
//   Background Sync          writes queued offline are sent when the phone is
//                            back online, even with the app closed (Android
//                            Chrome; iPhone Safari has no Background Sync).
// Built to /sw.js by the plugin in vite.config.ts (one classic script).
import { SYNC_MESSAGE, SYNC_TAG, failedAdd, replayOutbox } from './outboxCore';

// The project's TS lib is DOM, not WebWorker: describe the bits used here.
type ExtendableEvent = Event & { waitUntil: (p: Promise<unknown>) => void };
type FetchEvent = ExtendableEvent & { request: Request; respondWith: (r: Response | Promise<Response>) => void };
type SyncEvent = ExtendableEvent & { tag: string; lastChance?: boolean };
type SwClient = { postMessage: (msg: unknown) => void };
const sw = self as unknown as {
  location: Location;
  skipWaiting: () => Promise<void>;
  clients: {
    claim: () => Promise<void>;
    matchAll: (o: { type: 'window'; includeUncontrolled: boolean }) => Promise<SwClient[]>;
  };
  addEventListener: (type: string, fn: (e: never) => void) => void;
};

const VERSION = 'brightem-v1';
const SHELL = `${VERSION}-shell`;
const PHOTOS = `${VERSION}-photos`;

sw.addEventListener('install', (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      const cache = await caches.open(SHELL);
      const res = await fetch('/index.html', { cache: 'no-store' });
      await cache.put('/index.html', res.clone());
      // Precache the JS/CSS the page references.
      const html = await res.text();
      const urls = [...html.matchAll(/(?:src|href)="(\/[^"]+)"/g)]
        .map((m) => m[1])
        .filter((u) => u.startsWith('/assets/') || u.endsWith('.webmanifest') || u.endsWith('.svg'));
      await Promise.all(urls.map((u) => cache.add(u).catch(() => undefined)));
      await sw.skipWaiting();
    })()
  );
});

sw.addEventListener('activate', (event: ExtendableEvent) => {
  event.waitUntil(
    (async () => {
      const keys = await caches.keys();
      await Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k)));
      await sw.clients.claim();
    })()
  );
});

async function networkFirstPage(request: Request) {
  const cache = await caches.open(SHELL);
  try {
    const res = await fetch(request);
    if (res.ok) await cache.put('/index.html', res.clone());
    return res;
  } catch {
    return (await cache.match('/index.html', { ignoreVary: true })) || Response.error();
  }
}

async function cacheFirst(request: Request, cacheName: string) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, { ignoreVary: true, ignoreSearch: false });
  if (hit) return hit;
  const res = await fetch(request);
  if (res.ok || res.type === 'opaque') await cache.put(request, res.clone());
  return res;
}

async function staleWhileRevalidate(request: Request) {
  const cache = await caches.open(SHELL);
  const hit = await cache.match(request, { ignoreVary: true, ignoreSearch: false });
  const net = fetch(request)
    .then((res) => {
      if (res.ok) cache.put(request, res.clone());
      return res;
    })
    .catch(() => hit || Response.error());
  return hit || net;
}

sw.addEventListener('fetch', (event: FetchEvent) => {
  const { request } = event;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  if (url.origin === sw.location.origin) {
    if (request.mode === 'navigate') return event.respondWith(networkFirstPage(request));
    if (url.pathname.startsWith('/assets/')) return event.respondWith(cacheFirst(request, SHELL));
    if (url.pathname === '/sw.js') return;
    return event.respondWith(staleWhileRevalidate(request));
  }
  if (url.hostname.endsWith('.supabase.co') && url.pathname.startsWith('/storage/v1/object/public/')) {
    return event.respondWith(cacheFirst(request, PHOTOS));
  }
});

// ---- Background Sync: send the offline outbox -------------------------------
// The page registers SYNC_TAG whenever writes are queued; the browser fires it
// once the phone is online (retrying with back-off if it throws), whether or
// not the app is still open. The outbox lock keeps it from racing the page.
async function syncOutbox() {
  const r = await replayOutbox({
    fetch: (input, init) => fetch(input, init),
    onFailed: failedAdd, // the page shows them in its red badge
    onSkipped: failedAdd,
  });
  const pages = await sw.clients.matchAll({ type: 'window', includeUncontrolled: true });
  pages.forEach((c) => c.postMessage({ type: SYNC_MESSAGE, sent: r.sent }));
  if (!r.done) throw new Error('outbox not empty — retry later');
}

sw.addEventListener('sync', (event: SyncEvent) => {
  if (event.tag === SYNC_TAG) event.waitUntil(syncOutbox());
});
