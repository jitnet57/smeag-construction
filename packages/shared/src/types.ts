// ============================================================================
// SHARED DOMAIN CONTRACT  —  BRIGHTEM Attendance & Payroll System
// This file is the single source of truth for data shapes shared across the
// calculation engine, the API, and the web frontend. Do not fork these types.
// ============================================================================

// ---- Master data ----------------------------------------------------------

export type Position =
  | "SKILLED"
  | "LABOR"
  | "ELECTRICIAN"
  | "HOUSEKEEPING"
  | "SECURITY";

export interface Crew {
  id: string;          // e.g. "FOREMAN", "RICO"
  name: string;        // display name
  foreman?: string;    // optional foreman/lead name
}

export interface Employee {
  id: string;          // stable unique id (slug of name)
  name: string;        // "ABADILLA , COCOY"
  nickname: string;    // "COCOY"
  crewId: string;      // FK -> Crew.id
  position: Position;
  ratePerDay: number;  // ₱ per day (e.g. 540)
  incentiveDailyRate?: number; // ₱ per day PRESENT; per-employee (sheet col AS: 82/49/65...). Falls back to config.incentiveDailyRate when unset.
  active: boolean;
  age?: number;        // worker age (나이)
  idNo?: string;       // ID number / worker id (아이디)
  photoUrl?: string;   // ID photo public URL (사진)
  joinDate?: string;   // join / hire date, ISO yyyy-mm-dd (입사일)
  sssNo?: string;      // SSS number (SSS 번호)
  canteenDebt?: number;         // running canteen debt balance (₱), deducted each run (식당 외상)
  adjustment?: number;          // standing adjustment ADDED to pay each run (₱, +) (조정 가산)
  adjustmentDeduction?: number; // standing adjustment SUBTRACTED from pay each run (₱, +) (조정 공제)
  sssDeduction?: number;        // standing SSS contribution deducted each run (₱, +) (SSS 공제)
  pagibigDeduction?: number;    // standing Pag-IBIG contribution deducted each run (₱, +) (Pag-IBIG 공제)
  philhealthDeduction?: number; // standing PhilHealth contribution deducted each run (₱, +) (PhilHealth 공제)
  sssSalaryLoan?: number; // standing SSS Salary Loan installment deducted each run (₱, +) (SSS 대출)
  sssCalamityLoan?: number; // standing SSS Calamity Loan installment deducted each run (₱, +) (SSS 재난대출)
  pagibigSalaryLoan?: number; // standing Pag-IBIG Salary Loan installment deducted each run (₱, +) (Pag-IBIG 대출)
  pagibigCalamityLoan?: number; // standing Pag-IBIG Calamity Loan installment deducted each run (₱, +) (Pag-IBIG 재난대출)
  /** Values of user-defined info fields (Settings → Employee fields), keyed by field key. */
  custom?: Record<string, string>;
}

/** Input type of a user-defined employee info field. */
export type EmployeeFieldType = "text" | "number" | "date";

/**
 * One column of the Employees info table (Settings → Employee fields).
 * Built-in fields map to Employee properties and can be renamed, hidden and
 * reordered; custom fields (`builtin` false) store their values in
 * Employee.custom[key] and can also be added / deleted.
 */
export interface EmployeeFieldDef {
  key: string;
  en: string;
  ko: string;
  visible: boolean;
  builtin: boolean;
  type?: EmployeeFieldType; // custom fields only
}

// ---- Attendance ------------------------------------------------------------

export type DayStatus = "full" | "half" | "absent";

/** A single employee's punch record for one calendar date. */
export interface AttendanceRecord {
  employeeId: string;
  date: string;          // ISO "YYYY-MM-DD"
  status: DayStatus;     // derived worked-day status
  amIn?: number | null;  // 24h decimal hour, e.g. 7 = 07:00, 13 = 13:00
  amOut?: number | null;
  pmIn?: number | null;
  pmOut?: number | null;
  breakIn?: number | null;  // 12:00 lunch start / end (camera check), decimal hour
  breakOut?: number | null;
  otIn?: number | null;     // overtime check in / out (camera, from Settings otButtonsFrom), decimal hour
  otOut?: number | null;
  nightIn?: number | null;  // night shift in / out (camera), decimal hour; out < in = past midnight
  nightOut?: number | null;
  otHours?: number;      // overtime hours worked that day
  nightHours?: number;   // hours falling in the night-differential window
  lateMinutes?: number;  // tardiness in minutes
  holiday?: HolidayKind | null; // if the date is a holiday
  isRestDay?: boolean;   // Duty Rest Day (DRD) worked
  confirmed?: boolean;   // confirmed & applied — locked against edits
  confirmedBy?: string | null; // who pressed "Confirm & Apply" (display name)
  confirmedAt?: string | null; // when (ISO, set by the database)
  /** Phone GPS at the check-in / check-out tap (sent only with that tap). */
  checkinGps?: GpsFix | null;
  checkoutGps?: GpsFix | null;
}

