import type {
  BackupSnapshotRecord,
  BranchTransferRecord,
  CorporateAccount,
  CorporatePaymentRecord,
  DamagedStockReport,
  EventBooking,
  ExecutiveReportReview,
  GoodsReceivedNote,
  GuestSearchResult,
  HotelBranch,
  MaintenancePurchaseRequest,
  MaintenanceRepairRecord,
  ManagementStateSnapshot,
  MarketListRecord,
  NetworkRestrictionMode,
  PublicHotelCatalog,
  PurchaseRequest,
  ReturningGuestProfile,
  RoomChangeRecord,
  ShiftReport,
  StaffNotification,
  StaffRole,
  StaffSession,
  StaffUser,
  SurchargeType,
  UtilityCategory,
  UtilityLogEntry,
} from '../types/hotel';

const TOKEN_KEY = 'gladmann_staff_token';
const CSRF_KEY = 'gladmann_csrf_token';

export type LoginResponse =
  | {
      mfaRequired: true;
      challengeToken: string;
      mfaMethod: string;
      staffName: string;
      staffRole: StaffRole;
      verificationCodePreview: string;
    }
  | {
      mfaRequired?: false;
      user: StaffUser;
      token: string;
      csrfToken?: string;
      sessionId?: string;
    };

export function getStoredToken(): string | null {
  try {
    return window.sessionStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function setStoredToken(token: string | null): void {
  try {
    if (token) {
      window.sessionStorage.setItem(TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(TOKEN_KEY);
    }
  } catch {
    // Ignore storage restriction errors
  }
}

export function getStoredCsrf(): string | null {
  try {
    const fromStorage = window.sessionStorage.getItem(CSRF_KEY);
    if (fromStorage) return fromStorage;
    if (typeof document !== 'undefined' && document.cookie) {
      for (const part of document.cookie.split(';')) {
        const idx = part.indexOf('=');
        if (idx === -1) continue;
        if (part.slice(0, idx).trim() === 'gladmann_csrf') {
          return decodeURIComponent(part.slice(idx + 1).trim());
        }
      }
    }
    return null;
  } catch {
    return null;
  }
}

export function setStoredCsrf(token: string | null): void {
  try {
    if (token) {
      window.sessionStorage.setItem(CSRF_KEY, token);
    } else {
      window.sessionStorage.removeItem(CSRF_KEY);
    }
  } catch {
    // Ignore storage restriction errors
  }
}

async function request<T>(
  url: string,
  options: RequestInit & { idempotencyKey?: string } = {}
): Promise<T> {
  const token = getStoredToken();
  const csrf = getStoredCsrf();
  const headers = new Headers(options.headers || {});
  if (!headers.has('Content-Type') && options.body) {
    headers.set('Content-Type', 'application/json');
  }
  if (token && !headers.has('Authorization')) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  const method = (options.method || 'GET').toUpperCase();
  if (csrf && !['GET', 'HEAD', 'OPTIONS'].includes(method) && !headers.has('X-CSRF-Token')) {
    headers.set('X-CSRF-Token', csrf);
  }
  if (options.idempotencyKey && !headers.has('X-Idempotency-Key')) {
    headers.set('X-Idempotency-Key', options.idempotencyKey);
  }

  const { idempotencyKey: _ignored, ...fetchOpts } = options;
  const res = await fetch(url, {
    ...fetchOpts,
    headers,
    credentials: 'include',
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(
      (data && (data.error || data.message)) || `Request failed (${res.status})`
    );
  }
  return data as T;
}

export const api = {
  getPublicCatalog: () => request<PublicHotelCatalog>('/api/public/catalog'),

  checkAvailability: (checkIn: string, checkOut: string, guests: number) =>
    request<{
      checkIn: string;
      checkOut: string;
      nights: number;
      guests: number;
      results: Array<{
        category: PublicHotelCatalog['categories'][number];
        availableCount: number;
        nights: number;
        estimatedTotalNgn: number;
      }>;
    }>(`/api/public/availability?checkIn=${encodeURIComponent(checkIn)}&checkOut=${encodeURIComponent(checkOut)}&guests=${guests}`),

  createPublicReservation: (payload: {
    categoryId: string;
    checkInDate: string;
    checkOutDate: string;
    guestName: string;
    guestPhone: string;
    guestEmail: string;
    guestCount: number;
    depositNgn?: number;
    paymentMethod?: string;
  }) => request<{ reservation: any }>('/api/public/reservations', { method: 'POST', body: JSON.stringify(payload) }),

  lookupPublicReservation: (bookingRef: string, contact: string) =>
    request<{
      bookingRef: string;
      guestName: string;
      categoryName: string;
      roomNumber: string;
      checkInDate: string;
      checkOutDate: string;
      nights: number;
      nightlyRateNgn: number;
      roomSubtotalNgn: number;
      discountNgn: number;
      depositNgn: number;
      status: string;
    }>(
      `/api/public/reservations/lookup?bookingRef=${encodeURIComponent(bookingRef)}&contact=${encodeURIComponent(contact)}`
    ),

  login: async (username: string, password: string): Promise<LoginResponse> => {
    const res = await request<LoginResponse>('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ username, password }),
    });
    if (!('mfaRequired' in res && res.mfaRequired)) {
      const authed = res as { user: StaffUser; token: string; csrfToken?: string };
      setStoredToken(authed.token);
      if (authed.csrfToken) setStoredCsrf(authed.csrfToken);
    }
    return res;
  },

  verifyMfa: async (challengeToken: string, code: string): Promise<StaffUser> => {
    const res = await request<{ user: StaffUser; token: string; csrfToken?: string; sessionId?: string }>(
      '/api/auth/mfa/verify',
      {
        method: 'POST',
        body: JSON.stringify({ challengeToken, code }),
      }
    );
    setStoredToken(res.token);
    if (res.csrfToken) setStoredCsrf(res.csrfToken);
    return res.user;
  },

  changePassword: (currentPassword: string, newPassword: string) =>
    request<{ ok: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ currentPassword, newPassword }),
    }),

  logout: async () => {
    try {
      await request<{ ok: boolean }>('/api/auth/logout', { method: 'POST' });
    } finally {
      setStoredToken(null);
      setStoredCsrf(null);
    }
    return { ok: true };
  },

  getMe: async () => {
    const res = await request<{ user: StaffUser; csrfToken?: string; sessionId?: string }>('/api/auth/me');
    if (res.csrfToken) setStoredCsrf(res.csrfToken);
    return res;
  },

  getManagementState: () => request<ManagementStateSnapshot>('/api/staff/state'),

  // Security & Backups
  getMfaSetup: () =>
    request<{ mfaEnabled: boolean; secretPreview: string; currentTotp: string }>('/api/staff/security/mfa-setup'),

  revokeSession: (id: string) =>
    request<{ session: StaffSession }>(`/api/staff/security/sessions/${id}/revoke`, { method: 'POST' }),

  unlockUserAccount: (userId: string) =>
    request<{ ok: boolean; email: string }>('/api/staff/security/unlock-user', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    }),

  updateSecurityPolicy: (payload: Record<string, unknown>) =>
    request<{ securityPolicy: ManagementStateSnapshot['securityPolicy'] }>('/api/staff/security/policy', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createEncryptedBackup: (notes?: string) =>
    request<{ backup: BackupSnapshotRecord }>('/api/staff/security/backups', {
      method: 'POST',
      body: JSON.stringify({ notes }),
    }),

  restoreEncryptedBackup: (backupId: string, confirmation: string) =>
    request<{ restoredRef: string; safetyBackupRef: string }>(`/api/staff/security/backups/${backupId}/restore`, {
      method: 'POST',
      body: JSON.stringify({ confirmation }),
    }),

  getClientNetworkInfo: () =>
    request<{ detectedIp: string; isPrivateLan: boolean }>('/api/staff/security/client-ip'),

  updateStaffNetworkRestriction: (
    userId: string,
    payload: {
      networkRestrictionMode: NetworkRestrictionMode;
      allowedStaticIps: string[];
      allowedLanCidrs: string[];
    }
  ) =>
    request<{ user: StaffUser }>(`/api/staff/security/users/${userId}/network-restriction`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Multi-Branch & Executive Reviews & Branch Transfers
  createBranch: (payload: Record<string, unknown>) =>
    request<{ branch: HotelBranch }>('/api/staff/branches', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateBranch: (id: string, payload: Record<string, unknown>) =>
    request<{ branch: HotelBranch }>(`/api/staff/branches/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  assignExecutiveBranches: (payload: { staffId: string; assignedBranchIds: string[]; canReviewReports: boolean }) =>
    request<{ ok: boolean; assignedBranchIds: string[]; canReviewReports: boolean }>(
      '/api/staff/branches/assign-executive',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  submitExecutiveReview: (payload: {
    branchId: string;
    reportScope: string;
    decision: 'Acknowledged' | 'Flagged for Action' | 'Approved';
    comment: string;
  }) =>
    request<{ review: ExecutiveReportReview }>('/api/staff/executive-reviews', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  transferStaffBranch: (payload: {
    staffId: string;
    toBranchId: string;
    effectiveDate: string;
    reason: string;
  }) =>
    request<{ transfer: BranchTransferRecord }>('/api/staff/transfers/staff', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  transferGuestBranch: (payload: {
    reservationId: string;
    toBranchId: string;
    targetRoomId?: string;
    reason: string;
  }) =>
    request<{ transfer: BranchTransferRecord }>('/api/staff/transfers/guest', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Front Desk, 2PM Auto-Checkout & Extensions
  createCategory: (payload: Record<string, unknown>) =>
    request('/api/staff/categories', { method: 'POST', body: JSON.stringify(payload) }),

  updateCategory: (id: string, payload: Record<string, unknown>) =>
    request(`/api/staff/categories/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  createRoom: (payload: Record<string, unknown>) =>
    request('/api/staff/rooms', { method: 'POST', body: JSON.stringify(payload) }),

  updateRoomStatus: (id: string, status: string, notes?: string) =>
    request(`/api/staff/rooms/${id}/status`, { method: 'PATCH', body: JSON.stringify({ status, notes }) }),

  createStaffReservation: (payload: Record<string, unknown>) =>
    request<{
      reservation: any;
      pendingApproval: boolean;
      keycardStatus?: 'Activated' | 'Pending ICT Binding';
      rfidCard?: {
        id: string;
        cardUid: string;
        status: string;
        lockSyncStatus?: string;
        roomNumber: string | null;
      } | null;
    }>('/api/staff/reservations', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  checkInReservation: (id: string, payload: Record<string, unknown>) =>
    request(`/api/staff/reservations/${id}/check-in`, { method: 'POST', body: JSON.stringify(payload) }),

  cancelReservation: (id: string) =>
    request(`/api/staff/reservations/${id}/cancel`, { method: 'PATCH' }),

  runAutomatedCheckoutSweep: () =>
    request<{ processedCount: number }>('/api/staff/reservations/run-auto-checkout', { method: 'POST' }),

  extendReservationStay: (reservationId: string, payload: { additionalDays: number; reason: string }) =>
    request<{ reservation: any; extension: any; pendingApproval: boolean }>(
      `/api/staff/reservations/${reservationId}/extend`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  changeGuestRoom: (reservationId: string, payload: { newRoomId: string; reason: string }) =>
    request<{ reservation: any; roomChange: RoomChangeRecord }>(
      `/api/staff/reservations/${reservationId}/change-room`,
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  searchGuests: (q: string) =>
    request<{ results: GuestSearchResult[]; query: string }>(
      `/api/staff/front-desk/guest-search?q=${encodeURIComponent(q)}`
    ),

  searchReturningGuests: (q = '') =>
    request<{ guests: ReturningGuestProfile[] }>(
      `/api/staff/front-desk/returning-guests${q ? `?q=${encodeURIComponent(q)}` : ''}`
    ),

  postFolioEntry: (folioId: string, payload: Record<string, unknown>) =>
    request(`/api/staff/folios/${folioId}/entries`, { method: 'POST', body: JSON.stringify(payload) }),

  checkoutFolio: (folioId: string, payload: Record<string, unknown>) =>
    request(`/api/staff/folios/${folioId}/checkout`, { method: 'POST', body: JSON.stringify(payload) }),

  updateFolioSurcharge: (
    folioId: string,
    payload: {
      surchargeType: SurchargeType;
      surchargePct: number;
      surchargeFixedNgn: number;
      surchargeDescription?: string;
      note?: string;
    }
  ) =>
    request<{ folio: any }>(`/api/staff/folios/${folioId}/surcharge`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  postCityLedgerTransaction: (
    folioId: string,
    payload: {
      actionType: 'Payment' | 'Refund';
      amountNgn: number;
      paymentMethod: string;
      description?: string;
    }
  ) =>
    request<{ entry: any; folio: any }>(`/api/staff/city-ledger/${folioId}/transaction`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Corporate Accounts & Group Folios
  createCorporateAccount: (payload: Record<string, unknown>) =>
    request<{ account: CorporateAccount }>('/api/staff/corporate-accounts', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCorporateAccount: (id: string, payload: Record<string, unknown>) =>
    request<{ account: CorporateAccount }>(`/api/staff/corporate-accounts/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  linkFolioToCorporateAccount: (
    accountId: string,
    payload: { folioId: string; applyAgreedDiscount?: boolean; applySurcharge?: boolean }
  ) =>
    request<{ folio: any }>(`/api/staff/corporate-accounts/${accountId}/link-folio`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  postCorporateGroupPayment: (
    accountId: string,
    payload: {
      paymentMethod: string;
      referenceNote?: string;
      terminalPayment?: Record<string, unknown>;
      allocations: Array<{ folioId: string; amountNgn: number }>;
    }
  ) =>
    request<{ payment: CorporatePaymentRecord }>(`/api/staff/corporate-accounts/${accountId}/group-payment`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Events & Hall Management
  createEventBooking: (payload: Record<string, unknown>) =>
    request<{ booking: EventBooking }>('/api/staff/events', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  postEventPayment: (
    eventId: string,
    payload: {
      paymentMethod: string;
      terminalPayment?: Record<string, unknown>;
      allocations: Array<{ serviceLineId: string; amountNgn: number }>;
    }
  ) =>
    request<{ booking: EventBooking }>(`/api/staff/events/${eventId}/payments`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // POS & Laundry
  createPosOrder: (payload: Record<string, unknown>) =>
    request('/api/staff/pos/orders', { method: 'POST', body: JSON.stringify(payload) }),

  updatePosOrderStatus: (id: string, status: string, note?: string) =>
    request(`/api/staff/pos/orders/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, ...(note ? { note } : {}) }),
    }),

  createLaundryOrder: (payload: Record<string, unknown>) =>
    request('/api/staff/laundry/orders', { method: 'POST', body: JSON.stringify(payload) }),

  updateLaundryStatus: (id: string, status: string, note?: string) =>
    request(`/api/staff/laundry/orders/${id}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ status, ...(note ? { note } : {}) }),
    }),

  // Inventory, Requisitions, Damaged Stock & Market Lists
  createRequisition: (payload: Record<string, unknown>) =>
    request('/api/staff/inventory/requisitions', { method: 'POST', body: JSON.stringify(payload) }),

  releaseRequisition: (
    id: string,
    payload?: {
      itemIds?: string[];
      lines?: Array<{ itemId: string; quantityToRelease?: number }>;
    }
  ) =>
    request<{ requisition: any }>(`/api/staff/inventory/requisitions/${id}/release`, {
      method: 'POST',
      body: JSON.stringify(payload || {}),
    }),

  rejectRequisition: (
    id: string,
    reasonOrPayload?: string | { reason?: string; itemIds?: string[] }
  ) => {
    const body =
      typeof reasonOrPayload === 'string'
        ? { reason: reasonOrPayload }
        : reasonOrPayload || {};
    return request<{ requisition: any }>(`/api/staff/inventory/requisitions/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify(body),
    });
  },

  createPurchaseRequest: (payload: {
    itemId?: string | null;
    itemName: string;
    unit: string;
    department: string;
    quantity: number;
    estimatedUnitCostNgn: number;
    supplierName?: string;
    reason: string;
    dateNeeded: string;
  }) =>
    request<{ purchaseRequest: PurchaseRequest }>('/api/staff/inventory/purchase-requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  reviewPurchaseRequest: (
    id: string,
    payload: { decision: 'Approve' | 'Reject'; comment?: string }
  ) =>
    request<{ purchaseRequest: PurchaseRequest }>(`/api/staff/inventory/purchase-requests/${id}/review`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  convertPurchaseRequestToPo: (id: string) =>
    request<{ purchaseRequest: PurchaseRequest; purchaseCommitment: any }>(
      `/api/staff/inventory/purchase-requests/${id}/convert-to-po`,
      { method: 'POST' }
    ),

  receivePurchaseRequestToStore: (
    id: string,
    payload?: { actualUnitCostNgn?: number; supplierName?: string; notes?: string }
  ) =>
    request<{ purchaseRequest: PurchaseRequest; grnRef: string; item: any }>(
      `/api/staff/inventory/purchase-requests/${id}/receive`,
      { method: 'POST', body: JSON.stringify(payload || {}) }
    ),

  markNotificationRead: (id: string) =>
    request<{ notification: StaffNotification }>(`/api/staff/notifications/${id}/read`, {
      method: 'POST',
    }),

  reportDamagedStock: (payload: {
    itemId: string;
    category: 'Damaged' | 'Expired' | 'Spoiled' | 'Missing / Unaccounted' | 'Unusable';
    quantity: number;
    location: 'Central Store' | 'Department';
    dateIdentified: string;
    reason: string;
    evidenceName?: string;
    evidenceDataUrl?: string;
  }) =>
    request<{ report: DamagedStockReport }>('/api/staff/inventory/damaged', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  reviewDamagedStock: (
    reportId: string,
    payload: { decision: 'Approve' | 'Reject'; reviewNote?: string; rejectionReason?: string }
  ) =>
    request<{ report: DamagedStockReport }>(`/api/staff/inventory/damaged/${reportId}/review`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createMarketList: (payload: {
    title: string;
    department: string;
    listDate: string;
    items: Array<{
      itemName: string;
      inventoryItemId?: string | null;
      unit: string;
      qty: number;
      marketPriceNgn: number;
      actualPaidPriceNgn: number;
      supplierName: string;
    }>;
  }) =>
    request<{ marketList: MarketListRecord }>('/api/staff/cost-control/market-lists', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createShiftHandover: (payload: {
    moduleScope: 'POS' | 'Inventory';
    unit: string;
    incomingStaffId?: string | null;
    summaryReport: string;
    cashFloatNgn?: number;
    stockAndEquipmentStatus?: string;
    pendingTasks?: string;
  }) =>
    request<{ handover: any }>('/api/staff/shift-handovers', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  acknowledgeShiftHandover: (
    id: string,
    payload: { acknowledgmentNote?: string; discrepancyFlagged?: boolean }
  ) =>
    request<{ handover: any }>(`/api/staff/shift-handovers/${id}/acknowledge`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  restockInventory: (payload: Record<string, unknown>) =>
    request<{
      reference?: string;
      supplierName?: string | null;
      grn?: GoodsReceivedNote;
      item: any;
      items?: any[];
      movements?: any[];
    }>('/api/staff/inventory/restock', { method: 'POST', body: JSON.stringify(payload) }),

  requestGrnVoid: (grnId: string, reason: string) =>
    request<{ grn: GoodsReceivedNote }>(`/api/staff/inventory/grn/${grnId}/request-void`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  resolveGrnVoid: (grnId: string, payload: { decision: 'Approve' | 'Reject'; comment?: string }) =>
    request<{ grn: GoodsReceivedNote; reversalMovementIds: string[] }>(
      `/api/staff/inventory/grn/${grnId}/resolve-void`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  receiveFolioCharge: (id: string) =>
    request(`/api/staff/folio-charges/${id}/receive`, { method: 'POST' }),

  rejectFolioCharge: (id: string, reason: string) =>
    request(`/api/staff/folio-charges/${id}/reject`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  recordExpense: (payload: Record<string, unknown>) =>
    request('/api/staff/expenses', { method: 'POST', body: JSON.stringify(payload) }),

  resolveApproval: (id: string, decision: 'Approved' | 'Rejected', reviewNotes?: string) =>
    request(`/api/staff/approvals/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify({ decision, reviewNotes }),
    }),

  // Shifts & Redesign Review / Flag / Adjustment
  openShiftReport: (payload: Record<string, unknown>) =>
    request('/api/staff/shifts/open', { method: 'POST', body: JSON.stringify(payload) }),

  submitShiftReport: (id: string, payload: Record<string, unknown>) =>
    request(`/api/staff/shifts/${id}/submit`, { method: 'POST', body: JSON.stringify(payload) }),

  reconcileShift: (id: string, notes?: string) =>
    request(`/api/staff/shifts/${id}/reconcile`, {
      method: 'POST',
      body: JSON.stringify({ notes }),
    }),

  reviewShiftRecord: (
    id: string,
    payload: { decision: 'Reviewed' | 'Clarification Requested'; comment: string; flaggedTransactionRefs?: string[] }
  ) =>
    request<{ shift: ShiftReport }>(`/api/staff/shifts/${id}/review`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  flagShiftTransaction: (shiftId: string, payload: { txRef: string; comment: string }) =>
    request<{ shift: ShiftReport }>(`/api/staff/shifts/${shiftId}/flag-tx`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  adjustShiftCollection: (
    shiftId: string,
    payload: {
      field: 'declaredCashNgn' | 'declaredPosNgn' | 'declaredTransferNgn' | 'declaredOtherNgn';
      newValueNgn: number;
      reason: string;
    }
  ) =>
    request<{ shift: ShiftReport }>(`/api/staff/shifts/${shiftId}/adjust`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createShiftLog: (payload: Record<string, unknown>) =>
    request<{ shiftLog: any }>('/api/staff/shift-logs', { method: 'POST', body: JSON.stringify(payload) }),

  updateShiftLog: (id: string, payload: Record<string, unknown>) =>
    request<{ shiftLog: any }>(`/api/staff/shift-logs/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  assignStaffUnit: (payload: Record<string, unknown>) =>
    request<{ user: StaffUser }>('/api/staff/shift-logs/assign-unit', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  createAuditFinding: (payload: Record<string, unknown>) =>
    request<{ finding: any }>('/api/staff/audit-findings', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateAuditFinding: (id: string, payload: Record<string, unknown>) =>
    request<{ finding: any }>(`/api/staff/audit-findings/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  bindRfidCard: (payload: { roomId: string; cardId?: string; cardUid?: string; label?: string }) =>
    request<{ card: any }>('/api/staff/rfid/bind', { method: 'POST', body: JSON.stringify(payload) }),

  restoreRfidCard: (cardId: string, options?: { unbind?: boolean; reason?: string }) =>
    request<{ card: any }>('/api/staff/rfid/restore', {
      method: 'POST',
      body: JSON.stringify({ cardId, ...(options || {}) }),
    }),

  issueRfidCard: (payload: Record<string, unknown>) =>
    request('/api/staff/rfid/issue', { method: 'POST', body: JSON.stringify(payload) }),

  revokeRfidCard: (cardId: string, markLost = false) =>
    request('/api/staff/rfid/revoke', { method: 'POST', body: JSON.stringify({ cardId, markLost }) }),

  scanRfidCard: (cardUid: string, roomNumber: string) =>
    request<{ log: any }>('/api/staff/rfid/scan', { method: 'POST', body: JSON.stringify({ cardUid, roomNumber }) }),

  createPosTerminal: (payload: Record<string, unknown>) =>
    request<{ terminal: any }>('/api/staff/pos-terminals', { method: 'POST', body: JSON.stringify(payload) }),

  updatePosTerminal: (id: string, payload: Record<string, unknown>) =>
    request<{ terminal: any }>(`/api/staff/pos-terminals/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  addPosCatalogItem: (payload: Record<string, unknown>) =>
    request<{ item: any; log: any }>('/api/staff/catalog/items', { method: 'POST', body: JSON.stringify(payload) }),

  removePosCatalogItem: (id: string, reason: string) =>
    request<{ item: any; log: any }>(`/api/staff/catalog/items/${id}/remove`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  restorePosCatalogItem: (id: string, reason?: string) =>
    request<{ item: any; log: any }>(`/api/staff/catalog/items/${id}/restore`, {
      method: 'POST',
      body: JSON.stringify({ reason }),
    }),

  createVoidRequest: (payload: {
    sourceType:
      | 'POS'
      | 'Laundry'
      | 'Front Desk'
      | 'Inventory'
      | 'Maintenance Store'
      | 'Housekeeping Inventory'
      | 'Fuel Ledger';
    sourceId: string;
    flagReason: string;
  }) =>
    request<{ voidRequest: any }>('/api/staff/void-requests', { method: 'POST', body: JSON.stringify(payload) }),

  resolveVoidRequest: (id: string, payload: { decision: 'Voided' | 'Rejected'; adminNote?: string }) =>
    request<{ voidRequest: any }>(`/api/staff/void-requests/${id}/resolve`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  saveRecipeCosting: (payload: Record<string, unknown>) =>
    request<{ costing: any }>('/api/staff/cost-control/recipes', { method: 'POST', body: JSON.stringify(payload) }),

  reviewRecipeCosting: (
    id: string,
    payload: {
      decision: 'Approve' | 'Reject';
      note?: string;
      roleSlot?: 'auditor' | 'administrator' | 'posSupervisor';
    }
  ) =>
    request<{ costing: any }>(`/api/staff/cost-control/recipes/${id}/review`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  getRfidAccessLogs: (params?: {
    staff?: string;
    guest?: string;
    from?: string;
    to?: string;
    result?: string;
    eventType?: string;
    roomNumber?: string;
    q?: string;
    limit?: number;
  }) => {
    const query = new URLSearchParams();
    if (params?.staff) query.set('staff', params.staff);
    if (params?.guest) query.set('guest', params.guest);
    if (params?.from) query.set('from', params.from);
    if (params?.to) query.set('to', params.to);
    if (params?.result && params.result !== 'All') query.set('result', params.result);
    if (params?.eventType && params.eventType !== 'All') query.set('eventType', params.eventType);
    if (params?.roomNumber) query.set('roomNumber', params.roomNumber);
    if (params?.q) query.set('q', params.q);
    if (params?.limit) query.set('limit', String(params.limit));
    const qs = query.toString();
    return request<{
      logs: import('../types/hotel').RfidAccessLog[];
      totalCount: number;
      allCount: number;
      staffMembers: { id: string; name: string; role: string }[];
      guests: string[];
      serverTime: string;
    }>(`/api/staff/rfid/logs${qs ? `?${qs}` : ''}`);
  },

  createStaffUser: (payload: Record<string, unknown>) =>
    request<{ user: StaffUser }>('/api/staff/users', { method: 'POST', body: JSON.stringify(payload) }),

  updateStaffUser: (id: string, payload: Record<string, unknown>) =>
    request<{ user: StaffUser }>(`/api/staff/users/${id}`, { method: 'PATCH', body: JSON.stringify(payload) }),

  // Maintenance & Utilities
  logUtilityEntry: (payload: {
    category: UtilityCategory;
    entryType: 'Reading' | 'Receipt' | 'Consumption';
    logDate?: string;
    meterOrTankLabel: string;
    openingReading: number;
    closingReading?: number;
    quantityDelta?: number;
    runtimeHours?: number;
    unitCostNgn?: number;
    supplierOrSource?: string;
    invoiceOrMeterRef?: string;
    notes?: string;
    attachments?: Array<{ fileName: string; dataUrl: string; caption?: string }>;
  }) =>
    request<{ entry: UtilityLogEntry }>('/api/staff/maintenance/utilities', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  verifyUtilityEntry: (id: string, note?: string) =>
    request<{ entry: UtilityLogEntry }>(`/api/staff/maintenance/utilities/${id}/verify`, {
      method: 'POST',
      body: JSON.stringify({ note }),
    }),

  createMaintenanceRepair: (payload: {
    assetOrLocation: string;
    category: MaintenanceRepairRecord['category'];
    priority: MaintenanceRepairRecord['priority'];
    issueDescription: string;
    actionTaken?: string;
    technicianName?: string;
    partsCostNgn?: number;
    laborCostNgn?: number;
    status?: 'Reported' | 'In Progress' | 'Awaiting Parts' | 'Completed';
    attachments?: Array<{ fileName: string; dataUrl: string; caption?: string }>;
  }) =>
    request<{ repair: MaintenanceRepairRecord }>('/api/staff/maintenance/repairs', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateMaintenanceRepair: (
    id: string,
    payload: {
      status?: MaintenanceRepairRecord['status'];
      actionTaken?: string;
      partsCostNgn?: number;
      laborCostNgn?: number;
      auditorComment?: string;
      addAttachments?: Array<{ fileName: string; dataUrl: string; caption?: string }>;
      removeAttachmentId?: string;
    }
  ) =>
    request<{ repair: MaintenanceRepairRecord }>(`/api/staff/maintenance/repairs/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  createMaintenancePurchaseRequest: (payload: {
    category: MaintenancePurchaseRequest['category'];
    itemName: string;
    unit: string;
    quantity: number;
    estimatedUnitCostNgn: number;
    vendorName?: string;
    urgency: MaintenancePurchaseRequest['urgency'];
    reason: string;
    dateNeeded: string;
  }) =>
    request<{ request: MaintenancePurchaseRequest }>('/api/staff/maintenance/purchase-requests', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  reviewMaintenancePurchaseRequest: (
    id: string,
    payload: { decision: 'Approve' | 'Reject'; comment?: string }
  ) =>
    request<{ request: MaintenancePurchaseRequest }>(
      `/api/staff/maintenance/purchase-requests/${id}/review`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  // Cross-Department Image Attachments Vault
  getDepartmentAttachments: (params?: {
    department?: string;
    sourceType?: string;
    branchId?: string;
    dateFrom?: string;
    dateTo?: string;
    q?: string;
  }) => {
    const qs = new URLSearchParams();
    if (params?.department && params.department !== 'All') qs.set('department', params.department);
    if (params?.sourceType && params.sourceType !== 'All') qs.set('sourceType', params.sourceType);
    if (params?.branchId && params.branchId !== 'ALL') qs.set('branchId', params.branchId);
    if (params?.dateFrom) qs.set('dateFrom', params.dateFrom);
    if (params?.dateTo) qs.set('dateTo', params.dateTo);
    if (params?.q?.trim()) qs.set('q', params.q.trim());
    const query = qs.toString();
    return request<{
      attachments: import('../types/hotel').UnifiedDepartmentAttachment[];
      totalCount: number;
      allCount: number;
      summary: {
        byDepartment: Record<string, number>;
        bySource: Record<string, number>;
      };
    }>(`/api/staff/attachments${query ? `?${query}` : ''}`);
  },

  uploadDepartmentAttachment: (payload: {
    department: import('../types/hotel').DepartmentName;
    title: string;
    caption?: string;
    sourceRef?: string;
    fileName: string;
    dataUrl: string;
  }) =>
    request<{ attachment: import('../types/hotel').DepartmentAttachmentRecord }>(
      '/api/staff/attachments',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      }
    ),

  deleteDepartmentAttachment: (id: string) =>
    request<{ ok: boolean }>(`/api/staff/attachments/${id}`, {
      method: 'DELETE',
    }),

  // Super Administrator System Settings & Integrations
  getSystemSettings: () =>
    request<import('../types/hotel').SystemSettingsPayload>('/api/staff/settings'),

  updateSystemSettings: (patch: {
    general?: Partial<import('../types/hotel').SystemSettingsConfig['general']>;
    storage?: Partial<import('../types/hotel').SystemSettingsConfig['storage']>;
    email?: Partial<import('../types/hotel').SystemSettingsConfig['email']>;
    paymentGateways?: Array<Partial<import('../types/hotel').PaymentGatewaySetting> & { id: string }>;
    security?: Partial<import('../types/hotel').SystemSettingsConfig['security']>;
    customWebhookEvents?: string[];
  }) =>
    request<import('../types/hotel').SystemSettingsPayload>('/api/staff/settings', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  addExternalSite: (payload: {
    name: string;
    category: import('../types/hotel').ExternalSiteCategory;
    siteUrl?: string;
    webhookUrl?: string;
    events?: import('../types/hotel').WebhookEventType[];
    enabled?: boolean;
    notes?: string;
  }) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        site: import('../types/hotel').ExternalSiteIntegration;
      }
    >('/api/staff/settings/external-sites', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateExternalSite: (
    id: string,
    patch: Partial<{
      name: string;
      category: import('../types/hotel').ExternalSiteCategory;
      siteUrl: string;
      webhookUrl: string;
      events: import('../types/hotel').WebhookEventType[];
      enabled: boolean;
      notes: string;
    }>
  ) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        site: import('../types/hotel').ExternalSiteIntegration;
      }
    >(`/api/staff/settings/external-sites/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteExternalSite: (id: string) =>
    request<import('../types/hotel').SystemSettingsPayload & { ok: boolean }>(
      `/api/staff/settings/external-sites/${id}`,
      { method: 'DELETE' }
    ),

  addPaymentGateway: (payload: {
    provider: string;
    enabled?: boolean;
    mode?: 'Test' | 'Live';
    settlementCurrency?: string;
    envSecretName?: string;
    notes?: string;
  }) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        gateway: import('../types/hotel').PaymentGatewaySetting;
      }
    >('/api/staff/settings/payment-gateways', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updatePaymentGateway: (
    id: string,
    patch: Partial<import('../types/hotel').PaymentGatewaySetting>
  ) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        gateway: import('../types/hotel').PaymentGatewaySetting;
      }
    >(`/api/staff/settings/payment-gateways/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deletePaymentGateway: (id: string) =>
    request<import('../types/hotel').SystemSettingsPayload & { ok: boolean }>(
      `/api/staff/settings/payment-gateways/${id}`,
      { method: 'DELETE' }
    ),

  addCustomSetting: (payload: {
    section: import('../types/hotel').CustomSettingSection;
    key: string;
    label: string;
    valueType: import('../types/hotel').CustomSettingValueType;
    value: string | number | boolean;
    description?: string;
  }) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        customSetting: import('../types/hotel').CustomSettingRecord;
      }
    >('/api/staff/settings/custom', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateCustomSetting: (
    id: string,
    patch: Partial<{
      section: import('../types/hotel').CustomSettingSection;
      key: string;
      label: string;
      valueType: import('../types/hotel').CustomSettingValueType;
      value: string | number | boolean;
      description: string;
    }>
  ) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        customSetting: import('../types/hotel').CustomSettingRecord;
      }
    >(`/api/staff/settings/custom/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteCustomSetting: (id: string) =>
    request<import('../types/hotel').SystemSettingsPayload & { ok: boolean }>(
      `/api/staff/settings/custom/${id}`,
      { method: 'DELETE' }
    ),

  addCustomEnvVar: (payload: {
    name: string;
    category: import('../types/hotel').EnvVarStatusItem['category'];
    description?: string;
    required?: boolean;
  }) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        envVar: import('../types/hotel').CustomEnvVarDefinition;
      }
    >('/api/staff/settings/env-vars', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  deleteCustomEnvVar: (id: string) =>
    request<import('../types/hotel').SystemSettingsPayload & { ok: boolean }>(
      `/api/staff/settings/env-vars/${id}`,
      { method: 'DELETE' }
    ),

  addStorageProfile: (payload: {
    label: string;
    bucketName: string;
    tableName?: string;
    provider: import('../types/hotel').StorageBucketProfile['provider'];
    useSignedUrls?: boolean;
    isDefault?: boolean;
    notes?: string;
  }) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        profile: import('../types/hotel').StorageBucketProfile;
      }
    >('/api/staff/settings/storage-profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateStorageProfile: (
    id: string,
    patch: Partial<import('../types/hotel').StorageBucketProfile>
  ) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        profile: import('../types/hotel').StorageBucketProfile;
      }
    >(`/api/staff/settings/storage-profiles/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteStorageProfile: (id: string) =>
    request<import('../types/hotel').SystemSettingsPayload & { ok: boolean }>(
      `/api/staff/settings/storage-profiles/${id}`,
      { method: 'DELETE' }
    ),

  addEmailProfile: (payload: {
    label: string;
    senderName?: string;
    fromAddress: string;
    replyToAddress?: string;
    purpose?: string;
    isDefault?: boolean;
  }) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        profile: import('../types/hotel').EmailSenderProfile;
      }
    >('/api/staff/settings/email-profiles', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateEmailProfile: (
    id: string,
    patch: Partial<import('../types/hotel').EmailSenderProfile>
  ) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        profile: import('../types/hotel').EmailSenderProfile;
      }
    >(`/api/staff/settings/email-profiles/${id}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    }),

  deleteEmailProfile: (id: string) =>
    request<import('../types/hotel').SystemSettingsPayload & { ok: boolean }>(
      `/api/staff/settings/email-profiles/${id}`,
      { method: 'DELETE' }
    ),

  testSupabaseConnection: () =>
    request<{
      ok: boolean;
      configured: boolean;
      latencyMs?: number;
      bucket: string;
      tableName: string;
      storageOk?: boolean;
      storageMessage?: string;
      tableOk?: boolean;
      tableMessage?: string;
      message?: string;
    }>('/api/staff/settings/test-supabase', { method: 'POST' }),

  provisionSupabaseStorage: (payload: {
    mode?: 'auto' | 'management-api' | 'postgres';
    projectRef?: string;
    accessToken?: string;
    databaseUrl?: string;
    saveToVault?: boolean;
    saveStoragePolicy?: boolean;
    allowedMimeTypes?: import('../types/hotel').AllowedStorageMimeType[];
    maxUploadSizeMb?: number;
    useSignedUrls?: boolean;
  }) =>
    request<
      import('../types/hotel').SupabaseProvisionResult & {
        settingsPayload?: import('../types/hotel').SystemSettingsPayload;
      }
    >('/api/staff/settings/provision-supabase', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  testExternalSiteWebhook: (siteId: string) =>
    request<
      import('../types/hotel').SystemSettingsPayload & {
        ok: boolean;
        statusCode: number | null;
        latencyMs: number;
        message: string;
      }
    >('/api/staff/settings/test-webhook', {
      method: 'POST',
      body: JSON.stringify({ siteId }),
    }),

  testEmailDelivery: () =>
    request<{
      ok: boolean;
      configured: boolean;
      message: string;
    }>('/api/staff/settings/test-email', { method: 'POST' }),

  // Database-Driven Encrypted Runtime Credentials Vault (Super Admin only)
  getRuntimeCredentials: () =>
    request<import('../types/hotel').RuntimeCredentialsPayload>(
      '/api/staff/settings/credentials'
    ),

  upsertRuntimeCredential: (
    key: string,
    payload: {
      value: string;
      category?: import('../types/hotel').EnvVarStatusItem['category'];
      label?: string;
      description?: string;
      isSecret?: boolean;
    }
  ) =>
    request<
      import('../types/hotel').RuntimeCredentialsPayload & {
        savedKey: string;
        keyFingerprint: string;
        settingsPayload: import('../types/hotel').SystemSettingsPayload;
      }
    >(`/api/staff/settings/credentials/${encodeURIComponent(key)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    }),

  batchUpsertRuntimeCredentials: (
    items: Array<{
      key: string;
      value: string;
      category?: import('../types/hotel').EnvVarStatusItem['category'];
      label?: string;
      description?: string;
      isSecret?: boolean;
    }>
  ) =>
    request<
      import('../types/hotel').RuntimeCredentialsPayload & {
        savedKeys: string[];
        settingsPayload: import('../types/hotel').SystemSettingsPayload;
      }
    >('/api/staff/settings/credentials/batch', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),

  deleteRuntimeCredential: (key: string) =>
    request<
      import('../types/hotel').RuntimeCredentialsPayload & {
        ok: boolean;
        revertedKey: string;
        settingsPayload: import('../types/hotel').SystemSettingsPayload;
      }
    >(`/api/staff/settings/credentials/${encodeURIComponent(key)}`, {
      method: 'DELETE',
    }),

  reloadRuntimeCredentials: () =>
    request<
      import('../types/hotel').RuntimeCredentialsPayload & {
        ok: boolean;
        settingsPayload: import('../types/hotel').SystemSettingsPayload;
      }
    >('/api/staff/settings/credentials/reload', {
      method: 'POST',
    }),

  // Unit / Department ON-OFF toggles (Super Administrator & ICT)
  toggleBranchDepartment: (
    branchId: string,
    payload: {
      department?: import('../types/hotel').DepartmentName;
      enabled?: boolean;
      reason?: string;
      enabledDepartments?: import('../types/hotel').DepartmentName[];
    }
  ) =>
    request<{ branch: HotelBranch }>(`/api/staff/branches/${encodeURIComponent(branchId)}/departments`, {
      method: 'PATCH',
      body: JSON.stringify(payload),
    }),

  // Market List Approval + Individual / Batch GRN Receiving + Auditor Review
  updateMarketListStatus: (
    id: string,
    status: 'Verified by Cost Control' | 'Approved'
  ) =>
    request<{ marketList: import('../types/hotel').MarketListRecord }>(
      `/api/staff/cost-control/market-lists/${encodeURIComponent(id)}/status`,
      { method: 'PATCH', body: JSON.stringify({ status }) }
    ),

  receiveMarketListGrn: (
    id: string,
    payload: {
      lines: Array<{
        lineIndex: number;
        quantity: number;
        actualUnitCostNgn?: number;
        supplierName?: string;
      }>;
      supplierName?: string;
      notes?: string;
    }
  ) =>
    request<{
      grn: import('../types/hotel').GoodsReceivedNote;
      marketList: import('../types/hotel').MarketListRecord;
    }>(`/api/staff/cost-control/market-lists/${encodeURIComponent(id)}/receive-grn`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  auditReviewGrn: (id: string, decision: 'Approved' | 'Rejected', comment?: string) =>
    request<{ grn: import('../types/hotel').GoodsReceivedNote }>(
      `/api/staff/inventory/grn/${encodeURIComponent(id)}/audit-review`,
      { method: 'POST', body: JSON.stringify({ decision, comment }) }
    ),

  // Multiple Generators & Automated Fuel Consumption Tracking
  createGenerator: (payload: {
    name: string;
    ratedCapacityKva: number;
    fuelConsumptionLph: number;
    tankCapacityLiters: number;
    currentTankLiters?: number;
    status?: 'Standby' | 'Running' | 'Maintenance';
    notes?: string;
  }) =>
    request<{ generator: import('../types/hotel').GeneratorAsset }>(
      '/api/staff/maintenance/generators',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  updateGenerator: (
    id: string,
    payload: Partial<{
      name: string;
      ratedCapacityKva: number;
      fuelConsumptionLph: number;
      tankCapacityLiters: number;
      status: 'Standby' | 'Running' | 'Maintenance';
      notes: string;
    }>
  ) =>
    request<{ generator: import('../types/hotel').GeneratorAsset }>(
      `/api/staff/maintenance/generators/${encodeURIComponent(id)}`,
      { method: 'PATCH', body: JSON.stringify(payload) }
    ),

  recordFuelLedgerEntry: (payload: {
    entryType: 'Received' | 'Discharged' | 'Run Log';
    generatorId?: string;
    quantityLiters?: number;
    runtimeHours?: number;
    unitCostNgn?: number;
    supplierOrReceiver?: string;
    invoiceRef?: string;
    logDate?: string;
    notes?: string;
  }) =>
    request<{
      entry: import('../types/hotel').FuelLedgerEntry;
      centralFuelTankLiters: number;
    }>('/api/staff/maintenance/fuel-ledger', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  verifyFuelLedgerEntry: (id: string) =>
    request<{ entry: import('../types/hotel').FuelLedgerEntry }>(
      `/api/staff/maintenance/fuel-ledger/${encodeURIComponent(id)}/verify`,
      { method: 'PATCH' }
    ),

  // Maintenance Store (Hardware, Fuel, Gas, etc.)
  saveMaintenanceStoreItem: (payload: {
    id?: string;
    name: string;
    category: import('../types/hotel').MaintenanceStoreCategory;
    unit: string;
    currentStock?: number;
    reorderLevel?: number;
    unitCostNgn?: number;
    location?: string;
    supplierName?: string;
    notes?: string;
  }) =>
    request<{ item: import('../types/hotel').MaintenanceStoreItem }>(
      '/api/staff/maintenance/store/items',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  recordMaintenanceStoreMovement: (payload: {
    itemId: string;
    movementType: 'Receipt' | 'Issue' | 'Purchase Receipt' | 'Adjustment';
    quantity: number;
    unitCostNgn?: number;
    issuedTo?: string;
    supplierName?: string;
    purchaseRequestRef?: string;
    notes?: string;
  }) =>
    request<{
      item: import('../types/hotel').MaintenanceStoreItem;
      movement: import('../types/hotel').MaintenanceStoreMovement;
    }>('/api/staff/maintenance/store/movements', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  // Housekeeping Inventory & Write-Off Approvals
  saveHousekeepingItem: (payload: {
    id?: string;
    name: string;
    category: import('../types/hotel').HousekeepingItemCategory;
    unit: string;
    storeStock?: number;
    inUseStock?: number;
    damagedStock?: number;
    reorderLevel?: number;
    unitValueNgn?: number;
    condition?: 'Good' | 'Fair' | 'Needs Replacement';
    location?: string;
    notes?: string;
  }) =>
    request<{ item: import('../types/hotel').HousekeepingInventoryItem }>(
      '/api/staff/housekeeping/inventory/items',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  adjustHousekeepingItem: (
    itemId: string,
    action:
      | 'restock'
      | 'issue_to_rooms'
      | 'return_to_store'
      | 'mark_damaged_from_use'
      | 'mark_damaged_from_store',
    quantity: number
  ) =>
    request<{ item: import('../types/hotel').HousekeepingInventoryItem }>(
      '/api/staff/housekeeping/inventory/adjust',
      { method: 'POST', body: JSON.stringify({ itemId, action, quantity }) }
    ),

  submitHousekeepingWriteOff: (payload: {
    itemId: string;
    sourceBucket: 'storeStock' | 'inUseStock' | 'damagedStock';
    quantity: number;
    reason: import('../types/hotel').HousekeepingWriteOffRequest['reason'];
    conditionNote?: string;
  }) =>
    request<{ writeOff: import('../types/hotel').HousekeepingWriteOffRequest }>(
      '/api/staff/housekeeping/write-offs',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  reviewHousekeepingWriteOff: (
    id: string,
    decision: 'Approved' | 'Rejected',
    comment?: string
  ) =>
    request<{ writeOff: import('../types/hotel').HousekeepingWriteOffRequest }>(
      `/api/staff/housekeeping/write-offs/${encodeURIComponent(id)}/review`,
      { method: 'POST', body: JSON.stringify({ decision, comment }) }
    ),

  // Enterprise Data Protection, Backup, Staging Recovery & Realtime Sync
  getSyncStatus: () =>
    request<{
      ok: boolean;
      dbVersion: number;
      realtimeEnabled: boolean;
      lastSyncAttemptAt: string | null;
      lastSuccessfulSyncAt: string | null;
      pendingReplicationCount: number;
      lastBackupAt: string | null;
      nextScheduledBackupAt: string | null;
      serverTime: string;
    }>('/api/staff/sync/status'),

  replayOfflineAction: (payload: {
    idempotencyKey: string;
    actionType: 'reservation_note' | 'queued_operation' | 'audit_ping';
    payload: Record<string, unknown>;
    expectedDbVersion?: number | null;
    queuedAt?: string;
    resolution?: string;
  }) =>
    request<{
      ok: boolean;
      duplicate?: boolean;
      idempotencyKey: string;
      message?: string;
      label?: string;
    }>('/api/staff/sync/replay', {
      method: 'POST',
      idempotencyKey: payload.idempotencyKey,
      body: JSON.stringify(payload),
    }),

  getDataHealthOverview: () =>
    request<import('../types/hotel').DataHealthOverview>('/api/staff/data-protection/overview'),

  getImmutableAuditLogs: (params?: { q?: string; entityType?: string }) => {
    const qs = new URLSearchParams();
    if (params?.q) qs.set('q', params.q);
    if (params?.entityType) qs.set('entityType', params.entityType);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request<{
      logs: import('../types/hotel').ImmutableAuditEntry[];
      totalCount: number;
      chain: { verified: boolean; checkedCount: number; brokenAtRef: string | null };
    }>(`/api/staff/data-protection/audit-logs${suffix}`);
  },

  verifyAuditHashChain: () =>
    request<{ verified: boolean; checkedCount: number; brokenAtRef: string | null }>(
      '/api/staff/data-protection/verify-chain'
    ),

  createEnterpriseBackup: (payload: {
    backupType: 'database' | 'attachments';
    notes?: string;
  }) =>
    request<{ backup: BackupSnapshotRecord }>('/api/staff/data-protection/backups', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  updateBackupSchedule: (payload: {
    enabled?: boolean;
    intervalMinutes?: number;
    attachmentIntervalMinutes?: number;
    retentionCount?: number;
    offsiteReplicationEnabled?: boolean;
  }) =>
    request<{ schedule: import('../types/hotel').BackupScheduleConfig }>(
      '/api/staff/data-protection/schedule',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  syncAllDepartmentsNow: () =>
    request<{ ok: boolean; syncedCount: number; message: string }>(
      '/api/staff/data-protection/sync-now',
      { method: 'POST' }
    ),

  stageBackupForRecovery: (payload: {
    backupId: string;
    pitrTargetTimestamp?: string | null;
    notes?: string;
  }) =>
    request<{ session: import('../types/hotel').StagingRestoreSession }>(
      '/api/staff/data-protection/staging-restore',
      { method: 'POST', body: JSON.stringify(payload) }
    ),

  applyStagingRestore: (
    stagingId: string,
    payload: {
      mode: 'selective' | 'full';
      collections?: string[];
      reason: string;
      confirmation: string;
    }
  ) =>
    request<{
      ok: boolean;
      restoredRef: string;
      safetyBackupRef: string;
      mode: string;
      mergedCollections: string[];
    }>(`/api/staff/data-protection/staging-restore/${encodeURIComponent(stagingId)}/apply`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

  discardStagingRestore: (stagingId: string) =>
    request<{ ok: boolean; session: import('../types/hotel').StagingRestoreSession }>(
      `/api/staff/data-protection/staging-restore/${encodeURIComponent(stagingId)}/discard`,
      { method: 'POST' }
    ),

  acknowledgeHealthAlert: (alertId: string) =>
    request<{ alert: import('../types/hotel').DataHealthAlert }>(
      `/api/staff/data-protection/alerts/${encodeURIComponent(alertId)}/ack`,
      { method: 'POST' }
    ),

  getEnterpriseMigrationSql: () =>
    request<{ filename: string; sql: string }>('/api/staff/data-protection/migration-sql'),
};

export function subscribeToHotelEvents(onSync: () => void): () => void {
  const source = new EventSource('/api/events');
  source.addEventListener('hotel_sync', () => {
    onSync();
  });
  return () => {
    source.close();
  };
}

export function subscribeToRfidEvents(handlers: {
  onRfidEvent: (log: import('../types/hotel').RfidAccessLog) => void;
  onSync?: () => void;
  onConnectionChange?: (status: 'live' | 'reconnecting') => void;
}): () => void {
  const source = new EventSource('/api/events');
  source.addEventListener('connected', () => {
    handlers.onConnectionChange?.('live');
  });
  source.onopen = () => {
    handlers.onConnectionChange?.('live');
  };
  source.onerror = () => {
    handlers.onConnectionChange?.('reconnecting');
  };
  source.addEventListener('rfid_access', (ev: MessageEvent) => {
    try {
      const parsed = JSON.parse(ev.data);
      if (parsed && parsed.id) {
        handlers.onRfidEvent(parsed);
      }
    } catch {
      // Ignore malformed SSE payload
    }
  });
  source.addEventListener('hotel_sync', () => {
    handlers.onSync?.();
  });
  return () => {
    source.close();
  };
}
