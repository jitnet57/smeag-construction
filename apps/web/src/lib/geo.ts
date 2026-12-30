// GPS for attendance: every attendance button needs the phone's GPS on, and a
// tap is refused when GPS is off / not allowed or the phone is too far from the
// work site (Settings → Site location).
import type { GpsFix, SiteLocation } from '@brightem/shared';

export type GpsError = 'unsupported' | 'denied' | 'unavailable' | 'timeout';
/** GPS on this phone: on, still looking, no signal right now, not supported, or not allowed. */
export type GpsState = 'checking' | 'ok' | 'weak' | 'off' | 'denied';

/**
 * The page's GPS state after an error. No reading (weak signal, or location
 * off: browsers report both the same way) is 'weak', which keeps the buttons
 * on: every tap still needs a real reading before the camera opens. A watcher
 * timeout while GPS was fine changes nothing.
 */
export function stateAfterError(cur: GpsState, err: GpsError): GpsState {
  if (err === 'denied') return 'denied';
  if (err === 'unsupported') return 'off';
  if (err === 'timeout' && cur === 'ok') return 'ok';
  return 'weak';
}

/** Metres between two points (haversine). */
export function distanceM(aLat: number, aLng: number, bLat: number, bLng: number): number {
  const R = 6371000;
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(bLat - aLat);
  const dLng = rad(bLng - aLng);
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(aLat)) * Math.cos(rad(bLat)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(h));
}

/**
 * A fresh, high-accuracy GPS reading. Calling it makes the phone turn on
 * location (and ask for permission the first time); it rejects with a
 * GpsError when location is off, not allowed or not found in time.
 */
export function readGps(timeoutMs = 15000): Promise<GpsFix> {
  return new Promise((resolve, reject) => {
    if (!('geolocation' in navigator)) return reject('unsupported' as GpsError);
    navigator.geolocation.getCurrentPosition(
      (p) => resolve(toFix(p)),
      (e) =>
        reject(
          (e.code === e.PERMISSION_DENIED ? 'denied'
            : e.code === e.TIMEOUT ? 'timeout' : 'unavailable') as GpsError
        ),
      { enableHighAccuracy: true, timeout: timeoutMs, maximumAge: 0 }
    );
  });
}

const toFix = (p: GeolocationPosition): GpsFix => ({
  lat: Math.round(p.coords.latitude * 1e7) / 1e7,
  lng: Math.round(p.coords.longitude * 1e7) / 1e7,
  acc: Math.round(p.coords.accuracy),
});

/**
 * Follow the phone's GPS while a page is open (turns location on and asks for
 * permission). Returns a function that stops following.
 */
export function watchGps(onFix: (f: GpsFix) => void, onError: (e: GpsError) => void): () => void {
  if (!('geolocation' in navigator)) {
    onError('unsupported');
    return () => {};
  }
  const id = navigator.geolocation.watchPosition(
    (p) => onFix(toFix(p)),
    (e) => onError(e.code === e.PERMISSION_DENIED ? 'denied' : e.code === e.TIMEOUT ? 'timeout' : 'unavailable'),
    { enableHighAccuracy: true, timeout: 20000, maximumAge: 5000 }
  );
  return () => navigator.geolocation.clearWatch(id);
}

/** The reading with its distance from the site (null when no site is set). */
export function withDistance(fix: GpsFix, site: SiteLocation | null | undefined): GpsFix {
  return { ...fix, distM: site ? Math.round(distanceM(site.lat, site.lng, fix.lat, fix.lng)) : null };
}

/** Inside the site radius (always true when no site is set). */
export function insideSite(fix: GpsFix, site: SiteLocation | null | undefined): boolean {
  return !site || (fix.distM ?? distanceM(site.lat, site.lng, fix.lat, fix.lng)) <= site.radiusM;
}

export function siteOf(config: { siteLocation?: SiteLocation } | null | undefined): SiteLocation | null {
  const s = config?.siteLocation;
  return s && Number.isFinite(s.lat) && Number.isFinite(s.lng) && s.radiusM > 0 ? s : null;
}
