import type { OperationalUnitName, RoomStatus, ShiftPeriod, StaffRole, SupervisorUnit } from '../types/hotel';

export const HOTEL_TIMEZONE = 'Africa/Lagos';

export const SUPERVISOR_UNITS: SupervisorUnit[] = [
  'Front Desk & Rooms',
  'Restaurant & Bar POS',
  'Laundry Desk',
  'Housekeeping',
  'Inventory & Store',
  'Finance & Accounts',
  'Maintenance & Utilities',
];

export const OPERATIONAL_UNITS: OperationalUnitName[] = [
  'Front Desk',
  'Bar',
  'Main Restaurant',
  'Pool Bar',
  'Laundry Desk',
  'Housekeeping',
  'Inventory & Store',
  'Finance & Accounts',
  'Maintenance & Utilities',
];

export const STANDARD_24H_SHIFT = '24h Shift (07:30 - 07:30 WAT)';

export const SHIFT_PERIODS: ShiftPeriod[] = [
  '24h Shift (07:30 - 07:30 WAT)',
  'Day Cover (07:30 - 19:30 WAT)',
  'Night Cover (19:30 - 07:30 WAT)',
];

export function formatNgn(amount: number): string {
  const safe = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `₦${safe.toLocaleString('en-NG')}`;
}

