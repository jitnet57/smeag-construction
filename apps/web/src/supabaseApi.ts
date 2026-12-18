// ============================================================================
// SUPABASE DATA LAYER  (static frontend + Supabase Postgres backend)
// ----------------------------------------------------------------------------
// Reads master data (crews, employees, pay periods, attendance, deductions,
// config) from Supabase and runs the SAME pure @brightem/engine calcPayslip in
// the browser. No separate API server: the Vercel-hosted static site talks to
// Supabase directly with the anon key. Behavior is identical to the Express API
// and the in-memory localApi — same engine, same period logic.
//
// Enable with VITE_USE_SUPABASE=1 and provide:
//   VITE_SUPABASE_URL       = https://<project>.supabase.co
//   VITE_SUPABASE_ANON_KEY  = <anon public key>
// ============================================================================
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { DEFAULT_CONFIG, isCustomPeriod, weeklyPeriodFor } from '@brightem/shared';
import type {
  Employee,
  Position,
  Crew,
  PayPeriod,
  AttendanceRecord,
  EmployeeDeductions,
  EmployeeSkill,
  Task,
  TaskAssignment,
  MaterialRequest,
  MaterialItem,
  UnitProgress,
  MaterialReadiness,
  MaterialStock,
  StockMove,
  RoomPhoto,
  PayslipResult,
  PayrollConfig,
  PayrollCalcInput,
  Holiday,
  PayDailyEntry,
} from '@brightem/shared';
import { calcPayslip } from '@brightem/engine';
import { applyExtras, extrasRange, type PayExtras } from './lib/payExtras';
import { INTENT_HEADER, offlineFetch, resolvePhotoUrl } from './offline';

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as
  | string
  | undefined;

let _client: SupabaseClient | null = null;
export function sb(): SupabaseClient {
  if (_client) return _client;
  if (!SUPABASE_URL || !SUPABASE_ANON_KEY) {
    throw new Error(
      'Supabase is not configured: set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY'
    );
  }
  _client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false },
    // Offline-first: cache reads, queue writes while the network is down.
    // Every request carries the app login token (x-app-token) so the database
    // can check who is writing (e.g. the 07:00 check-in rule). Queued offline
    // writes keep the header and replay as the same user.
    global: {
      fetch: (input, init = {}) => {
        const token = localStorage.getItem('brightem.session');
        if (!token) return offlineFetch(input, init);
        const headers = new Headers(init.headers);
        headers.set('x-app-token', token);
        return offlineFetch(input, { ...init, headers });
      },
    },
  });
  return _client;
}

// --- row <-> domain mappers (snake_case DB <-> camelCase domain) ------------
function toCrew(r: any): Crew {
  return { id: r.id, name: r.name, foreman: r.foreman ?? undefined };
}

function toEmployee(r: any): Employee {
  return {
    id: r.id,
    name: r.name,
    nickname: r.nickname ?? '',
    crewId: r.crew_id,
    position: r.position,
    ratePerDay: Number(r.rate_per_day),
    incentiveDailyRate:
      r.incentive_daily_rate == null ? undefined : Number(r.incentive_daily_rate),
    active: !!r.active,
    age: r.age == null ? undefined : Number(r.age),
    idNo: r.id_no ?? undefined,
    photoUrl: resolvePhotoUrl(r.photo_url ?? undefined),
    joinDate: r.join_date ?? undefined,
    sssNo: r.sss_no ?? undefined,
    canteenDebt: r.canteen_debt == null ? undefined : Number(r.canteen_debt),
    adjustment: r.adjustment == null ? undefined : Number(r.adjustment),
    adjustmentDeduction:
      r.adjustment_deduction == null ? undefined : Number(r.adjustment_deduction),
    sssDeduction: r.sss_deduction == null ? undefined : Number(r.sss_deduction),
    pagibigDeduction:
      r.pagibig_deduction == null ? undefined : Number(r.pagibig_deduction),
    philhealthDeduction:
      r.philhealth_deduction == null ? undefined : Number(r.philhealth_deduction),
    sssSalaryLoan: r.sss_salary_loan == null ? undefined : Number(r.sss_salary_loan),
    sssCalamityLoan: r.sss_calamity_loan == null ? undefined : Number(r.sss_calamity_loan),
    pagibigSalaryLoan: r.pagibig_salary_loan == null ? undefined : Number(r.pagibig_salary_loan),
    pagibigCalamityLoan: r.pagibig_calamity_loan == null ? undefined : Number(r.pagibig_calamity_loan),
    custom:
      r.custom_fields && typeof r.custom_fields === 'object' ? r.custom_fields : undefined,
  };
}

function toPeriod(r: any): PayPeriod {
  return {
    id: r.id,
    label: r.label,
    startDate: r.start_date,
    endDate: r.end_date,
    payDate: r.pay_date,
    status: r.status,
  };
}

