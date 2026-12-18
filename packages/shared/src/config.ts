import type {
  AttendanceRecord, AttendanceSchedule, CanteenCycle, AttendanceTimes, EmployeeFieldDef, PayPeriod, PayrollConfig, SkillDef } from "./types.js";

// Default check-in / check-out windows. Editable in Settings; the saved value
// lives in PayrollConfig.attendanceTimes and the database guard reads it too.
export const DEFAULT_ATTENDANCE_TIMES: AttendanceTimes = {
  checkIn: "07:00",
  checkOut: "17:00",
  checkOutGraceMin: 15,
  otButtonsFrom: "16:35",
  lunchStart: "12:00",
  lunchEnd: "13:00",
};

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;

type TimesConfig = Pick<PayrollConfig, "attendanceTimes" | "attendanceSchedules">;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Fill in missing / invalid values of a saved set of times with the defaults. */
export function normalizeAttendanceTimes(a: Partial<AttendanceTimes> | null | undefined): AttendanceTimes {
  const d = DEFAULT_ATTENDANCE_TIMES;
  const hm = (v: string | undefined, def: string | undefined) => (v && HHMM.test(v) ? v : def);
  const grace = Number(a?.checkOutGraceMin);
  return {
    checkIn: hm(a?.checkIn, d.checkIn)!,
    checkOut: hm(a?.checkOut, d.checkOut)!,
    checkOutGraceMin: a && Number.isFinite(grace) && grace >= 0 ? Math.round(grace) : d.checkOutGraceMin,
    otButtonsFrom: hm(a?.otButtonsFrom, d.otButtonsFrom),
    lunchStart: hm(a?.lunchStart, d.lunchStart),
    lunchEnd: hm(a?.lunchEnd, d.lunchEnd),
  };
}

/** Saved dated schedules, valid ones only, sorted by start date. */
export function attendanceSchedulesOf(config: TimesConfig | null | undefined): AttendanceSchedule[] {
  return (config?.attendanceSchedules ?? [])
    .filter((s) => s && ISO_DATE.test(s.from))
    .map((s) => ({ ...normalizeAttendanceTimes(s), from: s.from }))
    .sort((a, b) => (a.from < b.from ? -1 : a.from > b.from ? 1 : 0));
}

/**
 * The attendance windows in effect on `date` (YYYY-MM-DD): the dated schedule
 * with the latest start on or before it, else the base times, else the
 * defaults. Without a date, the base times.
 */
export function attendanceTimesOf(config: TimesConfig | null | undefined, date?: string | null): AttendanceTimes {
  if (date) {
    const hit = attendanceSchedulesOf(config).filter((s) => s.from <= date).pop();
    if (hit) {
      const { from: _from, ...times } = hit;
      return times;
    }
  }
  return normalizeAttendanceTimes(config?.attendanceTimes);
}

/** "07:30" → 7.5 */
export function hhmmToHour(s: string): number {
  const [h, m] = s.split(":").map(Number);
  return h + m / 60;
}

/** Hours after the check-out time a worker must stay for the checkout OT to count (16:00 → 17:00). */
export const CHECKOUT_OT_MIN_HOURS = 1;
/** Checkout OT covers at most this many hours after the check-out time (16:00 → 18:00). */
export const CHECKOUT_OT_MAX_HOURS = 2;

/**
 * Overtime hours earned by a worker's own leaving time: when the worker
 * leaves at least an hour after the configured check-out time, the time from
 * the check-out time up to the leaving time counts, at most 2 hours, rounded
 * down to whole half-hours. With check-out 16:00: 16:50 → 0, 17:00 → 1,
 * 17:40 → 1.5, 18:00 or later → 2. Null when the worker has no leaving time.
 */
export function otFromCheckout(
  pmOut: number | null | undefined,
  config: TimesConfig | null | undefined,
  date?: string | null
): number | null {
  if (pmOut == null || !Number.isFinite(pmOut)) return null;
  const over = pmOut - hhmmToHour(attendanceTimesOf(config, date).checkOut);
  // small epsilon so 17:00 stored as 16.9999… still counts
  if (over < CHECKOUT_OT_MIN_HOURS - 1e-6) return 0;
  return Math.floor(Math.min(over, CHECKOUT_OT_MAX_HOURS) * 2 + 1e-6) / 2;
}

