// ============================================================================
// BROWSER DATA LAYER (static / serverless-free deployment)
// ----------------------------------------------------------------------------
// Mirrors apps/api/src/db.ts (seedIfEmpty + getters) entirely in memory and
// runs the SAME pure @brightem/engine calcPayslip in the browser, so the app
// can be deployed as a fully static site with no backend, no SQLite. Behavior
// is identical to the API: same seed, same period derivation, same engine.
// Attendance/config edits persist for the browser session (in memory).
// ============================================================================
import { DEFAULT_CONFIG } from '@brightem/shared';
import type {
  Employee,
  Crew,
  PayPeriod,
  AttendanceRecord,
  EmployeeDeductions,
  EmployeeSkill,
  Task,
  TaskAssignment,
  MaterialRequest,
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
import { applyExtras } from './lib/payExtras';
import seed from './seed.json';

// --- helpers (mirror db.ts) -------------------------------------------------
function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

const incentiveByPosition: Record<string, number> = {
  SKILLED: 82,
  ELECTRICIAN: 82,
  LABOR: 65,
  HOUSEKEEPING: 49,
  SECURITY: 49,
};

interface SeedEmployee {
  name: string;
  nickname?: string;
  crew: string;
  position: string;
  rate: number;
  incentiveDailyRate?: number;
  attendance?:
    | Record<string, string>
    | Array<{
        date: string;
        status: string;
        otHours?: number;
        nightHours?: number;
        lateMinutes?: number;
        holiday?: string;
        isRestDay?: boolean;
      }>;
}

interface SeedShape {
  period?: string;
  startDate?: string;
  endDate?: string;
  payDate?: string;
  crews: string[];
  employees: SeedEmployee[];
}

const S = seed as unknown as SeedShape;

// --- build in-memory state (mirror seedIfEmpty) -----------------------------
const crews: Crew[] = S.crews
  .map((name) => ({ id: name.toUpperCase(), name, foreman: undefined }))
  .sort((a, b) => a.id.localeCompare(b.id));

const employees: Employee[] = S.employees
  .map((emp) => {
    const incentive =
      emp.incentiveDailyRate ?? incentiveByPosition[emp.position] ?? undefined;
    return {
      id: slugify(emp.name),
      name: emp.name,
      nickname: emp.nickname || '',
      crewId: emp.crew.toUpperCase(),
      position: emp.position as Employee['position'],
      ratePerDay: emp.rate,
      incentiveDailyRate: incentive,
      active: true,
    } as Employee;
  })
  .sort((a, b) => a.name.localeCompare(b.name));

// attendance store (flat array), keyed logically by employeeId+date
let attendance: AttendanceRecord[] = [];
const allDates: string[] = [];
for (const emp of S.employees) {
  const empId = slugify(emp.name);
  const recs = Array.isArray(emp.attendance)
    ? emp.attendance
    : Object.entries(emp.attendance || {}).map(([date, status]) => ({
        date,
        status: status as string,
      }));
  for (const rec of recs) {
    if (rec?.date) allDates.push(rec.date);
    attendance.push({
      employeeId: empId,
      date: rec.date,
      status: rec.status as AttendanceRecord['status'],
      otHours: (rec as any).otHours ?? undefined,
      nightHours: (rec as any).nightHours ?? undefined,
      lateMinutes: (rec as any).lateMinutes ?? undefined,
      holiday: (rec as any).holiday ?? undefined,
      isRestDay: (rec as any).isRestDay ?? false,
    });
  }
}
allDates.sort();

const startDate = S.startDate || allDates[0] || '2026-06-19';
const endDate = S.endDate || allDates[allDates.length - 1] || '2026-06-25';
const payDate = S.payDate || startDate;
const label = S.period || `${startDate}..${endDate}`;
const periodId =
  label
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || 'PERIOD';

const periods: PayPeriod[] = [
  {
    id: periodId,
    label,
    startDate,
    endDate,
    payDate,
    status: 'open',
  },
];

const deductionsByKey = new Map<string, EmployeeDeductions>();
const skills = new Map<string, EmployeeSkill>(); // key: `${employeeId}::${skillKey}`
const tasks = new Map<string, Task>(); // key: task.id
let assignments: TaskAssignment[] = [];
let taskSeq = 1;
const materialRequests = new Map<string, MaterialRequest>(); // key: id
let materialSeq = 1;
// key: `${floor}-${room}-${workItem}` -> UnitProgress
const unitProgress = new Map<string, UnitProgress>();

// key: `${floor}-${material}` -> MaterialReadiness
const materialReadiness = new Map<string, MaterialReadiness>();
const materialStock = new Map<string, MaterialStock>(); // key: id
let stockMoves: StockMove[] = [];
const roomPhotos = new Map<string, RoomPhoto>();
let roomPhotoSeq = 1;
let config: PayrollConfig = JSON.parse(JSON.stringify(DEFAULT_CONFIG));

const holidays = new Map<string, Holiday>(); // key: date
const dailyEntries = new Map<string, PayDailyEntry>(); // key: `${employeeId}|${date}`

function calcInput(employee: Employee, p: PayPeriod): PayrollCalcInput {
  const x = applyExtras(
    employee.id,
    p,
    employeeAttendance(employee.id, p.id),
    mergeStanding(deductionsByKey.get(`${employee.id}|${p.id}`) || {}, employee),
    config,
    { holidays: [...holidays.values()], entries: [...dailyEntries.values()] }
  );
  return {
    employee,
    period: p,
    attendance: x.attendance,
    deductions: x.deductions,
    config,
    extraOtHours: x.extraOtHours,
  };
}

// --- query helpers ----------------------------------------------------------
function periodById(id: string): PayPeriod | undefined {
  return periods.find((p) => p.id === id);
}

// Merge per-employee STANDING balances (canteen debt + adjustments) into the
// per-period manual deductions fed to the engine. Employee value wins.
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

function attendanceForPeriod(periodIdArg: string): AttendanceRecord[] {
  const p = periodById(periodIdArg);
  if (!p) return [];
  return attendance
    .filter((r) => r.date >= p.startDate && r.date <= p.endDate)
    .sort((a, b) =>
      a.date === b.date
        ? a.employeeId.localeCompare(b.employeeId)
        : a.date.localeCompare(b.date)
    );
}

function employeeAttendance(
  employeeId: string,
  periodIdArg: string
): AttendanceRecord[] {
  const p = periodById(periodIdArg);
  if (!p) return [];
  return attendance
    .filter(
      (r) =>
        r.employeeId === employeeId &&
        r.date >= p.startDate &&
        r.date <= p.endDate
    )
    .sort((a, b) => a.date.localeCompare(b.date));
}

// --- exported API (drop-in shape identical to network api) ------------------
export const localApi = {
  async getEmployees(): Promise<Employee[]> {
    return employees;
  },
  async getCrews(): Promise<Crew[]> {
    return crews;
  },
  async getPeriods(): Promise<PayPeriod[]> {
    return periods;
  },
  async getAttendance(period: string): Promise<AttendanceRecord[]> {
    return attendanceForPeriod(period);
  },
  async getAttendanceRange(from: string, to: string): Promise<AttendanceRecord[]> {
    return attendance
      .filter((r) => r.date >= from && r.date <= to)
      .sort((a, b) => a.date.localeCompare(b.date));
  },
  async updateAttendance(records: AttendanceRecord[], opts?: { unlock?: boolean; lockedPartial?: boolean }): Promise<void> {
    for (const rec of records) {
      const idx = attendance.findIndex(
        (r) => r.employeeId === rec.employeeId && r.date === rec.date
      );
      // A confirmed row is locked: only its confirmed flag may change (unlock),
      // plus — like the server — the lunch times and a first check-out.
      if (idx >= 0 && attendance[idx].confirmed) {
        if (opts?.lockedPartial) {
          const cur = attendance[idx];
          attendance[idx] = {
            ...cur,
            breakIn: rec.breakIn ?? cur.breakIn,
            breakOut: rec.breakOut ?? cur.breakOut,
            pmOut: cur.pmOut ?? rec.pmOut ?? null,
          };
        } else if (!rec.confirmed) attendance[idx] = { ...attendance[idx], confirmed: false };
      } else if (idx >= 0) attendance[idx] = { ...attendance[idx], ...rec };
      else attendance.push({ ...rec });
    }
  },
  async getPayroll(period: string): Promise<PayslipResult[]> {
    const p = periodById(period);
    if (!p) return [];
    const out: PayslipResult[] = [];
    for (const employee of employees.filter((e) => e.active)) {
      out.push(calcPayslip(calcInput(employee, p)));
    }
    return out;
  },
  async getPayslip(
    employeeId: string,
    period: string
  ): Promise<PayslipResult> {
    const employee = employees.find((e) => e.id === employeeId);
    const p = periodById(period);
    if (!employee || !p) {
      return {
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
    }
    return calcPayslip(calcInput(employee, p));
  },
  async getConfig(): Promise<PayrollConfig> {
    return config;
  },
  async updateConfig(next: PayrollConfig): Promise<void> {
    config = next;
  },
  async getHolidays(): Promise<Holiday[]> {
    return [...holidays.values()].sort((a, b) => a.date.localeCompare(b.date));
  },
  async saveHoliday(h: Holiday): Promise<void> {
    holidays.set(h.date, { ...h });
  },
  async deleteHoliday(date: string): Promise<void> {
    holidays.delete(date);
  },
  async getDailyEntries(from: string, to: string): Promise<PayDailyEntry[]> {
    return [...dailyEntries.values()].filter((e) => e.date >= from && e.date <= to);
  },
  async saveDailyEntries(entries: PayDailyEntry[]): Promise<void> {
    for (const e of entries) {
      const k = `${e.employeeId}|${e.date}`;
      if (e.otHours == null && e.canteen == null) dailyEntries.delete(k);
      else dailyEntries.set(k, { ...e });
    }
  },
  async getEmployeeSkills(): Promise<EmployeeSkill[]> {
    return Array.from(skills.values());
  },
  async saveEmployeeSkills(next: EmployeeSkill[]): Promise<void> {
    for (const s of next) {
      skills.set(`${s.employeeId}::${s.skillKey}`, { ...s });
    }
  },
  async getTasks(date: string): Promise<Task[]> {
    return Array.from(tasks.values()).filter((tk) => tk.workDate === date);
  },
  async saveTask(task: Task): Promise<Task> {
    const id = task.id || `task-${taskSeq++}`;
    const saved: Task = { ...task, id, progress: task.progress ?? 'pending' };
    tasks.set(id, saved);
    return saved;
  },
  async deleteTask(id: string): Promise<void> {
    tasks.delete(id);
    assignments = assignments.filter((a) => a.taskId !== id);
  },
  async getAssignments(date: string): Promise<TaskAssignment[]> {
    return assignments.filter((a) => a.workDate === date);
  },
  async saveAssignments(date: string, rows: TaskAssignment[]): Promise<void> {
    assignments = assignments.filter((a) => a.workDate !== date);
    assignments.push(...rows.map((r) => ({ ...r })));
  },
  async getMaterialRequests(): Promise<MaterialRequest[]> {
    return Array.from(materialRequests.values()).sort((a, b) =>
      (b.requestDate || '').localeCompare(a.requestDate || '')
    );
  },
  async saveMaterialRequest(req: MaterialRequest): Promise<MaterialRequest> {
    const id = req.id || `mat-${materialSeq++}`;
    const saved: MaterialRequest = {
      ...req,
      id,
      items: req.items.map((it) => ({ ...it })),
    };
    materialRequests.set(id, saved);
    return saved;
  },
  async deleteMaterialRequest(id: string): Promise<void> {
    materialRequests.delete(id);
  },
  async getUnitProgress(floor: number): Promise<UnitProgress[]> {
    return Array.from(unitProgress.values()).filter((u) => u.floor === floor);
  },
  async saveUnitProgress(entry: UnitProgress): Promise<void> {
    unitProgress.set(`${entry.floor}-${entry.room}-${entry.workItem}`, { ...entry });
  },
  async getMaterialReadiness(floor: number): Promise<MaterialReadiness[]> {
    return Array.from(materialReadiness.values()).filter((m) => m.floor === floor);
  },
  async saveMaterialReadiness(entry: MaterialReadiness): Promise<void> {
    materialReadiness.set(`${entry.floor}-${entry.material}`, { ...entry });
  },
  async getMaterialStock(): Promise<MaterialStock[]> {
    return Array.from(materialStock.values())
      .map((m) => ({ ...m }))
      .sort((a, b) => a.sort - b.sort || a.name.localeCompare(b.name));
  },
  async saveMaterialStock(item: MaterialStock): Promise<void> {
    materialStock.set(item.id, { ...item, updatedAt: new Date().toISOString() });
  },
  async deleteMaterialStock(id: string): Promise<void> {
    materialStock.delete(id);
    stockMoves = stockMoves.filter((m) => m.stockId !== id);
  },
  async getStockMoves(): Promise<StockMove[]> {
    return stockMoves
      .map((m) => ({ ...m }))
      .sort((a, b) => (a.date === b.date ? ((a.createdAt ?? '') < (b.createdAt ?? '') ? 1 : -1) : a.date < b.date ? 1 : -1));
  },
  async addStockMove(move: StockMove): Promise<void> {
    stockMoves.push({ ...move, createdAt: new Date().toISOString() });
  },
  async getRoomPhotos(floor: number, room: number): Promise<RoomPhoto[]> {
    return Array.from(roomPhotos.values())
      .filter((p) => p.floor === floor && p.room === room)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  },
  async addRoomPhoto(floor: number, room: number, file: File): Promise<RoomPhoto> {
    const url: string = await new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.readAsDataURL(file);
    });
    const photo: RoomPhoto = {
      id: `photo-${roomPhotoSeq++}`,
      floor,
      room,
      url,
      createdAt: new Date().toISOString(),
    };
    roomPhotos.set(photo.id, photo);
    return photo;
  },
  async deleteRoomPhoto(id: string): Promise<void> {
    roomPhotos.delete(id);
  },
  async createEmployee(input: {
    name: string;
    nickname?: string;
    crewId: string;
    position: Employee['position'];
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
    const base = slugify(input.name) || 'worker';
    const id = `${base}-${Date.now().toString(36).slice(-4)}`;
    const emp: Employee = {
      id,
      name: input.name.trim(),
      nickname: input.nickname?.trim() || '',
      crewId: input.crewId,
      position: input.position,
      ratePerDay: input.ratePerDay,
      incentiveDailyRate:
        input.incentiveDailyRate ?? incentiveByPosition[input.position] ?? undefined,
      active: true,
      age: input.age == null ? undefined : Number(input.age),
      idNo: input.idNo?.trim() || undefined,
      joinDate: input.joinDate || undefined,
      sssNo: input.sssNo?.trim() || undefined,
      canteenDebt: input.canteenDebt == null ? undefined : Number(input.canteenDebt),
      adjustment: input.adjustment == null ? undefined : Number(input.adjustment),
      adjustmentDeduction:
        input.adjustmentDeduction == null ? undefined : Number(input.adjustmentDeduction),
      sssDeduction:
        input.sssDeduction == null ? undefined : Number(input.sssDeduction),
      pagibigDeduction:
        input.pagibigDeduction == null ? undefined : Number(input.pagibigDeduction),
      philhealthDeduction:
        input.philhealthDeduction == null ? undefined : Number(input.philhealthDeduction),
      sssSalaryLoan: input.sssSalaryLoan == null ? undefined : Number(input.sssSalaryLoan),
      sssCalamityLoan: input.sssCalamityLoan == null ? undefined : Number(input.sssCalamityLoan),
      pagibigSalaryLoan: input.pagibigSalaryLoan == null ? undefined : Number(input.pagibigSalaryLoan),
      pagibigCalamityLoan: input.pagibigCalamityLoan == null ? undefined : Number(input.pagibigCalamityLoan),
      custom: input.custom && Object.keys(input.custom).length ? { ...input.custom } : undefined,
    } as Employee;
    employees.push(emp);
    employees.sort((a, b) => a.name.localeCompare(b.name));
    return emp;
  },
  async updateEmployee(
    employeeId: string,
    patch: {
      name?: string;
      nickname?: string | null;
      crewId?: string;
      position?: Employee['position'];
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
    const emp = employees.find((e) => e.id === employeeId);
    if (!emp) throw new Error('not found');
    if (patch.name !== undefined) emp.name = patch.name.trim();
    if (patch.nickname !== undefined) emp.nickname = patch.nickname?.trim() || '';
    if (patch.crewId !== undefined) emp.crewId = patch.crewId;
    if (patch.position !== undefined) {
      emp.position = patch.position;
      emp.incentiveDailyRate = incentiveByPosition[patch.position] ?? emp.incentiveDailyRate;
    }
    if (patch.ratePerDay !== undefined) emp.ratePerDay = patch.ratePerDay;
    if (patch.active !== undefined) emp.active = patch.active;
    if (patch.incentiveDailyRate !== undefined)
      emp.incentiveDailyRate =
        patch.incentiveDailyRate == null ? undefined : Number(patch.incentiveDailyRate);
    if (patch.age !== undefined) emp.age = patch.age == null ? undefined : Number(patch.age);
    if (patch.idNo !== undefined) emp.idNo = patch.idNo?.trim() || undefined;
    if (patch.joinDate !== undefined) emp.joinDate = patch.joinDate || undefined;
    if (patch.sssNo !== undefined) emp.sssNo = patch.sssNo?.trim() || undefined;
    if (patch.canteenDebt !== undefined)
      emp.canteenDebt = patch.canteenDebt == null ? undefined : Number(patch.canteenDebt);
    if (patch.adjustment !== undefined)
      emp.adjustment = patch.adjustment == null ? undefined : Number(patch.adjustment);
    if (patch.adjustmentDeduction !== undefined)
      emp.adjustmentDeduction =
        patch.adjustmentDeduction == null ? undefined : Number(patch.adjustmentDeduction);
    if (patch.sssDeduction !== undefined)
      emp.sssDeduction = patch.sssDeduction == null ? undefined : Number(patch.sssDeduction);
    if (patch.pagibigDeduction !== undefined)
      emp.pagibigDeduction =
        patch.pagibigDeduction == null ? undefined : Number(patch.pagibigDeduction);
    if (patch.philhealthDeduction !== undefined)
      emp.philhealthDeduction =
        patch.philhealthDeduction == null ? undefined : Number(patch.philhealthDeduction);
    if (patch.sssSalaryLoan !== undefined)
      emp.sssSalaryLoan = patch.sssSalaryLoan == null ? undefined : Number(patch.sssSalaryLoan);
    if (patch.sssCalamityLoan !== undefined)
      emp.sssCalamityLoan = patch.sssCalamityLoan == null ? undefined : Number(patch.sssCalamityLoan);
    if (patch.pagibigSalaryLoan !== undefined)
      emp.pagibigSalaryLoan = patch.pagibigSalaryLoan == null ? undefined : Number(patch.pagibigSalaryLoan);
    if (patch.pagibigCalamityLoan !== undefined)
      emp.pagibigCalamityLoan = patch.pagibigCalamityLoan == null ? undefined : Number(patch.pagibigCalamityLoan);
    if (patch.custom !== undefined) emp.custom = { ...patch.custom };
    employees.sort((a, b) => a.name.localeCompare(b.name));
    return emp;
  },
  async updateEmployeeInfo(
    employeeId: string,
    patch: { age?: number | null; idNo?: string | null }
  ): Promise<void> {
    const emp = employees.find((e) => e.id === employeeId);
    if (!emp) return;
    if ('age' in patch) emp.age = patch.age == null ? undefined : Number(patch.age);
    if ('idNo' in patch) emp.idNo = patch.idNo == null ? undefined : patch.idNo;
  },
  async uploadEmployeePhoto(employeeId: string, file: File): Promise<string> {
    const url: string = await new Promise((resolve) => {
      const fr = new FileReader();
      fr.onload = () => resolve(String(fr.result));
      fr.readAsDataURL(file);
    });
    const emp = employees.find((e) => e.id === employeeId);
    if (emp) emp.photoUrl = url;
    return url;
  },
  async deleteEmployee(employeeId: string): Promise<void> {
    const idx = employees.findIndex((e) => e.id === employeeId);
    if (idx >= 0) employees.splice(idx, 1);
    attendance = attendance.filter((r) => r.employeeId !== employeeId);
  },
};

export type LocalApi = typeof localApi;