/** One GPS reading: position, accuracy (m) and distance from the site (m, if set). */
export interface GpsFix {
  lat: number;
  lng: number;
  acc: number;
  distM?: number | null;
}

export type HolidayKind = "special" | "legal";

export interface Holiday {
  date: string;            // ISO date
  name: string;
  kind: HolidayKind;
}

// ---- Pay period ------------------------------------------------------------

export interface PayPeriod {
  id: string;
  label: string;       // "JUNE 19-25, 2026"
  startDate: string;   // ISO
  endDate: string;     // ISO
  payDate: string;     // ISO
  status: "open" | "calculated" | "approved" | "paid";
}

// ---- Payroll configuration (statutory tables & rules) ----------------------
// All rates/multipliers/tables live here so nothing is hardcoded in the engine.
// The CLIENT provides exact values; these are editable in the Settings screen.

export interface OvertimeMultipliers {
  // Mirrors the BRIGHTEM payroll sheet (cols R/T/V/X). regularDay is an HOURLY
  // OT multiplier; restDay/specialHoliday/legalHoliday are DAY-based premium
  // multipliers applied to the daily rate × number of such days.
  regularDay: number;      // legacy, no longer used (see regularMultiplier)
  regularMultiplier?: number; // Regular OT multiplier: OT ₱/hr = daily rate ÷ 8 × this (default 1.25)
  /** Regular OT pay in ₱ per OT hour, the same for every worker (default 90.93). */
  regularHourlyRate?: number;
  restDay: number;         // DRD day premium (rate × DRD days × x)  (sheet R: 0.30)
  specialHoliday: number;  // special holiday day premium            (sheet T: 0.30)
  legalHoliday: number;    // legal holiday day multiplier           (sheet V: 1.00)
}

export interface NightDifferential {
  windowStart: number;     // 22 (10pm), decimal hour
  windowEnd: number;       // 6  (6am), decimal hour (may be past midnight)
  ratePct: number;         // % of hourly rate added (e.g. 0.10)
  /**
   * Night shift in → out hours are also paid as overtime hours (× the regular
   * OT multiplier). Default true. Night differential is added on top for the
   * part inside the night window.
   */
  paidAsOvertime?: boolean;
}

/** A bracket-based statutory contribution table. */
export interface ContributionBracket {
  min: number;             // monthly salary credit floor (inclusive)
  max: number | null;      // ceiling (null = no upper bound)
  employeeShare: number;   // employee-paid amount OR rate (see mode)
}

export interface ContributionTable {
  name: "SSS" | "PHILHEALTH" | "PAG-IBIG";
  mode: "bracket" | "rate";   // bracket=amount per bracket; rate=percentage
  ratePct?: number;           // used when mode="rate"
  min?: number;               // floor for rate mode
  max?: number;               // ceiling for rate mode
  brackets?: ContributionBracket[];
  note?: string;
}

/** Daily check-in / check-out windows, Asia/Manila time, "HH:MM" 24h. */
export interface AttendanceTimes {
  /** Morning check-in (AM IN) closes at this time. */
  checkIn: string;          // "07:00"
  /** Scheduled check-out time. */
  checkOut: string;         // "17:00"
  /** Check-out (PM OUT) stays open this many minutes after checkOut. */
  checkOutGraceMin: number; // 15
  /** From this time the camera buttons switch to Overtime / Night shift in / out. */
  otButtonsFrom?: string;   // "16:35"
  /** Lunch: the camera buttons record Lunch time in / out in this window. */
  lunchStart?: string;      // "12:00"
  lunchEnd?: string;        // "13:00"
}

/** Attendance times that apply from `from` (YYYY-MM-DD) until the next schedule's start. */
export interface AttendanceSchedule extends AttendanceTimes {
  from: string;
}

/**
 * Canteen charges are written down per worker per day and deducted from pay
 * once every `cycleWeeks` pay weeks (sheet CANTEEN: up to 14 daily slots,
 * total in col AC → PAYROLL SHEET col BG). `anchorStart` is the start date
 * (Friday) of one pay week on which the deduction happens; every
 * `cycleWeeks`-th week from it deducts the charges of the last `cycleWeeks`
 * weeks.
 */
