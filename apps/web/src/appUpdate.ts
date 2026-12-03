// ============================================================================
// APP INSTALL + AUTO-UPDATE (production builds only)
// ----------------------------------------------------------------------------
// Install  registers /sw.js, which precaches every file of the build (see
//          sw.ts), and asks the browser to keep that storage (not evict it).
// Update   checks for a new deploy every 30 min, when the app comes back to
//          the foreground and when the phone gets back online. A new service
//          worker installs in the background and takes over by itself; the
//          page then reloads to the new version at a safe moment:
//            - right away if the app is in the background, or
//            - once nobody has touched the screen for a minute,
//          so a worker in the middle of typing / taking a photo is never cut
//          off. Queued offline writes live in IndexedDB and survive reloads.
// ============================================================================

const CHECK_EVERY_MS = 30 * 60_000;
const IDLE_BEFORE_RELOAD_MS = 60_000;

export function startAppUpdates() {
  if (!('serviceWorker' in navigator) || !import.meta.env.PROD) return;

  // Keep the cached app and data from being cleared when the phone runs low on space.
  void navigator.storage?.persist?.().catch(() => undefined);

  window.addEventListener('load', async () => {
    let reg: ServiceWorkerRegistration;
    try {
      // updateViaCache 'none': always fetch sw.js fresh, so new deploys are seen.
      reg = await navigator.serviceWorker.register('/sw.js', { updateViaCache: 'none' });
    } catch (e) {
      console.warn('SW registration failed', e);
      return;
    }
    const check = () => {
      if (navigator.onLine) void reg.update().catch(() => undefined);
    };
    setInterval(check, CHECK_EVERY_MS);
    window.addEventListener('online', check);
    document.addEventListener('visibilitychange', () => document.visibilityState === 'visible' && check());
  });

  // First install also fires controllerchange (clients.claim): only reload
  // when an older version was already running this page.
  let hadController = !!navigator.serviceWorker.controller;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController) {
      hadController = true;
      return;
    }
    reloadWhenSafe();
  });
}

let reloadScheduled = false;
function reloadWhenSafe() {
  if (reloadScheduled) return;
  reloadScheduled = true;
  console.info('[update] new version ready — reloading when idle');

  let lastInput = Date.now();
  const touch = () => (lastInput = Date.now());
  for (const ev of ['pointerdown', 'keydown', 'input', 'touchstart']) {
    window.addEventListener(ev, touch, { capture: true, passive: true });
  }
  const reload = () => window.location.reload();

  if (document.visibilityState === 'hidden') return reload();
  document.addEventListener('visibilitychange', () => document.visibilityState === 'hidden' && reload());
  setInterval(() => {
    if (Date.now() - lastInput >= IDLE_BEFORE_RELOAD_MS) reload();
  }, 5_000);
}