function toAttendance(r: any): AttendanceRecord {
  return {
    employeeId: r.employee_id,
    date: r.date,
    status: r.status,
    amIn: r.am_in ?? null,
    amOut: r.am_out ?? null,
    pmIn: r.pm_in ?? null,
    pmOut: r.pm_out ?? null,
    breakIn: r.break_in == null ? null : Number(r.break_in),
    breakOut: r.break_out == null ? null : Number(r.break_out),
    otIn: r.ot_in == null ? null : Number(r.ot_in),
    otOut: r.ot_out == null ? null : Number(r.ot_out),
    nightIn: r.night_in == null ? null : Number(r.night_in),
    nightOut: r.night_out == null ? null : Number(r.night_out),
    otHours: r.ot_hours == null ? undefined : Number(r.ot_hours),
    nightHours: r.night_hours == null ? undefined : Number(r.night_hours),
    lateMinutes: r.late_minutes == null ? undefined : Number(r.late_minutes),
    holiday: r.holiday ?? null,
    isRestDay: r.is_rest_day ?? false,
    confirmed: r.confirmed ?? false,
    confirmedBy: r.confirmed_by ?? null,
    confirmedAt: r.confirmed_at ?? null,
    checkinGps: r.checkin_lat == null ? null
      : { lat: Number(r.checkin_lat), lng: Number(r.checkin_lng), acc: Number(r.checkin_acc), distM: r.checkin_dist_m == null ? null : Number(r.checkin_dist_m) },
    checkoutGps: r.checkout_lat == null ? null
      : { lat: Number(r.checkout_lat), lng: Number(r.checkout_lng), acc: Number(r.checkout_acc), distM: r.checkout_dist_m == null ? null : Number(r.checkout_dist_m) },
  };
}

function fromAttendance(rec: AttendanceRecord): Record<string, unknown> {
  // OT / night-shift times are only sent when set (or cleared), so saving a
  // plain row still works on a database without those columns yet.
  const extra: Record<string, unknown> = {};
  if (rec.otIn !== undefined) extra.ot_in = rec.otIn;
  if (rec.otOut !== undefined) extra.ot_out = rec.otOut;
  if (rec.nightIn !== undefined) extra.night_in = rec.nightIn;
  if (rec.nightOut !== undefined) extra.night_out = rec.nightOut;
  // confirmed_at is stamped by the database (trigger _attendance_confirm_stamp).
  if (rec.confirmedBy !== undefined) extra.confirmed_by = rec.confirmedBy;
  // Phone GPS of a check-in / check-out tap (the database checks the distance).
  const gps = (p: 'checkin' | 'checkout', g: AttendanceRecord['checkinGps']) => {
    if (!g) return;
    extra[`${p}_lat`] = g.lat;
    extra[`${p}_lng`] = g.lng;
    extra[`${p}_acc`] = g.acc;
    extra[`${p}_dist_m`] = g.distM ?? null;
  };
  gps('checkin', rec.checkinGps);
  gps('checkout', rec.checkoutGps);
  return {
    ...extra,
    employee_id: rec.employeeId,
    date: rec.date,
    status: rec.status,
    am_in: rec.amIn ?? null,
    am_out: rec.amOut ?? null,
    pm_in: rec.pmIn ?? null,
    pm_out: rec.pmOut ?? null,
    break_in: rec.breakIn ?? null,
    break_out: rec.breakOut ?? null,
    ot_hours: rec.otHours ?? null,
    night_hours: rec.nightHours ?? null,
    late_minutes: rec.lateMinutes ?? null,
    holiday: rec.holiday ?? null,
    is_rest_day: rec.isRestDay ?? false,
    confirmed: rec.confirmed ?? false,
  };
}

function toDeductions(r: any): EmployeeDeductions {
  return {
    cashAdvance: num(r.cash_advance),
    employeeLoan: num(r.employee_loan),
    sssSalaryLoan: num(r.sss_salary_loan),
    sssCalamityLoan: num(r.sss_calamity_loan),
    pagibigSalaryLoan: num(r.pagibig_salary_loan),
    pagibigCalamityLoan: num(r.pagibig_calamity_loan),
    serviceIncentiveLeave: num(r.service_incentive_leave),
    canteen: num(r.canteen),
    overpaid: num(r.overpaid),
    adjustments: num(r.adjustments),
  };
}
function num(v: unknown): number | undefined {
  return v == null ? undefined : Number(v);
}

// Merge the per-employee STANDING balances (canteen debt + adjustments, which
// live on the employee record and carry across periods) into the per-period
// manual deductions fed to the engine. The employee value wins when present so
// the running balance drives the payslip deduction.
function mergeStanding(
  base: EmployeeDeductions,
  emp: Employee
): EmployeeDeductions {
  return {
    ...base,
    canteen: emp.canteenDebt ?? base.canteen,
    adjustment: emp.adjustment ?? base.adjustment,
    adjustmentDeduction: emp.adjustmentDeduction ?? base.adjustmentDeduction,
    sssDeduction: emp.sssDeduction ?? base.sssDeduction,
    pagibigDeduction: emp.pagibigDeduction ?? base.pagibigDeduction,
    philhealthDeduction: emp.philhealthDeduction ?? base.philhealthDeduction,
    sssSalaryLoan: emp.sssSalaryLoan ?? base.sssSalaryLoan,
    sssCalamityLoan: emp.sssCalamityLoan ?? base.sssCalamityLoan,
    pagibigSalaryLoan: emp.pagibigSalaryLoan ?? base.pagibigSalaryLoan,
    pagibigCalamityLoan: emp.pagibigCalamityLoan ?? base.pagibigCalamityLoan,
  };
}

function toTask(r: any): Task {
  return {
    id: r.id,
    workDate: r.work_date,
    name: r.name,
    skillKey: r.skill_key,
    requiredManday: Number(r.required_manday) || 0,
    requiredHeadcount: Number(r.required_headcount) || 0,
    status: r.status,
    progress: r.progress ?? 'pending',
  };
}