export interface CanteenCycle {
  cycleWeeks: number;   // 1 = every pay week (default)
  anchorStart: string;  // "2026-11-20"
}

/** Per-worker, per-day payroll entries kept outside attendance (OT hours, canteen charges). */
export interface PayDailyEntry {
  employeeId: string;
  date: string;          // ISO "YYYY-MM-DD"
  otHours?: number | null;  // overtime hours (sheet OVERTIME); overrides attendance OT for that day
  canteen?: number | null;  // canteen charge ₱ (sheet CANTEEN) = sum of canteenItems
  canteenItems?: number[] | null; // individual canteen purchases ₱ of that day
}

/** Centre of the work site and how far from it check-in / check-out is allowed. */
export interface SiteLocation {
  lat: number;
  lng: number;
  radiusM: number; // e.g. 50
}

export interface PayrollConfig {
  currency: string;               // "PHP"
  standardHoursPerDay: number;    // 8
  incentiveDailyRate: number;     // e.g. 10 (per worked day)
  overtime: OvertimeMultipliers;
  nightDifferential: NightDifferential;
  contributions: ContributionTable[];
  /** Editable trade/skill catalog (Settings → Skills). Falls back to DEFAULT_SKILLS. */
  skills?: SkillDef[];
  /** Editable Employees info columns. Falls back to DEFAULT_EMPLOYEE_FIELDS. */
  employeeFields?: EmployeeFieldDef[];
  /** Check-in / check-out windows (Settings → Attendance times). Falls back to DEFAULT_ATTENDANCE_TIMES. */
  attendanceTimes?: AttendanceTimes;
  /** Dated schedules (Settings → Work schedule). Before the first one, attendanceTimes applies. */
  attendanceSchedules?: AttendanceSchedule[];
  /** Canteen deduction cycle (OT·Canteen·Holidays screen). Falls back to DEFAULT_CANTEEN_CYCLE. */
  canteenCycle?: CanteenCycle;
  /** Work site for GPS check-in / check-out (Settings → Site location). Unset = GPS on, no distance limit. */
  siteLocation?: SiteLocation;
  /** GPS check off for one Manila date (Attendance → Unlock GPS for today, Carlo / admins). */
  gpsUnlock?: { date: string; by?: string } | null;
  // deductions the employer applies per-employee (loans, cash advance, canteen)
  // are supplied per payroll run, not in global config.
}

// ---- Calculation engine I/O ------------------------------------------------
// The engine is a PURE function: (input) => PayslipResult. No I/O, no dates
// beyond what is passed in. This is what api + web both call/display.

export interface EmployeeDeductions {
  cashAdvance?: number;
  employeeLoan?: number;
  sssSalaryLoan?: number;
  sssCalamityLoan?: number;
  pagibigSalaryLoan?: number;
  pagibigCalamityLoan?: number;
  serviceIncentiveLeave?: number;   // negative earning / adjustment
  canteen?: number;
  overpaid?: number;
  adjustments?: number;             // PFF / misc adjustments (signed)
  adjustment?: number;              // standing adjustment ADDED to pay (positive credit)
  adjustmentDeduction?: number;     // standing adjustment SUBTRACTED from pay (positive deduction)
  sssDeduction?: number;            // standing SSS contribution (positive deduction)
  pagibigDeduction?: number;        // standing Pag-IBIG contribution (positive deduction)
  philhealthDeduction?: number;     // standing PhilHealth contribution (positive deduction)
}

export interface PayrollCalcInput {
  employee: Employee;
  period: PayPeriod;
  attendance: AttendanceRecord[];   // this employee's records within the period
  deductions: EmployeeDeductions;   // per-run manual deductions
  config: PayrollConfig;
  /** OT hours on dates with no attendance record (from the OT entry grid). */
  extraOtHours?: number;
}

/** One line item on the payslip (label + hours/qty + amount). */
export interface PayslipLine {
  key: string;
  label: string;
  qty?: number;      // days or hours
  rate?: number;
  amount: number;    // signed; negatives reduce pay
}

export interface PayslipResult {
  employeeId: string;
  periodId: string;
  earnings: PayslipLine[];      // basic, OT, DRD, holiday, night diff, incentive, etc.
  grossPay: number;
  deductions: PayslipLine[];    // SSS, PhilHealth, Pag-IBIG, loans, canteen...
  totalDeductions: number;
  netPay: number;
  workedDays: number;
  absentDays: number;
  meta?: Record<string, number>;
}