/**
 * The time a worker left the site: the check-out (PM OUT), or a later
 * "Overtime out" pressed without an "Overtime in" (workers who stay after
 * hours often press only Overtime out instead of Check-out).
 */
export function leavingTimeOf(
  record: Pick<AttendanceRecord, "pmOut" | "otIn" | "otOut">
): number | null {
  const ok = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
  const outs: number[] = [];
  if (ok(record.pmOut)) outs.push(record.pmOut);
  if (!ok(record.otIn) && ok(record.otOut)) outs.push(record.otOut);
  return outs.length ? Math.max(...outs) : null;
}

// Whole half-hours (1.74 → 1.5); epsilon so 18:30 stored as 18.4999… counts.
const halfHours = (h: number) => (h > 0 ? Math.min(24, Math.floor(h * 2 + 1e-6) / 2) : 0);

/** Length of a camera in → out span in hours; out before in means past midnight. */
function spanHours(start: number, end: number): number {
  return end >= start ? end - start : end + 24 - start;
}

/** Hours of the span start → end (may cross midnight) inside [from, to] of the same day. */
function overlapHours(start: number, end: number, from: number, to: number): number {
  const e = start + spanHours(start, end);
  return Math.max(0, Math.min(e, to) - Math.max(start, from));
}

/** Hours of the span start → end (decimal hours, may cross midnight) inside the night window. */
export function nightWindowOverlap(
  start: number,
  end: number,
  nd: Pick<PayrollConfig["nightDifferential"], "windowStart" | "windowEnd">
): number {
  const s = start;
  const e = s + spanHours(start, end);
  const ws = nd.windowStart;
  const we = nd.windowEnd > ws ? nd.windowEnd : nd.windowEnd + 24;
  let total = 0;
  // the window repeats each day: check the one before, the same day and after
  for (const k of [-24, 0, 24]) {
    total += Math.max(0, Math.min(e, we + k) - Math.max(s, ws + k));
  }
  return total;
}

/** Night shift in → out hours are paid as overtime unless Settings turns it off. */
export function nightPaidAsOvertime(
  config: Pick<PayrollConfig, "nightDifferential"> | null | undefined
): boolean {
  return config?.nightDifferential?.paidAsOvertime !== false;
}

/**
 * Overtime and night-differential hours of one attendance day, from the
 * camera times and Settings:
 *   OT    = checkout OT (leaving at least 1 h after the check-out time pays
 *           check-out → leaving time, at most 2 h; see otFromCheckout)
 *           + the part of Overtime in → out outside that checkout OT
 *           + Night shift in → out when night shift is paid as overtime;
 *           each part rounded down to whole half-hours.
 *   night = the part of Overtime in → out and Night shift in → out inside the
 *           night window, rounded down to half-hours.
 * A field is null when the day has no times to judge it by (keep the stored value).
 */
export function otNightHoursOf(
  record: Pick<AttendanceRecord, "date" | "pmOut" | "otIn" | "otOut" | "nightIn" | "nightOut">,
  config: Pick<PayrollConfig, "attendanceTimes" | "attendanceSchedules" | "nightDifferential"> | null | undefined
): { otHours: number | null; nightHours: number | null } {
  const ok = (v: number | null | undefined): v is number => v != null && Number.isFinite(v);
  const fromCheckout = otFromCheckout(leavingTimeOf(record), config, record.date);
  const otSpan = ok(record.otIn) && ok(record.otOut) ? [record.otIn, record.otOut] : null;
  const nightSpan = ok(record.nightIn) && ok(record.nightOut) ? [record.nightIn, record.nightOut] : null;

  let otHours: number | null = null;
  if (fromCheckout != null || otSpan || nightSpan) {
    let spanOt = 0;
    if (otSpan) {
      // the checkout OT already pays check-out → check-out + fromCheckout
      const start = hhmmToHour(attendanceTimesOf(config, record.date).checkOut);
      const covered = fromCheckout
        ? overlapHours(otSpan[0], otSpan[1], start, start + fromCheckout)
        : 0;
      spanOt = halfHours(spanHours(otSpan[0], otSpan[1]) - covered);
    }
    const night = nightSpan && nightPaidAsOvertime(config) ? halfHours(spanHours(nightSpan[0], nightSpan[1])) : 0;
    otHours = Math.min(24, (fromCheckout ?? 0) + spanOt + night);
  }

  let nightHours: number | null = null;
  const nd = config?.nightDifferential;
  if ((otSpan || nightSpan) && nd) {
    let h = 0;
    if (otSpan) h += nightWindowOverlap(otSpan[0], otSpan[1], nd);
    if (nightSpan) h += nightWindowOverlap(nightSpan[0], nightSpan[1], nd);
    nightHours = halfHours(h);
  }
  return { otHours, nightHours };
}

