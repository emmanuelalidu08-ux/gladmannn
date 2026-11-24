import type {
  DepartmentName,
  HandoverModuleScope,
  OperationalUnitName,
  ShiftHandover,
  StaffUser,
} from '../types/hotel.ts';
import { getEffectiveStaffUnit, getSupervisorScope } from './supervisorScope.ts';

export const HANDOVER_POS_UNITS: OperationalUnitName[] = [
  'Main Restaurant',
  'Bar',
  'Pool Bar',
  'Laundry Desk',
];

export const HANDOVER_INVENTORY_UNITS: OperationalUnitName[] = ['Inventory & Store'];

export function getDepartmentForHandoverUnit(unit: OperationalUnitName): DepartmentName {
  if (unit === 'Main Restaurant') return 'Restaurant';
  if (unit === 'Bar' || unit === 'Pool Bar') return 'Bar';
  if (unit === 'Laundry Desk') return 'Laundry';
  if (unit === 'Inventory & Store') return 'Inventory';
  if (unit === 'Housekeeping') return 'Housekeeping';
  if (unit === 'Finance & Accounts') return 'Finance';
  return 'Front Desk';
}

export function doesHandoverTargetUser(
  handover: ShiftHandover,
  user: StaffUser,
  preferredUnit?: OperationalUnitName
): boolean {
  if (handover.status !== 'Pending Acknowledgment') return false;
  // Outgoing staff cannot be blocked by or acknowledge their own submitted handover
  if (handover.outgoingStaffId === user.id) return false;

  // If outgoing explicitly designated an incoming staff member, gate that user directly
  if (handover.incomingStaffId) {
    return handover.incomingStaffId === user.id;
  }

  // Open-shift handover (incomingStaffId === null): gate incoming operational staff & unit supervisors
  if (
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    user.role === 'Managing Director' ||
    user.role === 'General Manager' ||
    user.role === 'Auditor' ||
    user.role === 'Cost Control'
  ) {
    return false;
  }

  if (preferredUnit && handover.unit !== preferredUnit) {
    return false;
  }

  if (handover.moduleScope === 'Inventory') {
    if (user.role === 'Inventory') return true;
    if (user.role === 'Supervisor') {
      return getSupervisorScope(user.supervisorUnit).operationalUnits.includes('Inventory & Store');
    }
    return false;
  }

  // POS module scope
  const effectiveUnit = getEffectiveStaffUnit(user);
  if (user.role === 'Waiter') {
    if (handover.unit === 'Laundry Desk') return false;
    return (
      effectiveUnit === handover.unit ||
      user.department === handover.department ||
      ((user.department === 'Restaurant' || user.department === 'Bar') &&
        ['Main Restaurant', 'Bar', 'Pool Bar'].includes(handover.unit))
    );
  }
  if (user.role === 'Receptionist') {
    return false;
  }
  if (user.role === 'Supervisor') {
    return getSupervisorScope(user.supervisorUnit).operationalUnits.includes(handover.unit);
  }

  return false;
}

export function getBlockingHandoverForUser(
  handovers: ShiftHandover[] | undefined,
  user: StaffUser,
  moduleScope: HandoverModuleScope,
  allowedUnits?: OperationalUnitName[]
): ShiftHandover | null {
  if (!Array.isArray(handovers) || handovers.length === 0) return null;

  for (const hov of handovers) {
    if (hov.moduleScope !== moduleScope) continue;
    if (hov.status !== 'Pending Acknowledgment') continue;
    if (allowedUnits && allowedUnits.length > 0 && !allowedUnits.includes(hov.unit)) {
      continue;
    }
    if (doesHandoverTargetUser(hov, user)) {
      return hov;
    }
  }
  return null;
}

export function getPendingHandoversForUser(
  handovers: ShiftHandover[] | undefined,
  user: StaffUser
): ShiftHandover[] {
  if (!Array.isArray(handovers)) return [];
  return handovers.filter((hov) => doesHandoverTargetUser(hov, user));
}
