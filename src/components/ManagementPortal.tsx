import React, { useCallback, useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  BarChart3,
  BedDouble,
  Bell,
  Boxes,
  Briefcase,
  Building2,
  CalendarDays,
  ClipboardList,
  DatabaseBackup,
  ExternalLink,
  Image as ImageIcon,
  KeyRound,
  Landmark,
  LogOut,
  Menu,
  MonitorCog,
  ReceiptText,
  Scale,
  Settings,
  ShieldAlert,
  ShieldCheck,
  Shirt,
  SlidersHorizontal,
  Sparkles,
  TrendingUp,
  Users,
  UtensilsCrossed,
  Wifi,
  WifiOff,
  Wine,
  Wrench,
  X,
} from 'lucide-react';
import { api } from '../lib/api';
import { subscribeToDualRealtimeSync, type LiveSyncMode } from '../lib/realtimeSync';
import { useSyncAndOfflineStatus } from '../lib/offlineSync';
import { formatLagosDateTime, formatStaffRoleLabel } from '../lib/format';
import { getBlockingHandoverForUser, getPendingHandoversForUser } from '../lib/shiftHandover';
import {
  isBarWaiter,
  isLaundryReceptionist,
  isRestaurantWaiter,
} from '../lib/supervisorScope';
import type {
  DepartmentName,
  ManagementStateSnapshot,
  StaffRole,
  StaffUser,
  SupervisorUnit,
} from '../types/hotel';
import { DashboardView } from './management/DashboardView';
import { PerformanceDashboardView } from './management/PerformanceDashboardView';
import { AuditDashboardView } from './management/AuditDashboardView';
import { FrontDeskView } from './management/FrontDeskView';
import { CityLedgerView } from './management/CityLedgerView';
import { PosView } from './management/PosView';
import { ShiftLogsView } from './management/ShiftLogsView';
import { ShiftHandoverGate, ShiftHandoverView } from './management/ShiftHandoverView';
import { PosCatalogAndVoidView } from './management/PosCatalogAndVoidView';
import { CostControlView } from './management/CostControlView';
import { ExecutiveDashboardsView } from './management/ExecutiveDashboardsView';
import { BranchManagementView } from './management/BranchManagementView';
import { SecurityConsoleView } from './management/SecurityConsoleView';
import { DataHealthView } from './management/DataHealthView';
import { CorporateAccountsView } from './management/CorporateAccountsView';
import { EventsManagementView } from './management/EventsManagementView';
import {
  FinanceView,
  HousekeepingView,
  InventoryView,
  LaundryView,
  RfidView,
  UsersView,
} from './management/OperationsViews';
import { MaintenanceView } from './management/MaintenanceView';
import { DepartmentAttachmentsView } from './management/DepartmentAttachmentsView';
import { LaundryReceptionDashboardView } from './management/LaundryReceptionDashboardView';
import { SystemSettingsView } from './management/SystemSettingsView';
import { DepartmentShiftSummariesView } from './management/DepartmentShiftSummaryMatrix';
import { IctDashboardView } from './management/IctDashboardView';

interface ManagementPortalProps {
  user: StaffUser;
  onLogout: () => Promise<void>;
  onViewPublicSite: () => void;
}

interface NavItem {
  id: string;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: StaffRole[];
  supervisorUnits?: SupervisorUnit[];
}