/**
 * Minutes a worker was late on one day: the explicit `lateMinutes` when set
 * (e.g. imported from the workbook), else whole minutes of the check-in
 * (AM IN) past the configured check-in time. 0 for absent days.
 */
export function lateMinutesOf(
  record: Pick<AttendanceRecord, "date" | "status" | "amIn" | "lateMinutes">,
  config: TimesConfig | null | undefined
): number {
  if (record.status === "absent") return 0;
  if (record.lateMinutes != null && Number.isFinite(record.lateMinutes)) {
    return Math.max(0, record.lateMinutes);
  }
  const amIn = record.amIn;
  if (amIn == null || !Number.isFinite(amIn)) return 0;
  const over = (amIn - hhmmToHour(attendanceTimesOf(config, record.date).checkIn)) * 60;
  // epsilon: 07:30 stored as 7.4999… must not read as 29 minutes
  return over > 0 ? Math.floor(over + 1e-6) : 0;
}

/**
 * Late hours charged for one day: any lateness counts as a full started hour
 * (1 min → 1 h, 60 min → 1 h, 61 min → 2 h), capped at a standard day.
 */
export function lateHoursCharged(
  record: Pick<AttendanceRecord, "date" | "status" | "amIn" | "lateMinutes">,
  config: Pick<PayrollConfig, "attendanceTimes" | "attendanceSchedules" | "standardHoursPerDay"> | null | undefined
): number {
  const min = lateMinutesOf(record, config);
  if (min <= 0) return 0;
  const cap = config?.standardHoursPerDay || 8;
  return Math.min(cap, Math.ceil(min / 60 - 1e-9));
}

/** Paid 10:00–10:15 break, in minutes; forfeited on a day the worker leaves early. */
export const BREAK_MINUTES = 15;

/**
 * Break hours deducted for one day: a worker who checks out (PM OUT) before
 * the configured check-out time loses the paid 15-minute break (0.25 h).
 * 0 for absent days and days without a check-out.
 */
export function earlyOutBreakHours(
  record: Pick<AttendanceRecord, "date" | "status" | "pmOut">,
  config: TimesConfig | null | undefined
): number {
  if (record.status === "absent") return 0;
  const pmOut = record.pmOut;
  if (pmOut == null || !Number.isFinite(pmOut)) return 0;
  // epsilon: 17:00 stored as 16.9999… is not an early leave
  const early = hhmmToHour(attendanceTimesOf(config, record.date).checkOut) - pmOut > 1e-6;
  return early ? BREAK_MINUTES / 60 : 0;
}

// Default trade catalog in TEAMS.xlsx column order. Editable in Settings; the
// saved list lives in PayrollConfig.skills.
export const DEFAULT_SKILLS: SkillDef[] = [
  { key: "carpentry", header: "CARPENTER", en: "Carpenter", ko: "목수" },
  { key: "plastering", header: "MASON", en: "Mason", ko: "조적/미장" },
  { key: "tile", header: "TILE", en: "Tile", ko: "타일" },
  { key: "welding", header: "WELDER", en: "Welder", ko: "용접" },
  { key: "paint", header: "PAINTER", en: "Painter", ko: "페인트" },
  { key: "installer", header: "INSTALLER", en: "Installer", ko: "설치" },
  { key: "window_frame", header: "FRAME INSTALLER", en: "Frame installer", ko: "창호 프레임" },
  { key: "window_glass", header: "GLASS INSTALLER", en: "Glass installer", ko: "유리 시공" },
  { key: "water_pipe", header: "WATER LINE", en: "Water line", ko: "급수 배관" },
  { key: "sanitary_pipe", header: "SANITARY LINE", en: "Sanitary line", ko: "오·배수 배관" },
  { key: "fire_protection", header: "FIREPRO", en: "Firepro", ko: "소방" },
  { key: "ducting", header: "DUCTING", en: "Ducting", ko: "덕트" },
  { key: "roofing", header: "ROOFING", en: "Roofing", ko: "지붕/방수" },
  { key: "steelman", header: "STEELMAN", en: "Steelman", ko: "철근" },
  { key: "scaffolding", header: "SCAFFOLDING", en: "Scaffolding", ko: "스카폴딩" },
  { key: "electrician", header: "ELECTRICAL", en: "Electrical", ko: "전기" },
];

