export type StaffRole =
  | 'Super Administrator'
  | 'Administrator'
  | 'Managing Director'
  | 'General Manager'
  | 'Operations Manager'
  | 'ICT'
  | 'Supervisor'
  | 'Auditor'
  | 'Cost Control'
  | 'Receptionist'
  | 'Waiter'
  | 'Inventory';

export type SupervisorUnit =
  | 'Front Desk & Rooms'
  | 'Restaurant & Bar POS'
  | 'Laundry Desk'
  | 'Housekeeping'
  | 'Inventory & Store'
  | 'Finance & Accounts'
  | 'Maintenance & Utilities';

export type RoomStatus =
  | 'Available'
  | 'Reserved'
  | 'Occupied'
  | 'Awaiting Cleaning'
  | 'Cleaning in Progress'
  | 'Inspected'
  | 'Under Maintenance'
  | 'Out of Service';

export type DepartmentName =
  | 'Accommodation'
  | 'Front Desk'
  | 'Restaurant'
  | 'Bar'
  | 'Laundry'
  | 'Housekeeping'
  | 'Inventory'
  | 'Maintenance'
  | 'Finance'
  | 'Events/Hall'
  | 'Other Services';

export type SalesPointName =
  | 'Front Desk'
  | 'Online Booking'
  | 'Main Restaurant'
  | 'Sky Lounge Bar'
  | 'Pool Bar'
  | 'Laundry Desk'
  | 'Events & Hall';

export type PaymentMethod =
  | 'Cash'
  | 'POS'
  | 'Bank Transfer'
  | 'Room Charge'
  | 'Corporate Account'
  | 'Complimentary'
  | 'Other'
  | 'N/A';

export type OperationalUnitName =
  | 'Front Desk'
  | 'Bar'
  | 'Main Restaurant'
  | 'Pool Bar'
  | 'Laundry Desk'
  | 'Housekeeping'
  | 'Inventory & Store'
  | 'Finance & Accounts'
  | 'Maintenance & Utilities';

export type ShiftPeriod =
  | '24h Shift (07:30 - 07:30 WAT)'
  | 'Day Cover (07:30 - 19:30 WAT)'
  | 'Night Cover (19:30 - 07:30 WAT)';

export type ShiftType = 'All' | 'Morning' | 'Afternoon' | 'Night' | '24h Shift';

export interface HotelBranch {
  id: string;
  code: string;
  name: string;
  city: string;
  address: string;
  phone: string;
  email: string;
  active: boolean;
  enabledDepartments: DepartmentName[];
  departmentStatusMeta?: Partial<
    Record<
      DepartmentName,
      {
        enabled: boolean;
        updatedByName: string;
        updatedAt: string;
        reason?: string;
      }
    >
  >;
  hallCount: number;
  pendingExtensionRule: 'Enforce 2PM Cutoff Until Approved' | 'Hold Keycard Until Reviewed';
  createdAt: string;
}

export type NetworkRestrictionMode = 'Unrestricted' | 'Static IP' | 'LAN' | 'Static IP & LAN';

export interface StaffUser {
  id: string;
  staffCode: string;
  username?: string;
  name: string;
  email: string;
  role: StaffRole;
  department: DepartmentName;
  supervisorUnit?: SupervisorUnit;
  assignedUnit?: OperationalUnitName;
  salesPoint?: SalesPointName;
  shiftAssignment: string;
  branchId: string;
  assignedBranchIds?: string[];
  canReviewReports?: boolean;
  mfaEnabled?: boolean;
  networkRestrictionMode?: NetworkRestrictionMode;
  allowedStaticIps?: string[];
  allowedLanCidrs?: string[];
  lockedUntil?: string | null;
  failedLoginCount?: number;
  lastLoginAt?: string | null;
  passwordUpdatedAt?: string | null;
  mustChangePassword?: boolean;
  onboardingEmailStatus?: 'Queued' | 'Sent' | 'Failed' | 'Skipped';
  active: boolean;
}

export interface PasswordResetTokenRecord {
  id: string;
  staffId: string;
  email: string;
  tokenHash: string;
  expiresAt: string;
  usedAt: string | null;
  createdAt: string;
}

export interface EmailOutboxJob {
  id: string;
  jobType: 'staff_welcome_reset';
  recipientEmail: string;
  recipientName: string;
  username?: string;
  staffId: string;
  staffCode: string;
  role: StaffRole;
  branchName: string;
  loginUrl: string;
  resetUrlBase: string;
  resetTokenId: string;
  /** Temporarily AES-256-GCM encrypted until sent, then immediately cleared. */
  encryptedResetToken?: string;
  status: 'Pending' | 'Sent' | 'Failed';
  attempts: number;
  maxAttempts: number;
  nextAttemptAt: string;
  lastError: string | null;
  providerMessageId: string | null;
  createdAt: string;
  sentAt: string | null;
}

export interface StaffSession {
  id: string;
  staffId: string;
  staffName: string;
  role: StaffRole;
  branchId: string;
  deviceLabel: string;
  ipAddress: string;
  createdAt: string;
  lastActivityAt: string;
  expiresAt: string;
  idleExpiresAt: string;
  revoked: boolean;
  revokedByName?: string | null;
}

export interface LoginAttemptRecord {
  id: string;
  email: string;
  username?: string;
  staffId: string | null;
  staffName: string | null;
  success: boolean;
  mfaStage: 'Password' | 'MFA' | 'Complete';
  reason: string;
  ipAddress: string;
  deviceLabel: string;
  createdAt: string;
}

export interface SecurityAuditEntry {
  id: string;
  auditRef: string;
  actorStaffId: string;
  actorName: string;
  actorRole: string;
  branchId: string;
  action: string;
  resourceType: string;
  resourceId: string;
  summary: string;
  ipAddress: string;
  createdAt: string;
}

export interface BackupSnapshotRecord {
  id: string;
  backupRef: string;
  filename: string;
  backupType?: 'database' | 'attachments' | 'full';
  triggerMode?: 'Manual' | 'Scheduled' | 'Pre-Restore Safety';
  createdByStaffId: string;
  createdByName: string;
  checksumSha256: string;
  encrypted: boolean;
  sizeBytes: number;
  schemaVersion?: string;
  includesConfig?: boolean;
  offsiteSynced?: boolean;
  offsiteBucket?: string | null;
  offsitePath?: string | null;
  offsiteError?: string | null;
  status?: 'Succeeded' | 'Failed' | 'Verified';
  errorMessage?: string | null;
  recordCounts: {
    branches: number;
    reservations: number;
    folios: number;
    ledgerTransactions: number;
    inventoryItems: number;
    auditEntries: number;
    attachments?: number;
  };
  notes: string;
  createdAt: string;
}

export interface ImmutableAuditEntry {
  id: string;
  auditRef: string;
  entityType: string;
  entityId: string;
  action: string;
  actorStaffId: string;
  actorName: string;
  actorRole: string;
  branchId: string;
  originalValue: Record<string, unknown> | null;
  modifiedValue: Record<string, unknown> | null;
  reason: string;
  prevHash: string;
  entryHash: string;
  ipAddress: string;
  createdAt: string;
}

export interface StagingCollectionDiff {
  collection: string;
  label: string;
  liveCount: number;
  stagingCount: number;
  addedInStaging: number;
  missingInStaging: number;
  modifiedCount: number;
}

export interface StagingRestoreSession {
  id: string;
  stagingRef: string;
  sourceBackupId: string;
  sourceBackupRef: string;
  pitrTargetTimestamp: string | null;
  filename: string;
  checksumSha256: string;
  status: 'Ready for Review' | 'Applied' | 'Discarded';
  diffs: StagingCollectionDiff[];
  createdByStaffId: string;
  createdByName: string;
  appliedByName: string | null;
  appliedAt: string | null;
  notes: string;
  createdAt: string;
}