const NAV_ITEMS: NavItem[] = [
  {
    id: 'md_dashboard',
    label: 'Managing Director Dashboard',
    icon: TrendingUp,
    roles: ['Managing Director', 'Super Administrator'],
  },
  {
    id: 'gm_dashboard',
    label: 'General Manager Dashboard',
    icon: BarChart3,
    roles: ['General Manager', 'Super Administrator'],
  },
  {
    id: 'ict_dashboard',
    label: 'ICT Dashboard & Switches',
    icon: MonitorCog,
    roles: ['Super Administrator', 'ICT'],
  },
  {
    id: 'dashboard',
    label: 'Management Dashboard',
    icon: BarChart3,
    roles: ['Super Administrator', 'Administrator', 'Operations Manager', 'Supervisor'],
    supervisorUnits: ['Finance & Accounts'],
  },
  {
    id: 'performance',
    label: 'Performance Dashboard',
    icon: TrendingUp,
    roles: ['Super Administrator', 'Administrator', 'Operations Manager', 'Supervisor', 'Auditor'],
    supervisorUnits: [
      'Front Desk & Rooms',
      'Restaurant & Bar POS',
      'Laundry Desk',
      'Housekeeping',
      'Inventory & Store',
      'Maintenance & Utilities',
      'Finance & Accounts',
    ],
  },
  {
    id: 'audit',
    label: 'Audit Dashboard',
    icon: ShieldAlert,
    roles: ['Super Administrator', 'Administrator', 'Auditor', 'Supervisor'],
    supervisorUnits: ['Finance & Accounts'],
  },
  {
    id: 'front_desk',
    label: 'Reception & Rooms',
    icon: BedDouble,
    roles: ['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist'],
    supervisorUnits: ['Front Desk & Rooms'],
  },
  {
    id: 'corporate',
    label: 'Corporate & Group Folios',
    icon: Briefcase,
    roles: ['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist', 'Auditor'],
    supervisorUnits: ['Front Desk & Rooms', 'Finance & Accounts'],
  },
  {
    id: 'city_ledger',
    label: 'City Ledger',
    icon: ReceiptText,
    roles: ['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist', 'Auditor'],
    supervisorUnits: ['Front Desk & Rooms', 'Finance & Accounts'],
  },
  {
    id: 'events',
    label: 'Events & Hall Bookings',
    icon: CalendarDays,
    roles: ['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist'],
    supervisorUnits: ['Front Desk & Rooms'],
  },
  {
    id: 'pos',
    label: 'Restaurant POS',
    icon: UtensilsCrossed,
    roles: ['Super Administrator', 'Administrator', 'Supervisor', 'Waiter'],
    supervisorUnits: ['Restaurant & Bar POS'],
  },
  {
    id: 'bar_pos',
    label: 'Bar & Lounge POS',
    icon: Wine,
    roles: ['Super Administrator', 'Administrator', 'Supervisor', 'Waiter'],
    supervisorUnits: ['Restaurant & Bar POS'],
  },
  {
    id: 'laundry_dashboard',
    label: 'Laundry Reception',
    icon: Shirt,
    roles: ['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist'],
    supervisorUnits: ['Laundry Desk'],
  },
  {
    id: 'laundry',
    label: 'Laundry Desk POS',
    icon: Shirt,
    roles: ['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist'],
    supervisorUnits: ['Laundry Desk'],
  },
  {
    id: 'housekeeping',
    label: 'Housekeeping & Linen',
    icon: Sparkles,
    roles: [
      'Super Administrator',
      'Administrator',
      'Operations Manager',
      'General Manager',
      'Auditor',
      'Supervisor',
    ],
    supervisorUnits: ['Housekeeping'],
  },
  {
    id: 'inventory',
    label: 'Inventory & Store',
    icon: Boxes,
    roles: ['Super Administrator', 'Administrator', 'Operations Manager', 'Supervisor', 'Inventory', 'Waiter', 'Auditor', 'Cost Control', 'General Manager'],
    supervisorUnits: [
      'Restaurant & Bar POS',
      'Laundry Desk',
      'Housekeeping',
      'Inventory & Store',
      'Finance & Accounts',
    ],
  },
  {
    id: 'maintenance',
    label: 'Maintenance & Utilities',
    icon: Wrench,
    roles: ['Super Administrator', 'Administrator', 'Operations Manager', 'Supervisor', 'Auditor', 'General Manager'],
    supervisorUnits: ['Maintenance & Utilities', 'Finance & Accounts'],
  },
  {
    id: 'rfid',
    label: 'RFID Keycard Control',
    icon: KeyRound,
    roles: ['ICT'],
  },
  {
    id: 'attachments',
    label: 'Image Attachments',
    icon: ImageIcon,
    roles: [
      'Super Administrator',
      'Managing Director',
      'General Manager',
      'Operations Manager',
      'Auditor',
      'Administrator',
      'Supervisor',
    ],
    supervisorUnits: ['Finance & Accounts'],
  },
  {
    id: 'finance',
    label: 'Finance & Shift Reports',
    icon: Landmark,
    roles: ['Super Administrator', 'Administrator', 'Supervisor', 'Receptionist', 'Waiter'],
    supervisorUnits: [
      'Front Desk & Rooms',
      'Restaurant & Bar POS',
      'Laundry Desk',
      'Finance & Accounts',
    ],
  },
  {
    id: 'dept_shift_summaries',
    label: 'Department Shift Summaries',
    icon: ReceiptText,
    roles: [
      'Super Administrator',
      'Administrator',
      'Operations Manager',
      'Supervisor',
      'Managing Director',
      'General Manager',
      'Auditor',
    ],
    supervisorUnits: [
      'Front Desk & Rooms',
      'Restaurant & Bar POS',
      'Laundry Desk',
      'Housekeeping',
      'Inventory & Store',
      'Maintenance & Utilities',
      'Finance & Accounts',
    ],
  },
  {
    id: 'shift_logs',
    label: 'Shift Logs',
    icon: ClipboardList,
    roles: ['Super Administrator', 'Administrator', 'Supervisor', 'Auditor'],
    supervisorUnits: [
      'Front Desk & Rooms',
      'Restaurant & Bar POS',
      'Laundry Desk',
      'Housekeeping',
      'Inventory & Store',
      'Maintenance & Utilities',
      'Finance & Accounts',
    ],
  },
  {
    id: 'shift_handovers',
    label: 'Shift Handover',
    icon: ArrowRightLeft,
    roles: [
      'Super Administrator',
      'Administrator',
      'Supervisor',
      'Auditor',
      'Waiter',
      'Receptionist',
      'Inventory',
    ],
    supervisorUnits: [
      'Restaurant & Bar POS',
      'Laundry Desk',
      'Inventory & Store',
      'Finance & Accounts',
    ],
  },
  {
    id: 'pos_governance',
    label: 'POS Catalog, Voids & Terminals',
    icon: SlidersHorizontal,
    roles: ['Super Administrator', 'Administrator', 'Auditor'],
  },
  {
    id: 'cost_control',
    label: 'Cost Control (R&B POS)',
    icon: Scale,
    roles: ['Cost Control', 'Super Administrator', 'Administrator', 'Auditor', 'Supervisor'],
    supervisorUnits: ['Restaurant & Bar POS'],
  },
  {
    id: 'branch_management',
    label: 'Branch Management',
    icon: Building2,
    roles: ['Super Administrator'],
  },
  {
    id: 'branch_transfers',
    label: 'Staff & Guest Transfers',
    icon: ArrowRightLeft,
    roles: ['Supervisor'],
  },
  {
    id: 'users',
    label: 'Users & User Groups',
    icon: Users,
    roles: ['Super Administrator', 'ICT'],
  },
  {
    id: 'security',
    label: 'Security, MFA & Backups',
    icon: ShieldCheck,
    roles: [
      'Super Administrator',
      'Administrator',
      'Managing Director',
      'General Manager',
      'Operations Manager',
      'ICT',
      'Supervisor',
      'Auditor',
      'Cost Control',
      'Receptionist',
      'Waiter',
      'Inventory',
    ],
  },
  {
    id: 'data_health',
    label: 'Data Health & Backups',
    icon: DatabaseBackup,
    roles: ['Super Administrator'],
  },
  {
    id: 'settings',
    label: 'System Settings',
    icon: Settings,
    roles: ['Super Administrator'],
  },
];