// ---- Multi-skill matrix ----------------------------------------------------

/**
 * Trade/skill categories tracked per worker, in the column order of the
 * company TEAMS.xlsx roster (CARPENTER … SCAFFOLDING, ELECTRICAL).
 * Keys are stable DB ids; the TEAMS header for each lives in TEAMS_HEADERS.
 */
export const SKILL_KEYS = [
  "carpentry",       // CARPENTER
  "plastering",      // MASON
  "tile",            // TILE
  "welding",         // WELDER
  "paint",           // PAINTER
  "installer",       // INSTALLER
  "window_frame",    // FRAME INSTALLER
  "window_glass",    // GLASS INSTALLER
  "water_pipe",      // WATER LINE
  "sanitary_pipe",   // SANITARY LINE
  "fire_protection", // FIREPRO
  "ducting",         // DUCTING
  "roofing",         // ROOFING
  "steelman",        // STEELMAN
  "scaffolding",     // SCAFFOLDING
  "electrician",     // ELECTRICAL
] as const;

/** TEAMS.xlsx column header for each skill key (used for import/export). */
export const TEAMS_HEADERS: Record<(typeof SKILL_KEYS)[number], string> = {
  carpentry: "CARPENTER",
  plastering: "MASON",
  tile: "TILE",
  welding: "WELDER",
  paint: "PAINTER",
  installer: "INSTALLER",
  window_frame: "FRAME INSTALLER",
  window_glass: "GLASS INSTALLER",
  water_pipe: "WATER LINE",
  sanitary_pipe: "SANITARY LINE",
  fire_protection: "FIREPRO",
  ducting: "DUCTING",
  roofing: "ROOFING",
  steelman: "STEELMAN",
  scaffolding: "SCAFFOLDING",
  electrician: "ELECTRICAL",
};

/**
 * Pseudo skill key stored in employee_skills (level 1 = member) marking a
 * worker as part of the FOREMAN team (the FOREMAN sheet of TEAMS.xlsx).
 */
export const FOREMAN_TEAM_KEY = "team_foreman";

export type SkillKey = (typeof SKILL_KEYS)[number];

/**
 * One trade in the editable skill catalog. `key` is the stable id stored in
 * employee_skills / tasks; `header` is the TEAMS.xlsx column header used for
 * import/export; `en` / `ko` are the on-screen names.
 */
export interface SkillDef {
  key: string;
  header: string;
  en: string;
  ko: string;
}

/** A single worker's proficiency (0–10) in one trade. */
export interface EmployeeSkill {
  employeeId: string;
  skillKey: string;
  level: number; // 0 = not rated, 1–10 = proficiency
}

// ---- Task-based manpower assignment ---------------------------------------

export type TaskStatus = "draft" | "closed";

/** Work-progress state of a task (distinct from the planning status). */
export type TaskProgress = "pending" | "in_progress" | "done";

/**
 * A unit of work planned for a given work day (registered/closed the day
 * before). requiredManday is total person-days (공수); requiredHeadcount is
 * how many workers to place on it that day.
 */
export interface Task {
  id: string;
  workDate: string; // YYYY-MM-DD
  name: string;
  skillKey: string; // which trade this task needs
  requiredManday: number;
  requiredHeadcount: number;
  status: TaskStatus;
  /** How far along the actual work is: pending → in_progress → done. */
  progress?: TaskProgress;
}

/** A worker placed on a task for a work day (auto-matched from attendance). */
export interface TaskAssignment {
  taskId: string;
  employeeId: string;
  workDate: string;
}

// ---- Material purchase request --------------------------------------------

export type MaterialReqStatus = "requested" | "approved" | "rejected";

/** A single material line inside a purchase request. */
export interface MaterialItem {
  name: string;      // material name, e.g. "Portland cement"
  spec: string;      // spec/grade, e.g. "40kg"
  quantity: number;
  unit: string;      // ea, bag, m, kg, ...
  unitPrice: number; // ₱ estimate per unit (0 if unknown)
  supplier: string;  // preferred supplier / vendor
}

/**
 * A material purchase request document: a header plus one or more material
 * line items. Optionally linked to a planned Task. Approval is a 3-state
 * flow: requested → approved / rejected.
 */
export interface MaterialRequest {
  id: string;
  requestNo: string;    // human reference no. (optional)
  requestDate: string;  // YYYY-MM-DD
  requester: string;
  site: string;         // site / area
  neededBy: string;     // YYYY-MM-DD needed-by date
  taskId?: string;      // optional FK -> Task.id
  status: MaterialReqStatus;
  note: string;
  items: MaterialItem[];
}

