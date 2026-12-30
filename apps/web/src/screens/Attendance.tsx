import { useState, useEffect, useRef } from 'react';
import type { PayPeriod, AttendanceRecord, Employee, AttendancePhoto, AttendancePhotoKind, GpsFix, SiteLocation } from '@brightem/shared';
import { readGps, watchGps, withDistance, insideSite, siteOf, stateAfterError } from '../lib/geo';
import type { GpsState, GpsError } from '../lib/geo';
import { api } from '../api';
import { onDataChanged } from '../offline';
import { useI18n } from '../i18n';
import { parseCsv } from '../lib/csv';
import { readXlsx, downloadXlsx } from '../lib/xlsx';
import type { XCell } from '../lib/xlsx';
import { hhmmToHour } from '@brightem/shared';
import {
  useAuth, canEditCheckin, canEditCheckout, canOverrideTimes, isTeamLeader, isAdmin, syncServerClock, manilaNow,
  setAttendanceTimes, getAttendanceTimes, checkoutCloseHour, phoneLast4,
} from '../auth';
import EmployeeHistoryModal from '../components/EmployeeHistoryModal';
import CheckCameraModal, { KIND_SPEECH, speak, playKindSound, unlockSound } from '../components/CheckCameraModal';
import { getDevicePhotos, addDevicePhoto } from '../lib/devicePhotos';

// Lunch time (Settings, default 12:00–13:00 Manila): the camera buttons record
// the lunch break.
// From Settings' "OT buttons from" time (default 16:35 Manila) the camera
// buttons switch to Overtime in / out and Night shift in / out (Check-out stays
// until the worker has checked out).

const KIND_LABEL: Record<AttendancePhotoKind, string> = {
  check_in: 'att.checkIn',
  check_out: 'att.checkOut',
  break_in: 'att.breakIn',
  break_out: 'att.breakOut',
  ot_in: 'att.otIn',
  ot_out: 'att.otOut',
  night_in: 'att.nightIn',
  night_out: 'att.nightOut',
};


const KIND_ICON: Record<AttendancePhotoKind, string> = {
  check_in: '📷',
  check_out: '📷',
  break_in: '📷',
  break_out: '📷',
  ot_in: '⏱️',
  ot_out: '⏱️',
  night_in: '🌙',
  night_out: '🌙',
};

const KIND_BTN: Partial<Record<AttendancePhotoKind, string>> = {
  check_out: 'ghost',
  break_in: '!bg-amber-500 !border-amber-500',
  break_out: '!bg-amber-500 !border-amber-500',
  ot_in: '!bg-indigo-600 !border-indigo-600',
  ot_out: '!bg-indigo-600 !border-indigo-600',
  night_in: '!bg-slate-800 !border-slate-800',
  night_out: '!bg-slate-800 !border-slate-800',
};

// The OT / night-shift row fields each camera check writes.
const EXTRA_FIELD: Partial<Record<AttendancePhotoKind, 'otIn' | 'otOut' | 'nightIn' | 'nightOut'>> = {
  ot_in: 'otIn',
  ot_out: 'otOut',
  night_in: 'nightIn',
  night_out: 'nightOut',
};