/** The skill catalog in effect for a config (saved list, else the defaults). */
export function skillsOf(config: Pick<PayrollConfig, "skills"> | null | undefined): SkillDef[] {
  return config?.skills?.length ? config.skills : DEFAULT_SKILLS;
}

// Built-in Employees info columns in their default order. Keys are fixed (they
// map to Employee properties); labels / visibility / order are editable.
const bf = (key: string, en: string, ko: string): EmployeeFieldDef => ({
  key,
  en,
  ko,
  visible: true,
  builtin: true,
});
export const DEFAULT_EMPLOYEE_FIELDS: EmployeeFieldDef[] = [
  bf("photo", "Photo", "사진"),
  bf("name", "Name", "성명"),
  bf("age", "Age", "나이"),
  bf("idNo", "ID", "아이디"),
  bf("position", "Position", "직급"),
  bf("crewId", "Crew", "소속 조"),
  bf("ratePerDay", "Daily Rate", "일당"),
  bf("incentiveDailyRate", "Incentive", "인센티브"),
  bf("canteenDebt", "Canteen debt", "식당 외상"),
  bf("adjustment", "Adjustment +", "조정 가산"),
  bf("adjustmentDeduction", "Adjustment −", "조정 공제"),
  bf("sssDeduction", "SSS", "SSS"),
  bf("pagibigDeduction", "Pag-IBIG", "Pag-IBIG"),
  bf("philhealthDeduction", "PhilHealth", "PhilHealth"),
  bf("sssSalaryLoan", "SSS Salary Loan", "SSS 대출"),
  bf("sssCalamityLoan", "SSS Calamity Loan", "SSS 재난대출"),
  bf("pagibigSalaryLoan", "Pag-IBIG Salary Loan", "Pag-IBIG 대출"),
  bf("pagibigCalamityLoan", "Pag-IBIG Calamity Loan", "Pag-IBIG 재난대출"),
  bf("joinDate", "Join Date", "입사일"),
  bf("sssNo", "SSS No.", "SSS 번호"),
];

/** Built-in fields that payroll needs, so they can't be hidden. */
export const REQUIRED_EMPLOYEE_FIELDS = ["name", "crewId", "position", "ratePerDay"];

/**
 * The Employees info columns in effect: the saved list (unknown built-ins
 * dropped), with any built-in missing from it appended so new built-ins show up.
 */
export function employeeFieldsOf(
  config: Pick<PayrollConfig, "employeeFields"> | null | undefined
): EmployeeFieldDef[] {
  const saved = config?.employeeFields;
  if (!saved?.length) return DEFAULT_EMPLOYEE_FIELDS;
  const builtinKeys = new Set(DEFAULT_EMPLOYEE_FIELDS.map((f) => f.key));
  const list = saved
    .filter((f) => !f.builtin || builtinKeys.has(f.key))
    .map((f) => (REQUIRED_EMPLOYEE_FIELDS.includes(f.key) ? { ...f, visible: true } : f));
  const have = new Set(list.map((f) => f.key));
  return [...list, ...DEFAULT_EMPLOYEE_FIELDS.filter((f) => !have.has(f.key))];
}

// ============================================================================
// DEFAULT PAYROLL CONFIG
// ----------------------------------------------------------------------------
// Calibrated to the real BRIGHTEM weekly payroll workbook
// ("BRIGHTEM CONSTRUCTION PAYROLL JUNE 19-25, 2026"). The values below mirror
// the sheet's own formulas so the app reproduces the company's payslips.
// Every value is CLIENT-EDITABLE from the Settings screen. Nothing in the
// engine is hardcoded — it all reads from this object.
// ============================================================================

/** Legacy flat OT ₱/hr (no longer used: OT now follows each worker's daily rate). */
export const DEFAULT_OT_HOURLY_RATE = 90.93;

/** Default Regular OT multiplier, as in the payslip sheet: rate ÷ 8 × 1.25. */
export const DEFAULT_OT_MULTIPLIER = 1.25;