// ---- Unit (room) finishing-work progress ----------------------------------

/** The finishing-work items tracked per room, in display order. */
export const UNIT_WORK_ITEMS = [
  "xps",
  "ceiling",
  "pipe",
  "electrical",
  "tile",
  "waterproof",
  "window",
  "wallpaper",
  "door",
] as const;

export type UnitWorkItem = (typeof UNIT_WORK_ITEMS)[number];

/**
 * Progress of a single finishing-work item for a single room on a floor.
 * Rooms run floor*100+1 .. floor*100+26 (e.g. 401..426). Status reuses the
 * task progress vocabulary: pending → in_progress → done. Only touched
 * (non-pending) rows need to be stored; anything absent defaults to pending.
 */
export interface UnitProgress {
  floor: number;        // 4..11
  room: number;         // e.g. 401
  workItem: UnitWorkItem;
  status: TaskProgress; // pending | in_progress | done
}

// ---- Material readiness (supply pipeline per floor) ------------------------

/**
 * Supply pipeline stage for a material on a floor:
 *   pending    → not ordered yet
 *   ordered    → purchased (구매)
 *   shipping   → in transit (배송)
 *   delivering → out for delivery to the rooms (배달중)
 *   delivered  → delivered to the rooms (각 방 배달)
 */
export const MATERIAL_STAGES = ["pending", "ordered", "shipping", "delivering", "delivered"] as const;
export type MaterialStage = (typeof MATERIAL_STAGES)[number];

/**
 * Readiness of one material (same catalog as UNIT_WORK_ITEMS) for one floor.
 * Only touched (non-pending) rows need to be stored; absent defaults to pending.
 */
/** Per-room delivery detail: how many pieces were delivered + a free memo. */
export interface RoomDelivery {
  room: number;   // room offset 1..26 (not the full number)
  pieces: number; // how many pieces delivered to that room
  memo?: string;  // free note for that room
}

export interface MaterialReadiness {
  floor: number;        // 4..11
  material: UnitWorkItem;
  stage: MaterialStage;
  note?: string;        // free memo, e.g. delivered-room count during "delivering"
  deliveredRooms?: number[]; // room offsets (1..26) fully delivered
  ongoingRooms?: number[];   // room offsets (1..26) currently "on going to deliver"
  roomDetails?: RoomDelivery[]; // per-room pieces + memo captured during delivery
}

// ---- Material stock (site inventory) ----------------------------------------

/** One stocked material on site, e.g. cement, tile adhesive, metal furring. */
export interface MaterialStock {
  id: string;
  name: string;      // e.g. "Cement"
  unit: string;      // e.g. "bags", "pcs", "sheets"
  qty: number;       // current quantity on hand
  minQty: number;    // reorder level: at or below this is "low"
  note?: string;
  sort: number;      // display order
  updatedAt?: string;
}

/** A stock movement: positive delta = received (in), negative = used (out). */
export interface StockMove {
  id: string;
  stockId: string;
  date: string;      // YYYY-MM-DD
  delta: number;
  note?: string;
  createdAt?: string;
}

// ---- Room photos ------------------------------------------------------------

/**
 * A single photo attached to a physical room (floor + room number). Photos are
 * shared across screens (Unit Progress, Material Readiness): any screen that
 * shows a room can display and add its photos.
 */
export interface RoomPhoto {
  id: string;
  floor: number;     // 4..11
  room: number;      // e.g. 501
  url: string;       // public URL (or data URL for local/mock backends)
  caption?: string;  // optional short note
  createdAt: string; // ISO timestamp
}

// ---- Attendance photos -------------------------------------------------------
// A photo taken with the camera when a worker checks in / out, or starts /
// ends the 12:00–13:00 lunch break, or does overtime (17:00–18:00) / the night
// shift (18:00–20:00).
export type AttendancePhotoKind =
  | 'check_in' | 'check_out' | 'break_in' | 'break_out'
  | 'ot_in' | 'ot_out' | 'night_in' | 'night_out';

export interface AttendancePhoto {
  id: string;
  employeeId: string;
  date: string;       // work date YYYY-MM-DD
  kind: AttendancePhotoKind;
  url: string;        // public URL (or data URL for local/mock backends)
  takenAt: string;    // ISO timestamp
}

// ---- API contract ----------------------------------------------------------

export interface ApiError {
  error: string;
  detail?: string;
}