// Decimal hour (10.05) → "10:03".
function hourClock(h: number): string {
  const m = Math.round(h * 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

// "07:05" in Manila time for a photo's ISO timestamp.
function manilaClock(iso: string): string {
  return new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(new Date(iso));
}

interface Props {
  period: PayPeriod | null;
  /** Every pay period: the one before `period` is listed too (last week). */
  periods?: PayPeriod[];
  /** Switch to the pay period that holds today (when the shown one does not). */
  onToday?: () => void;
}

const DOW_KEYS = ['dow.sun', 'dow.mon', 'dow.tue', 'dow.wed', 'dow.thu', 'dow.fri', 'dow.sat'];

// Build every calendar date from start..end (inclusive) as YYYY-MM-DD strings.
function buildDateList(start?: string, end?: string): string[] {
  if (!start || !end) return [];
  const out: string[] = [];
  // UTC on both sides, so the device's time zone can't shift the dates.
  const cur = new Date(start + 'T00:00:00Z');
  const last = new Date(end + 'T00:00:00Z');
  while (cur <= last) {
    out.push(cur.toISOString().slice(0, 10));
    cur.setUTCDate(cur.getUTCDate() + 1);
  }
  return out;
}

// Time cells on this page show "HH:MM"; the server keeps decimal hours.
// Normalise an imported time cell to "HH:MM".
// Excel stores a time-formatted cell (07:00) as a day fraction (0.2916…);
// text like "7:30" becomes "07:30"; plain hours (7, 13.5) become "07:00", "13:30".
function toHourText(v: string): string {
  const s = v.trim();
  if (!s) return '';
  const hm = s.match(/^(\d{1,2}):(\d{2})(?::\d{2})?$/);
  if (hm) return `${hm[1].padStart(2, '0')}:${hm[2]}`;
  const n = Number(s);
  if (Number.isFinite(n) && n > 0 && n < 1) return hourClock(n * 24);
  if (Number.isFinite(n) && n >= 1 && n < 24) return hourClock(n);
  return s;
}

// Saved decimal hour → "HH:MM" text for an input ('' when not recorded).
const clockText = (h: number | null | undefined) => (h != null && Number.isFinite(h) ? hourClock(h) : '');

// "HH:MM" (or a plain decimal hour) → decimal hour, NaN when unreadable.
// When the text still shows the saved time, the saved value is kept as is.
function parseHour(v: string, saved?: number | null): number {
  const s = v.trim();
  if (saved != null && s === clockText(saved)) return saved;
  const hm = s.match(/^(\d{1,2}):(\d{2})$/);
  if (hm) return Math.round((Number(hm[1]) + Number(hm[2]) / 60) * 100) / 100;
  return s ? Number(s) : NaN;
}

// Value to save for a time input: unreadable text keeps the saved time.
function hourToSave(v: string, saved?: number | null): number | null {
  if (!v.trim()) return null;
  const h = parseHour(v, saved);
  return Number.isFinite(h) && h >= 0 && h < 24 ? h : saved ?? null;
}

interface AttendanceRow {
  employee: Employee;
  record: AttendanceRecord | null;
  amIn: string;
  amOut: string;
  pmIn: string;
  pmOut: string;
  breakIn: number | null;
  breakOut: number | null;
  otIn: string;
  otOut: string;
  nightIn: number | null;
  nightOut: number | null;
  workedHours: number;
  status: string;
  statusType: 'ok' | 'half' | 'abs';
}

export default function Attendance({ period, periods = [], onToday }: Props) {
  const { t } = useI18n();
  const { session } = useAuth();
  // Every account may pick any crew here (team leaders can check in workers of
  // other crews); a team leader starts on their own crew.
  const ownCrew = isTeamLeader(session) ? session!.crewId : null;
  const [selectedCrew, setSelectedCrew] = useState(ownCrew ?? 'ANTHONY');
  // Show everyone, only those who attended, or only the absent.
  const [attFilter, setAttFilter] = useState<'ALL' | 'ATTENDED' | 'ABSENT'>('ALL');
  const [searchTerm, setSearchTerm] = useState('');
  const [selectedDate, setSelectedDate] = useState(() => manilaNow().date);
  const [rows, setRows] = useState<AttendanceRow[]>([]);
  const [reloadKey, setReloadKey] = useState(0); // bump to refetch after save
  // True while the table holds edits that are not saved yet: auto-refresh
  // (sync / other devices) must not overwrite them.
  const dirtyRef = useRef(false);
  const [allEmployees, setAllEmployees] = useState<Employee[]>([]);
  const [employees, setEmployees] = useState<Employee[]>([]);
  const [crews, setCrews] = useState<{ id: string; count: number }[]>([]);

  useEffect(() => {
    // Load every crew's workers once and derive crew list with head counts
    api.getAttendanceRoster().then((data) => {
      setAllEmployees(data);
      const counts = new Map<string, number>();
      data.forEach((e) => counts.set(e.crewId, (counts.get(e.crewId) ?? 0) + 1));
      const crewList = Array.from(counts.entries())
        .map(([id, count]) => ({ id, count }))
        .sort((a, b) => b.count - a.count);
      // A team leader's own crew comes first in the list.
      setCrews(ownCrew
        ? [...crewList.filter((c) => c.id === ownCrew), ...crewList.filter((c) => c.id !== ownCrew)]
        : crewList);
      // If the current selection isn't present, default to the largest crew
      if (crewList.length && !counts.has(selectedCrew)) {
        setSelectedCrew(crewList[0].id);
      }
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Show every employee in the selected crew (or all crews), sorted by name
    setEmployees(
      allEmployees
        .filter((e) => selectedCrew === 'ALL' || e.crewId === selectedCrew)
        .sort((a, b) => a.name.localeCompare(b.name))
    );
  }, [selectedCrew, allEmployees]);

  // All dates within the current pay period; select today when it is in the
  // period, else the last day.
  // The week before the current pay period is listed too, so last week's
  // attendance can still be looked up and corrected.
  const prevPeriod = period
    ? periods
        .filter((p) => p.endDate < period.startDate)
        .sort((a, b) => b.endDate.localeCompare(a.endDate))[0] ?? null
    : null;
  const periodDates = [
    ...(prevPeriod ? buildDateList(prevPeriod.startDate, prevPeriod.endDate) : []),
    ...buildDateList(period?.startDate, period?.endDate),
  ];
  // The pay period whose records hold the selected date.
  const loadPeriod =
    prevPeriod && selectedDate >= prevPeriod.startDate && selectedDate <= prevPeriod.endDate
      ? prevPeriod
      : period;
  useEffect(() => {
    if (!periodDates.length) return;
    const today = manilaNow().date;
    if (periodDates.includes(today)) setSelectedDate(today);
    else if (!periodDates.includes(selectedDate)) {
      setSelectedDate(periodDates[periodDates.length - 1]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [period]);

  useEffect(() => {
    // Load attendance records
    if (loadPeriod) {
      api.getAttendanceAllCrews(loadPeriod.id).then((records) => {
        const newRows = employees.map((emp) => {
          const rec = records.find(
            (r) => r.employeeId === emp.id && r.date === selectedDate
          );
          const status = rec?.status === 'full' ? t('att.stNormal') : rec?.status === 'half' ? t('att.stHalf') : t('att.stAbsent');
          const statusType: 'ok' | 'half' | 'abs' = rec?.status === 'full' ? 'ok' : rec?.status === 'half' ? 'half' : 'abs';
          return {
            employee: emp,
            record: rec || null,
            amIn: clockText(rec?.amIn),
            amOut: clockText(rec?.amOut),
            pmIn: clockText(rec?.pmIn),
            pmOut: clockText(rec?.pmOut),
            breakIn: rec?.breakIn ?? null,
            breakOut: rec?.breakOut ?? null,
            otIn: rec?.otIn != null ? clockText(rec.otIn) : rec?.otHours ? '17:00' : '',
            otOut: rec?.otOut != null ? clockText(rec.otOut) : rec?.otHours ? '19:00' : '',
            nightIn: rec?.nightIn ?? null,
            nightOut: rec?.nightOut ?? null,
            workedHours: rec?.otHours ? 10.0 : 8.0,
            status,
            statusType,
          };
        });
        dirtyRef.current = false;
        setRows(newRows);
      });
    }
  }, [employees, loadPeriod?.id, selectedDate, t, reloadKey]);

  // Pick up attendance uploaded by other devices (or this one coming back
  // online) without a manual reload — unless there are unsaved edits.
  useEffect(
    () =>
      onDataChanged(() => {
        if (!dirtyRef.current) setReloadKey((n) => n + 1);
      }),
    []
  );

  const fileRef = useRef<HTMLInputElement>(null);

  // On a computer, show the phone-style cards (with the camera check buttons)
  // instead of the table when chosen. Remembered on this device.
  const [cardView, setCardView] = useState(() => localStorage.getItem('brightem.att.cardView') === '1');
  const toggleCardView = () =>
    setCardView((v) => {
      localStorage.setItem('brightem.att.cardView', v ? '0' : '1');
      return !v;
    });

  // Camera check-in / check-out (and break) photos for the selected date.
  const [photos, setPhotos] = useState<AttendancePhoto[]>([]);
  const [camera, setCamera] = useState<{ employeeId: string; kind: AttendancePhotoKind; gps?: GpsFix } | null>(null);
  // Work site for GPS check-in / check-out (Settings → Site location).
  const [site, setSite] = useState<SiteLocation | null>(null);
  // Worker whose check-in / check-out is waiting for a GPS reading.
  const [gpsWaiting, setGpsWaiting] = useState<string | null>(null);
  // GPS of this phone, watched while the page is open: every attendance button
  // (check-in / out, lunch, OT, night shift) is off when location is not
  // allowed. A weak signal keeps them on; the tap itself needs a GPS reading.
  const [gpsState, setGpsState] = useState<GpsState>('checking');
  const lastFixRef = useRef<{ fix: GpsFix; at: number } | null>(null);
  const [gpsRetry, setGpsRetry] = useState(0);
  useEffect(() => {
    const onFix = (fix: GpsFix) => {
      lastFixRef.current = { fix, at: Date.now() };
      setGpsState('ok');
    };
    // No new reading (weak signal) keeps the buttons on; location not allowed
    // turns every button off.
    const onErr = (err: GpsError) => {
      if (err === 'denied' || err === 'unsupported') lastFixRef.current = null;
      setGpsState((cur) => stateAfterError(cur, err));
    };
    let stop = watchGps(onFix, onErr);
    // Location turned back on / allowed again, or the page shown again: restart.
    const restart = () => {
      if (document.visibilityState !== 'visible') return;
      stop();
      stop = watchGps(onFix, onErr);
    };
    document.addEventListener('visibilitychange', restart);
    let perm: PermissionStatus | null = null;
    navigator.permissions?.query({ name: 'geolocation' }).then((p) => {
      perm = p;
      p.onchange = () => {
        if (p.state === 'denied') onErr('denied');
        restart();
      };
    }).catch(() => {});
    return () => {
      stop();
      document.removeEventListener('visibilitychange', restart);
      if (perm) perm.onchange = null;
    };
  }, [gpsRetry]);
  const [viewer, setViewer] = useState<string | null>(null);
  // Click a name: that worker's attendance for every date of the period.
  const [history, setHistory] = useState<Employee | null>(null);
  const nameButton = (emp: Employee, label: string) => (
    <button
      type="button"
      className="text-left text-primary hover:underline"
      title={t('att.histTitle')}
      onClick={() => setHistory(emp)}
    >
      {label}
    </button>
  );
  // Crew name next to the position when the list mixes crews.
  const crewTag = (emp: Employee) =>
    selectedCrew === 'ALL' || (ownCrew && emp.crewId !== ownCrew) ? (
      <span className="ml-1 rounded bg-blue-50 px-1.5 py-0.5 text-[10px] font-bold text-blue-700">{emp.crewId}</span>
    ) : null;
  useEffect(() => {
    let alive = true;
    getDevicePhotos(selectedDate)
      .then((list) => alive && setPhotos(list))
      .catch(() => alive && setPhotos([]));
    return () => {
      alive = false;
    };
  }, [selectedDate, reloadKey]);

  // Morning check-in (AM IN) closes at 07:00 Manila time on the work date;
  // after that only Emmeline Hwang / Carlo may change it. Re-check every 30s so an
  // open page locks itself when the cutoff passes.
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 30_000);
    return () => clearInterval(id);
  }, []);
  // A page left open overnight still shows yesterday: when the Manila date
  // changes while "today" was shown, move to the new today.
  const todayRef = useRef(manilaNow().date);
  useEffect(() => {
    const follow = () => {
      const d = manilaNow().date;
      if (d === todayRef.current) return;
      setSelectedDate((cur) => (cur === todayRef.current ? d : cur));
      todayRef.current = d;
    };
    const id = setInterval(follow, 30_000);
    document.addEventListener('visibilitychange', follow);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', follow);
    };
  }, []);
  // Check-in cutoff / check-out time + grace come from Settings. Read again
  // every 30 s and when the page is shown, so a GPS unlock by Carlo reaches
  // every phone.
  const [gpsUnlock, setGpsUnlockState] = useState<{ date: string; by?: string } | null>(null);
  const [cfgKey, setCfgKey] = useState(0);
  useEffect(() => {
    api
      .getConfig()
      .then((cfg) => {
        setAttendanceTimes(cfg);
        setSite(siteOf(cfg));
        setGpsUnlockState(cfg.gpsUnlock ?? null);
        setTick((n) => n + 1);
      })
      .catch(() => {});
  }, [cfgKey]);
  useEffect(() => {
    const again = () => document.visibilityState === 'visible' && setCfgKey((n) => n + 1);
    const id = setInterval(again, 30_000);
    document.addEventListener('visibilitychange', again);
    return () => {
      clearInterval(id);
      document.removeEventListener('visibilitychange', again);
    };
  }, []);
  // The schedule in effect on the selected date (Settings → Work schedule).
  const attTimes = getAttendanceTimes(selectedDate);
  const checkinMsg = (key: 'att.checkinLocked' | 'att.checkinOpen') => t(key).replace('{time}', attTimes.checkIn);
  const checkoutMsg = (key: 'att.checkoutLocked' | 'att.checkoutOpen') =>
    t(key).replace('{time}', hourClock(checkoutCloseHour(attTimes)));
  const amInLocked = !canEditCheckin(session, selectedDate);
  const pmOutLocked = !canEditCheckout(session, selectedDate);
  // One check-in and one check-out per worker per day: once saved, the camera
  // button stays off for that day. Only Emmeline / Carlo can still correct the
  // time by hand.
  const override = canOverrideTimes(session);
  const checkedIn = (row: AttendanceRow) => row.record?.amIn != null;
  const checkedOut = (row: AttendanceRow) => row.record?.pmOut != null;
  // Time inputs: staff never type times (camera buttons only). Emmeline,
  // Jaesun and Carlo click an input and enter their own 4-digit login PIN to
  // unlock editing on this page.
  const [timeEditUnlocked, setTimeEditUnlocked] = useState(false);
  const [pinOpen, setPinOpen] = useState(false);
  const [pin, setPin] = useState('');
  const [pinError, setPinError] = useState('');
  const myPin = phoneLast4(session?.phone);
  const openPin = () => {
    setPin('');
    setPinError(myPin ? '' : t('att.pinNoPhone'));
    setPinOpen(true);
  };
  const enterPin = (v: string) => {
    const d = v.replace(/\D/g, '').slice(0, 4);
    setPin(d);
    if (d.length < 4) return setPinError('');
    if (myPin && d === myPin) {
      setTimeEditUnlocked(true);
      setPinOpen(false);
    } else {
      setPin('');
      setPinError(t(myPin ? 'att.pinWrong' : 'att.pinNoPhone'));
    }
  };
  type TimeField = 'amIn' | 'pmOut' | 'otIn' | 'otOut';
  const timeInput = (row: AttendanceRow, idx: number, field: TimeField, cls: string) => {
    const locked = isLocked(row);
    const canEdit = override && timeEditUnlocked && !locked;
    const needsPin = override && !timeEditUnlocked && !locked;
    return (
      <input
        className={`${cls} disabled:bg-gray-100 disabled:text-muted ${needsPin ? 'bg-gray-100 text-muted cursor-pointer' : ''}`}
        value={row[field]}
        placeholder={canEdit ? 'HH:MM' : undefined}
        disabled={!canEdit && !needsPin}
        readOnly={needsPin}
        title={needsPin ? t('att.pinClickToEdit') : !canEdit && !locked ? t('att.timeInputsLocked') : undefined}
        onClick={needsPin ? openPin : undefined}
        onChange={(e) => canEdit && handleInputChange(idx, field, e.target.value)}
      />
    );
  };
  // Attendance is never locked (no confirm lock, no time cutoff).
  const isLocked = (_row: AttendanceRow) => false;
  const now = manilaNow();
  const isToday = selectedDate === now.date;
  // GPS check turned off for today by Carlo / an admin (Unlock GPS for today):
  // the buttons work with location off or blocked, and no distance limit.
  const gpsUnlocked = gpsUnlock?.date === now.date;
  const gpsOk = gpsState === 'ok' || gpsState === 'weak' || gpsUnlocked;
  const [gpsUnlockBusy, setGpsUnlockBusy] = useState(false);
  const toggleGpsUnlock = async (unlock: boolean) => {
    if (!unlock && !confirm(t('att.gpsLockConfirm'))) return;
    setGpsUnlockBusy(true);
    try {
      await api.setGpsUnlock(unlock);
      setGpsUnlockState(unlock ? { date: now.date, by: session?.displayName } : null);
      setCfgKey((n) => n + 1);
    } catch (e) {
      alert(String((e as Error)?.message ?? e));
    } finally {
      setGpsUnlockBusy(false);
    }
  };
  const BREAK_START = hhmmToHour(attTimes.lunchStart ?? '12:00');
  const BREAK_END = hhmmToHour(attTimes.lunchEnd ?? '13:00');
  const breakTime = isToday && now.hour >= BREAK_START && now.hour < BREAK_END;
  // Break times are saved on the server row, so every phone agrees. "Lunch
  // time in" is always on (pressing it again restarts the lunch); "Lunch time
  // out" is on until it is recorded.
  const DAY_KINDS: AttendancePhotoKind[] = ['check_in', 'break_in', 'break_out', 'check_out'];
  const OT_START = hhmmToHour(attTimes.otButtonsFrom ?? '16:35');
  // Which buttons a row shows right now: the day's buttons until OT_START, then
  // Check-out + Overtime in / out + Night shift in / out. Other dates keep the
  // day's buttons.
  const ROW_KINDS: AttendancePhotoKind[] =
    !isToday || now.hour < OT_START ? DAY_KINDS
      : ['check_out', 'ot_in', 'ot_out', 'night_in', 'night_out'];
  // Saved OT / night-shift time for a kind (server row), if any.
  const extraDone = (row: AttendanceRow, kind: AttendancePhotoKind) => {
    const f = EXTRA_FIELD[kind];
    return f != null && row.record?.[f] != null;
  };
  // Overtime out / Night shift out are on even without the matching "in".
  const extraBlocked = (row: AttendanceRow, kind: AttendancePhotoKind) =>
    extraDone(row, kind);
  // Workers whose photo is being saved right now: every button of theirs stays
  // off until the server answers, so a second tap cannot record twice.
  const [saving, setSaving] = useState<Set<string>>(() => new Set());
  // Once checked out the worker's day is over: check-in and break buttons
  // turn off too. On a confirmed (locked) day the lunch buttons and a first
  // check-out still work: the server lets only those times change there.
  const openWhenLocked = (kind: AttendancePhotoKind) =>
    kind === 'break_in' || kind === 'break_out' || kind === 'check_out';
  const checkoutTooEarly = (row: AttendanceRow) =>
    isToday && !checkedIn(row) && now.hour < BREAK_START;
  const camDisabled = (row: AttendanceRow, kind: AttendancePhotoKind) =>
    !gpsOk ||
    (    EXTRA_FIELD[kind]
      ? !isToday || isLocked(row) || saving.has(row.employee.id) || extraBlocked(row, kind)
      : !isToday || (isLocked(row) && !openWhenLocked(kind)) || saving.has(row.employee.id) || checkedOut(row)
      || (kind === 'check_in' && (amInLocked || checkedIn(row)))
      || (kind === 'check_out' && pmOutLocked)
      // A morning Check out with no Check in is a mis-tap (meant Check in): it
      // would end the worker's day and turn every button off.
      || (kind === 'check_out' && checkoutTooEarly(row))
      // Lunch out is on even without a Lunch in; off only once it is recorded.
      || (kind === 'break_out' && row.breakOut != null));
  const camTitle = (row: AttendanceRow, kind: AttendancePhotoKind) =>
    !isToday ? t('att.camOnlyToday')
      : !gpsOk ? t(gpsState === 'denied' ? 'att.gpsDenied' : gpsState === 'checking' ? 'att.gpsChecking' : 'att.gpsOff')
      : isLocked(row) ? undefined
      : EXTRA_FIELD[kind] ? (
        extraDone(row, kind) ? t('att.alreadyDone') : undefined)
      : checkedOut(row) ? t('att.alreadyCheckedOut')
      : kind === 'check_in' && amInLocked ? checkinMsg('att.checkinLocked')
      : kind === 'check_in' && checkedIn(row) ? t('att.alreadyCheckedIn')
      : kind === 'check_out' && pmOutLocked ? checkoutMsg('att.checkoutLocked')
      : kind === 'check_out' && checkoutTooEarly(row) ? t('att.checkInFirst').replace('{time}', hourClock(BREAK_START))
      : kind === 'check_out' && checkedOut(row) ? t('att.alreadyCheckedOut') : undefined;
  // A past day with a check-in but no check-out: shown as "check needed".
  const noCheckout = (row: AttendanceRow) =>
    !isToday && row.record?.amIn != null && row.record?.pmOut == null;
  const noCheckoutChip = (row: AttendanceRow) =>
    noCheckout(row) && (
      <span className="ml-1 rounded bg-red-50 px-1.5 py-0.5 text-[10px] font-bold text-red-700" title={t('att.noCheckoutHint')}>
        ⚠ {t('att.noCheckout')}
      </span>
    );
  // Who confirmed the shown day, and when (latest stamp among locked rows).
  const confirmInfo = (() => {
    const stamped = rows
      .map((r) => r.record)
      .filter((r): r is AttendanceRecord => !!r?.confirmed && !!r.confirmedAt)
      .sort((a, b) => String(b.confirmedAt).localeCompare(String(a.confirmedAt)))[0];
    return stamped ? `${stamped.confirmedBy ?? '—'} · ${manilaClock(stamped.confirmedAt!)}` : '';
  })();
  const lockedCount = rows.filter(isLocked).length;
  const allLocked = rows.length > 0 && lockedCount === rows.length;

  const handleInputChange = (index: number, field: string, value: string) => {
    const newRows = [...rows];
    newRows[index] = { ...newRows[index], [field]: value };
    dirtyRef.current = true;
    setRows(newRows);
  };

  // OT / night-shift times to save: a number when set, null when a saved value
  // was cleared, left out otherwise.
  const extraTimes = (row: AttendanceRow) => {
    const pick = (v: number | null, saved: number | null | undefined) =>
      v != null && Number.isFinite(v) ? v : saved != null ? null : undefined;
    const num = (v: string, saved?: number | null) => hourToSave(v, saved);
    return {
      otIn: pick(num(row.otIn, row.record?.otIn), row.record?.otIn),
      otOut: pick(num(row.otOut, row.record?.otOut), row.record?.otOut),
      nightIn: pick(row.nightIn, row.record?.nightIn),
      nightOut: pick(row.nightOut, row.record?.nightOut),
    };
  };
  // Overtime hours: OT out − OT in when both are there, else the old 2h rule.
  const otHoursOf = (row: AttendanceRow): number | undefined => {
    const a = parseHour(row.otIn, row.record?.otIn);
    const b = parseHour(row.otOut, row.record?.otOut);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) return Math.round((b - a) * 100) / 100;
    return row.otIn ? 2 : undefined;
  };

  const toRecord = (row: AttendanceRow, confirm: boolean): AttendanceRecord => ({
    employeeId: row.employee.id,
    date: selectedDate,
    status: row.workedHours >= 8 ? ('full' as const) : 'half' as const,
    amIn: !canEditCheckin(session, selectedDate) || (!canOverrideTimes(session) && row.record?.amIn != null)
      ? row.record?.amIn ?? null
      : hourToSave(row.amIn, row.record?.amIn),
    amOut: row.record?.amOut ?? null,
    pmIn: row.record?.pmIn ?? null,
    pmOut: !canEditCheckout(session, selectedDate) || (!canOverrideTimes(session) && row.record?.pmOut != null)
      ? row.record?.pmOut ?? null
      : hourToSave(row.pmOut, row.record?.pmOut),
    breakIn: row.breakIn,
    breakOut: row.breakOut,
    ...extraTimes(row),
    otHours: otHoursOf(row),
    confirmed: confirm,
    // Who confirmed (the time is stamped by the database).
    ...(confirm ? { confirmedBy: session?.displayName || session?.username || null } : {}),
  } as AttendanceRecord);

  // A photo was taken: announce it out loud, save the time on the server row
  // (check-in → AM IN, check-out → PM OUT, break → break in / out; the row is
  // saved as a draft) and keep the photo on this phone.
  const handleCapture = async (blob: Blob) => {
    if (!camera) return;
    const { employeeId, kind, gps } = camera;
    setCamera(null);
    const idx = rows.findIndex((r) => r.employee.id === employeeId);
    // Already done (or still saving): record nothing a second time.
    if (idx < 0 || saving.has(employeeId) || camDisabled(rows[idx], kind)) return;
    setSaving((cur) => new Set(cur).add(employeeId));
    playKindSound(kind);
    speak(KIND_SPEECH[kind]);
    const h = Math.round(manilaNow().hour * 100) / 100;
    const hour = hourClock(h);
    let row = rows[idx];
    try {
      row =
        kind === 'check_in' ? { ...row, amIn: hour }
          : kind === 'check_out' ? { ...row, pmOut: hour }
          : kind === 'break_in' ? { ...row, breakIn: h, breakOut: null }
          : kind === 'break_out' ? { ...row, breakOut: h }
          : kind === 'ot_in' ? { ...row, otIn: hour }
          : kind === 'ot_out' ? { ...row, otOut: hour }
          : kind === 'night_in' ? { ...row, nightIn: h }
          : { ...row, nightOut: h };
      // A confirmed day keeps every saved value and stays confirmed: only the
      // lunch times or a first check-out change.
      const rec = isLocked(row) && row.record
        ? {
          ...row.record, breakIn: row.breakIn, breakOut: row.breakOut,
          ...(kind === 'check_out' ? { pmOut: h } : {}),
        }
        : toRecord(row, false);
      // The GPS reading of this check-in / check-out goes with it.
      if (gps && kind === 'check_in') rec.checkinGps = gps;
      if (gps && kind === 'check_out') rec.checkoutGps = gps;
      // On a locked day the write is marked so the offline layer sends it
      // (the database allows only the lunch times / a first check-out there).
      await api.updateAttendance([rec], isLocked(row) ? { lockedPartial: true } : undefined);
      row = { ...row, record: { ...(row.record ?? {}), ...rec } as AttendanceRecord };
      setRows((cur) => cur.map((r) => (r.employee.id === employeeId ? row : r)));
      const photo = await addDevicePhoto(
        employeeId, row.employee.name, selectedDate, kind, blob,
        manilaClock(new Date().toISOString())
      );
      setPhotos((cur) => [...cur.filter((p) => p.id !== photo.id), photo]);
    } catch (err) {
      const msg = String((err as { message?: string })?.message ?? '');
      if (msg.includes('CHECKIN_DONE') || msg.includes('CHECKOUT_DONE')) {
        // Another phone already recorded it: show the saved time.
        setReloadKey((n) => n + 1);
        alert(t(msg.includes('CHECKOUT_DONE') ? 'att.alreadyCheckedOut' : 'att.alreadyCheckedIn'));
      } else if (msg.includes('GPS_REQUIRED') || msg.includes('GPS_TOO_FAR')) {
        alert(t(msg.includes('GPS_TOO_FAR') ? 'att.gpsTooFarServer' : 'att.gpsOff'));
      } else if (msg.includes('CHECKIN_CLOSED') || msg.includes('CHECKOUT_CLOSED')) {
        await syncServerClock();
        setTick((n) => n + 1);
        alert(msg.includes('CHECKOUT_CLOSED') ? checkoutMsg('att.checkoutLocked') : checkinMsg('att.checkinLocked'));
      } else {
        alert(t('att.photoError'));
      }
    } finally {
      setSaving((cur) => {
        const next = new Set(cur);
        next.delete(employeeId);
        return next;
      });
    }
  };

  // Check-in / check-out first read the phone's GPS (this turns location on and
  // asks for permission): with GPS off / not allowed, or farther from the site
  // than the radius set in Settings, the camera does not open.
  const openCamera = async (row: AttendanceRow, kind: AttendancePhotoKind) => {
    unlockSound(); // phones only allow sound that starts from a tap
    const employeeId = row.employee.id;
    const recent = lastFixRef.current;
    // GPS unlocked for today: no GPS needed; a recent reading still goes with it.
    if (gpsUnlocked) {
      setCamera({ employeeId, kind, gps: recent && Date.now() - recent.at < 60_000 ? withDistance(recent.fix, site) : undefined });
      return;
    }
    // A reading from the watcher in the last 10 s is used; else a fresh one.
    let fix: GpsFix;
    if (recent && Date.now() - recent.at < 10_000) {
      fix = withDistance(recent.fix, site);
    } else {
      setGpsWaiting(employeeId);
      try {
        fix = withDistance(await readGps(), site);
      } catch (e) {
        setGpsState((cur) => stateAfterError(cur, e as GpsError));
        alert(t(e === 'denied' ? 'att.gpsDenied' : e === 'unsupported' ? 'att.gpsOff' : 'att.gpsWeak'));
        return;
      } finally {
        setGpsWaiting(null);
      }
    }
    if (!insideSite(fix, site)) {
      alert(t('att.gpsTooFar').replace('{d}', String(fix.distM)).replace('{r}', String(site!.radiusM)));
      return;
    }
    setCamera({ employeeId, kind, gps: fix });
  };

  // The buttons work only on today's date; on other dates they show but are off.
  const camButtons = (row: AttendanceRow) => (
    <div className="flex flex-wrap gap-1.5">
      {ROW_KINDS.map((kind) => (
        <button
          key={kind}
          className={`btn ${KIND_BTN[kind] ?? ''} !px-2.5 !py-1.5 text-xs whitespace-nowrap disabled:opacity-40`}
          disabled={camDisabled(row, kind) || gpsWaiting != null}
          title={camTitle(row, kind)}
          onClick={() => openCamera(row, kind)}
        >
          {gpsWaiting === row.employee.id ? '📍' : KIND_ICON[kind]} {t(KIND_LABEL[kind] as Parameters<typeof t>[0])}
        </button>
      ))}
    </div>
  );

  // Lunch times are recorded by the camera buttons only (read-only here).
  const lunchCell = (h: number | null, cls = '') => (
    <div className={`min-h-[26px] rounded-[5px] border border-amber-200 bg-amber-50 p-1 text-center text-xs text-amber-800 ${cls}`}>{h != null ? hourClock(h) : ''}</div>
  );

  const photoStrip = (row: AttendanceRow) => {
    const mine = photos.filter((p) => p.employeeId === row.employee.id);
    const brk = row.breakIn != null && (
      <span className="rounded bg-amber-50 px-1.5 py-0.5 text-[10px] text-amber-800">
        ☕ {hourClock(row.breakIn)} – {row.breakOut != null ? hourClock(row.breakOut) : t('att.onBreak')}
      </span>
    );
    const night = row.nightIn != null && (
      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-800">
        🌙 {hourClock(row.nightIn)} – {row.nightOut != null ? hourClock(row.nightOut) : '…'}
      </span>
    );
    if (!mine.length && !brk && !night) return null;
    return (
      <div className="flex flex-wrap items-center gap-1.5 mt-1.5">
        {brk}
        {night}
        {mine.map((p) => (
          <button key={p.id} onClick={() => setViewer(p.url)} className="flex items-center gap-1 rounded border border-line bg-bg px-1 py-0.5 text-[10px] text-muted">
            <img src={p.url} alt="" className="h-6 w-6 rounded object-cover" />
            {t(KIND_LABEL[p.kind] as Parameters<typeof t>[0])} {manilaClock(p.takenAt)}
          </button>
        ))}
      </div>
    );
  };

  // Save the editable (not yet confirmed) rows: as a draft, or confirmed
  // (locked). Confirmed rows are never rewritten here.
  const handleSave = async (confirm: boolean) => {
    if (!period) return;
    const editable = rows.filter((row) => !isLocked(row));
    if (!editable.length) {
      alert(t('att.nothingToSave'));
      return;
    }
    if (confirm) {
      // Confirming locks OT and night-shift recording for the day, so today's
      // attendance is confirmed only after check-out time.
      const [ch, cm] = (attTimes.checkOut || '17:00').split(':').map(Number);
      const checkoutHour = (Number.isFinite(ch) ? ch : 17) + (Number.isFinite(cm) ? cm : 0) / 60;
      const nowM = manilaNow();
      if (selectedDate === nowM.date && nowM.hour < checkoutHour) {
        alert(t('att.confirmTooEarly').replace('{time}', attTimes.checkOut || '17:00'));
        return;
      }
      // Warn about workers with no check-in / no check-out: they would be
      // locked in as a full day.
      const noIn = editable.filter((row) => !row.amIn && row.record?.amIn == null).length;
      const noOut = editable.filter((row) => !row.pmOut && row.record?.pmOut == null).length;
      if ((noIn || noOut) && !window.confirm(
        t('att.confirmMissing').replace('{in}', String(noIn)).replace('{out}', String(noOut))
      )) return;
      if (!window.confirm(t('att.confirmAsk'))) return;
    }
    const records = editable.map((row) => toRecord(row, confirm));

    try {
      await api.updateAttendance(records);
      alert(t(confirm ? 'att.confirmed' : 'att.draftSaved'));
      setReloadKey((n) => n + 1);
    } catch (err) {
      // The database rejects AM IN changes after 07:00 (server clock).
      const msg = String((err as { message?: string })?.message ?? '');
      if (msg.includes('CHECKIN_DONE') || msg.includes('CHECKOUT_DONE')) {
        // Another phone already recorded it: show the saved time.
        setReloadKey((n) => n + 1);
        alert(t(msg.includes('CHECKOUT_DONE') ? 'att.alreadyCheckedOut' : 'att.alreadyCheckedIn'));
      } else if (msg.includes('CHECKIN_CLOSED') || msg.includes('CHECKOUT_CLOSED')) {
        await syncServerClock();
        setTick((n) => n + 1);
        alert(msg.includes('CHECKOUT_CLOSED') ? checkoutMsg('att.checkoutLocked') : checkinMsg('att.checkinLocked'));
      } else {
        alert(t('att.saveError'));
      }
    }
  };

  // Admin only: unlock the confirmed rows shown, keeping their data.
  const handleUnlock = async () => {
    const locked = rows.filter(isLocked);
    if (!locked.length || !window.confirm(t('att.unlockAsk'))) return;
    try {
      await api.updateAttendance(
        locked.map((row) => ({ ...row.record!, confirmed: false })),
        { unlock: true }
      );
      alert(t('att.unlocked'));
      setReloadKey((n) => n + 1);
    } catch {
      alert(t('att.saveError'));
    }
  };

  // ---- Excel (.xlsx) / CSV import -------------------------------------------
  // Expected columns (header row, case-insensitive): Name, CHECK IN,
  // CHECK OUT, OT IN, OT OUT (AM IN / PM OUT are read as check in / out). Rows are matched to workers by name.
  // For .xlsx the first sheet is read. Confirmed (locked) rows are skipped.
  const handleImportClick = () => fileRef.current?.click();

  const handleImportFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = ''; // allow re-selecting the same file
    if (!file) return;
    try {
      const isXlsx = /\.xlsx$/i.test(file.name);
      const raw = isXlsx
        ? (await readXlsx(await file.arrayBuffer()))[0]?.rows ?? []
        : parseCsv(await file.text());
      const table = raw.filter((r) => r.some((c) => (c ?? '').trim() !== ''));
      if (table.length < 2) {
        alert(t('att.importEmpty'));
        return;
      }
      const header = table[0].map((h) => h.trim().toLowerCase());
      const col = (...names: string[]) =>
        header.findIndex((h) => names.includes(h));
      const iName = col('name', '성명', '이름');
      const iAmIn = col('check in', 'checkin', 'time in', 'in', '체크인', 'am in', 'amin');
      const iPmOut = col('check out', 'checkout', 'time out', 'out', '체크아웃', 'pm out', 'pmout');
      const iOtIn = col('ot in', 'otin');
      const iOtOut = col('ot out', 'otout');
      if (iName < 0) {
        alert(t('att.importNoName'));
        return;
      }
      const at = (r: string[], i: number) => (i >= 0 ? toHourText(r[i] ?? '') : '');
      const nameAt = (r: string[]) => (r[iName] ?? '').trim();
      const byName = new Map(rows.map((row, idx) => [row.employee.name.trim().toLowerCase(), idx]));
      const next = [...rows];
      let matched = 0;
      let skipped = 0;
      for (const r of table.slice(1)) {
        const key = nameAt(r).toLowerCase();
        const idx = byName.get(key);
        if (idx === undefined) continue;
        if (isLocked(next[idx])) {
          skipped++;
          continue;
        }
        matched++;
        const amIn = at(r, iAmIn) || next[idx].amIn;
        const pmOut = at(r, iPmOut) || next[idx].pmOut;
        const otIn = at(r, iOtIn);
        const otOut = at(r, iOtOut);
        next[idx] = {
          ...next[idx],
          amIn,
          pmOut,
          otIn: otIn || next[idx].otIn,
          otOut: otOut || next[idx].otOut,
          workedHours: otIn ? 10.0 : 8.0,
        };
      }
      dirtyRef.current = true;
      setRows(next);
      alert(
        `${t('att.imported')} ${matched} / ${table.length - 1}` +
          (skipped ? `\n${t('att.importSkipped')} ${skipped}` : '')
      );
    } catch {
      alert(t('att.importError'));
    }
  };

  const attendedCount = rows.filter((r) => r.statusType !== 'abs').length;
  const absentCount = rows.length - attendedCount;
  const shownRows = rows
    .map((row, idx) => ({ row, idx }))
    .filter(({ row }) =>
      attFilter === 'ALL' ? true : attFilter === 'ABSENT' ? row.statusType === 'abs' : row.statusType !== 'abs'
    )
    .filter(({ row }) => {
      const q = searchTerm.trim().toLowerCase();
      if (!q) return true;
      const e = row.employee;
      return [e.name, e.position, e.crewId].some((v) => (v ?? '').toLowerCase().includes(q));
    });

  // ---- Excel (.xlsx) export ------------------------------------------------
  // Exports the rows currently shown (crew / date / filter applied). The
  // header matches the import format, so the file can be edited and imported back.
  const handleExport = () => {
    const header: XCell[] = ['#', 'Name', 'Position', 'Crew', 'Date', 'CHECK IN', 'LUNCH IN', 'LUNCH OUT', 'CHECK OUT', 'OT IN', 'OT OUT', 'Worked (h)', 'Status'];
    const body = shownRows.map(({ row }, n): XCell[] => [
      n + 1,
      row.employee.name,
      row.employee.position ?? '',
      row.employee.crewId ?? '',
      selectedDate,
      row.amIn || null,
      row.breakIn != null ? hourClock(row.breakIn) : null,
      row.breakOut != null ? hourClock(row.breakOut) : null,
      row.pmOut || null,
      row.otIn || null,
      row.otOut || null,
      Number(row.workedHours.toFixed(1)),
      row.status + (isLocked(row) ? ' (confirmed)' : ''),
    ]);
    const crewTag = selectedCrew === 'ALL' ? 'all' : selectedCrew;
    downloadXlsx(`attendance_${crewTag}_${selectedDate}.xlsx`, [
      {
        name: selectedDate,
        rows: [header, ...body],
        colWidths: [5, 30, 12, 12, 12, 10, 10, 10, 10, 9, 9, 10, 16],
        freeze: { rows: 1, cols: 2 },
      },
    ]);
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
          <option value="ALL">
            {t('att.allCrews')} ({allEmployees.length}{t('att.people')})
          </option>
          {crews.map((c) => (
            <option key={c.id} value={c.id}>
              {c.id === ownCrew ? '★ ' : ''}{c.id} ({c.count}{t('att.people')})
            </option>
          ))}
        </select>

        <select
          value={selectedDate}
          onChange={(e) => setSelectedDate(e.target.value)}
          className="border border-line rounded-lg px-3 py-2 text-sm bg-white"
        >
          {periodDates.map((d) => {
            const dow = t(DOW_KEYS[new Date(d + 'T00:00:00').getDay()] as Parameters<typeof t>[0]);
            return (
              <option key={d} value={d}>
                {t('att.date')} {d} ({dow}){d === now.date ? ` · ${t('att.today')}` : ''}
              </option>
            );
          })}
        </select>
        <button
          className={`btn ${isToday ? '' : 'ghost'}`}
          onClick={() => {
            const today = manilaNow().date;
            if (periodDates.includes(today)) setSelectedDate(today);
            else onToday?.(); // the new period then selects today
          }}
        >
          📅 {t('att.today')}
        </button>

        <select
          value={attFilter}
          onChange={(e) => setAttFilter(e.target.value as typeof attFilter)}
          className="border border-line rounded-lg px-3 py-2 text-sm bg-white"
        >
          <option value="ALL">
            {t('att.filterAll')} ({rows.length}{t('att.people')})
          </option>
          <option value="ATTENDED">
            {t('att.filterAttended')} ({attendedCount}{t('att.people')})
          </option>
          <option value="ABSENT">
            {t('att.filterAbsent')} ({absentCount}{t('att.people')})
          </option>
        </select>

        <div className="relative">
          <input
            type="text"
            placeholder={t('att.searchPlaceholder')}
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            className="border border-line rounded-lg pl-3 pr-8 py-2 text-sm bg-white w-48"
          />
          {searchTerm && (
            <button
              type="button"
              onClick={() => setSearchTerm('')}
              className="absolute right-2 top-1/2 -translate-y-1/2 text-muted text-sm"
              aria-label="clear"
            >
              ✕
            </button>
          )}
        </div>

        <div className="flex-1" />

        <button className="btn ghost hidden md:inline-flex" onClick={toggleCardView}>
          {cardView ? `🖥 ${t('att.tableView')}` : `📱 ${t('att.mobileView')}`}
        </button>

        <input
          ref={fileRef}
          type="file"
          accept=".xlsx,.csv,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          className="hidden"
          onChange={handleImportFile}
        />
        {isAdmin(session) && lockedCount > 0 && (
          <button className="btn ghost" onClick={handleUnlock}>
            🔓 {t('att.unlock')}
          </button>
        )}
        <button className="btn gray disabled:opacity-50" onClick={handleExport} disabled={shownRows.length === 0}>
          {t('att.excelExport')}
        </button>
        <button className="btn gray disabled:opacity-50" onClick={handleImportClick} disabled={allLocked || !override}
          title={!override ? t('att.timeInputsLocked') : undefined}>
          {t('att.excelImport')}
        </button>
        <button className="btn ghost disabled:opacity-50" onClick={() => handleSave(false)} disabled={allLocked}>
          {t('att.saveDraft')}
        </button>
      </div>

      {/* Table */}
      <div className="panel">
        <h3 className="text-sm font-bold text-dark mb-3">
          {t('att.timeEntryTitle')}
        </h3>
        {isToday && gpsUnlocked && (
          <div className="flex flex-wrap items-center gap-2 text-sm font-bold rounded-lg px-3 py-2 mb-3 bg-amber-50 text-amber-800">
            🔓 {t('att.gpsUnlockedBanner').replace('{by}', gpsUnlock?.by ?? '—')}
            {override && (
              <button className="btn ghost !py-1 !px-2 text-xs" disabled={gpsUnlockBusy} onClick={() => toggleGpsUnlock(false)}>
                🔒 {t('att.gpsLockAgain')}
              </button>
            )}
          </div>
        )}
        {isToday && !gpsUnlocked && (gpsState !== 'ok' || override) && (
          <div className={`flex flex-wrap items-center gap-2 text-sm font-bold rounded-lg px-3 py-2 mb-3 ${gpsState === 'ok' ? 'bg-gray-50 text-muted' : gpsState === 'weak' ? 'bg-amber-50 text-amber-800' : 'bg-red-50 text-red-700'}`}>
            {gpsState !== 'ok' && <>📍 {t(gpsState === 'denied' ? 'att.gpsDenied' : gpsState === 'weak' ? 'att.gpsWeak' : gpsState === 'checking' ? 'att.gpsChecking' : 'att.gpsOff')}</>}
            {gpsState !== 'ok' && gpsState !== 'checking' && (
              <button className="btn ghost !py-1 !px-2 text-xs" onClick={() => { setGpsState((cur) => (cur === 'weak' ? cur : 'checking')); setGpsRetry((n) => n + 1); }}>
                {t('att.gpsRetry')}
              </button>
            )}
            {override && (
              <button className="btn !py-1 !px-2 text-xs" disabled={gpsUnlockBusy} onClick={() => toggleGpsUnlock(true)}>
                🔓 {t('att.gpsUnlockToday')}
              </button>
            )}
          </div>
        )}
        {breakTime && (
          <div className="text-xs rounded-lg px-3 py-2 mb-3 bg-amber-50 text-amber-800">
            ☕ {t('att.breakBanner').replace('{start}', attTimes.lunchStart ?? '12:00').replace('{end}', attTimes.lunchEnd ?? '13:00')}
          </div>
        )}
        {lockedCount > 0 && (
          <div className="text-xs rounded-lg px-3 py-2 mb-3 bg-green-50 text-green-800">
            🔒{' '}
            {allLocked
              ? t(isAdmin(session) ? 'att.lockedBannerAdmin' : 'att.lockedBanner')
              : `${lockedCount}/${rows.length} ${t('att.someLocked')}`}
            {confirmInfo && <span className="ml-2 opacity-80">({t('att.confirmedBy')}: {confirmInfo})</span>}
          </div>
        )}
        {/* Mobile card view */}
        <div className={cardView ? 'grid gap-3 sm:grid-cols-2 xl:grid-cols-3' : 'md:hidden space-y-3'}>
          {shownRows.map(({ row, idx }, n) => (
            <div key={row.employee.id} className="bg-white border border-line rounded-xl p-3 shadow-sm">
              <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="font-bold text-sm text-dark break-words">
                    {n + 1}. {nameButton(row.employee, row.employee.name)}
                  </div>
                  <div className="text-xs text-muted truncate">{row.employee.position}{crewTag(row.employee)}</div>
                </div>
                <span className={`pill ${row.statusType} flex-shrink-0`}>
                  {isLocked(row) && '🔒 '}{row.status} · {row.workedHours.toFixed(1)}h
                </span>
                {noCheckoutChip(row)}
              </div>
              <div className="grid grid-cols-2 gap-2 mt-3">
                <label className="block">
                  <span className="block text-[9px] text-muted mb-0.5">CHECK IN</span>
                  {timeInput(row, idx, 'amIn', 'in w-full')}
                </label>
                <div className="block">
                  <span className="block text-[9px] text-muted mb-0.5">LUNCH IN</span>
                  {lunchCell(row.breakIn, 'w-full')}
                </div>
                <div className="block">
                  <span className="block text-[9px] text-muted mb-0.5">LUNCH OUT</span>
                  {lunchCell(row.breakOut, 'w-full')}
                </div>
                <label className="block">
                  <span className="block text-[9px] text-muted mb-0.5">CHECK OUT</span>
                  {timeInput(row, idx, 'pmOut', 'in w-full')}
                </label>
                <label className="block">
                  <span className="block text-[9px] text-muted mb-0.5">OT IN</span>
                  {timeInput(row, idx, 'otIn', 'in w-full')}
                </label>
                <label className="block">
                  <span className="block text-[9px] text-muted mb-0.5">OT OUT</span>
                  {timeInput(row, idx, 'otOut', 'in w-full')}
                </label>
              </div>
              <div className="mt-3">{camButtons(row)}</div>
              {photoStrip(row)}
            </div>
          ))}
        </div>

        {/* Desktop table view */}
        <div className={cardView ? 'hidden' : 'overflow-x-auto hidden md:block'}>
          <table>
            <thead>
              <tr>
                <th>#</th>
                <th className="freeze-col">{t('att.thName')}</th>
                <th>{t('att.thPosition')}</th>
                <th className="text-center">CHECK IN</th>
                <th className="text-center">LUNCH IN</th>
                <th className="text-center">LUNCH OUT</th>
                <th className="text-center">CHECK OUT</th>
                <th className="text-center">OT IN</th>
                <th className="text-center">OT OUT</th>
                <th className="text-center">{t('att.thWorkedH')}</th>
                <th className="text-center">{t('att.thStatus')}</th>
                <th>{t('att.thCamera')}</th>
              </tr>
            </thead>
            <tbody>
              {shownRows.map(({ row, idx }, n) => (
                <tr key={row.employee.id}>
                  <td>{n + 1}</td>
                  <td className="freeze-col">{nameButton(row.employee, row.employee.name)}</td>
                  <td>{row.employee.position}{crewTag(row.employee)}</td>
                  <td className="text-center">
                    {timeInput(row, idx, 'amIn', 'in')}
                  </td>
                  <td className="text-center">{lunchCell(row.breakIn, 'inline-block w-[52px]')}</td>
                  <td className="text-center">{lunchCell(row.breakOut, 'inline-block w-[52px]')}</td>
                  <td className="text-center">
                    {timeInput(row, idx, 'pmOut', 'in')}
                  </td>
                  <td className="text-center">
                    {timeInput(row, idx, 'otIn', 'in')}
                  </td>
                  <td className="text-center">
                    {timeInput(row, idx, 'otOut', 'in')}
                  </td>
                  <td className="text-center">{row.workedHours.toFixed(1)}</td>
                  <td className="text-center">
                    <span className={`pill ${row.statusType}`}>{isLocked(row) && '🔒 '}{row.status}</span>
                    {noCheckoutChip(row)}
                  </td>
                  <td>
                    {camButtons(row)}
                    {photoStrip(row)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="note">
          {t('att.note')}
        </div>
      </div>

      {camera && (
        <CheckCameraModal
          title={`${rows.find((r) => r.employee.id === camera.employeeId)?.employee.name ?? ''} · ${t(
            KIND_LABEL[camera.kind] as Parameters<typeof t>[0]
          )}`}
          onCapture={handleCapture}
          onClose={() => setCamera(null)}
        />
      )}
      {history && period && (
        <EmployeeHistoryModal
          employee={history}
          period={period}
          allCrews
          canPick={(d) => periodDates.includes(d)}
          onPickDate={(d) => {
            setSelectedDate(d);
            setHistory(null);
          }}
          onClose={() => setHistory(null)}
        />
      )}
      {viewer && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4" onClick={() => setViewer(null)}>
          <img src={viewer} alt="" className="max-h-full max-w-full rounded-lg" />
        </div>
      )}
      {pinOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setPinOpen(false)}>
          <div className="w-full max-w-xs bg-white rounded-xl p-5 shadow-lg" onClick={(e) => e.stopPropagation()}>
            <b className="block text-dark mb-1">🔒 {t('att.pinTitle')}</b>
            <p className="text-xs text-muted mb-3">{t('att.pinHint')}</p>
            <input
              type="password"
              inputMode="numeric"
              maxLength={4}
              autoComplete="off"
              autoFocus
              className="border border-line rounded px-3 py-2 w-full tracking-widest text-center text-lg"
              value={pin}
              onChange={(e) => enterPin(e.target.value)}
            />
            {pinError && <div className="text-xs text-red-600 mt-2">{pinError}</div>}
            <button type="button" className="btn ghost w-full mt-3" onClick={() => setPinOpen(false)}>
              {t('set.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