function defaultTabForRole(
  user: Pick<StaffUser, 'role' | 'supervisorUnit' | 'department' | 'salesPoint' | 'assignedUnit'>
): string {
  const { role, supervisorUnit } = user;
  if (role === 'ICT') return 'ict_dashboard';
  if (role === 'Operations Manager') return 'housekeeping';
  if (role === 'Managing Director') return 'md_dashboard';
  if (role === 'General Manager') return 'gm_dashboard';
  if (role === 'Auditor') return 'audit';
  if (role === 'Cost Control') return 'cost_control';
  if (role === 'Waiter') {
    return isBarWaiter(user) ? 'bar_pos' : 'pos';
  }
  if (role === 'Receptionist') {
    return isLaundryReceptionist(user) ? 'laundry_dashboard' : 'front_desk';
  }
  if (role === 'Inventory') return 'inventory';
  if (role === 'Supervisor') {
    switch (supervisorUnit) {
      case 'Front Desk & Rooms':
        return 'front_desk';
      case 'Restaurant & Bar POS':
        return 'pos';
      case 'Laundry Desk':
        return 'laundry_dashboard';
      case 'Housekeeping':
        return 'housekeeping';
      case 'Inventory & Store':
        return 'inventory';
      case 'Maintenance & Utilities':
        return 'maintenance';
      case 'Finance & Accounts':
      default:
        return 'dashboard';
    }
  }
  return 'dashboard';
}