function toMaterialItem(r: any): MaterialItem {
  return {
    name: r?.name ?? '',
    spec: r?.spec ?? '',
    quantity: Number(r?.quantity) || 0,
    unit: r?.unit ?? '',
    unitPrice: Number(r?.unitPrice) || 0,
    supplier: r?.supplier ?? '',
  };
}

function toMaterialRequest(r: any): MaterialRequest {
  return {
    id: r.id,
    requestNo: r.request_no ?? '',
    requestDate: r.request_date ?? '',
    requester: r.requester ?? '',
    site: r.site ?? '',
    neededBy: r.needed_by ?? '',
    taskId: r.task_id ?? undefined,
    status: r.status ?? 'requested',
    note: r.note ?? '',
    items: Array.isArray(r.items) ? r.items.map(toMaterialItem) : [],
  };
}

// --- query helpers ----------------------------------------------------------
async function fetchPeriods(): Promise<PayPeriod[]> {
  const { data, error } = await sb()
    .from('pay_periods')
    .select('*')
    .order('start_date', { ascending: false });
  if (error) throw error;
  // Start date / cut-off date periods made on Payroll are opened by id only.
  return (data ?? []).map(toPeriod).filter((p) => !isCustomPeriod(p));
}

async function periodById(id: string): Promise<PayPeriod | undefined> {
  const { data, error } = await sb()
    .from('pay_periods')
    .select('*')
    .eq('id', id)
    .maybeSingle();
  if (error) throw error;
  return data ? toPeriod(data) : undefined;
}

async function fetchConfig(): Promise<PayrollConfig> {
  const { data, error } = await sb()
    .from('config')
    .select('data')
    .eq('id', 1)
    .maybeSingle();
  if (error) throw error;
  return (data?.data as PayrollConfig) ?? JSON.parse(JSON.stringify(DEFAULT_CONFIG));
}

async function fetchDeductions(
  periodId: string
): Promise<Map<string, EmployeeDeductions>> {
  const { data, error } = await sb()
    .from('employee_deductions')
    .select('*')
    .eq('period_id', periodId);
  if (error) throw error;
  const map = new Map<string, EmployeeDeductions>();
  for (const r of data ?? []) map.set(r.employee_id, toDeductions(r));
  return map;
}

async function fetchHolidays(from?: string, to?: string): Promise<Holiday[]> {
  let q = sb().from('holidays').select('*').order('date', { ascending: true });
  if (from) q = q.gte('date', from);
  if (to) q = q.lte('date', to);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []).map((r: any) => ({ date: r.date, name: r.name ?? '', kind: r.kind }));
}

async function fetchDailyEntries(
  from: string,
  to: string,
  employeeId?: string
): Promise<PayDailyEntry[]> {
  let q = sb().from('pay_daily_entries').select('*').gte('date', from).lte('date', to);
  if (employeeId) q = q.eq('employee_id', employeeId);
  const { data, error } = await q;
  if (error) throw error;
  return (data ?? []).map((r: any) => ({
    employeeId: r.employee_id,
    date: r.date,
    otHours: r.ot_hours == null ? null : Number(r.ot_hours),
    canteen: r.canteen == null ? null : Number(r.canteen),
    canteenItems: Array.isArray(r.canteen_items) ? r.canteen_items.map(Number) : null,
  }));
}

async function fetchExtras(
  p: PayPeriod,
  config: PayrollConfig,
  employeeId?: string
): Promise<PayExtras> {
  const r = extrasRange(p, config);
  const [holidays, entries] = await Promise.all([
    fetchHolidays(p.startDate, p.endDate),
    fetchDailyEntries(r.from, r.to, employeeId),
  ]);
  return { holidays, entries };
}

function buildInput(
  employee: Employee,
  p: PayPeriod,
  attendance: AttendanceRecord[],
  deductions: EmployeeDeductions,
  config: PayrollConfig,
  extras: PayExtras
): PayrollCalcInput {
  const x = applyExtras(employee.id, p, attendance, mergeStanding(deductions, employee), config, extras);
  return {
    employee,
    period: p,
    attendance: x.attendance,
    deductions: x.deductions,
    config,
    extraOtHours: x.extraOtHours,
  };
}

