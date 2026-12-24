import type {
  DepartmentName,
  OperationalUnitName,
  SalesPointName,
  StaffUser,
  SupervisorUnit,
} from '../types/hotel.ts';

export interface SupervisorScopeConfig {
  unit: SupervisorUnit;
  departments: DepartmentName[];
  inventoryDepartments: DepartmentName[];
  operationalUnits: OperationalUnitName[];
  salesPoints: SalesPointName[];
  canAccessCentralStoreAll: boolean;
  canViewOccupancy: boolean;
  canViewRevenue: boolean;
  canViewInventoryTrends: boolean;
  canViewAllFinance: boolean;
}

const SCOPE_MAP: Record<SupervisorUnit, SupervisorScopeConfig> = {
  'Front Desk & Rooms': {
    unit: 'Front Desk & Rooms',
    departments: ['Front Desk', 'Accommodation', 'Events/Hall', 'Other Services'],
    inventoryDepartments: ['Front Desk'],
    operationalUnits: ['Front Desk'],
    salesPoints: ['Front Desk', 'Events & Hall'],
    canAccessCentralStoreAll: false,
    canViewOccupancy: true,
    canViewRevenue: true,
    canViewInventoryTrends: false,
    canViewAllFinance: false,
  },
  'Restaurant & Bar POS': {
    unit: 'Restaurant & Bar POS',
    departments: ['Restaurant', 'Bar'],
    inventoryDepartments: ['Restaurant', 'Bar'],
    operationalUnits: ['Main Restaurant', 'Bar', 'Pool Bar'],
    salesPoints: ['Main Restaurant', 'Sky Lounge Bar', 'Pool Bar'],
    canAccessCentralStoreAll: false,
    canViewOccupancy: false,
    canViewRevenue: true,
    canViewInventoryTrends: true,
    canViewAllFinance: false,
  },
  'Laundry Desk': {
    unit: 'Laundry Desk',
    departments: ['Laundry'],
    inventoryDepartments: ['Laundry'],
    operationalUnits: ['Laundry Desk'],
    salesPoints: ['Laundry Desk'],
    canAccessCentralStoreAll: false,
    canViewOccupancy: false,
    canViewRevenue: true,
    canViewInventoryTrends: true,
    canViewAllFinance: false,
  },
  Housekeeping: {
    unit: 'Housekeeping',
    departments: ['Housekeeping'],
    inventoryDepartments: ['Housekeeping'],
    operationalUnits: ['Housekeeping'],
    salesPoints: [],
    canAccessCentralStoreAll: false,
    canViewOccupancy: false,
    canViewRevenue: false,
    canViewInventoryTrends: true,
    canViewAllFinance: false,
  },
  'Inventory & Store': {
    unit: 'Inventory & Store',
    departments: ['Inventory'],
    inventoryDepartments: ['Restaurant', 'Bar', 'Housekeeping', 'Laundry', 'Front Desk', 'Inventory'],
    operationalUnits: ['Inventory & Store'],
    salesPoints: [],
    canAccessCentralStoreAll: true,
    canViewOccupancy: false,
    canViewRevenue: false,
    canViewInventoryTrends: true,
    canViewAllFinance: false,
  },
  'Finance & Accounts': {
    unit: 'Finance & Accounts',
    departments: ['Finance'],
    inventoryDepartments: [],
    operationalUnits: ['Finance & Accounts'],
    salesPoints: [],
    canAccessCentralStoreAll: false,
    canViewOccupancy: true,
    canViewRevenue: true,
    canViewInventoryTrends: false,
    canViewAllFinance: true,
  },
  'Maintenance & Utilities': {
    unit: 'Maintenance & Utilities',
    departments: ['Maintenance'],
    inventoryDepartments: ['Maintenance'],
    operationalUnits: ['Maintenance & Utilities'],
    salesPoints: [],
    canAccessCentralStoreAll: false,
    canViewOccupancy: false,
    canViewRevenue: false,
    canViewInventoryTrends: true,
    canViewAllFinance: false,
  },
};