export const ManagementPortal: React.FC<ManagementPortalProps> = ({
  user,
  onLogout,
  onViewPublicSite,
}) => {
  const laundryRec = isLaundryReceptionist(user);
  const allowedTabs = NAV_ITEMS.filter((item) => {
    if (!item.roles.includes(user.role)) return false;
    if (user.role === 'Receptionist') {
      if (
        laundryRec &&
        ['front_desk', 'corporate', 'city_ledger', 'events', 'finance'].includes(item.id)
      ) {
        return false;
      }
      if (
        !laundryRec &&
        ['laundry_dashboard', 'laundry', 'shift_handovers'].includes(item.id)
      ) {
        return false;
      }
    }
    if (user.role === 'Waiter') {
      if (item.id === 'pos' && !isRestaurantWaiter(user)) return false;
      if (item.id === 'bar_pos' && !isBarWaiter(user)) return false;
    }
    if (user.role === 'Supervisor' && item.supervisorUnits) {
      if (!user.supervisorUnit) return item.id === 'finance' || item.id === 'inventory';
      return item.supervisorUnits.includes(user.supervisorUnit);
    }
    if (item.id === 'data_health' && user.role !== 'Super Administrator') return false;
    if (item.id === 'settings' && user.role !== 'Super Administrator') return false;
    return true;
  });
  const [activeTab, setActiveTab] = useState<string>(() => defaultTabForRole(user));
  const [state, setState] = useState<ManagementStateSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);
  const [liveSyncMode, setLiveSyncMode] = useState<LiveSyncMode>('reconnecting');
  const syncStatus = useSyncAndOfflineStatus(liveSyncMode);

  const fetchState = useCallback(async () => {
    try {
      const snapshot = await api.getManagementState();
      setState(snapshot);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to synchronize hotel data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchState();
    const unsub = subscribeToDualRealtimeSync({
      onSync: () => {
        fetchState();
      },
      onStatusChange: ({ mode }) => {
        setLiveSyncMode(mode);
      },
    });
    return unsub;
  }, [fetchState]);

  const activeItem = allowedTabs.find((i) => i.id === activeTab) || allowedTabs[0];
  const activeBranch = state?.branches?.find((b) => b.id === (user.branchId || 'br_vi'));
  const pendingFolioCount =
    state?.pendingFolioCharges?.filter((c) => c.status === 'Pending Front Desk Receipt').length || 0;
  const pendingVoidCount =
    state?.voidRequests?.filter((v) => v.status === 'Pending Void').length || 0;
  const notifications = state?.notifications || [];
  const unreadNotifCount = notifications.filter((n) => !n.readByStaffIds.includes(user.id)).length;
  const pendingPrCount =
    (state?.purchaseRequests || []).filter((pr) => {
      if (pr.status === 'Approved' || pr.status === 'Rejected') return false;
      if (pr.currentStage === 'Auditor' && user.role === 'Auditor') return true;
      if (pr.currentStage === 'Cost Control' && user.role === 'Cost Control') return true;
      if (
        pr.currentStage === 'Admin-Finance' &&
        (user.role === 'Administrator' ||
          (user.role === 'Supervisor' && user.supervisorUnit === 'Finance & Accounts'))
      )
        return true;
      if (pr.currentStage === 'General Manager' && user.role === 'General Manager') return true;
      return false;
    }).length || 0;

  const pendingMprCount =
    (state?.maintenancePurchaseRequests || []).filter((mpr) => {
      if (mpr.status === 'Approved' || mpr.status === 'Rejected') return false;
      if (mpr.currentStage === 'Auditor' && user.role === 'Auditor') return true;
      if (mpr.currentStage === 'General Manager' && user.role === 'General Manager') return true;
      if (
        mpr.currentStage === 'Accountant' &&
        (user.role === 'Administrator' ||
          (user.role === 'Supervisor' && user.supervisorUnit === 'Finance & Accounts'))
      )
        return true;
      return false;
    }).length || 0;

  const restaurantBlockingHandover = getBlockingHandoverForUser(state?.shiftHandovers, user, 'POS', [
    'Main Restaurant',
  ]);
  const barBlockingHandover = getBlockingHandoverForUser(state?.shiftHandovers, user, 'POS', [
    'Bar',
    'Pool Bar',
  ]);
  const laundryBlockingHandover = getBlockingHandoverForUser(state?.shiftHandovers, user, 'POS', [
    'Laundry Desk',
  ]);
  const invBlockingHandover = getBlockingHandoverForUser(state?.shiftHandovers, user, 'Inventory');
  const pendingHandoverCount = getPendingHandoversForUser(state?.shiftHandovers, user).length;

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#0B192C] flex">
      {/* Desktop Sidebar */}
      <aside className="hidden lg:flex lg:flex-col w-64 bg-[#0B192C] text-white shrink-0 border-r border-[#132844]">
        <div className="px-6 py-5 border-b border-white/10">
          <p
            style={{ fontFamily: 'var(--font-display)' }}
            className="text-xl font-semibold tracking-tight text-white"
          >
            Gladmann Hotel
          </p>
          <p className="text-[11px] font-mono text-[#D6B265] mt-0.5">
            Staff HMS · {user.staffCode}
          </p>
          {activeBranch && (
            <p className="text-[10px] font-mono text-slate-300 mt-1 truncate">
              Branch: {activeBranch.code} · {activeBranch.name}
            </p>
          )}
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {allowedTabs.map((item) => {
            const Icon = item.icon;
            const active = activeItem?.id === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveTab(item.id)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-md text-xs font-medium transition-colors cursor-pointer ${
                  active
                    ? 'bg-[#C59B43] text-[#0B192C] font-semibold'
                    : 'text-slate-300 hover:bg-white/8 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  <span className="truncate">{item.label}</span>
                </span>
                {item.id === 'front_desk' && pendingFolioCount > 0 && (
                  <span className="font-mono text-[10px] font-bold shrink-0">
                    ({pendingFolioCount})
                  </span>
                )}
                {item.id === 'inventory' && pendingPrCount > 0 && (
                  <span className="font-mono text-[10px] font-bold shrink-0 text-amber-300">
                    ({pendingPrCount} PR)
                  </span>
                )}
                {item.id === 'maintenance' && pendingMprCount > 0 && (
                  <span className="font-mono text-[10px] font-bold shrink-0 text-amber-300">
                    ({pendingMprCount} MPR)
                  </span>
                )}
                {item.id === 'pos_governance' && pendingVoidCount > 0 && (
                  <span className="font-mono text-[10px] font-bold shrink-0">
                    ({pendingVoidCount})
                  </span>
                )}
                {item.id === 'shift_handovers' && pendingHandoverCount > 0 && (
                  <span className="font-mono text-[10px] font-bold shrink-0">
                    ({pendingHandoverCount})
                  </span>
                )}
                {((item.id === 'pos' && restaurantBlockingHandover) ||
                  (item.id === 'bar_pos' && barBlockingHandover) ||
                  ((item.id === 'laundry' || item.id === 'laundry_dashboard') && laundryBlockingHandover) ||
                  (item.id === 'inventory' && invBlockingHandover)) && (
                  <span className="font-mono text-[10px] font-bold shrink-0">
                    (Ack)
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-white/10 space-y-3 text-xs">
          <div>
            <p className="font-semibold text-white truncate">{user.name}</p>
            <p className="text-[11px] text-[#D6B265]">
              {formatStaffRoleLabel(user)}
            </p>
            <p className="text-[10px] text-slate-400 mt-0.5">{user.department} · {user.shiftAssignment}</p>
          </div>
          <div className="flex flex-col gap-1.5">
            <button
              type="button"
              onClick={onViewPublicSite}
              className="flex items-center gap-2 text-slate-300 hover:text-white py-1 cursor-pointer"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              Guest Booking View
            </button>
            <button
              type="button"
              onClick={onLogout}
              className="flex items-center gap-2 text-rose-300 hover:text-rose-200 py-1 cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5" />
              Sign Out
            </button>
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-14 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 -ml-2 text-[#0B192C] cursor-pointer"
              aria-label="Open navigation menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="truncate">
              <span className="text-xs text-slate-500 hidden sm:inline">Gladmann HMS / </span>
              <span className="text-sm font-semibold text-[#0B192C]">{activeItem?.label}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0 text-xs relative">
            <span
              className={`hidden sm:inline-flex items-center gap-1 font-mono text-[11px] whitespace-nowrap ${
                syncStatus.liveMode === 'offline'
                  ? 'text-rose-700'
                  : syncStatus.conflictCount > 0 || syncStatus.pendingCount > 0
                    ? 'text-amber-700'
                    : 'text-emerald-700'
              }`}
              title="Real-time synchronization status"
            >
              {syncStatus.liveMode === 'offline' ? (
                <WifiOff className="w-3.5 h-3.5" />
              ) : (
                <Wifi className="w-3.5 h-3.5" />
              )}
              {syncStatus.liveMode === 'offline'
                ? 'Offline'
                : syncStatus.liveMode === 'live-supabase'
                  ? 'Realtime'
                  : syncStatus.liveMode === 'live-sse'
                    ? 'Live'
                    : 'Syncing'}
              {syncStatus.pendingCount > 0 ? ` (${syncStatus.pendingCount} queued)` : ''}
            </span>
            <span className="hidden md:inline font-mono text-slate-500">
              {activeBranch ? `${activeBranch.code} · ` : ''}
              {formatStaffRoleLabel(user)} · WAT (Africa/Lagos) · NGN
            </span>
            {/* Staff Notifications Popover */}
            <div className="relative">
              <button
                type="button"
                onClick={() => setNotifOpen((prev) => !prev)}
                className="relative p-1.5 border border-slate-300 rounded text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                aria-label="Approval notifications"
              >
                <Bell className="w-4 h-4" />
                {unreadNotifCount > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 px-1.5 py-0.2 bg-rose-600 text-white rounded-full text-[9px] font-mono font-bold">
                    {unreadNotifCount}
                  </span>
                )}
              </button>
              {notifOpen && (
                <div className="absolute right-0 mt-2 w-80 sm:w-96 bg-white border border-slate-200 rounded-lg shadow-xl z-50 overflow-hidden">
                  <div className="px-4 py-2.5 bg-[#0B192C] text-white flex items-center justify-between">
                    <span className="text-xs font-semibold">Workflow & Approval Alerts</span>
                    <button
                      type="button"
                      onClick={() => setNotifOpen(false)}
                      className="text-slate-300 hover:text-white cursor-pointer"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </div>
                  <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
                    {notifications.length === 0 ? (
                      <div className="p-4 text-xs text-slate-500 text-center">No workflow notifications.</div>
                    ) : (
                      notifications.slice(0, 12).map((n) => {
                        const isRead = n.readByStaffIds.includes(user.id);
                        return (
                          <button
                            key={n.id}
                            type="button"
                            onClick={async () => {
                              if (!isRead) {
                                await api.markNotificationRead(n.id).catch(() => {});
                                await fetchState();
                              }
                              if (n.targetTab && allowedTabs.some((t) => t.id === n.targetTab)) {
                                setActiveTab(n.targetTab);
                              }
                              setNotifOpen(false);
                            }}
                            className={`w-full text-left px-4 py-3 hover:bg-slate-50 transition-colors cursor-pointer ${
                              isRead ? 'opacity-70' : 'bg-amber-50/40'
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-[11px] font-bold text-[#0B192C]">{n.title}</span>
                              {!isRead && (
                                <span className="w-2 h-2 rounded-full bg-rose-600 shrink-0" />
                              )}
                            </div>
                            <p className="text-[11px] text-slate-600 mt-0.5">{n.message}</p>
                            <p className="text-[10px] font-mono text-slate-400 mt-1">
                              {formatLagosDateTime(n.createdAt)} · {n.category}
                            </p>
                          </button>
                        );
                      })
                    )}
                  </div>
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={onViewPublicSite}
              className="px-3 py-1.5 border border-slate-300 rounded text-xs font-medium text-[#0B192C] hover:bg-slate-50 whitespace-nowrap cursor-pointer"
            >
              Guest Booking View
            </button>
          </div>
        </header>

        {/* Mobile Drawer */}
        {mobileMenuOpen && (
          <div className="fixed inset-0 z-50 lg:hidden flex">
            <div className="w-72 bg-[#0B192C] text-white h-full flex flex-col p-4">
              <div className="flex items-center justify-between pb-4 mb-4 border-b border-white/10">
                <div>
                  <span style={{ fontFamily: 'var(--font-display)' }} className="text-xl font-semibold block">
                    Gladmann Hotel
                  </span>
                  {activeBranch && (
                    <span className="text-[10px] font-mono text-[#D6B265]">
                      {activeBranch.code} · {activeBranch.name}
                    </span>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setMobileMenuOpen(false)}
                  className="p-1.5 text-slate-300 cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
              <nav className="flex-1 space-y-1 overflow-y-auto">
                {allowedTabs.map((item) => {
                  const Icon = item.icon;
                  const active = activeItem?.id === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => {
                        setActiveTab(item.id);
                        setMobileMenuOpen(false);
                      }}
                      className={`w-full flex items-center gap-3 px-3 py-3 rounded-md text-xs font-medium cursor-pointer ${
                        active ? 'bg-[#C59B43] text-[#0B192C] font-semibold' : 'text-slate-300'
                      }`}
                    >
                      <Icon className="w-4 h-4" />
                      {item.label}
                    </button>
                  );
                })}
              </nav>
              <div className="pt-4 border-t border-white/10 space-y-2 text-xs">
                <p className="font-semibold">{user.name}</p>
                <p className="text-[11px] text-[#D6B265]">
                  {formatStaffRoleLabel(user)}
                </p>
                <button type="button" onClick={onLogout} className="text-rose-300 py-1 cursor-pointer">
                  Sign Out
                </button>
              </div>
            </div>
            <div className="flex-1 bg-black/50" onClick={() => setMobileMenuOpen(false)} />
          </div>
        )}

        <main className="flex-1 p-4 sm:p-6 max-w-[1440px] w-full mx-auto">
          {loading ? (
            <div className="space-y-4">
              <div className="h-24 bg-white border border-slate-200 rounded-lg animate-pulse" />
              <div className="h-72 bg-white border border-slate-200 rounded-lg animate-pulse" />
            </div>
          ) : error || !state ? (
            <div className="bg-white border border-rose-200 rounded-lg p-6 text-sm text-rose-800">
              {error || 'Unable to load hotel state.'}
            </div>
          ) : (
            <>
              {(() => {
                const TAB_DEPT_MAP: Record<string, DepartmentName> = {
                  front_desk: 'Front Desk',
                  corporate: 'Front Desk',
                  city_ledger: 'Front Desk',
                  events: 'Events/Hall',
                  pos: 'Restaurant',
                  bar_pos: 'Bar',
                  laundry_dashboard: 'Laundry',
                  laundry: 'Laundry',
                  housekeeping: 'Housekeeping',
                  inventory: 'Inventory',
                  maintenance: 'Maintenance',
                };
                const mappedDept = activeItem ? TAB_DEPT_MAP[activeItem.id] : undefined;
                if (
                  mappedDept &&
                  activeBranch &&
                  !activeBranch.enabledDepartments.includes(mappedDept)
                ) {
                  const meta = activeBranch.departmentStatusMeta?.[mappedDept];
                  return (
                    <div className="mb-4 bg-rose-50 border border-rose-300 rounded-lg px-4 py-3 text-xs text-rose-900 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <strong className="font-semibold">
                          Unit Suspended — {mappedDept} is currently turned OFF on {activeBranch.code} ({activeBranch.name}).
                        </strong>
                        {meta?.reason && <span className="ml-1">Reason: {meta.reason}.</span>}
                        {meta && (
                          <span className="block text-[11px] font-mono text-rose-700 mt-0.5">
                            Disabled by {meta.updatedByName} · {formatLagosDateTime(meta.updatedAt)}
                          </span>
                        )}
                      </div>
                      {(user.role === 'Super Administrator' || user.role === 'ICT') && (
                        <button
                          type="button"
                          onClick={() => setActiveTab('ict_dashboard')}
                          className="px-3 py-1.5 bg-[#0B192C] text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                        >
                          Manage in ICT Switches
                        </button>
                      )}
                    </div>
                  );
                }
                return null;
              })()}
              {activeItem?.id === 'ict_dashboard' && (
                <IctDashboardView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'md_dashboard' && (
                <ExecutiveDashboardsView mode="md" state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'gm_dashboard' && (
                <ExecutiveDashboardsView mode="gm" state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'dashboard' && (
                <DashboardView
                  state={state}
                  user={user}
                  onNavigateTab={setActiveTab}
                  onRefresh={fetchState}
                />
              )}
              {activeItem?.id === 'performance' && (
                <PerformanceDashboardView state={state} user={user} />
              )}
              {activeItem?.id === 'audit' && (
                <AuditDashboardView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'front_desk' && (
                <FrontDeskView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'corporate' && (
                <CorporateAccountsView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'city_ledger' && (
                <CityLedgerView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'events' && (
                <EventsManagementView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'pos' &&
                (restaurantBlockingHandover ? (
                  <ShiftHandoverGate
                    handover={restaurantBlockingHandover}
                    user={user}
                    moduleLabel="Restaurant POS"
                    onRefresh={fetchState}
                  />
                ) : (
                  <PosView state={state} user={user} onRefresh={fetchState} unitFilter="Restaurant" />
                ))}
              {activeItem?.id === 'bar_pos' &&
                (barBlockingHandover ? (
                  <ShiftHandoverGate
                    handover={barBlockingHandover}
                    user={user}
                    moduleLabel="Bar & Lounge POS"
                    onRefresh={fetchState}
                  />
                ) : (
                  <PosView state={state} user={user} onRefresh={fetchState} unitFilter="Bar" />
                ))}
              {activeItem?.id === 'laundry_dashboard' &&
                (laundryBlockingHandover ? (
                  <ShiftHandoverGate
                    handover={laundryBlockingHandover}
                    user={user}
                    moduleLabel="Laundry Reception"
                    onRefresh={fetchState}
                  />
                ) : (
                  <LaundryReceptionDashboardView state={state} user={user} onRefresh={fetchState} />
                ))}
              {activeItem?.id === 'laundry' &&
                (laundryBlockingHandover ? (
                  <ShiftHandoverGate
                    handover={laundryBlockingHandover}
                    user={user}
                    moduleLabel="Laundry Desk POS"
                    onRefresh={fetchState}
                  />
                ) : (
                  <LaundryView state={state} user={user} onRefresh={fetchState} />
                ))}
              {activeItem?.id === 'housekeeping' && (
                <HousekeepingView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'inventory' &&
                (invBlockingHandover ? (
                  <ShiftHandoverGate
                    handover={invBlockingHandover}
                    user={user}
                    moduleLabel="Inventory & Central Store"
                    onRefresh={fetchState}
                  />
                ) : (
                  <InventoryView state={state} user={user} onRefresh={fetchState} />
                ))}
              {activeItem?.id === 'maintenance' && (
                <MaintenanceView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'rfid' && (
                <RfidView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'attachments' && (
                <DepartmentAttachmentsView
                  state={state}
                  user={user}
                  readOnly={user.role === 'Managing Director'}
                  onRefresh={fetchState}
                />
              )}
              {activeItem?.id === 'finance' && (
                <FinanceView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'dept_shift_summaries' && (
                <DepartmentShiftSummariesView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'shift_logs' && (
                <ShiftLogsView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'shift_handovers' && (
                <ShiftHandoverView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'pos_governance' && (
                <PosCatalogAndVoidView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'cost_control' && (
                <CostControlView state={state} user={user} onRefresh={fetchState} />
              )}
              {(activeItem?.id === 'branch_management' || activeItem?.id === 'branch_transfers') && (
                <BranchManagementView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'users' && (
                <UsersView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'security' && (
                <SecurityConsoleView state={state} user={user} onRefresh={fetchState} />
              )}
              {activeItem?.id === 'data_health' && user.role === 'Super Administrator' && (
                <DataHealthView
                  user={user}
                  liveSyncMode={syncStatus.liveMode}
                  onRefreshParent={fetchState}
                />
              )}
              {activeItem?.id === 'settings' && user.role === 'Super Administrator' && (
                <SystemSettingsView user={user} onRefresh={fetchState} />
              )}
            </>
          )}
        </main>
      </div>
    </div>
  );
};