export function formatAmountTwoDecimals(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('en-NG', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function getLagosToday(): string {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: HOTEL_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
}

export function getLagosShiftDate(date: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: HOTEL_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(date);

  const pick = (type: string) => parts.find((p) => p.type === type)?.value || '00';
  const calendarDate = `${pick('year')}-${pick('month')}-${pick('day')}`;
  const hour = Number(pick('hour')) % 24;
  const minute = Number(pick('minute'));

  if (hour < 7 || (hour === 7 && minute < 30)) {
    return addDaysToLagosDate(calendarDate, -1);
  }
  return calendarDate;
}

export function getLagosShiftDateFromIso(iso: string | null | undefined, fallbackDate?: string): string {
  if (iso) {
    const dt = new Date(iso);
    if (!Number.isNaN(dt.getTime())) {
      return getLagosShiftDate(dt);
    }
  }
  return fallbackDate || getLagosShiftDate();
}

export function formatShiftWindow(shiftDate: string): string {
  if (!shiftDate || !/^\d{4}-\d{2}-\d{2}$/.test(shiftDate)) return '07:30 – 07:30 WAT';
  const nextDay = addDaysToLagosDate(shiftDate, 1);
  return `${shiftDate} 07:30 → ${nextDay} 07:30 WAT`;
}

export function addDaysToLagosDate(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function getLagosWeekStart(todayStr: string): string {
  const [y, m, d] = todayStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const dayOfWeek = dt.getUTCDay(); // 0=Sun, 1=Mon
  const diffToMonday = dayOfWeek === 0 ? -6 : 1 - dayOfWeek;
  return addDaysToLagosDate(todayStr, diffToMonday);
}

export function getLagosMonthStart(todayStr: string): string {
  return `${todayStr.slice(0, 7)}-01`;
}

export function formatLagosDateTime(iso: string | null): string {
  if (!iso) return '—';
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return new Intl.DateTimeFormat('en-NG', {
    timeZone: HOTEL_TIMEZONE,
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(dt);
}

export function formatRoleLabel(
  role: StaffRole,
  supervisorUnit?: SupervisorUnit,
  department?: string,
  salesPoint?: string,
  assignedUnit?: string
): string {
  if (role === 'Supervisor' && supervisorUnit) {
    return `Supervisor (${supervisorUnit})`;
  }
  if (
    role === 'Receptionist' &&
    (department === 'Laundry' || assignedUnit === 'Laundry Desk' || salesPoint === 'Laundry Desk')
  ) {
    return 'Laundry Receptionist';
  }
  if (role === 'Receptionist') {
    return 'Front Desk Receptionist';
  }
  if (role === 'Waiter') {
    if (
      department === 'Bar' ||
      assignedUnit === 'Bar' ||
      assignedUnit === 'Pool Bar' ||
      salesPoint === 'Sky Lounge Bar' ||
      salesPoint === 'Pool Bar'
    ) {
      return 'Bar Waiter';
    }
    if (department === 'Restaurant' || assignedUnit === 'Main Restaurant' || salesPoint === 'Main Restaurant') {
      return 'Restaurant Waiter';
    }
  }
  return role;
}

export function formatStaffRoleLabel(staff: {
  role: StaffRole;
  supervisorUnit?: SupervisorUnit;
  department?: string;
  salesPoint?: string;
  assignedUnit?: string;
}): string {
  return formatRoleLabel(
    staff.role,
    staff.supervisorUnit,
    staff.department,
    staff.salesPoint,
    staff.assignedUnit
  );
}

export function getUserGroupDescription(role: StaffRole): string {
  switch (role) {
    case 'Super Administrator':
      return 'Full governance, multi-branch administration, security controls, rate overrides, and system audit';
    case 'Managing Director':
      return 'Executive group oversight across assigned branches, consolidated financials, inventory valuation, and report reviews';
    case 'General Manager':
      return 'Operational excellence across assigned branches, service delivery KPIs, shift summaries, housekeeping write-off approvals, and management reviews';
    case 'Operations Manager':
      return 'Branch operations oversight, housekeeping asset/write-off approvals, service standards, and cross-unit coordination';
    case 'ICT':
      return 'Branch RFID keycard access control, branch user login provisioning (excluding GM, MD & Super Admin), and unit/department ON-OFF switches';
    case 'Administrator':
      return 'Accountant & management analytics, approvals, room/rate management, expenses, and shift oversight';
    case 'Supervisor':
      return 'Unit-specific oversight, departmental shift review, maintenance utilities/repairs, events & hall management, and branch transfers';
    case 'Auditor':
      return '24-hour night & internal audit, shift verification, GRN receiving approvals, damaged/housekeeping write-off approvals, and immutable audit trails';
    case 'Cost Control':
      return 'Restaurant & Bar POS recipe costing, market lists & GRN receiving, purchase monitoring, stock verification, and damaged stock reporting';
    case 'Receptionist':
      return 'Front desk reservations, 2:00 PM checkout & extensions, corporate folios, and pending folio receipt';
    case 'Waiter':
      return 'Restaurant & Bar touchscreen POS, table orders, room-service postings, and shift reconciliation';
    case 'Inventory':
      return 'Central Store stock receiving, market list GRNs, bin cards, requisition releases, stock transfers, and damaged stock reporting';
  }
}

export const POS_TERMINAL_PROVIDERS = [
  'Paystack Terminal',
  'Moniepoint POS',
  'Opay Business',
  'Zenith NIBSS',
  'GTBank Terminal',
] as const;

export const MEASUREMENT_UNITS = [
  'g',
  'kg',
  'ml',
  'cl',
  'L',
  'pcs',
  'portions',
  'shots',
  'bottles',
  'tbsp',
] as const;

export function getRoomStatusTone(status: RoomStatus): {
  text: string;
  bg: string;
  border: string;
} {
  switch (status) {
    case 'Available':
    case 'Inspected':
      return { text: 'text-emerald-800', bg: 'bg-emerald-50', border: 'border-emerald-200' };
    case 'Occupied':
      return { text: 'text-[#0B192C]', bg: 'bg-[#0B192C]/8', border: 'border-[#0B192C]/20' };
    case 'Reserved':
      return { text: 'text-amber-800', bg: 'bg-amber-50', border: 'border-amber-200' };
    case 'Awaiting Cleaning':
    case 'Cleaning in Progress':
      return { text: 'text-sky-800', bg: 'bg-sky-50', border: 'border-sky-200' };
    case 'Under Maintenance':
    case 'Out of Service':
      return { text: 'text-rose-800', bg: 'bg-rose-50', border: 'border-rose-200' };
  }
}