export function getSupervisorScope(unit?: SupervisorUnit): SupervisorScopeConfig {
  if (unit && SCOPE_MAP[unit]) {
    return SCOPE_MAP[unit];
  }
  return SCOPE_MAP['Front Desk & Rooms'];
}

export function getEffectiveStaffUnit(staff: StaffUser): OperationalUnitName {
  if (staff.assignedUnit) return staff.assignedUnit;
  if (staff.salesPoint === 'Sky Lounge Bar') return 'Bar';
  if (staff.salesPoint === 'Pool Bar') return 'Pool Bar';
  if (staff.salesPoint === 'Main Restaurant' || staff.department === 'Restaurant') return 'Main Restaurant';
  if (staff.department === 'Bar') return 'Bar';
  if (staff.department === 'Laundry') return 'Laundry Desk';
  if (staff.department === 'Housekeeping') return 'Housekeeping';
  if (staff.department === 'Inventory') return 'Inventory & Store';
  if (staff.department === 'Maintenance') return 'Maintenance & Utilities';
  if (staff.department === 'Finance') return 'Finance & Accounts';
  return 'Front Desk';
}

export function isLaundryReceptionist(
  staff: Pick<StaffUser, 'role' | 'department' | 'assignedUnit' | 'salesPoint'>
): boolean {
  return (
    staff.role === 'Receptionist' &&
    (staff.department === 'Laundry' ||
      staff.assignedUnit === 'Laundry Desk' ||
      staff.salesPoint === 'Laundry Desk')
  );
}

export function isFrontDeskReceptionist(
  staff: Pick<StaffUser, 'role' | 'department' | 'assignedUnit' | 'salesPoint'>
): boolean {
  return staff.role === 'Receptionist' && !isLaundryReceptionist(staff);
}

export function isBarWaiter(
  staff: Pick<StaffUser, 'role' | 'department' | 'assignedUnit' | 'salesPoint'>
): boolean {
  if (staff.role !== 'Waiter') return false;
  return (
    staff.department === 'Bar' ||
    staff.assignedUnit === 'Bar' ||
    staff.assignedUnit === 'Pool Bar' ||
    staff.salesPoint === 'Sky Lounge Bar' ||
    staff.salesPoint === 'Pool Bar'
  );
}

export function isRestaurantWaiter(
  staff: Pick<StaffUser, 'role' | 'department' | 'assignedUnit' | 'salesPoint'>
): boolean {
  return staff.role === 'Waiter' && !isBarWaiter(staff);
}

export function getWaiterDepartment(
  staff: Pick<StaffUser, 'role' | 'department' | 'assignedUnit' | 'salesPoint'>
): 'Restaurant' | 'Bar' | null {
  if (staff.role !== 'Waiter') return null;
  return isBarWaiter(staff) ? 'Bar' : 'Restaurant';
}

export function getWaiterAllowedSalesPoints(
  staff: Pick<StaffUser, 'role' | 'department' | 'assignedUnit' | 'salesPoint'>
): SalesPointName[] {
  if (staff.role !== 'Waiter') return [];
  return isBarWaiter(staff) ? ['Sky Lounge Bar', 'Pool Bar'] : ['Main Restaurant'];
}

export function getWaiterAllowedUnits(
  staff: Pick<StaffUser, 'role' | 'department' | 'assignedUnit' | 'salesPoint'>
): OperationalUnitName[] {
  if (staff.role !== 'Waiter') return [];
  return isBarWaiter(staff) ? ['Bar', 'Pool Bar'] : ['Main Restaurant'];
}

export function isStaffInSupervisorScope(staff: StaffUser, scope: SupervisorScopeConfig): boolean {
  const effectiveUnit = getEffectiveStaffUnit(staff);
  if (scope.operationalUnits.includes(effectiveUnit)) return true;
  if (scope.departments.includes(staff.department)) return true;
  if (staff.role === 'Supervisor' && staff.supervisorUnit === scope.unit) return true;
  return false;
}