export interface DataHealthAlert {
  id: string;
  alertRef: string;
  severity: 'info' | 'warning' | 'critical';
  category: 'backup' | 'sync' | 'security' | 'recovery' | 'anomaly';
  title: string;
  detail: string;
  branchId: string;
  acknowledged: boolean;
  acknowledgedByName: string | null;
  acknowledgedAt: string | null;
  createdAt: string;
}

export interface BackupScheduleConfig {
  enabled: boolean;
  intervalMinutes: number;
  attachmentIntervalMinutes: number;
  retentionCount: number;
  offsiteReplicationEnabled: boolean;
  lastRunAt: string | null;
  lastSuccessfulBackupAt: string | null;
  lastSuccessfulAttachmentBackupAt: string | null;
  nextScheduledBackupAt: string | null;
  nextScheduledAttachmentBackupAt: string | null;
  lastError: string | null;
}

export interface SyncReplicationStatus {
  supabaseConfigured: boolean;
  hasServiceRoleKey: boolean;
  realtimeEnabled: boolean;
  lastSyncAttemptAt: string | null;
  lastSuccessfulSyncAt: string | null;
  pendingReplicationCount: number;
  failedReplicationCount: number;
  lastSyncError: string | null;
  totalIdempotencyKeys: number;
  dbVersion: number;
}

export interface DataHealthOverview {
  schedule: BackupScheduleConfig;
  sync: SyncReplicationStatus;
  backups: BackupSnapshotRecord[];
  stagingRestores: StagingRestoreSession[];
  alerts: DataHealthAlert[];
  immutableAuditLogs: ImmutableAuditEntry[];
  auditChain: {
    verified: boolean;
    checkedCount: number;
    brokenAtRef: string | null;
  };
  pitrGuidance: {
    supported: boolean;
    projectRef: string | null;
    note: string;
  };
  provisionSqlAvailable: boolean;
}