/**
 * Regular OT multiplier (Settings → Regular OT ×; default 1.25). Read from
 * `regularMultiplier`, not the legacy `regularDay`, which saved configs still
 * carry with old values (e.g. 2) that were never used for pay.
 */
export function otMultiplierOf(config: Pick<PayrollConfig, "overtime"> | null | undefined): number {
  const v = config?.overtime?.regularMultiplier;
  return v != null && Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : DEFAULT_OT_MULTIPLIER;
}

/**
 * ₱ paid per Regular OT hour for a worker: daily rate ÷ standard hours (8)
 * × OT multiplier (1.25) — the sheet's X = hrs × rate/8 × 1.25. Not rounded,
 * so 9 h at ₱582/day = 818.4375 → 818.44, exactly like the Excel payslip.
 */
export function otHourlyRateOf(
  config: Pick<PayrollConfig, "overtime" | "standardHoursPerDay"> | null | undefined,
  ratePerDay: number
): number {
  const hrs = Number(config?.standardHoursPerDay) > 0 ? Number(config!.standardHoursPerDay) : 8;
  return ((Number(ratePerDay) || 0) / hrs) * otMultiplierOf(config);
}

export const DEFAULT_CONFIG: PayrollConfig = {
  currency: "PHP",
  // Global fallback incentive; the sheet uses a PER-EMPLOYEE rate (col AS:
  // 82/49/65...). Set each worker's rate on the Employee record; this value is
  // only used when an employee has no rate of their own.
  incentiveDailyRate: 10, // ₱ per day present
  standardHoursPerDay: 8,

  overtime: {
    // Sheet formulas: X = hrs × rate/8 × 1.25 ; R = rate × DRDdays × 0.30 ;
    // T = rate × specHolDays × 0.30 ; V = rate × legalHolDays × 1.00
    regularDay: 1.25,     // legacy, no longer used (see regularMultiplier)
    regularMultiplier: DEFAULT_OT_MULTIPLIER, // OT ₱/hr = daily rate ÷ 8 × 1.25 (per worker)
    regularHourlyRate: DEFAULT_OT_HOURLY_RATE, // legacy flat ₱/hr, no longer used
    restDay: 0.30,        // DRD (rest day worked) day premium (+30% of daily rate)
    specialHoliday: 0.30, // special holiday day premium (+30% of daily rate)
    legalHoliday: 1.0,    // legal holiday day pay (100% of daily rate)
  },

  nightDifferential: {
    windowStart: 22, // 10:00 PM
    windowEnd: 6,    // 6:00 AM
    ratePct: 0.1,    // +10% of hourly rate (sheet AJ: 540/8 × hrs × 0.10)
  },

  // --- Statutory contributions (EMPLOYEE share) ------------------------------
  // The BRIGHTEM WEEKLY run deducts NO SSS/PhilHealth/Pag-IBIG — those columns
  // are blank on the weekly sheet; government contributions are collected on a
  // separate MONTHLY cycle. Left empty so weekly net matches the company sheet.
  // To enable monthly deductions, add rate- or bracket-mode tables here (the
  // engine already supports both) with the company's official figures.
  contributions: [],
};

// ============================================================================
// WEEKLY PAY PERIOD
// ----------------------------------------------------------------------------
// BRIGHTEM pays weekly: work Friday → Thursday, paid on the Saturday after.
// ============================================================================

const MONTHS = [
  "JANUARY", "FEBRUARY", "MARCH", "APRIL", "MAY", "JUNE",
  "JULY", "AUGUST", "SEPTEMBER", "OCTOBER", "NOVEMBER", "DECEMBER",
];