// --- exported API (drop-in shape identical to network/local api) ------------
export const supabaseApi = {
  async getEmployees(): Promise<Employee[]> {
    const { data, error } = await sb()
      .from('employees')
      .select('*')
      .order('name', { ascending: true });
    if (error) throw error;
    return (data ?? []).map(toEmployee);
  },

  /**
   * Every crew's workers for the Attendance screen (id, name, crew, position;
   * no pay data), so team leaders can check in other crews too
   * (20261214_attendance_all_crews.sql).
   */
  async getAttendanceRoster(): Promise<Employee[]> {
    const { data, error } = await sb().rpc('app_attendance_roster');
    if (error) throw error;
    return ((data ?? []) as any[]).map((r) => ({
      id: r.id,
      name: r.name,
      nickname: r.nickname ?? '',
      crewId: r.crew_id,
      position: r.position,
      ratePerDay: 0,
      active: !!r.active,
    }));
  },

  async getCrews(): Promise<Crew[]> {
    const { data, error } = await sb()
      .from('crews')
      .select('*')
      .order('id', { ascending: true });
    if (error) throw error;
    return (data ?? []).map(toCrew);
  },

  // --- Crew management (Crews screen) ---------------------------------------
  async createCrew(input: { id: string; name: string; foreman?: string | null }): Promise<void> {
    const { error } = await sb()
      .from('crews')
      .insert({ id: input.id, name: input.name, foreman: input.foreman || null });
    if (error) throw error;
  },
  async updateCrew(id: string, patch: { name: string; foreman?: string | null }): Promise<void> {
    const { error } = await sb()
      .from('crews')
      .update({ name: patch.name, foreman: patch.foreman || null })
      .eq('id', id);
    if (error) throw error;
  },
  async deleteCrew(id: string): Promise<void> {
    const { error } = await sb().from('crews').delete().eq('id', id);
    if (error) throw error;
  },

  // Also opens this week's Friday–Thursday pay period (paid Saturday) the
  // first time anyone loads the app in a new week.
  async getPeriods(): Promise<PayPeriod[]> {
    const list = await fetchPeriods();
    const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila' }).format(new Date());
    if (list.some((p) => p.startDate <= today && today <= p.endDate)) return list;
    const p = weeklyPeriodFor(today);
    const { error } = await sb()
      .from('pay_periods')
      .upsert(
        { id: p.id, label: p.label, start_date: p.startDate, end_date: p.endDate, pay_date: p.payDate, status: p.status },
        { onConflict: 'id', ignoreDuplicates: true }
      );
    if (error) return list; // offline / not allowed: keep what we have
    return fetchPeriods();
  },

  /** Opens (if missing) the given pay week, or start / cut-off period, and returns the stored row. */
  async ensurePeriod(p: PayPeriod): Promise<PayPeriod> {
    const { error } = await sb()
      .from('pay_periods')
      .upsert(
        { id: p.id, label: p.label, start_date: p.startDate, end_date: p.endDate, pay_date: p.payDate, status: p.status },
        { onConflict: 'id', ignoreDuplicates: true }
      );
    if (error) throw error;
    return (await periodById(p.id)) ?? p;
  },

  /** Attendance rows dated from..to (inclusive), any pay week. */
  async getAttendanceRange(from: string, to: string): Promise<AttendanceRecord[]> {
    const { data, error } = await sb()
      .from('attendance')
      .select('*')
      .gte('date', from)
      .lte('date', to)
      .order('date', { ascending: true });
    if (error) throw error;
    return (data ?? []).map(toAttendance);
  },

  async getAttendance(period: string): Promise<AttendanceRecord[]> {
    const p = await periodById(period);
    if (!p) return [];
    const { data, error } = await sb()
      .from('attendance')
      .select('*')
      .gte('date', p.startDate)
      .lte('date', p.endDate)
      .order('date', { ascending: true });
    if (error) throw error;
    return (data ?? []).map(toAttendance);
  },

  /**
   * Upsert attendance rows. Rows already confirmed on the server are never
   * overwritten (see dropConfirmedAttendance in offline.ts) unless `unlock`
   * is set — the admin's explicit "unlock confirmed rows" action — or
   * `lockedPartial` (lunch times / a first check-out on a confirmed day, which
   * the database trigger allows and checks).
   */
  async updateAttendance(
    records: AttendanceRecord[],
    opts?: { unlock?: boolean; lockedPartial?: boolean }
  ): Promise<void> {
    if (!records.length) return;
    const rows = records.map(fromAttendance);
    let q = sb().from('attendance').upsert(rows, { onConflict: 'employee_id,date' });
    if (opts?.unlock) q = q.setHeader(INTENT_HEADER, 'unlock');
    else if (opts?.lockedPartial) q = q.setHeader(INTENT_HEADER, 'locked-partial');
    const { error } = await q;
    if (error) throw error;
  },

  async getPayroll(period: string): Promise<PayslipResult[]> {
    const p = await periodById(period);
    if (!p) return [];
    const [employees, config, deductions] = await Promise.all([
      this.getEmployees(),
      fetchConfig(),
      fetchDeductions(period),
    ]);
    // all attendance for the period, grouped by employee
    const { data, error } = await sb()
      .from('attendance')
      .select('*')
      .gte('date', p.startDate)
      .lte('date', p.endDate);
    if (error) throw error;
    const byEmp = new Map<string, AttendanceRecord[]>();
    for (const r of data ?? []) {
      const rec = toAttendance(r);
      const arr = byEmp.get(rec.employeeId) ?? [];
      arr.push(rec);
      byEmp.set(rec.employeeId, arr);
    }
    // Archived workers are still paid for the days they worked in this period.
    const active = employees.filter((e) => e.active || byEmp.has(e.id));
    const extras = await fetchExtras(p, config);
    return active.map((employee) =>
      calcPayslip(
        buildInput(
          employee,
          p,
          (byEmp.get(employee.id) ?? []).sort((a, b) => a.date.localeCompare(b.date)),
          deductions.get(employee.id) ?? {},
          config,
          extras
        )
      )
    );
  },

  async getPayslip(employeeId: string, period: string): Promise<PayslipResult> {
    const p = await periodById(period);
    const empty: PayslipResult = {
      employeeId,
      periodId: period,
      earnings: [],
      grossPay: 0,
      deductions: [],
      totalDeductions: 0,
      netPay: 0,
      workedDays: 0,
      absentDays: 0,
    };
    if (!p) return empty;
    const [{ data: empRow, error: empErr }, config, deductions] =
      await Promise.all([
        sb().from('employees').select('*').eq('id', employeeId).maybeSingle(),
        fetchConfig(),
        fetchDeductions(period),
      ]);
    if (empErr) throw empErr;
    if (!empRow) return empty;
    const { data: att, error: attErr } = await sb()
      .from('attendance')
      .select('*')
      .eq('employee_id', employeeId)
      .gte('date', p.startDate)
      .lte('date', p.endDate)
      .order('date', { ascending: true });
    if (attErr) throw attErr;
    const employee = toEmployee(empRow);
    const extras = await fetchExtras(p, config, employeeId);
    return calcPayslip(
      buildInput(
        employee,
        p,
        (att ?? []).map(toAttendance),
        deductions.get(employeeId) ?? {},
        config,
        extras
      )
    );
  },

  async getConfig(): Promise<PayrollConfig> {
    return fetchConfig();
  },

  // --- OT · Canteen · Holidays (admin / manager) ---------------------------
  async getHolidays(): Promise<Holiday[]> {
    return fetchHolidays();
  },

  async saveHoliday(h: Holiday): Promise<void> {
    const { error } = await sb()
      .from('holidays')
      .upsert({ date: h.date, name: h.name, kind: h.kind }, { onConflict: 'date' });
    if (error) throw error;
  },

  async deleteHoliday(date: string): Promise<void> {
    const { error } = await sb().from('holidays').delete().eq('date', date);
    if (error) throw error;
  },

  async getDailyEntries(from: string, to: string): Promise<PayDailyEntry[]> {
    return fetchDailyEntries(from, to);
  },

  /** Upsert entries; an entry with neither OT nor canteen is deleted. */
  async saveDailyEntries(entries: PayDailyEntry[]): Promise<void> {
    const keep = entries.filter((e) => e.otHours != null || e.canteen != null);
    const drop = entries.filter((e) => e.otHours == null && e.canteen == null);
    if (keep.length) {
      const rows = keep.map((e) => ({
        employee_id: e.employeeId,
        date: e.date,
        ot_hours: e.otHours ?? null,
        canteen: e.canteen ?? null,
        canteen_items: e.canteenItems?.length ? e.canteenItems : null,
      }));
      const upsert = (r: object[]) =>
        sb().from('pay_daily_entries').upsert(r, { onConflict: 'employee_id,date' });
      let { error } = await upsert(rows);
      // DB without 20261204_canteen_items.sql: keep saving the day totals
      if (error && /canteen_items/.test(error.message ?? '')) {
        ({ error } = await upsert(rows.map(({ canteen_items: _, ...r }) => r)));
      }
      if (error) throw error;
    }
    for (const e of drop) {
      const { error } = await sb()
        .from('pay_daily_entries')
        .delete()
        .eq('employee_id', e.employeeId)
        .eq('date', e.date);
      if (error) throw error;
    }
  },

  async updateConfig(next: PayrollConfig): Promise<void> {
    const { error } = await sb()
      .from('config')
      .upsert({ id: 1, data: next }, { onConflict: 'id' });
    if (error) throw error;
  },

  async getEmployeeSkills(): Promise<EmployeeSkill[]> {
    const { data, error } = await sb()
      .from('employee_skills')
      .select('employee_id, skill_key, level');
    if (error) throw error;
    return (data ?? []).map((r: any) => ({
      employeeId: r.employee_id,
      skillKey: r.skill_key,
      level: Number(r.level) || 0,
    }));
  },

  async saveEmployeeSkills(skills: EmployeeSkill[]): Promise<void> {
    if (!skills.length) return;
    const rows = skills.map((s) => ({
      employee_id: s.employeeId,
      skill_key: s.skillKey,
      level: s.level,
      updated_at: new Date().toISOString(),
    }));
    const { error } = await sb()
      .from('employee_skills')
      .upsert(rows, { onConflict: 'employee_id,skill_key' });
    if (error) throw error;
  },

  async getTasks(date: string): Promise<Task[]> {
    const { data, error } = await sb()
      .from('tasks')
      .select('*')
      .eq('work_date', date)
      .order('created_at', { ascending: true });
    if (error) throw error;
    return (data ?? []).map(toTask);
  },

  async saveTask(task: Task): Promise<Task> {
    const row: any = {
      work_date: task.workDate,
      name: task.name,
      skill_key: task.skillKey,
      required_manday: task.requiredManday,
      required_headcount: task.requiredHeadcount,
      status: task.status,
      progress: task.progress ?? 'pending',
    };
    if (task.id) row.id = task.id;
    const { data, error } = await sb()
      .from('tasks')
      .upsert(row)
      .select('*')
      .single();
    if (error) throw error;
    return toTask(data);
  },

  async deleteTask(id: string): Promise<void> {
    const { error } = await sb().from('tasks').delete().eq('id', id);
    if (error) throw error;
  },

  async getAssignments(date: string): Promise<TaskAssignment[]> {
    const { data, error } = await sb()
      .from('task_assignments')
      .select('task_id, employee_id, work_date')
      .eq('work_date', date);
    if (error) throw error;
    return (data ?? []).map((r: any) => ({
      taskId: r.task_id,
      employeeId: r.employee_id,
      workDate: r.work_date,
    }));
  },

  async saveAssignments(date: string, rows: TaskAssignment[]): Promise<void> {
    // Replace all assignments for the given work day.
    const del = await sb().from('task_assignments').delete().eq('work_date', date);
    if (del.error) throw del.error;
    if (!rows.length) return;
    const insert = rows.map((r) => ({
      task_id: r.taskId,
      employee_id: r.employeeId,
      work_date: r.workDate,
    }));
    const { error } = await sb().from('task_assignments').insert(insert);
    if (error) throw error;
  },

  async getMaterialRequests(): Promise<MaterialRequest[]> {
    const { data, error } = await sb()
      .from('material_requests')
      .select('*')
      .order('request_date', { ascending: false })
      .order('created_at', { ascending: false });
    if (error) throw error;
    return (data ?? []).map(toMaterialRequest);
  },

  async saveMaterialRequest(req: MaterialRequest): Promise<MaterialRequest> {
    const row: any = {
      request_no: req.requestNo || null,
      request_date: req.requestDate || null,
      requester: req.requester || null,
      site: req.site || null,
      needed_by: req.neededBy || null,
      task_id: req.taskId || null,
      status: req.status,
      note: req.note || null,
      items: req.items ?? [],
    };
    if (req.id) row.id = req.id;
    const { data, error } = await sb()
      .from('material_requests')
      .upsert(row)
      .select('*')
      .single();
    if (error) throw error;
    return toMaterialRequest(data);
  },

  async deleteMaterialRequest(id: string): Promise<void> {
    const { error } = await sb().from('material_requests').delete().eq('id', id);
    if (error) throw error;
  },

  async getUnitProgress(floor: number): Promise<UnitProgress[]> {
    const { data, error } = await sb()
      .from('unit_progress')
      .select('floor, room, work_item, status')
      .eq('floor', floor);
    if (error) throw error;
    return (data ?? []).map((r: any) => ({
      floor: Number(r.floor),
      room: Number(r.room),
      workItem: r.work_item,
      status: r.status,
    }));
  },

  async saveUnitProgress(entry: UnitProgress): Promise<void> {
    const { error } = await sb()
      .from('unit_progress')
      .upsert(
        {
          floor: entry.floor,
          room: entry.room,
          work_item: entry.workItem,
          status: entry.status,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'floor,room,work_item' }
      );
    if (error) throw error;
  },

  async getMaterialReadiness(floor: number): Promise<MaterialReadiness[]> {
    const { data, error } = await sb()
      .from('material_readiness')
      .select('floor, material, stage, note, delivered_rooms, ongoing_rooms, room_details')
      .eq('floor', floor);
    if (error) throw error;
    return (data ?? []).map((r: any) => ({
      floor: Number(r.floor),
      material: r.material,
      stage: r.stage,
      note: r.note ?? '',
      deliveredRooms: (r.delivered_rooms ?? []).map((n: any) => Number(n)),
      ongoingRooms: (r.ongoing_rooms ?? []).map((n: any) => Number(n)),
      roomDetails: (r.room_details ?? []).map((d: any) => ({
        room: Number(d.room),
        pieces: Number(d.pieces) || 0,
        memo: d.memo ?? undefined,
      })),
    }));
  },

  async saveMaterialReadiness(entry: MaterialReadiness): Promise<void> {
    const { error } = await sb()
      .from('material_readiness')
      .upsert(
        {
          floor: entry.floor,
          material: entry.material,
          stage: entry.stage,
          note: entry.note ?? null,
          delivered_rooms: entry.deliveredRooms ?? [],
          ongoing_rooms: entry.ongoingRooms ?? [],
          room_details: entry.roomDetails ?? [],
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'floor,material' }
      );
    if (error) throw error;
  },

  // --- Material stock ---------------------------------------------------------
  async getMaterialStock(): Promise<MaterialStock[]> {
    const { data, error } = await sb()
      .from('material_stock')
      .select('*')
      .order('sort', { ascending: true })
      .order('name', { ascending: true });
    if (error) throw error;
    return (data ?? []).map((r: any) => ({
      id: r.id,
      name: r.name ?? '',
      unit: r.unit ?? '',
      qty: Number(r.qty) || 0,
      minQty: Number(r.min_qty) || 0,
      note: r.note ?? '',
      sort: Number(r.sort) || 0,
      updatedAt: r.updated_at ?? undefined,
    }));
  },

  async saveMaterialStock(item: MaterialStock): Promise<void> {
    const { error } = await sb()
      .from('material_stock')
      .upsert({
        id: item.id,
        name: item.name,
        unit: item.unit,
        qty: item.qty,
        min_qty: item.minQty,
        note: item.note || null,
        sort: item.sort,
        updated_at: new Date().toISOString(),
      });
    if (error) throw error;
  },

  async deleteMaterialStock(id: string): Promise<void> {
    const { error } = await sb().from('material_stock').delete().eq('id', id);
    if (error) throw error;
  },

  async getStockMoves(): Promise<StockMove[]> {
    const { data, error } = await sb()
      .from('material_stock_moves')
      .select('*')
      .order('date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw error;
    return (data ?? []).map((r: any) => ({
      id: r.id,
      stockId: r.stock_id,
      date: r.date ?? '',
      delta: Number(r.delta) || 0,
      note: r.note ?? '',
      createdAt: r.created_at ?? undefined,
    }));
  },

  async addStockMove(move: StockMove): Promise<void> {
    const { error } = await sb()
      .from('material_stock_moves')
      .insert({
        id: move.id,
        stock_id: move.stockId,
        date: move.date,
        delta: move.delta,
        note: move.note || null,
      });
    if (error) throw error;
  },

  // --- Room photos (stored in the 'room-photos' storage bucket) -------------
  async getRoomPhotos(floor: number, room: number): Promise<RoomPhoto[]> {
    const { data, error } = await sb()
      .from('room_photos')
      .select('id, floor, room, path, caption, created_at')
      .eq('floor', floor)
      .eq('room', room)
      .order('created_at', { ascending: false });
    if (error) throw error;
    const bucket = sb().storage.from('room-photos');
    return (data ?? []).map((r: any) => ({
      id: r.id,
      floor: Number(r.floor),
      room: Number(r.room),
      url: resolvePhotoUrl(bucket.getPublicUrl(r.path).data.publicUrl),
      caption: r.caption ?? undefined,
      createdAt: r.created_at,
    }));
  },

  async addRoomPhoto(floor: number, room: number, file: File): Promise<RoomPhoto> {
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    const path = `${floor}/${room}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const bucket = sb().storage.from('room-photos');
    const up = await bucket.upload(path, file, {
      contentType: file.type || 'image/jpeg',
      upsert: false,
    });
    if (up.error) throw up.error;
    const { data, error } = await sb()
      .from('room_photos')
      .insert({ floor, room, path })
      .select('id, floor, room, path, caption, created_at')
      .single();
    if (error) throw error;
    return {
      id: data.id,
      floor: Number(data.floor),
      room: Number(data.room),
      url: resolvePhotoUrl(bucket.getPublicUrl(data.path).data.publicUrl),
      caption: data.caption ?? undefined,
      createdAt: data.created_at,
    };
  },

  async deleteRoomPhoto(id: string): Promise<void> {
    // The file stays in storage while the photo sits in the trash bin
    // (20261215_trash_bin.sql); purgeTrash() removes it for good.
    const del = await sb().from('room_photos').delete().eq('id', id);
    if (del.error) throw del.error;
  },

  // --- Create a new worker --------------------------------------------------
  async createEmployee(input: {
    name: string;
    nickname?: string;
    crewId: string;
    position: Position;
    ratePerDay: number;
    incentiveDailyRate?: number | null;
    age?: number | null;
    idNo?: string | null;
    joinDate?: string | null;
    sssNo?: string | null;
    canteenDebt?: number | null;
    adjustment?: number | null;
    adjustmentDeduction?: number | null;
    sssDeduction?: number | null;
    pagibigDeduction?: number | null;
    philhealthDeduction?: number | null;
    sssSalaryLoan?: number | null;
    sssCalamityLoan?: number | null;
    pagibigSalaryLoan?: number | null;
    pagibigCalamityLoan?: number | null;
    custom?: Record<string, string>;
  }): Promise<Employee> {
    const base =
      input.name
        .toLowerCase()
        .trim()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || 'worker';
    const id = `${base}-${Date.now().toString(36).slice(-4)}`;
    const row = {
      id,
      name: input.name.trim(),
      nickname: input.nickname?.trim() || null,
      crew_id: input.crewId,
      position: input.position,
      rate_per_day: input.ratePerDay,
      incentive_daily_rate: input.incentiveDailyRate ?? null,
      active: true,
      age: input.age ?? null,
      id_no: input.idNo?.trim() || null,
      join_date: input.joinDate || null,
      sss_no: input.sssNo?.trim() || null,
      canteen_debt: input.canteenDebt ?? 0,
      adjustment: input.adjustment ?? 0,
      adjustment_deduction: input.adjustmentDeduction ?? 0,
      sss_deduction: input.sssDeduction ?? 0,
      pagibig_deduction: input.pagibigDeduction ?? 0,
      philhealth_deduction: input.philhealthDeduction ?? 0,
      sss_salary_loan: input.sssSalaryLoan ?? 0,
      sss_calamity_loan: input.sssCalamityLoan ?? 0,
      pagibig_salary_loan: input.pagibigSalaryLoan ?? 0,
      pagibig_calamity_loan: input.pagibigCalamityLoan ?? 0,
      // Only sent when there are custom values (needs the custom_fields column).
      ...(input.custom && Object.keys(input.custom).length
        ? { custom_fields: input.custom }
        : {}),
    };
    const { data, error } = await sb()
      .from('employees')
      .insert(row)
      .select()
      .single();
    if (error) throw error;
    return toEmployee(data);
  },

  // --- Update an existing worker (all editable fields) ----------------------
  async updateEmployee(
    employeeId: string,
    patch: {
      name?: string;
      nickname?: string | null;
      crewId?: string;
      position?: Position;
      ratePerDay?: number;
      incentiveDailyRate?: number | null;
      age?: number | null;
      idNo?: string | null;
      joinDate?: string | null;
      sssNo?: string | null;
      canteenDebt?: number | null;
      adjustment?: number | null;
      adjustmentDeduction?: number | null;
      sssDeduction?: number | null;
      pagibigDeduction?: number | null;
      philhealthDeduction?: number | null;
      sssSalaryLoan?: number | null;
      sssCalamityLoan?: number | null;
      pagibigSalaryLoan?: number | null;
      pagibigCalamityLoan?: number | null;
      custom?: Record<string, string>;
      active?: boolean;
    }
  ): Promise<Employee> {
    const row: any = {};
    if (patch.name !== undefined) row.name = patch.name.trim();
    if (patch.nickname !== undefined) row.nickname = patch.nickname?.trim() || null;
    if (patch.crewId !== undefined) row.crew_id = patch.crewId;
    if (patch.position !== undefined) row.position = patch.position;
    if (patch.ratePerDay !== undefined) row.rate_per_day = patch.ratePerDay;
    if (patch.incentiveDailyRate !== undefined)
      row.incentive_daily_rate = patch.incentiveDailyRate ?? null;
    if (patch.age !== undefined) row.age = patch.age ?? null;
    if (patch.idNo !== undefined) row.id_no = patch.idNo?.trim() || null;
    if (patch.joinDate !== undefined) row.join_date = patch.joinDate || null;
    if (patch.sssNo !== undefined) row.sss_no = patch.sssNo?.trim() || null;
    if (patch.canteenDebt !== undefined) row.canteen_debt = patch.canteenDebt ?? 0;
    if (patch.adjustment !== undefined) row.adjustment = patch.adjustment ?? 0;
    if (patch.adjustmentDeduction !== undefined)
      row.adjustment_deduction = patch.adjustmentDeduction ?? 0;
    if (patch.sssDeduction !== undefined)
      row.sss_deduction = patch.sssDeduction ?? 0;
    if (patch.pagibigDeduction !== undefined)
      row.pagibig_deduction = patch.pagibigDeduction ?? 0;
    if (patch.philhealthDeduction !== undefined)
      row.philhealth_deduction = patch.philhealthDeduction ?? 0;
    if (patch.sssSalaryLoan !== undefined) row.sss_salary_loan = patch.sssSalaryLoan ?? 0;
    if (patch.sssCalamityLoan !== undefined) row.sss_calamity_loan = patch.sssCalamityLoan ?? 0;
    if (patch.pagibigSalaryLoan !== undefined) row.pagibig_salary_loan = patch.pagibigSalaryLoan ?? 0;
    if (patch.pagibigCalamityLoan !== undefined) row.pagibig_calamity_loan = patch.pagibigCalamityLoan ?? 0;
    if (patch.custom !== undefined) row.custom_fields = patch.custom;
    if (patch.active !== undefined) row.active = patch.active;
    const { data, error } = await sb()
      .from('employees')
      .update(row)
      .eq('id', employeeId)
      .select()
      .single();
    if (error) throw error;
    return toEmployee(data);
  },

  // --- Employee ID info (age / id number / photo) ---------------------------
  async updateEmployeeInfo(
    employeeId: string,
    patch: { age?: number | null; idNo?: string | null }
  ): Promise<void> {
    const row: any = {};
    if ('age' in patch) row.age = patch.age ?? null;
    if ('idNo' in patch) row.id_no = patch.idNo ?? null;
    if (!Object.keys(row).length) return;
    const { error } = await sb().from('employees').update(row).eq('id', employeeId);
    if (error) throw error;
  },

  async uploadEmployeePhoto(employeeId: string, file: File): Promise<string> {
    const ext = (file.name.split('.').pop() || 'jpg').toLowerCase();
    const path = `employees/${employeeId}/${Date.now()}-${Math.random()
      .toString(36)
      .slice(2, 8)}.${ext}`;
    const bucket = sb().storage.from('room-photos');
    const up = await bucket.upload(path, file, {
      contentType: file.type || 'image/jpeg',
      upsert: false,
    });
    if (up.error) throw up.error;
    const url = bucket.getPublicUrl(path).data.publicUrl;
    const { error } = await sb()
      .from('employees')
      .update({ photo_url: url })
      .eq('id', employeeId);
    if (error) throw error;
    return resolvePhotoUrl(url);
  },
  async deleteEmployee(employeeId: string): Promise<void> {
    // With the trash bin (20261215_trash_bin.sql) one DELETE is enough: the
    // trigger saves the worker with their attendance, deductions, skills … and
    // removes the rows that don't cascade. Without it the attendance foreign
    // key refuses (23503) and the child rows are removed here first.
    const first = await sb().from('employees').delete().eq('id', employeeId);
    if (!first.error) return;
    if (first.error.code !== '23503') throw first.error;
    const delAtt = await sb().from('attendance').delete().eq('employee_id', employeeId);
    if (delAtt.error) throw delAtt.error;
    const delDed = await sb()
      .from('employee_deductions')
      .delete()
      .eq('employee_id', employeeId);
    if (delDed.error) throw delDed.error;
    const { error } = await sb().from('employees').delete().eq('id', employeeId);
    if (error) throw error;
  },

  // --- Trash bin (20261215_trash_bin.sql; admin / manager) ------------------
  async getTrash(): Promise<TrashItem[]> {
    const { data, error } = await sb().rpc('app_trash_list');
    if (error) throw error;
    return (data ?? []).map((r: any) => ({
      id: Number(r.id),
      table: r.table_name,
      label: r.label ?? '',
      deletedBy: r.deleted_by ?? '',
      deletedAt: r.deleted_at,
      childCount: Number(r.child_count) || 0,
    }));
  },

  /** Turn the attendance GPS check off (true) / on (false) for today. */
  async setGpsUnlock(unlock: boolean): Promise<void> {
    const { error } = await sb().rpc('app_set_gps_unlock', { p_unlock: unlock });
    if (error) throw error;
  },

  async restoreTrash(id: number): Promise<void> {
    const { error } = await sb().rpc('app_trash_restore', { p_id: id });
    if (error) throw error;
  },

  /** Delete one item for good (no id = empty the bin), with its photo files. */
  async purgeTrash(id?: number): Promise<void> {
    const { data, error } = await sb().rpc('app_trash_purge', { p_id: id ?? null });
    if (error) throw error;
    const paths = ((data ?? []) as (string | null)[]).filter((p): p is string => !!p);
    if (paths.length) await sb().storage.from('room-photos').remove(paths);
  },
};

export interface TrashItem {
  id: number;
  /** Source table: employees, tasks, material_requests, material_stock, room_photos, holidays */
  table: string;
  label: string;
  deletedBy: string;
  deletedAt: string;
  /** Related rows saved with it (attendance, skills, stock moves …) */
  childCount: number;
}

export type SupabaseApi = typeof supabaseApi;