export interface BranchTransferRecord {
  id: string;
  transferRef: string;
  transferType: 'Staff' | 'Guest';
  subjectId: string;
  subjectName: string;
  fromBranchId: string;
  fromBranchName: string;
  toBranchId: string;
  toBranchName: string;
  effectiveDate: string;
  reason: string;
  folioId?: string | null;
  reservationId?: string | null;
  transferredBalanceNgn?: number;
  newRoomNumber?: string | null;
  status: 'Pending Approval' | 'Approved & Completed' | 'Rejected';
  initiatedByStaffId: string;
  initiatedByName: string;
  approvedByStaffId: string | null;
  approvedByName: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ExecutiveReportReview {
  id: string;
  reviewRef: string;
  executiveStaffId: string;
  executiveName: string;
  executiveRole: 'Managing Director' | 'General Manager' | 'Super Administrator';
  branchId: string;
  branchName: string;
  reportScope: string;
  decision: 'Acknowledged' | 'Flagged for Action' | 'Approved';
  comment: string;
  createdAt: string;
}

export interface RoomCategory {
  id: string;
  name: string;
  code: string;
  baseRateNgn: number;
  capacity: number;
  description: string;
  amenities: string[];
  imageUrl: string;
}

export interface Room {
  id: string;
  branchId?: string;
  roomNumber: string;
  floor: number;
  categoryId: string;
  roomType: string;
  rateNgn: number;
  description: string;
  capacity: number;
  amenities: string[];
  photoUrl: string;
  status: RoomStatus;
  activeReservationId: string | null;
  activeFolioId: string | null;
  activeRfidCardId: string | null;
  notes: string;
}

export type ReservationStatus = 'Confirmed' | 'Checked In' | 'Checked Out' | 'Cancelled' | 'No Show';

export interface StayExtensionRecord {
  id: string;
  extensionRef: string;
  additionalDays: number;
  previousCheckOutDate: string;
  newCheckOutDate: string;
  previousScheduledCheckOutAt: string;
  newScheduledCheckOutAt: string;
  additionalChargeNgn: number;
  reason: string;
  status: 'Approved & Applied' | 'Pending Approval' | 'Rejected';
  requestedByStaffId: string;
  requestedByName: string;
  authorizedByName: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface Reservation {
  id: string;
  branchId?: string;
  bookingRef: string;
  source: 'online' | 'walk_in' | 'front_desk';
  guestName: string;
  guestPhone: string;
  guestEmail: string;
  idType: string;
  idNumber: string;
  idNumberEncrypted?: string;
  guestCount: number;
  categoryId: string;
  roomId: string;
  roomNumber: string;
  checkInDate: string;
  checkOutDate: string;
  scheduledCheckOutAt?: string;
  autoCheckedOut?: boolean;
  extensionStatus?: 'None' | 'Extended' | 'Pending Approval';
  extensions?: StayExtensionRecord[];
  corporateAccountId?: string | null;
  corporateAccountNumber?: string | null;
  corporateOrganizationName?: string | null;
  nights: number;
  nightlyRateNgn: number;
  roomSubtotalNgn: number;
  discountNgn: number;
  discountReason: string;
  depositNgn: number;
  status: ReservationStatus;
  folioId: string | null;
  createdAt: string;
  checkedInAt: string | null;
  checkedOutAt: string | null;
  createdByStaffId: string | null;
  createdByName: string;
  notes?: string;
}

export interface RoomChangeRecord {
  id: string;
  changeRef: string;
  branchId: string;
  reservationId: string;
  bookingRef: string;
  folioId: string | null;
  folioNumber: string | null;
  guestName: string;
  previousRoomId: string;
  previousRoomNumber: string;
  newRoomId: string;
  newRoomNumber: string;
  previousRateNgn: number;
  newRateNgn: number;
  reason: string;
  staffId: string;
  staffName: string;
  staffRole: string;
  createdAt: string;
}

export interface GuestSearchResult {
  reservationId: string;
  bookingRef: string;
  folioId: string | null;
  folioNumber: string | null;
  guestName: string;
  guestPhone: string;
  guestEmail: string;
  guestIdType: string;
  guestIdMasked: string;
  roomId: string;
  roomNumber: string;
  roomType: string;
  status: ReservationStatus;
  folioStatus: 'Open' | 'Closed' | null;
  checkInDate: string;
  checkOutDate: string;
  balanceNgn: number;
  corporateOrganizationName?: string | null;
  roomChangeCount: number;
}

export interface ReturningGuestProfile {
  sourceReservationId: string;
  bookingRef: string;
  guestName: string;
  guestPhone: string;
  guestEmail: string;
  idType: string;
  idNumberMasked: string;
  corporateAccountId?: string | null;
  corporateOrganizationName?: string | null;
  totalStays: number;
  lastRoomNumber: string;
  lastCheckOutDate: string;
  lastStatus: ReservationStatus;
}

export type PosTerminalProvider =
  | 'Paystack Terminal'
  | 'Moniepoint POS'
  | 'Opay Business'
  | 'Zenith NIBSS'
  | 'GTBank Terminal';

export interface PosTerminal {
  id: string;
  branchId?: string;
  terminalId: string;
  label: string;
  provider: PosTerminalProvider;
  salesPoint: SalesPointName;
  status: 'Online' | 'Maintenance';
  settledCountToday: number;
  settledVolumeTodayNgn: number;
  lastBatchAt: string | null;
}

export interface TerminalPaymentDetails {
  terminalId: string;
  terminalLabel: string;
  provider: PosTerminalProvider;
  rrn: string;
  authCode: string;
  cardScheme: 'Verve' | 'Mastercard' | 'Visa';
  maskedPan: string;
  settledAt: string;
}

export type SurchargeType = 'None' | 'Percentage' | 'Fixed' | 'Both';

export interface CorporateSurchargeLogEntry {
  id: string;
  previousType: SurchargeType;
  previousPct: number;
  previousFixedNgn: number;
  newType: SurchargeType;
  newPct: number;
  newFixedNgn: number;
  calculatedAmountNgn: number;
  subtotalNgn: number;
  note: string;
  actorStaffId: string;
  actorName: string;
  actorRole: string;
  createdAt: string;
}

export interface FolioEntry {
  id: string;
  branchId?: string;
  folioId: string;
  entryType: 'Charge' | 'Payment' | 'Discount' | 'Adjustment' | 'Refund';
  department: DepartmentName;
  salesPoint: SalesPointName;
  description: string;
  amountNgn: number;
  paymentMethod: PaymentMethod;
  transactionRef: string;
  staffId: string;
  staffName: string;
  terminalPayment?: TerminalPaymentDetails;
  corporatePaymentRef?: string;
  isCorporateSurcharge?: boolean;
  surchargeMeta?: {
    type: SurchargeType;
    pct: number;
    fixedNgn: number;
    subtotalNgn: number;
  };
  voidStatus?: 'None' | 'Flagged for Void' | 'Voided';
  voidReason?: string;
  voidAdminNote?: string;
  createdAt: string;
}

export interface Folio {
  id: string;
  branchId?: string;
  folioNumber: string;
  reservationId: string;
  roomId: string;
  roomNumber: string;
  guestName: string;
  guestPhone: string;
  guestEmail: string;
  corporateAccountId?: string | null;
  corporateAccountNumber?: string | null;
  corporateOrganizationName?: string | null;
  surchargeType?: SurchargeType;
  surchargePct?: number;
  surchargeFixedNgn?: number;
  surchargeAmountNgn?: number;
  surchargeDescription?: string;
  surchargeUpdatedByName?: string | null;
  surchargeUpdatedAt?: string | null;
  surchargeAuditLog?: CorporateSurchargeLogEntry[];
  status: 'Open' | 'Closed';
  totalChargesNgn: number;
  totalPaymentsNgn: number;
  totalDiscountsNgn: number;
  totalAdjustmentsNgn: number;
  balanceNgn: number;
  openedAt: string;
  closedAt: string | null;
}

export interface CorporateAccount {
  id: string;
  accountNumber: string;
  branchId: string;
  organizationName: string;
  contactPerson: string;
  contactEmail: string;
  contactPhone: string;
  agreedRateDiscountPct: number;
  creditLimitNgn: number;
  paymentTerms: 'Net 15' | 'Net 30' | 'Prepaid' | 'On Checkout';
  surchargeType?: SurchargeType;
  surchargePct?: number;
  surchargeFixedNgn?: number;
  surchargeNgn: number;
  surchargeDescription?: string;
  surchargeUpdatedByName?: string | null;
  surchargeUpdatedAt?: string | null;
  status: 'Active' | 'Suspended';
  notes: string;
  createdByName: string;
  createdAt: string;
}

export interface CorporatePaymentRecord {
  id: string;
  paymentRef: string;
  branchId: string;
  corporateAccountId: string;
  corporateAccountNumber: string;
  organizationName: string;
  totalAmountNgn: number;
  paymentMethod: PaymentMethod;
  terminalPayment?: TerminalPaymentDetails;
  referenceNote: string;
  allocations: Array<{
    folioId: string;
    folioNumber: string;
    guestName: string;
    roomNumber: string;
    allocatedNgn: number;
  }>;
  postedByStaffId: string;
  postedByName: string;
  createdAt: string;
}

export interface HotelHall {
  id: string;
  branchId: string;
  name: string;
  capacity: number;
  hourlyRateNgn: number;
  dailyRateNgn: number;
  amenities: string[];
  status: 'Available' | 'Maintenance';
}

export interface EventServiceLine {
  id: string;
  category:
    | 'Hall Rental'
    | 'Food & Catering'
    | 'Drinks & Beverages'
    | 'Accommodation'
    | 'Laundry'
    | 'Other Services';
  department: DepartmentName;
  description: string;
  amountNgn: number;
  paidNgn: number;
}

export interface EventPaymentRecord {
  id: string;
  receiptRef: string;
  amountNgn: number;
  paymentMethod: PaymentMethod;
  terminalPayment?: TerminalPaymentDetails;
  allocations: Array<{
    serviceLineId: string;
    category: string;
    department: DepartmentName;
    amountNgn: number;
  }>;
  staffId: string;
  staffName: string;
  createdAt: string;
}

export interface EventBooking {
  id: string;
  eventRef: string;
  branchId: string;
  hallId: string;
  hallName: string;
  hallCapacity: number;
  clientName: string;
  clientPhone: string;
  clientEmail: string;
  organizationName: string;
  eventType: string;
  eventDate: string;
  startTime: string;
  endTime: string;
  durationHours: number;
  guestCount: number;
  status: 'Quotation' | 'Confirmed' | 'Deposit Paid' | 'In Progress' | 'Completed' | 'Cancelled';
  serviceLines: EventServiceLine[];
  totalCostNgn: number;
  amountPaidNgn: number;
  outstandingBalanceNgn: number;
  payments: EventPaymentRecord[];
  notes: string;
  createdByStaffId: string;
  createdByName: string;
  createdAt: string;
}

export interface MenuItem {
  id: string;
  name: string;
  department: 'Restaurant' | 'Bar';
  salesPoint: 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar';
  category: string;
  priceNgn: number;
  active: boolean;
  linkedInventoryId: string | null;
  linkedInventoryQty: number;
}

export interface OrderLineItem {
  itemId: string;
  name: string;
  qty: number;
  unitPriceNgn: number;
  lineTotalNgn: number;
  tagNumber?: string;
  garmentNotes?: string;
}

export type FolioChargeStatus = 'Pending Front Desk Receipt' | 'Posted to Folio' | 'Rejected';

export interface OrderStatusAuditEntry {
  status: string;
  actorStaffId: string;
  actorName: string;
  actorRole: string;
  note?: string;
  changedAt: string;
}

export interface PosOrder {
  id: string;
  branchId?: string;
  orderRef: string;
  department: 'Restaurant' | 'Bar';
  salesPoint: 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar';
  tableOrRoom: string;
  folioId: string | null;
  roomNumber: string | null;
  guestName: string | null;
  items: OrderLineItem[];
  subtotalNgn: number;
  discountNgn: number;
  totalNgn: number;
  paymentMethod: PaymentMethod;
  terminalPayment?: TerminalPaymentDetails;
  folioChargeStatus?: FolioChargeStatus;
  voidStatus?: 'None' | 'Flagged for Void' | 'Voided';
  voidReason?: string;
  voidAdminNote?: string;
  voidedByName?: string | null;
  voidedAt?: string | null;
  status: 'Pending' | 'Preparing' | 'Served' | 'Settled' | 'Cancelled';
  statusHistory?: OrderStatusAuditEntry[];
  staffId: string;
  staffName: string;
  createdAt: string;
  settledAt: string | null;
}

export interface LaundryServiceItem {
  id: string;
  name: string;
  category: 'Wash & Fold' | 'Dry Clean' | 'Express Press';
  priceNgn: number;
  active?: boolean;
}

export interface LaundryOrder {
  id: string;
  branchId?: string;
  orderRef: string;
  guestName: string;
  customerPhone?: string;
  customerType?: 'In-House Guest' | 'Outside Customer';
  garmentTagCode?: string;
  roomNumber: string | null;
  folioId: string | null;
  items: OrderLineItem[];
  subtotalNgn?: number;
  discountNgn?: number;
  totalNgn: number;
  paymentMethod: PaymentMethod;
  terminalPayment?: TerminalPaymentDetails;
  folioChargeStatus?: FolioChargeStatus;
  voidStatus?: 'None' | 'Flagged for Void' | 'Voided';
  voidReason?: string;
  voidAdminNote?: string;
  voidedByName?: string | null;
  voidedAt?: string | null;
  status: 'Received' | 'Washing' | 'Ironing' | 'Ready' | 'Delivered' | 'Cancelled';
  statusHistory?: OrderStatusAuditEntry[];
  staffId: string;
  staffName: string;
  createdAt: string;
  updatedAt: string;
}

export interface PendingFolioCharge {
  id: string;
  branchId?: string;
  chargeRef: string;
  sourceType: 'POS' | 'Laundry';
  sourceOrderId: string;
  sourceOrderRef: string;
  department: DepartmentName;
  salesPoint: SalesPointName;
  folioId: string;
  roomNumber: string;
  guestName: string;
  description: string;
  items: OrderLineItem[];
  amountNgn: number;
  submittedByStaffId: string;
  submittedByName: string;
  status: 'Pending Front Desk Receipt' | 'Received & Posted' | 'Rejected';
  reviewedByStaffId: string | null;
  reviewedByName: string | null;
  rejectionReason: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface InventoryItem {
  id: string;
  branchId?: string;
  sku: string;
  name: string;
  department: DepartmentName;
  category?: string;
  unit: string;
  storeStock: number;
  departmentStock: number;
  currentStock: number;
  reorderLevel: number;
  departmentReorderLevel?: number;
  unitCostNgn: number;
  voidStatus?: 'None' | 'Flagged for Void' | 'Voided';
  voidReason?: string;
  voidedByName?: string;
  voidedAt?: string;
}

export type RequisitionLineStatus = 'Pending' | 'Released' | 'Rejected';

export interface RequisitionLineItem {
  id?: string;
  itemId: string;
  itemName: string;
  sku?: string;
  unit: string;
  quantityRequested: number;
  quantityReleased?: number;
  unitCostNgn: number;
  status?: RequisitionLineStatus;
  decisionByName?: string | null;
  decisionAt?: string | null;
  rejectionReason?: string;
}

export interface StockRequisition {
  id: string;
  branchId?: string;
  reqRef: string;
  itemId: string;
  itemName: string;
  department: DepartmentName;
  quantityRequested: number;
  items?: RequisitionLineItem[];
  estimatedCostNgn: number;
  requestedByStaffId: string;
  requestedByName: string;
  notes?: string;
  status: 'Pending' | 'Partially Released' | 'Released' | 'Approved' | 'Rejected' | 'Fulfilled';
  approvedByName: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface DamagedStockReport {
  id: string;
  reportRef: string;
  branchId: string;
  itemId: string;
  itemName: string;
  sku: string;
  category: 'Damaged' | 'Expired' | 'Spoiled' | 'Missing / Unaccounted' | 'Unusable';
  quantity: number;
  unit: string;
  location: 'Central Store' | 'Department';
  department: DepartmentName;
  dateIdentified: string;
  reason: string;
  reportedByStaffId: string;
  reportedByName: string;
  evidenceName: string;
  evidenceDataUrl: string;
  estimatedValueNgn: number;
  status: 'Pending Audit Approval' | 'Approved & Written Off' | 'Rejected';
  reviewedByStaffId: string | null;
  reviewedByName: string | null;
  reviewNote: string;
  rejectionReason: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface MarketListItemLine {
  id?: string;
  itemName: string;
  inventoryItemId?: string | null;
  unit: string;
  qty: number;
  receivedQty?: number;
  pendingQty?: number;
  marketPriceNgn: number;
  actualPaidPriceNgn: number;
  supplierName: string;
}

export interface MarketListRecord {
  id: string;
  listRef: string;
  branchId: string;
  title: string;
  department: DepartmentName;
  listDate: string;
  items: MarketListItemLine[];
  totalEstimatedNgn: number;
  totalActualNgn: number;
  varianceNgn: number;
  status: 'Draft' | 'Verified by Cost Control' | 'Approved' | 'Partially Received' | 'Received';
  createdByName: string;
  verifiedByName: string | null;
  approvedByName?: string | null;
  approvedAt?: string | null;
  receivedGrnRefs?: string[];
  createdAt: string;
}

export interface PurchaseCommitment {
  id: string;
  branchId?: string;
  poRef: string;
  supplierName: string;
  department: DepartmentName;
  description: string;
  amountNgn: number;
  status: 'Pending' | 'Approved' | 'Paid' | 'Cancelled';
  createdByName: string;
  approvedByName: string | null;
  createdAt: string;
}

export type PurchaseRequestStage =
  | 'Auditor'
  | 'Cost Control'
  | 'Admin-Finance'
  | 'General Manager'
  | 'Completed';

export type PurchaseRequestStatus =
  | 'Pending'
  | 'Partially Approved'
  | 'Approved'
  | 'Rejected';

export interface PurchaseRequestAuditEntry {
  id: string;
  stage: PurchaseRequestStage;
  action: 'Submitted' | 'Approved' | 'Rejected' | 'Converted to PO' | 'Received to Store';
  actorStaffId: string;
  actorName: string;
  actorRole: string;
  comment: string;
  createdAt: string;
}

export interface PurchaseRequest {
  id: string;
  prRef: string;
  branchId: string;
  itemId?: string | null;
  itemName: string;
  sku?: string;
  unit: string;
  department: DepartmentName;
  quantity: number;
  estimatedUnitCostNgn: number;
  estimatedTotalNgn: number;
  supplierName?: string;
  reason: string;
  dateNeeded: string;
  requestedByStaffId: string;
  requestedByName: string;
  status: PurchaseRequestStatus;
  currentStage: PurchaseRequestStage;
  auditTrail: PurchaseRequestAuditEntry[];
  convertedPoId?: string | null;
  convertedPoRef?: string | null;
  receivedGrnRef?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface StaffNotification {
  id: string;
  notifRef: string;
  branchId: string;
  category: 'Purchase Request' | 'Inventory' | 'Finance' | 'Maintenance' | 'System';
  title: string;
  message: string;
  targetRoles: StaffRole[];
  targetDepartment?: DepartmentName;
  targetTab?: string;
  resourceType?: string;
  resourceId?: string;
  readByStaffIds: string[];
  createdAt: string;
}

export type UtilityCategory = 'Electricity' | 'Cooking Gas' | 'Generator Fuel';

export interface ImageAttachment {
  id: string;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  caption?: string;
  uploadedByStaffId: string;
  uploadedByName: string;
  uploadedByRole?: string;
  uploadedAt: string;
}

export interface DepartmentAttachmentRecord {
  id: string;
  attachmentRef: string;
  branchId: string;
  department: DepartmentName;
  sourceRef?: string;
  title: string;
  caption?: string;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  uploadedByStaffId: string;
  uploadedByName: string;
  uploadedByRole: string;
  uploadedAt: string;
}

export interface UnifiedDepartmentAttachment {
  id: string;
  sourceType: 'Repair' | 'Damaged Stock' | 'Utility Log' | 'Department Record';
  sourceId: string;
  sourceRef: string;
  department: DepartmentName;
  branchId: string;
  title: string;
  caption?: string;
  fileName: string;
  mimeType: string;
  dataUrl: string;
  uploadedByName: string;
  uploadedByRole?: string;
  uploadedAt: string;
  status?: string;
}

export interface UtilityLogEntry {
  id: string;
  logRef: string;
  branchId: string;
  category: UtilityCategory;
  entryType: 'Reading' | 'Receipt' | 'Consumption';
  logDate: string;
  unit: 'kWh' | 'kg' | 'Liters';
  meterOrTankLabel: string;
  openingReading: number;
  closingReading: number;
  quantityDelta: number;
  runtimeHours?: number;
  unitCostNgn: number;
  totalCostNgn: number;
  supplierOrSource?: string;
  invoiceOrMeterRef?: string;
  notes: string;
  attachments?: ImageAttachment[];
  recordedByStaffId: string;
  recordedByName: string;
  auditorVerified: boolean;
  auditorVerifiedByName?: string | null;
  auditorVerifiedAt?: string | null;
  auditorNote?: string;
  createdAt: string;
}

export interface MaintenanceRepairRecord {
  id: string;
  repairRef: string;
  branchId: string;
  assetOrLocation: string;
  category: 'Electrical' | 'Plumbing' | 'HVAC & Cooling' | 'Generator & Power' | 'Kitchen & Gas' | 'Carpentry & Civil' | 'Other';
  priority: 'Low' | 'Medium' | 'High' | 'Critical';
  issueDescription: string;
  actionTaken: string;
  technicianName: string;
  partsCostNgn: number;
  laborCostNgn: number;
  totalCostNgn: number;
  status: 'Reported' | 'In Progress' | 'Awaiting Parts' | 'Completed' | 'Verified by Audit';
  attachments?: ImageAttachment[];
  reportedByStaffId: string;
  reportedByName: string;
  auditorVerifiedByName?: string | null;
  auditorVerifiedAt?: string | null;
  auditorComment?: string;
  createdAt: string;
  completedAt?: string | null;
}

export type MaintenancePurchaseStage =
  | 'Auditor'
  | 'General Manager'
  | 'Accountant'
  | 'Completed';

export interface MaintenancePurchaseAuditEntry {
  id: string;
  stage: MaintenancePurchaseStage;
  action: 'Submitted' | 'Approved' | 'Rejected';
  actorStaffId: string;
  actorName: string;
  actorRole: string;
  comment: string;
  createdAt: string;
}

export interface MaintenancePurchaseRequest {
  id: string;
  mprRef: string;
  branchId: string;
  category: 'Electricity & Electrical' | 'Cooking Gas' | 'Generator Fuel' | 'Spare Parts & Tools' | 'Facility Repair Contractor';
  itemName: string;
  unit: string;
  quantity: number;
  estimatedUnitCostNgn: number;
  estimatedTotalNgn: number;
  vendorName?: string;
  urgency: 'Normal' | 'Urgent' | 'Emergency';
  reason: string;
  dateNeeded: string;
  requestedByStaffId: string;
  requestedByName: string;
  status: 'Pending' | 'Partially Approved' | 'Approved' | 'Rejected';
  currentStage: MaintenancePurchaseStage;
  auditTrail: MaintenancePurchaseAuditEntry[];
  expensePostedRef?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface InventoryMovement {
  id: string;
  branchId?: string;
  itemId: string;
  itemName: string;
  department: DepartmentName;
  location?: 'Central Store' | 'Department';
  movementType: 'Deduction' | 'Restock' | 'Store Release' | 'Requisition' | 'Adjustment' | 'Write-Off' | 'Branch Transfer';
  quantityDelta: number;
  previousStock: number;
  newStock: number;
  reference: string;
  supplierName?: string;
  unitCostNgn?: number;
  notes?: string;
  staffId?: string;
  staffName: string;
  shiftDate?: string;
  shiftRef?: string;
  issuedTo?: string;
  createdAt: string;
}

export type GrnStatus =
  | 'Pending Auditor Approval'
  | 'Approved'
  | 'Rejected'
  | 'Issued'
  | 'Void Requested'
  | 'Voided';

export interface GoodsReceivedNoteLine {
  itemId: string;
  sku: string;
  itemName: string;
  department: DepartmentName;
  unit: string;
  quantity: number;
  unitCostNgn: number;
  lineTotalNgn: number;
  previousStoreStock: number;
  newStoreStock: number;
  marketListLineIndex?: number;
}

export interface GrnAuditEntry {
  id: string;
  action: 'Issued' | 'Submitted for Audit' | 'Auditor Approved' | 'Auditor Rejected' | 'Void Requested' | 'Void Approved' | 'Void Rejected';
  actorStaffId: string;
  actorName: string;
  actorRole: string;
  note: string;
  createdAt: string;
}

export interface GoodsReceivedNote {
  id: string;
  grnNumber: string;
  branchId: string;
  source: 'Direct Receipt' | 'Purchase Request' | 'Market List';
  purchaseRequestId?: string | null;
  purchaseRequestRef?: string | null;
  marketListId?: string | null;
  marketListRef?: string | null;
  supplierName: string;
  receivedDate: string;
  notes: string;
  items: GoodsReceivedNoteLine[];
  totalUnits: number;
  totalValueNgn: number;
  status: GrnStatus;
  createdByStaffId: string;
  createdByName: string;
  createdAt: string;
  auditorApproval?: {
    decision: 'Approved' | 'Rejected';
    actorStaffId: string;
    actorName: string;
    actorRole: string;
    comment: string;
    resolvedAt: string;
  } | null;
  voidRequest?: {
    reason: string;
    requestedByStaffId: string;
    requestedByName: string;
    requestedByRole: string;
    requestedAt: string;
  } | null;
  voidResolution?: {
    decision: 'Approved' | 'Rejected';
    actorStaffId: string;
    actorName: string;
    actorRole: string;
    comment: string;
    resolvedAt: string;
    reversalMovementRefs?: string[];
  } | null;
  auditTrail: GrnAuditEntry[];
}

// Multiple Generators & Automated Fuel Consumption Tracking
export interface GeneratorAsset {
  id: string;
  branchId: string;
  code: string;
  name: string;
  ratedCapacityKva: number;
  fuelConsumptionLph: number;
  tankCapacityLiters: number;
  currentTankLiters: number;
  status: 'Standby' | 'Running' | 'Maintenance';
  totalRuntimeHours: number;
  totalFuelDischargedLiters: number;
  totalFuelConsumedCalculatedLiters: number;
  notes: string;
  createdAt: string;
}

export interface FuelLedgerEntry {
  id: string;
  entryRef: string;
  branchId: string;
  entryType: 'Received' | 'Discharged' | 'Run Log';
  logDate: string;
  generatorId?: string | null;
  generatorName?: string | null;
  quantityLiters: number;
  runtimeHours?: number;
  fuelConsumptionRateLph?: number;
  calculatedConsumptionLiters?: number;
  openingTankLiters: number;
  closingTankLiters: number;
  unitCostNgn: number;
  totalCostNgn: number;
  supplierOrReceiver: string;
  invoiceRef: string;
  notes: string;
  recordedByStaffId: string;
  recordedByName: string;
  auditorVerified: boolean;
  auditorVerifiedByName?: string | null;
  auditorVerifiedAt?: string | null;
  voidStatus?: 'None' | 'Flagged for Void' | 'Voided';
  voidReason?: string;
  voidedByName?: string;
  voidedAt?: string;
  createdAt: string;
}

// Maintenance Store (Hardware, Fuel, Gas, Electrical, Plumbing, etc.)
export type MaintenanceStoreCategory =
  | 'Hardware'
  | 'Fuel'
  | 'Gas'
  | 'Electrical'
  | 'Plumbing'
  | 'HVAC & Cooling'
  | 'Paints & Civil'
  | 'Tools'
  | 'Spare Parts'
  | 'Other';

export interface MaintenanceStoreItem {
  id: string;
  branchId: string;
  sku: string;
  name: string;
  category: MaintenanceStoreCategory;
  unit: string;
  currentStock: number;
  reorderLevel: number;
  unitCostNgn: number;
  location: string;
  supplierName: string;
  notes: string;
  voidStatus?: 'None' | 'Flagged for Void' | 'Voided';
  voidReason?: string;
  voidedByName?: string;
  voidedAt?: string;
  updatedAt: string;
}

export interface MaintenanceStoreMovement {
  id: string;
  moveRef: string;
  branchId: string;
  itemId: string;
  itemName: string;
  category: MaintenanceStoreCategory;
  movementType: 'Receipt' | 'Issue' | 'Purchase Receipt' | 'Adjustment';
  quantityDelta: number;
  previousStock: number;
  newStock: number;
  unitCostNgn: number;
  totalCostNgn: number;
  issuedTo: string;
  supplierName?: string;
  purchaseRequestRef?: string;
  notes: string;
  staffId: string;
  staffName: string;
  createdAt: string;
}

// Housekeeping Inventory & Write-Off Approvals
export type HousekeepingItemCategory =
  | 'Linen & Bedding'
  | 'Pillows & Cases'
  | 'Beds & Mattresses'
  | 'Furniture & Tables'
  | 'Towels & Bath'
  | 'Guest Amenities'
  | 'Curtains & Decor'
  | 'Cleaning Supplies';

export interface HousekeepingInventoryItem {
  id: string;
  branchId: string;
  code: string;
  name: string;
  category: HousekeepingItemCategory;
  unit: string;
  totalStock: number;
  inUseStock: number;
  storeStock: number;
  damagedStock: number;
  writtenOffTotal: number;
  reorderLevel: number;
  unitValueNgn: number;
  condition: 'Good' | 'Fair' | 'Needs Replacement';
  location: string;
  notes: string;
  voidStatus?: 'None' | 'Flagged for Void' | 'Voided';
  voidReason?: string;
  voidedByName?: string;
  voidedAt?: string;
  updatedAt: string;
}

export interface HousekeepingWriteOffRequest {
  id: string;
  writeOffRef: string;
  branchId: string;
  itemId: string;
  itemName: string;
  category: HousekeepingItemCategory;
  sourceBucket: 'storeStock' | 'inUseStock' | 'damagedStock';
  quantity: number;
  unitValueNgn: number;
  estimatedLossNgn: number;
  reason: 'Damaged / Torn' | 'Worn Out' | 'Stained Beyond Recovery' | 'Lost / Missing' | 'Broken Furniture' | 'Expired Amenity';
  conditionNote: string;
  requestedByStaffId: string;
  requestedByName: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  reviewedByStaffId?: string | null;
  reviewedByName?: string | null;
  reviewedByRole?: string | null;
  reviewComment?: string;
  reviewedAt?: string | null;
  createdAt: string;
}

export interface LedgerTransaction {
  id: string;
  branchId?: string;
  txRef: string;
  dateLagos: string;
  department: DepartmentName;
  salesPoint: SalesPointName | 'Central Store';
  txType: 'Revenue' | 'Refund' | 'Discount' | 'Expense' | 'Purchase Commitment' | 'Void';
  paymentMethod: PaymentMethod;
  amountNgn: number;
  description: string;
  folioId: string | null;
  reservationId: string | null;
  corporateAccountId?: string | null;
  sourceEventId?: string | null;
  staffId: string;
  staffName: string;
  terminalPayment?: TerminalPaymentDetails;
  voided?: boolean;
  voidRef?: string;
  flaggedForAudit?: boolean;
  flagComment?: string;
  createdAt: string;
}

export interface ExpenseRecord {
  id: string;
  branchId?: string;
  expenseRef: string;
  department: DepartmentName;
  category: string;
  description: string;
  amountNgn: number;
  paymentMethod: PaymentMethod;
  recordedByName: string;
  dateLagos: string;
  createdAt: string;
}

export interface ApprovalRequest {
  id: string;
  branchId?: string;
  reqRef: string;
  requestType:
    | 'Discount'
    | 'Refund'
    | 'Requisition'
    | 'Purchase Commitment'
    | 'Reservation Cancel'
    | 'Stay Extension';
  department: DepartmentName;
  title: string;
  description: string;
  amountNgn: number;
  targetId: string;
  requestedByStaffId: string;
  requestedByName: string;
  status: 'Pending' | 'Approved' | 'Rejected';
  reviewedByName: string | null;
  reviewNotes: string;
  createdAt: string;
  resolvedAt: string | null;
}

export interface ShiftAdjustmentRecord {
  id: string;
  adjustmentRef: string;
  field: string;
  previousValueNgn: number;
  newValueNgn: number;
  reason: string;
  adjustedByStaffId: string;
  adjustedByName: string;
  adjustedByRole: string;
  createdAt: string;
}

export interface ShiftReport {
  id: string;
  branchId?: string;
  shiftRef: string;
  staffId: string;
  staffName: string;
  department: DepartmentName;
  salesPoint: SalesPointName;
  shiftDate: string;
  shiftType?: 'Morning' | 'Afternoon' | 'Night' | '24h Shift';
  status: 'Open' | 'Submitted' | 'Reconciled' | 'Reviewed' | 'Clarification Requested';
  expectedCashNgn: number;
  expectedPosNgn: number;
  expectedTransferNgn: number;
  expectedFolioNgn?: number;
  expectedCorporateNgn?: number;
  expectedOtherNgn?: number;
  declaredCashNgn: number;
  declaredPosNgn: number;
  declaredTransferNgn: number;
  declaredOtherNgn?: number;
  varianceNgn: number;
  notes: string;
  reviewedByStaffId?: string | null;
  reviewedByName?: string | null;
  reviewedAt?: string | null;
  reviewComment?: string;
  flaggedTransactionRefs?: string[];
  adjustments?: ShiftAdjustmentRecord[];
  openedAt: string;
  submittedAt: string | null;
}

export interface ShiftLogEntry {
  id: string;
  branchId?: string;
  logRef: string;
  logDate: string;
  shiftPeriod: string;
  unit: OperationalUnitName;
  assignedStaffIds: string[];
  assignedStaffNames: string[];
  title: string;
  activities: string;
  handoverNotes: string;
  status: 'Active' | 'Handed Over' | 'Reviewed';
  recordedByStaffId: string;
  recordedByName: string;
  recordedByRole: string;
  reviewedByName: string | null;
  createdAt: string;
  updatedAt: string;
}

export type HandoverModuleScope = 'POS' | 'Inventory';

export interface ShiftHandover {
  id: string;
  branchId?: string;
  handoverRef: string;
  shiftDate: string;
  shiftPeriod: string;
  moduleScope: HandoverModuleScope;
  department: DepartmentName;
  unit: OperationalUnitName;
  outgoingStaffId: string;
  outgoingStaffName: string;
  outgoingStaffRole: StaffRole;
  incomingStaffId: string | null;
  incomingStaffName: string | null;
  summaryReport: string;
  cashFloatNgn: number;
  stockAndEquipmentStatus: string;
  pendingTasks: string;
  status: 'Pending Acknowledgment' | 'Acknowledged';
  acknowledgedByStaffId: string | null;
  acknowledgedByName: string | null;
  acknowledgmentNote: string;
  discrepancyFlagged: boolean;
  submittedAt: string;
  acknowledgedAt: string | null;
}

export interface AuditFinding {
  id: string;
  branchId?: string;
  auditRef: string;
  shiftDate: string;
  category:
    | 'Shift Variance'
    | 'Revenue & Discount'
    | 'Folio Integrity'
    | 'Inventory Control'
    | 'RFID & Access'
    | 'Security & Access'
    | 'General Audit';
  severity: 'Low' | 'Medium' | 'High';
  targetRef: string;
  department: DepartmentName;
  title: string;
  notes: string;
  status: 'Open' | 'Cleared' | 'Escalated';
  auditorStaffId: string;
  auditorName: string;
  resolvedByName: string | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface RfidCard {
  id: string;
  branchId?: string;
  cardUid: string;
  label: string;
  boundRoomId?: string | null;
  boundRoomNumber?: string | null;
  boundByName?: string | null;
  boundAt?: string | null;
  lockSyncStatus?: 'Standby' | 'Pending Lock Sync' | 'Synced' | 'Deactivated';
  roomId: string | null;
  roomNumber: string | null;
  reservationId: string | null;
  guestName: string | null;
  status: 'Active' | 'Standby' | 'Revoked' | 'Lost' | 'Unassigned' | 'Expired';
  expiresAt?: string | null;
  autoExpired?: boolean;
  issuedAt: string | null;
  revokedAt: string | null;
  issuedByName: string | null;
}

export type RfidAccessEventType =
  | 'Door Scan'
  | 'Keycard Issued'
  | 'Keycard Revoked'
  | 'Marked Lost'
  | 'Auto-Expired'
  | 'Card Bound to Room'
  | 'Card Cleared by ICT';

export interface RfidAccessLog {
  id: string;
  branchId?: string;
  cardUid: string;
  roomNumber: string;
  guestName: string | null;
  eventType?: RfidAccessEventType;
  staffId?: string | null;
  staffName?: string | null;
  staffRole?: string | null;
  result: 'Granted' | 'Denied';
  reason: string;
  scannedAt: string;
}

export interface ActivityLog {
  id: string;
  branchId?: string;
  action: string;
  department: DepartmentName;
  actorName: string;
  actorRole: string;
  details: string;
  createdAt: string;
}

export interface PosCatalogChangeLog {
  id: string;
  logRef: string;
  action: 'Added' | 'Removed' | 'Restored';
  salesPoint: 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar' | 'Laundry Desk';
  department: DepartmentName;
  itemId: string;
  itemName: string;
  category: string;
  priceNgn: number;
  reason: string;
  actorStaffId: string;
  actorName: string;
  actorRole: StaffRole;
  createdAt: string;
}

export type VoidSourceType =
  | 'POS'
  | 'Laundry'
  | 'Front Desk'
  | 'Inventory'
  | 'Maintenance Store'
  | 'Housekeeping Inventory'
  | 'Fuel Ledger';

export interface VoidRequest {
  id: string;
  branchId?: string;
  voidRef: string;
  sourceType: VoidSourceType;
  voidScope?: 'Sale' | 'Non-Sale';
  approvalAuthority?: 'Accountant (Finance Void)' | 'Auditor (Audit Void)';
  sourceId: string;
  sourceRef: string;
  department: DepartmentName;
  salesPoint: SalesPointName | 'Central Store';
  amountNgn: number;
  paymentMethod: PaymentMethod;
  flagReason: string;
  flaggedByStaffId: string;
  flaggedByName: string;
  flaggedByRole: StaffRole;
  status: 'Pending Void' | 'Voided' | 'Rejected';
  adminNote: string;
  reviewedByStaffId: string | null;
  reviewedByName: string | null;
  reviewedByRole: StaffRole | null;
  createdAt: string;
  resolvedAt: string | null;
}

export interface RecipeIngredientLine {
  id: string;
  inventoryItemId?: string | null;
  ingredientName: string;
  measurementQty: number;
  measurementUnit: string;
  unitCostNgn: number;
  lineCostNgn: number;
}

export interface CostingApprovalSignOff {
  approved: boolean;
  rejected?: boolean;
  actorStaffId: string | null;
  actorName: string | null;
  approvedAt: string | null;
  note: string;
}

export interface PosRecipeCosting {
  id: string;
  costRef: string;
  menuItemId: string;
  menuItemName: string;
  department: 'Restaurant' | 'Bar';
  salesPoint: 'Main Restaurant' | 'Sky Lounge Bar' | 'Pool Bar';
  category: string;
  portionSizeLabel: string;
  yieldPortions: number;
  ingredients: RecipeIngredientLine[];
  totalIngredientCostNgn: number;
  overheadAndPrepNgn: number;
  totalCostPerPortionNgn: number;
  currentSellingPriceNgn: number;
  proposedSellingPriceNgn: number;
  foodCostPct: number;
  grossMarginNgn: number;
  notes: string;
  approvals: {
    auditor: CostingApprovalSignOff;
    administrator: CostingApprovalSignOff;
    posSupervisor: CostingApprovalSignOff;
  };
  status: 'Pending Approvals' | 'Approved & Active' | 'Rejected';
  rejectionReason: string;
  createdByStaffId: string;
  createdByName: string;
  updatedAt: string;
  activatedAt: string | null;
}

export interface PublicHotelCatalog {
  hotelName: string;
  timezone: string;
  currency: string;
  branches: Array<{ id: string; code: string; name: string; city: string }>;
  categories: RoomCategory[];
  availabilitySummary: Array<{
    categoryId: string;
    totalRooms: number;
    availableNow: number;
  }>;
  menuHighlights: MenuItem[];
}

export interface ManagementStateSnapshot {
  branches: HotelBranch[];
  branchTransfers: BranchTransferRecord[];
  executiveReviews: ExecutiveReportReview[];
  categories: RoomCategory[];
  rooms: Room[];
  reservations: Reservation[];
  roomChanges: RoomChangeRecord[];
  folios: Folio[];
  folioEntries: FolioEntry[];
  pendingFolioCharges: PendingFolioCharge[];
  corporateAccounts: CorporateAccount[];
  corporatePayments: CorporatePaymentRecord[];
  halls: HotelHall[];
  eventBookings: EventBooking[];
  menuItems: MenuItem[];
  posOrders: PosOrder[];
  laundryServices: LaundryServiceItem[];
  laundryOrders: LaundryOrder[];
  inventoryItems: InventoryItem[];
  stockRequisitions: StockRequisition[];
  damagedStockReports: DamagedStockReport[];
  marketLists: MarketListRecord[];
  purchaseCommitments: PurchaseCommitment[];
  purchaseRequests: PurchaseRequest[];
  goodsReceivedNotes: GoodsReceivedNote[];
  inventoryMovements: InventoryMovement[];
  utilityLogs: UtilityLogEntry[];
  generators?: GeneratorAsset[];
  fuelLedger?: FuelLedgerEntry[];
  centralFuelTankLiters?: number;
  maintenanceRepairs: MaintenanceRepairRecord[];
  maintenancePurchaseRequests: MaintenancePurchaseRequest[];
  maintenanceStoreItems?: MaintenanceStoreItem[];
  maintenanceStoreMovements?: MaintenanceStoreMovement[];
  housekeepingInventoryItems?: HousekeepingInventoryItem[];
  housekeepingWriteOffs?: HousekeepingWriteOffRequest[];
  departmentAttachments?: DepartmentAttachmentRecord[];
  ledgerTransactions: LedgerTransaction[];
  expenses: ExpenseRecord[];
  approvals: ApprovalRequest[];
  shiftReports: ShiftReport[];
  shiftLogs: ShiftLogEntry[];
  shiftHandovers: ShiftHandover[];
  auditFindings: AuditFinding[];
  posTerminals: PosTerminal[];
  posCatalogLogs: PosCatalogChangeLog[];
  voidRequests: VoidRequest[];
  recipeCostings: PosRecipeCosting[];
  rfidCards: RfidCard[];
  rfidAccessLogs: RfidAccessLog[];
  activityLogs: ActivityLog[];
  notifications: StaffNotification[];
  staffUsers: StaffUser[];
  sessions?: StaffSession[];
  loginAttempts?: LoginAttemptRecord[];
  securityAuditTrails?: SecurityAuditEntry[];
  backups?: BackupSnapshotRecord[];
  securityPolicy: {
    mfaRequiredForPrivileged: boolean;
    sessionIdleTimeoutMinutes: number;
    sessionAbsoluteHours: number;
    maxFailedLoginAttempts: number;
    lockoutDurationMinutes: number;
    minPasswordLength: number;
    automatedCheckoutTimeWat: string;
  };
  integrationStatus: {
    firebaseConfigured: boolean;
    storageMode: string;
    timezone: string;
    currency: string;
    encryptionAlgorithm: string;
  };
}

export type ExternalSiteCategory =
  | 'OTA / Booking Channel'
  | 'Corporate Portal'
  | 'Webhook Endpoint'
  | 'CRM & Analytics'
  | 'Custom Integration';

export type WebhookEventType = string;

export type CustomSettingSection =
  | 'general'
  | 'external'
  | 'storage'
  | 'email'
  | 'payments'
  | 'security'
  | 'custom';

export type CustomSettingValueType = 'text' | 'number' | 'boolean' | 'url' | 'json';

export interface CustomSettingRecord {
  id: string;
  section: CustomSettingSection;
  key: string;
  label: string;
  valueType: CustomSettingValueType;
  value: string | number | boolean;
  description: string;
  updatedAt: string;
  updatedByName: string;
}

export interface CustomEnvVarDefinition {
  id: string;
  name: string;
  category: EnvVarStatusItem['category'];
  description: string;
  required: boolean;
}

export interface StorageBucketProfile {
  id: string;
  label: string;
  bucketName: string;
  tableName: string;
  provider: 'Supabase Storage' | 'Local Encrypted Store' | 'S3 Compatible';
  useSignedUrls: boolean;
  isDefault: boolean;
  notes: string;
}

export interface EmailSenderProfile {
  id: string;
  label: string;
  senderName: string;
  fromAddress: string;
  replyToAddress: string;
  purpose: string;
  isDefault: boolean;
}

export interface ExternalSiteIntegration {
  id: string;
  name: string;
  category: ExternalSiteCategory;
  siteUrl: string;
  webhookUrl: string;
  events: WebhookEventType[];
  enabled: boolean;
  notes: string;
  lastPingStatus?: 'ok' | 'failed' | null;
  lastPingCode?: number | null;
  lastPingLatencyMs?: number | null;
  lastPingAt?: string | null;
  lastPingMessage?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface PaymentGatewaySetting {
  id: string;
  provider: string;
  enabled: boolean;
  mode: 'Test' | 'Live';
  settlementCurrency: string;
  envSecretName?: string;
  notes?: string;
  isCustom?: boolean;
}

export type AllowedStorageMimeType =
  | 'image/jpeg'
  | 'image/png'
  | 'image/webp'
  | 'text/plain'
  | 'text/csv'
  | 'text/markdown'
  | 'application/json';

export interface SystemSettingsConfig {
  general: {
    appName: string;
    primaryDomain: string;
    supportEmail: string;
    supportPhone: string;
    timezone: string;
    currency: string;
    standardCheckOutTimeWat: string;
    publicBookingEnabled: boolean;
    maintenanceMode: boolean;
    maintenanceMessage: string;
  };
  storage: {
    provider: 'Local Encrypted Store' | 'Supabase Storage' | 'Hybrid';
    maxUploadSizeMb: number;
    maxImageDimensionPx: number;
    allowedMimeTypes: AllowedStorageMimeType[];
    useSignedUrls: boolean;
    signedUrlExpirySeconds: number;
  };
  email: {
    senderName: string;
    fromAddress: string;
    replyToAddress: string;
    welcomeEmailEnabled: boolean;
    deliveryMode: 'Live Send' | 'Queue Only';
  };
  paymentGateways: PaymentGatewaySetting[];
  externalSites: ExternalSiteIntegration[];
  customWebhookEvents: string[];
  storageProfiles: StorageBucketProfile[];
  emailProfiles: EmailSenderProfile[];
  customEnvVars: CustomEnvVarDefinition[];
  customSettings: CustomSettingRecord[];
  security: {
    mfaRequiredForPrivileged: boolean;
    sessionIdleTimeoutMinutes: number;
    maxFailedLoginAttempts: number;
    allowedCorsOrigins: string[];
  };
  updatedAt: string;
  updatedByName: string;
}

export type EnvVarStatusState = 'configured' | 'placeholder' | 'missing';
export type RuntimeCredentialSource = 'database' | 'env' | 'placeholder' | 'missing';

export interface EnvVarStatusItem {
  id?: string;
  name: string;
  category:
    | 'Supabase Storage'
    | 'Email & Notifications'
    | 'AI Services'
    | 'Payments'
    | 'Core & Security'
    | 'Custom Integration';
  description: string;
  required: boolean;
  status: EnvVarStatusState;
  source?: RuntimeCredentialSource;
  hasDbOverride?: boolean;
  keyFingerprint?: string | null;
  fallbackUsed?: string | null;
  isCustom?: boolean;
}

export interface StoredRuntimeSecretRecord {
  key: string;
  category: EnvVarStatusItem['category'];
  label: string;
  description: string;
  isSecret: boolean;
  encryptedValue: string;
  keyFingerprint: string;
  updatedAt: string;
  updatedByStaffId: string;
  updatedByName: string;
}

export interface RuntimeCredentialView {
  key: string;
  category: EnvVarStatusItem['category'];
  label: string;
  description: string;
  isSecret: boolean;
  required: boolean;
  protected: boolean;
  status: EnvVarStatusState;
  source: RuntimeCredentialSource;
  hasDbOverride: boolean;
  hasEnvFallback: boolean;
  fallbackKeyUsed: string | null;
  maskedPreview: string;
  keyFingerprint: string | null;
  updatedAt: string | null;
  updatedByName: string | null;
}

export interface RuntimeCredentialsPayload {
  credentials: RuntimeCredentialView[];
  summary: {
    total: number;
    dbOverrides: number;
    envFallbacks: number;
    missing: number;
    lastBootstrappedAt: string | null;
    encryptionKeySource: 'ENCRYPTION_KEY' | 'SESSION_SECRET' | 'derived-dev';
  };
  protectedKeys: string[];
}

export interface SupabaseProvisionResult {
  ok: boolean;
  methodUsed: 'management-api' | 'postgres' | null;
  bucket: string;
  tableName: string;
  projectRef: string | null;
  enabledMimeTypes: AllowedStorageMimeType[];
  maxUploadSizeMb: number;
  useSignedUrls: boolean;
  steps: Array<{
    method: 'management-api' | 'postgres';
    status: 'ok' | 'skipped' | 'failed';
    message: string;
  }>;
  verification: {
    ran: boolean;
    ok: boolean;
    storageOk: boolean;
    storageMessage: string;
    tableOk: boolean;
    tableMessage: string;
  };
  message: string;
}

export interface SystemSettingsPayload {
  settings: SystemSettingsConfig;
  envChecklist: EnvVarStatusItem[];
  supabaseStatus: {
    configured: boolean;
    hasUrl: boolean;
    hasAnonKey: boolean;
    bucket: string;
    tableName: string;
    urlSource?: RuntimeCredentialSource;
    keySource?: RuntimeCredentialSource;
    projectRef?: string | null;
    hasAccessToken?: boolean;
    accessTokenSource?: RuntimeCredentialSource;
    hasDatabaseUrl?: boolean;
    databaseUrlSource?: RuntimeCredentialSource;
  };
  emailConfigured: boolean;
  emailSource?: RuntimeCredentialSource;
  inboundCallbackBaseUrl: string;
}