export function addDays(iso: string, n: number): string {
  const d = new Date(iso + "T00:00:00Z");
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/**
 * The Friday–Thursday pay week containing `date` (YYYY-MM-DD), paid on the
 * following Saturday. Same-month weeks get the sheet's style ("JUNE 19-25, 2026").
 */
export function weeklyPeriodFor(date: string): PayPeriod {
  const dow = new Date(date + "T00:00:00Z").getUTCDay(); // 0 Sun … 5 Fri
  const start = addDays(date, -((dow - 5 + 7) % 7));
  const end = addDays(start, 6);
  const label = periodLabel(start, end);
  const id = label.replace(/[^A-Z0-9]+/g, "-").replace(/^-|-$/g, "");
  return { id, label, startDate: start, endDate: end, payDate: addDays(end, 2), status: "open" };
}

/** "JUNE 19-25, 2026" style label for start..end (YYYY-MM-DD). */
export function periodLabel(start: string, end: string): string {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const S = MONTHS[sm - 1];
  const E = MONTHS[em - 1];
  return sy === ey && sm === em
    ? `${S} ${sd}-${ed}, ${sy}`
    : sy === ey
      ? `${S} ${sd} - ${E} ${ed}, ${sy}`
      : `${S} ${sd}, ${sy} - ${E} ${ed}, ${ey}`;
}

// Pay periods with a chosen start date and cut-off date (Payroll / Payslip).
// When start..end is exactly a Friday–Thursday week this is that week;
// otherwise it is a separate period whose id starts with "CUSTOM-", kept out
// of the app's week list so Attendance and "this week" never land on it.
export const CUSTOM_PERIOD_PREFIX = "CUSTOM-";

export function periodForRange(start: string, end: string): PayPeriod {
  const wk = weeklyPeriodFor(start);
  if (wk.startDate === start && wk.endDate === end) return wk;
  const label = periodLabel(start, end);
  return {
    id: CUSTOM_PERIOD_PREFIX + start + "-" + end,
    label,
    startDate: start,
    endDate: end,
    payDate: addDays(end, 2),
    status: "open",
  };
}

export function isCustomPeriod(p: { id: string }): boolean {
  return p.id.startsWith(CUSTOM_PERIOD_PREFIX);
}

// ============================================================================
// CANTEEN DEDUCTION CYCLE
// ----------------------------------------------------------------------------
// Canteen charges are deducted every pay week by default (cycleWeeks 1: a
// week's charges come off that same week's pay). The cycle can be widened in
// OT · Canteen · Holidays; weeks are then counted from the anchor week and a
// deduction week takes all charges from the last `cycleWeeks` pay weeks.
// ============================================================================

export const DEFAULT_CANTEEN_CYCLE: CanteenCycle = {
  cycleWeeks: 1, // every pay week
  anchorStart: "2026-11-20", // pay week NOV 20-26, 2026 (paid NOV 28) deducted canteen
};

export function canteenCycleOf(
  config: Pick<PayrollConfig, "canteenCycle"> | null | undefined
): CanteenCycle {
  const c = config?.canteenCycle;
  const weeks = Math.round(Number(c?.cycleWeeks));
  return {
    cycleWeeks: weeks >= 1 && weeks <= 8 ? weeks : DEFAULT_CANTEEN_CYCLE.cycleWeeks,
    anchorStart:
      c?.anchorStart && /^\d{4}-\d{2}-\d{2}$/.test(c.anchorStart)
        ? weeklyPeriodFor(c.anchorStart).startDate
        : DEFAULT_CANTEEN_CYCLE.anchorStart,
  };
}

export interface CanteenWindow {
  /** True when this pay week deducts canteen charges. */
  deduct: boolean;
  /** Charges dated from..to (inclusive) belong to the deduction this week starts or ends. */
  from: string;
  to: string;
  /** Start date of the pay week on which the charges in from..to are deducted. */
  deductWeekStart: string;
}

const DAY_MS = 86400000;
function daysBetween(a: string, b: string): number {
  return Math.round(
    (Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / DAY_MS
  );
}

/**
 * The canteen collection window the pay week starting `weekStart` falls in.
 * On a deduction week `deduct` is true and from..to is what gets deducted.
 */
export function canteenWindowFor(
  weekStart: string,
  config: Pick<PayrollConfig, "canteenCycle"> | null | undefined
): CanteenWindow {
  const { cycleWeeks, anchorStart } = canteenCycleOf(config);
  const start = weeklyPeriodFor(weekStart).startDate;
  const weeks = Math.round(daysBetween(anchorStart, start) / 7);
  const pos = ((weeks % cycleWeeks) + cycleWeeks) % cycleWeeks; // 0 = deduction week
  const ahead = pos === 0 ? 0 : cycleWeeks - pos; // weeks until the deduction week
  const deductWeekStart = addDays(start, 7 * ahead);
  return {
    deduct: pos === 0,
    from: addDays(deductWeekStart, -7 * (cycleWeeks - 1)),
    to: addDays(deductWeekStart, 6),
    deductWeekStart,
  };
}
