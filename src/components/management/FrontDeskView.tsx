import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowRightLeft,
  Ban,
  BarChart3,
  Building2,
  CalendarPlus,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  Clock,
  FileSpreadsheet,
  History,
  KeyRound,
  Plus,
  Printer,
  Search,
  SlidersHorizontal,
  X,
  XCircle,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import {
  addDaysToLagosDate,
  formatLagosDateTime,
  formatNgn,
  getLagosToday,
  getRoomStatusTone,
} from '../../lib/format';
import type {
  Folio,
  FolioEntry,
  GuestSearchResult,
  ManagementStateSnapshot,
  PendingFolioCharge,
  Reservation,
  ReturningGuestProfile,
  Room,
  RoomStatus,
  StaffUser,
  SurchargeType,
} from '../../types/hotel';
import { ShiftRecordsPanel } from './ShiftRecordsPanel';
import { CorporateAccountsView } from './CorporateAccountsView';
import { EventsManagementView } from './EventsManagementView';
import { RoomSalesChartsPanel } from './RoomSalesChartsPanel';
import {
  createDefaultTerminalSelection,
  PosTerminalSelector,
  toTerminalPaymentPayload,
  type TerminalInputState,
} from './PosTerminalSelector';

interface FrontDeskViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

const ALL_STATUSES: RoomStatus[] = [
  'Available',
  'Reserved',
  'Occupied',
  'Awaiting Cleaning',
  'Cleaning in Progress',
  'Inspected',
  'Under Maintenance',
  'Out of Service',
];

export const FrontDeskView: React.FC<FrontDeskViewProps> = ({ state, user, onRefresh }) => {
  const canManuallyEncodeRfid = user.role === 'ICT';
  const hideRfidUi =
    user.role === 'Receptionist' ||
    (user.role === 'Supervisor' && user.supervisorUnit === 'Front Desk & Rooms');
  const today = getLagosToday();
  const [subTab, setSubTab] = useState<
    | 'rack'
    | 'charts'
    | 'pending_charges'
    | 'reservations'
    | 'folios'
    | 'room_changes'
    | 'corporate'
    | 'events'
    | 'shifts'
    | 'config'
  >('rack');
  const [showRackCharts, setShowRackCharts] = useState(true);
  const [statusFilter, setStatusFilter] = useState<string>('All');
  const [searchQuery, setSearchQuery] = useState('');
  const [resSearchQuery, setResSearchQuery] = useState('');
  const [folioSearchQuery, setFolioSearchQuery] = useState('');
  const [roomChangeSearch, setRoomChangeSearch] = useState('');
  const [globalGuestQuery, setGlobalGuestQuery] = useState('');
  const [globalGuestResults, setGlobalGuestResults] = useState<GuestSearchResult[]>([]);
  const [globalSearching, setGlobalSearching] = useState(false);

  // Room Change Modal state
  const [roomChangeTarget, setRoomChangeTarget] = useState<Reservation | null>(null);
  const [roomChangeNewRoomId, setRoomChangeNewRoomId] = useState('');
  const [roomChangeReason, setRoomChangeReason] = useState('');

  const [chargeFilter, setChargeFilter] = useState<'pending' | 'all'>('pending');
  const [rejectReasons, setRejectReasons] = useState<Record<string, string>>({});
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [expandedResId, setExpandedResId] = useState<string | null>(null);
  const [expandedFolioId, setExpandedFolioId] = useState<string | null>(null);
  const [folioViewFilter, setFolioViewFilter] = useState<'All' | 'Open' | 'Closed'>('All');
  const [extendTargetId, setExtendTargetId] = useState<string | null>(null);
  const [extendDays, setExtendDays] = useState<number>(1);
  const [extendReason, setExtendReason] = useState<string>('');
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // New Reservation / Walk-in Modal
  const [showNewResModal, setShowNewResModal] = useState(false);
  const [guestEntryMode, setGuestEntryMode] = useState<'new' | 'returning'>('new');
  const [returningQuery, setReturningQuery] = useState('');
  const [returningProfiles, setReturningProfiles] = useState<ReturningGuestProfile[]>([]);
  const [selectedReturningGuest, setSelectedReturningGuest] = useState<ReturningGuestProfile | null>(null);
  const [resForm, setResForm] = useState({
    source: 'front_desk' as 'front_desk' | 'walk_in',
    guestName: '',
    guestPhone: '',
    guestEmail: '',
    idType: 'International Passport',
    idNumber: '',
    guestCount: 1,
    roomId:
      state.rooms.find((r) => r.status === 'Available' || r.status === 'Inspected')?.id ||
      state.rooms[0]?.id ||
      '',
    checkInDate: today,
    checkOutDate: addDaysToLagosDate(today, 2),
    discountNgn: 0,
    discountReason: '',
    depositNgn: 0,
    paymentMethod: 'POS',
    corporateAccountId: '',
    immediateCheckIn: false,
    returningSourceReservationId: '',
    tappedCardUid: '',
  });

  // Check-in Modal
  const [checkInTarget, setCheckInTarget] = useState<Reservation | null>(null);
  const [checkInIdType, setCheckInIdType] = useState('International Passport');
  const [checkInIdNumber, setCheckInIdNumber] = useState('');
  const [checkInExtraPay, setCheckInExtraPay] = useState(0);
  const [checkInPayMethod, setCheckInPayMethod] = useState<
    'POS' | 'Cash' | 'Bank Transfer' | 'Corporate Account' | 'Complimentary'
  >('POS');
  const [checkInCorporateAccountId, setCheckInCorporateAccountId] = useState('');
  const [checkInTappedCardUid, setCheckInTappedCardUid] = useState('');

  // Folio Inspection & Checkout Drawer
  const [activeFolioId, setActiveFolioId] = useState<string | null>(null);
  const [folioEntryType, setFolioEntryType] = useState<'Payment' | 'Charge' | 'Discount'>('Payment');
  const [folioEntryDept, setFolioEntryDept] = useState('Other Services');
  const [folioEntryDesc, setFolioEntryDesc] = useState('');
  const [folioEntryAmt, setFolioEntryAmt] = useState(0);
  const [folioEntryMethod, setFolioEntryMethod] = useState<
    'POS' | 'Cash' | 'Bank Transfer' | 'Corporate Account' | 'Complimentary'
  >('POS');
  const [folioCorporateAccountId, setFolioCorporateAccountId] = useState('');

  const [checkoutPayMethod, setCheckoutPayMethod] = useState<
    'POS' | 'Cash' | 'Bank Transfer' | 'Corporate Account' | 'Complimentary'
  >('POS');
  const [checkoutCorporateAccountId, setCheckoutCorporateAccountId] = useState('');
  const [checkoutPayAmt, setCheckoutPayAmt] = useState<number | null>(null);
  const [transferToCityLedger, setTransferToCityLedger] = useState(false);

  // Authorized Corporate Folio Surcharge Configurator
  const [showSurchargeEditor, setShowSurchargeEditor] = useState(false);
  const [showSurchargeHistory, setShowSurchargeHistory] = useState(false);
  const [surType, setSurType] = useState<SurchargeType>('None');
  const [surPct, setSurPct] = useState<number>(0);
  const [surFixedNgn, setSurFixedNgn] = useState<number>(0);
  const [surDescription, setSurDescription] = useState<string>('');
  const [surNote, setSurNote] = useState<string>('');

  const [resTerminalSel, setResTerminalSel] = useState<TerminalInputState>(() =>
    createDefaultTerminalSelection(state, 'Front Desk')
  );
  const [checkInTerminalSel, setCheckInTerminalSel] = useState<TerminalInputState>(() =>
    createDefaultTerminalSelection(state, 'Front Desk')
  );
  const [folioTerminalSel, setFolioTerminalSel] = useState<TerminalInputState>(() =>
    createDefaultTerminalSelection(state, 'Front Desk')
  );
  const [checkoutTerminalSel, setCheckoutTerminalSel] = useState<TerminalInputState>(() =>
    createDefaultTerminalSelection(state, 'Front Desk')
  );
  const [flagVoidEntryId, setFlagVoidEntryId] = useState<string | null>(null);
  const [flagVoidReason, setFlagVoidReason] = useState('');
  const [busy, setBusy] = useState(false);

  // Admin Room & Category Config State
  const [newCatForm, setNewCatForm] = useState({
    name: '',
    code: '',
    baseRateNgn: 180000,
    capacity: 2,
    description: '',
  });
  const [newRoomForm, setNewRoomForm] = useState({
    roomNumber: '',
    floor: 2,
    categoryId: state.categories[0]?.id || '',
    notes: '',
  });
  const [rateEdits, setRateEdits] = useState<Record<string, number>>({});

  const canConfigureSurcharge =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    (user.role === 'Supervisor' &&
      (user.supervisorUnit === 'Front Desk & Rooms' ||
        user.supervisorUnit === 'Finance & Accounts'));

  const pendingFolioCharges = state.pendingFolioCharges || [];
  const waitingChargesCount = useMemo(
    () => pendingFolioCharges.filter((c) => c.status === 'Pending Front Desk Receipt').length,
    [pendingFolioCharges]
  );

  const visiblePendingCharges = useMemo(
    () =>
      pendingFolioCharges.filter((c) =>
        chargeFilter === 'pending' ? c.status === 'Pending Front Desk Receipt' : true
      ),
    [pendingFolioCharges, chargeFilter]
  );

  const activeFolio: Folio | null = useMemo(
    () => state.folios.find((f) => f.id === activeFolioId) || null,
    [state.folios, activeFolioId]
  );

  const activeFolioEntries = useMemo(
    () => state.folioEntries.filter((e) => e.folioId === activeFolioId),
    [state.folioEntries, activeFolioId]
  );

  const activeFolioBaseSubtotalNgn = useMemo(
    () =>
      activeFolioEntries
        .filter((e) => e.voidStatus !== 'Voided' && e.entryType === 'Charge' && !e.isCorporateSurcharge)
        .reduce((s, e) => s + e.amountNgn, 0),
    [activeFolioEntries]
  );

  const surchargePreview = useMemo(() => {
    const pctPart =
      surType === 'Percentage' || surType === 'Both'
        ? Math.round((activeFolioBaseSubtotalNgn * Math.max(0, surPct)) / 100)
        : 0;
    const fixedPart =
      surType === 'Fixed' || surType === 'Both' ? Math.max(0, Math.round(surFixedNgn)) : 0;
    return {
      pctPart,
      fixedPart,
      total: surType === 'None' ? 0 : pctPart + fixedPart,
    };
  }, [activeFolioBaseSubtotalNgn, surType, surPct, surFixedNgn]);

  const activeFolioWaitingCharges = useMemo(
    () =>
      pendingFolioCharges.filter(
        (c) => c.folioId === activeFolioId && c.status === 'Pending Front Desk Receipt'
      ),
    [pendingFolioCharges, activeFolioId]
  );

  const activeFolioRoomChanges = useMemo(
    () =>
      activeFolio
        ? (state.roomChanges || []).filter(
            (rc) => rc.folioId === activeFolio.id || rc.reservationId === activeFolio.reservationId
          )
        : [],
    [state.roomChanges, activeFolio]
  );

  const activeFolioReservation = useMemo(
    () =>
      activeFolio ? state.reservations.find((r) => r.id === activeFolio.reservationId) || null : null,
    [state.reservations, activeFolio]
  );

  // Debounced server-backed guest search (supports decrypted Guest ID, Folio #, Name, Phone, Booking Ref)
  useEffect(() => {
    const q = globalGuestQuery.trim();
    if (!q) {
      setGlobalGuestResults([]);
      setGlobalSearching(false);
      return;
    }
    let cancelled = false;
    setGlobalSearching(true);
    const timer = window.setTimeout(() => {
      api
        .searchGuests(q)
        .then((res) => {
          if (!cancelled) setGlobalGuestResults(res.results || []);
        })
        .catch(() => {
          if (!cancelled) setGlobalGuestResults([]);
        })
        .finally(() => {
          if (!cancelled) setGlobalSearching(false);
        });
    }, 180);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [globalGuestQuery, state.reservations, state.folios]);

  useEffect(() => {
    if (!showNewResModal || guestEntryMode !== 'returning') return;
    let cancelled = false;
    const timer = window.setTimeout(() => {
      api
        .searchReturningGuests(returningQuery.trim())
        .then((res) => {
          if (!cancelled) setReturningProfiles(res.guests || []);
        })
        .catch(() => {
          if (!cancelled) setReturningProfiles([]);
        });
    }, 150);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [showNewResModal, guestEntryMode, returningQuery]);

  const availableRfidPool = useMemo(
    () => state.rfidCards.filter((c) => c.status === 'Standby' || c.status === 'Unassigned'),
    [state.rfidCards]
  );

  const selectReturningGuestProfile = (profile: ReturningGuestProfile) => {
    setSelectedReturningGuest(profile);
    const priorRes = state.reservations.find((r) => r.id === profile.sourceReservationId);
    setResForm((prev) => ({
      ...prev,
      guestName: profile.guestName,
      guestPhone: profile.guestPhone,
      guestEmail: profile.guestEmail || '',
      idType: profile.idType || 'International Passport',
      idNumber: profile.idNumberMasked || '',
      returningSourceReservationId: profile.sourceReservationId,
      corporateAccountId: priorRes?.corporateAccountId || prev.corporateAccountId,
    }));
  };

  const corporateAccounts = state.corporateAccounts || [];
  const selectedResCorporate = useMemo(
    () => corporateAccounts.find((c) => c.id === resForm.corporateAccountId) || null,
    [corporateAccounts, resForm.corporateAccountId]
  );

  useEffect(() => {
    if (activeFolio) {
      setFolioCorporateAccountId(activeFolio.corporateAccountId || '');
      setCheckoutCorporateAccountId(activeFolio.corporateAccountId || '');
    } else {
      setFolioCorporateAccountId('');
      setCheckoutCorporateAccountId('');
    }
  }, [activeFolio?.id, activeFolio?.corporateAccountId]);

  const filteredReservations = useMemo(() => {
    const q = resSearchQuery.trim().toLowerCase();
    if (!q) return state.reservations;
    return state.reservations.filter((r) => {
      const folio = state.folios.find((f) => f.id === r.folioId || f.reservationId === r.id);
      const hay = `${r.bookingRef} ${r.guestName} ${r.guestPhone} ${r.roomNumber} ${r.idNumber} ${folio?.folioNumber || ''} ${r.corporateOrganizationName || ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [state.reservations, state.folios, resSearchQuery]);

  const filteredFolios = useMemo(() => {
    const q = folioSearchQuery.trim().toLowerCase();
    return state.folios.filter((f) => {
      if (folioViewFilter !== 'All' && f.status !== folioViewFilter) return false;
      if (q) {
        const res = state.reservations.find((r) => r.id === f.reservationId);
        const hay = `${f.folioNumber} ${f.guestName} ${f.guestPhone} ${f.roomNumber} ${res?.bookingRef || ''} ${res?.idNumber || ''} ${f.corporateOrganizationName || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [state.folios, state.reservations, folioViewFilter, folioSearchQuery]);

  const filteredRoomChanges = useMemo(() => {
    const q = roomChangeSearch.trim().toLowerCase();
    const list = state.roomChanges || [];
    if (!q) return list;
    return list.filter((rc) =>
      `${rc.changeRef} ${rc.guestName} ${rc.folioNumber || ''} ${rc.bookingRef} ${rc.previousRoomNumber} ${rc.newRoomNumber} ${rc.reason} ${rc.staffName}`
        .toLowerCase()
        .includes(q)
    );
  }, [state.roomChanges, roomChangeSearch]);

  const eligibleTransferRooms = useMemo(() => {
    if (!roomChangeTarget) return [];
    return state.rooms.filter(
      (r) =>
        r.id !== roomChangeTarget.roomId &&
        (r.status === 'Available' || r.status === 'Inspected')
    );
  }, [state.rooms, roomChangeTarget]);

  const filteredRooms = useMemo(() => {
    return state.rooms.filter((r) => {
      if (statusFilter !== 'All' && r.status !== statusFilter) return false;
      if (searchQuery.trim()) {
        const q = searchQuery.toLowerCase();
        const res = state.reservations.find((x) => x.id === r.activeReservationId);
        const folio = state.folios.find((f) => f.id === r.activeFolioId);
        const matchRoom = r.roomNumber.toLowerCase().includes(q) || r.roomType.toLowerCase().includes(q);
        const matchGuest =
          res?.guestName.toLowerCase().includes(q) ||
          res?.guestPhone.toLowerCase().includes(q) ||
          res?.bookingRef.toLowerCase().includes(q) ||
          folio?.folioNumber.toLowerCase().includes(q);
        if (!matchRoom && !matchGuest) return false;
      }
      return true;
    });
  }, [state.rooms, state.reservations, state.folios, statusFilter, searchQuery]);

  const notify = (type: 'ok' | 'err', text: string) => {
    setFeedback({ type, text });
  };

  const handleCreateReservation = async (e: React.FormEvent) => {
    e.preventDefault();
    if (resForm.paymentMethod === 'Corporate Account' && !resForm.corporateAccountId) {
      notify('err', 'Please select an existing Corporate Guest / Company Account.');
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const payload: Record<string, unknown> = {
        ...resForm,
        ...(resForm.paymentMethod === 'Corporate Account' && resForm.corporateAccountId
          ? { corporateAccountId: resForm.corporateAccountId }
          : { corporateAccountId: '' }),
        ...(canManuallyEncodeRfid && resForm.tappedCardUid.trim()
          ? { tappedCardUid: resForm.tappedCardUid.trim() }
          : { tappedCardUid: '' }),
        ...(resForm.paymentMethod === 'POS' && resForm.depositNgn > 0
          ? { terminalPayment: toTerminalPaymentPayload(resTerminalSel, state) }
          : {}),
      };
      const res = await api.createStaffReservation(payload);
      await onRefresh();
      const wasImmediate = resForm.immediateCheckIn;
      setShowNewResModal(false);
      setGuestEntryMode('new');
      setSelectedReturningGuest(null);
      setReturningQuery('');
      setResForm((prev) => ({
        ...prev,
        guestName: '',
        guestPhone: '',
        guestEmail: '',
        idNumber: '',
        corporateAccountId: '',
        returningSourceReservationId: '',
        tappedCardUid: '',
      }));
      setResTerminalSel(createDefaultTerminalSelection(state, 'Front Desk'));
      const isPendingBinding = wasImmediate && res.keycardStatus === 'Pending ICT Binding';
      const keycardNote = wasImmediate
        ? isPendingBinding
          ? ` Keycard Pending ICT Binding — ask ICT to pre-encode and bind a Standby card to Room ${res.reservation.roomNumber}.`
          : res.rfidCard?.cardUid
            ? ` Pre-bound keycard (${res.rfidCard.cardUid}) activated & synced for Room ${res.reservation.roomNumber}.`
            : ` Room ${res.reservation.roomNumber}'s pre-bound keycard activated & synced automatically.`
        : ' No keycard activated yet (future reservation — activates at check-in).';
      notify(
        isPendingBinding ? 'err' : 'ok',
        res.pendingApproval
          ? `Reservation ${res.reservation.bookingRef} created. Discount >10% submitted for GM approval.${keycardNote}`
          : `${wasImmediate ? 'Room sale & walk-in check-in completed' : 'Reservation created'}: ${res.reservation.bookingRef}.${keycardNote}`
      );
      if (res.reservation.folioId) {
        setActiveFolioId(res.reservation.folioId);
      }
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to save reservation.');
    } finally {
      setBusy(false);
    }
  };

  const handleCompleteCheckIn = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!checkInTarget) return;
    if (
      checkInPayMethod === 'Corporate Account' &&
      !checkInCorporateAccountId &&
      !checkInTarget.corporateAccountId
    ) {
      notify('err', 'Please select an existing Corporate Guest / Company Account.');
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const res = (await api.checkInReservation(checkInTarget.id, {
        idType: checkInIdType,
        idNumber: checkInIdNumber,
        additionalDepositNgn: checkInExtraPay,
        paymentMethod: checkInPayMethod,
        ...(checkInPayMethod === 'Corporate Account' && checkInCorporateAccountId
          ? { corporateAccountId: checkInCorporateAccountId }
          : {}),
        ...(canManuallyEncodeRfid && checkInTappedCardUid.trim()
          ? { tappedCardUid: checkInTappedCardUid.trim() }
          : {}),
        ...(checkInPayMethod === 'POS' && checkInExtraPay > 0
          ? { terminalPayment: toTerminalPaymentPayload(checkInTerminalSel, state) }
          : {}),
      })) as any;
      await onRefresh();
      setCheckInTarget(null);
      setCheckInCorporateAccountId('');
      setCheckInTappedCardUid('');
      setCheckInTerminalSel(createDefaultTerminalSelection(state, 'Front Desk'));
      const isPendingBinding = res.keycardStatus === 'Pending ICT Binding';
      notify(
        isPendingBinding ? 'err' : 'ok',
        isPendingBinding
          ? `Checked in ${checkInTarget.guestName} to Room ${checkInTarget.roomNumber}. Keycard Pending ICT Binding — ask ICT to bind a Standby card to Room ${checkInTarget.roomNumber}.`
          : `Checked in ${checkInTarget.guestName} to Room ${checkInTarget.roomNumber}. Keycard ${
              res.rfidCard?.cardUid ? `${res.rfidCard.cardUid} ` : ''
            }activated & synced.`
      );
      if (res.folio?.id) {
        setActiveFolioId(res.folio.id);
      }
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Check-in failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleReceiveCharge = async (chg: PendingFolioCharge) => {
    setBusy(true);
    setFeedback(null);
    try {
      await api.receiveFolioCharge(chg.id);
      await onRefresh();
      notify(
        'ok',
        `Received ${chg.sourceOrderRef} (${formatNgn(chg.amountNgn)}) and posted to Room ${chg.roomNumber} Guest Folio.`
      );
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to receive folio charge.');
    } finally {
      setBusy(false);
    }
  };

  const handleRejectCharge = async (chg: PendingFolioCharge) => {
    const reason = (rejectReasons[chg.id] || '').trim() || 'Disputed or guest did not sign';
    setBusy(true);
    setFeedback(null);
    try {
      await api.rejectFolioCharge(chg.id, reason);
      await onRefresh();
      setRejectingId(null);
      notify('ok', `Rejected ${chg.sourceOrderRef} (${chg.chargeRef}): ${reason}`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to reject folio charge.');
    } finally {
      setBusy(false);
    }
  };

  const handlePostFolioEntry = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeFolio) return;
    if (
      folioEntryType === 'Payment' &&
      folioEntryMethod === 'Corporate Account' &&
      !folioCorporateAccountId &&
      !activeFolio.corporateAccountId
    ) {
      notify('err', 'Please select an existing Corporate Guest / Company Account.');
      return;
    }
    setBusy(true);
    try {
      await api.postFolioEntry(activeFolio.id, {
        entryType: folioEntryType,
        department: folioEntryDept,
        description: folioEntryDesc,
        amountNgn: folioEntryAmt,
        paymentMethod: folioEntryMethod,
        ...(folioEntryType === 'Payment' &&
        folioEntryMethod === 'Corporate Account' &&
        folioCorporateAccountId
          ? { corporateAccountId: folioCorporateAccountId }
          : {}),
        ...(folioEntryType === 'Payment' && folioEntryMethod === 'POS'
          ? { terminalPayment: toTerminalPaymentPayload(folioTerminalSel, state) }
          : {}),
      });
      await onRefresh();
      setFolioEntryDesc('');
      setFolioEntryAmt(0);
      setFolioTerminalSel(createDefaultTerminalSelection(state, 'Front Desk'));
      notify('ok', `Posted ${folioEntryType} to Folio ${activeFolio.folioNumber}.`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to post folio entry.');
    } finally {
      setBusy(false);
    }
  };

  const handleFlagVoidFolioEntry = async (entry: FolioEntry) => {
    const cleanReason = flagVoidReason.trim();
    if (cleanReason.length < 4) {
      notify('err', 'Provide a mandatory reason before flagging a folio entry for void.');
      return;
    }
    setBusy(true);
    try {
      await api.createVoidRequest({
        sourceType: 'Front Desk',
        sourceId: entry.id,
        flagReason: cleanReason,
      });
      setFlagVoidEntryId(null);
      setFlagVoidReason('');
      await onRefresh();
      notify('ok', `Flagged folio entry ${entry.transactionRef} for Admin/Super Admin void approval.`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to flag folio entry for void.');
    } finally {
      setBusy(false);
    }
  };

  const openSurchargeEditorForFolio = (folio: Folio) => {
    const resolvedType: SurchargeType =
      folio.surchargeType || ((folio.surchargeAmountNgn || 0) > 0 ? 'Fixed' : 'None');
    setSurType(resolvedType);
    setSurPct(folio.surchargePct || 0);
    setSurFixedNgn(folio.surchargeFixedNgn || 0);
    setSurDescription(folio.surchargeDescription || 'Corporate Folio Surcharge');
    setSurNote('');
    setShowSurchargeEditor((prev) => !prev);
  };

  const handleSaveFolioSurcharge = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeFolio) return;
    setBusy(true);
    try {
      await api.updateFolioSurcharge(activeFolio.id, {
        surchargeType: surType,
        surchargePct: surPct,
        surchargeFixedNgn: surFixedNgn,
        surchargeDescription: surDescription,
        note: surNote,
      });
      setShowSurchargeEditor(false);
      setSurNote('');
      await onRefresh();
      notify('ok', `Updated surcharge on Folio ${activeFolio.folioNumber} (${surType}).`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to update folio surcharge.');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckout = async () => {
    if (!activeFolio) return;
    const payAmt = checkoutPayAmt !== null ? checkoutPayAmt : Math.max(0, activeFolio.balanceNgn);
    if (
      payAmt > 0 &&
      checkoutPayMethod === 'Corporate Account' &&
      !checkoutCorporateAccountId &&
      !activeFolio.corporateAccountId
    ) {
      notify('err', 'Please select an existing Corporate Guest / Company Account.');
      return;
    }
    setBusy(true);
    try {
      const res = (await api.checkoutFolio(activeFolio.id, {
        paymentMethod: checkoutPayMethod,
        paymentAmountNgn: payAmt,
        transferToCityLedger,
        ...(checkoutPayMethod === 'Corporate Account' && checkoutCorporateAccountId
          ? { corporateAccountId: checkoutCorporateAccountId }
          : {}),
        ...(checkoutPayMethod === 'POS' && payAmt > 0
          ? { terminalPayment: toTerminalPaymentPayload(checkoutTerminalSel, state) }
          : {}),
      })) as any;
      await onRefresh();
      setCheckoutPayAmt(null);
      setTransferToCityLedger(false);
      setCheckoutTerminalSel(createDefaultTerminalSelection(state, 'Front Desk'));
      notify(
        'ok',
        hideRfidUi
          ? `Checkout complete for Room ${activeFolio.roomNumber}. Folio closed${
              transferToCityLedger ? ' & transferred to City Ledger' : ''
            }, room set to Awaiting Cleaning.`
          : `Checkout complete for Room ${activeFolio.roomNumber}. Folio closed${
              transferToCityLedger ? ' & transferred to City Ledger' : ''
            }, RFID revoked (${(res.revokedCards || []).join(', ') || 'None'}), room set to Awaiting Cleaning.`
      );
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Checkout failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleRoomStatusChange = async (room: Room, status: RoomStatus) => {
    setBusy(true);
    try {
      await api.updateRoomStatus(room.id, status);
      await onRefresh();
      notify('ok', `Room ${room.roomNumber} marked ${status}.`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to change room status.');
    } finally {
      setBusy(false);
    }
  };

  const handleCancelReservation = async (res: Reservation) => {
    setBusy(true);
    try {
      await api.cancelReservation(res.id);
      await onRefresh();
      notify('ok', `Reservation ${res.bookingRef} cancelled.`);
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to cancel reservation.');
    } finally {
      setBusy(false);
    }
  };

  const handleRunAutoCheckoutSweep = async () => {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.runAutomatedCheckoutSweep();
      await onRefresh();
      notify(
        'ok',
        res.processedCount > 0
          ? hideRfidUi
            ? `2:00 PM WAT Automated Checkout executed: ${res.processedCount} stay(s) checked out, rooms routed to Housekeeping.`
            : `2:00 PM WAT Automated Checkout executed: ${res.processedCount} stay(s) checked out, RFID cards expired, rooms routed to Housekeeping.`
          : '2:00 PM WAT Automated Checkout verified: no overdue stays eligible for auto-checkout.'
      );
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Automated checkout sweep failed.');
    } finally {
      setBusy(false);
    }
  };

  const handleExtendStay = async (res: Reservation) => {
    if (extendDays < 1) return;
    setBusy(true);
    setFeedback(null);
    try {
      const result = await api.extendReservationStay(res.id, {
        additionalDays: extendDays,
        reason: extendReason.trim() || 'Guest requested stay extension at Front Desk',
      });
      await onRefresh();
      setExtendTargetId(null);
      setExtendDays(1);
      setExtendReason('');
      notify(
        'ok',
        result.pendingApproval
          ? `Extension ${result.extension.extensionRef} (+${extendDays}d) queued for GM/Admin approval. Cutoff remains governed by branch policy.`
          : hideRfidUi
            ? `Extended ${res.bookingRef} by +${extendDays} day(s). New checkout: ${result.reservation.checkOutDate} 2:00 PM WAT. Guest folio updated.`
            : `Extended ${res.bookingRef} by +${extendDays} day(s). New checkout: ${result.reservation.checkOutDate} 2:00 PM WAT. RFID keycard & folio updated.`
      );
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to extend guest stay.');
    } finally {
      setBusy(false);
    }
  };

  const openRoomChangeModal = (res: Reservation) => {
    const firstEligible = state.rooms.find(
      (r) => r.id !== res.roomId && (r.status === 'Available' || r.status === 'Inspected')
    );
    setRoomChangeTarget(res);
    setRoomChangeNewRoomId(firstEligible?.id || '');
    setRoomChangeReason('');
  };

  const handleConfirmRoomChange = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!roomChangeTarget || !roomChangeNewRoomId) return;
    if (roomChangeReason.trim().length < 4) {
      notify('err', 'Please provide a clear reason (at least 4 characters) for the room change.');
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      const result = await api.changeGuestRoom(roomChangeTarget.id, {
        newRoomId: roomChangeNewRoomId,
        reason: roomChangeReason.trim(),
      });
      await onRefresh();
      setRoomChangeTarget(null);
      setRoomChangeNewRoomId('');
      setRoomChangeReason('');
      notify(
        'ok',
        `Room change ${result.roomChange.changeRef} recorded: ${result.roomChange.guestName} moved from Room ${result.roomChange.previousRoomNumber} to Room ${result.roomChange.newRoomNumber}.`
      );
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Unable to complete room change.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateCategory = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createCategory(newCatForm);
      await onRefresh();
      setNewCatForm({ name: '', code: '', baseRateNgn: 180000, capacity: 2, description: '' });
      notify('ok', 'Room category created.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to create category.');
    } finally {
      setBusy(false);
    }
  };

  const handleUpdateCatRate = async (catId: string, baseRateNgn: number) => {
    setBusy(true);
    try {
      await api.updateCategory(catId, { baseRateNgn, syncRooms: true });
      await onRefresh();
      notify('ok', 'Category and room rates updated.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to update rate.');
    } finally {
      setBusy(false);
    }
  };

  const handleCreateRoom = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api.createRoom(newRoomForm);
      await onRefresh();
      setNewRoomForm({
        roomNumber: '',
        floor: 2,
        categoryId: state.categories[0]?.id || '',
        notes: '',
      });
      notify('ok', 'New room added to hotel inventory.');
    } catch (err) {
      notify('err', err instanceof Error ? err.message : 'Failed to create room.');
    } finally {
      setBusy(false);
    }
  };

  const handlePrintFolio = (format: 'docket' | 'invoice') => {
    if (!activeFolio) return;
    const surAmt = activeFolio.surchargeAmountNgn || 0;
    const hasSurcharge = activeFolio.surchargeType && activeFolio.surchargeType !== 'None' && surAmt > 0;
    const surRateSummary = hasSurcharge
      ? activeFolio.surchargeType === 'Percentage'
        ? `${activeFolio.surchargePct || 0}%`
        : activeFolio.surchargeType === 'Fixed'
          ? formatNgn(activeFolio.surchargeFixedNgn || 0)
          : `${activeFolio.surchargePct || 0}% + ${formatNgn(activeFolio.surchargeFixedNgn || 0)}`
      : '';

    printDocument({
      format,
      title: format === 'docket' ? 'Guest Folio Summary Docket' : 'Official Guest Folio Invoice',
      docRef: activeFolio.folioNumber,
      subtitle: `Room ${activeFolio.roomNumber} · Status: ${activeFolio.status}${
        activeFolio.corporateOrganizationName ? ` · Corporate: ${activeFolio.corporateOrganizationName}` : ''
      }`,
      issuedBy: user.name,
      meta: [
        { label: 'Guest Name', value: activeFolio.guestName },
        { label: 'Phone', value: activeFolio.guestPhone || '—' },
        { label: 'Email', value: activeFolio.guestEmail || '—' },
        { label: 'Opened At', value: formatLagosDateTime(activeFolio.openedAt) },
        ...(activeFolioRoomChanges.length > 0
          ? [
              {
                label: 'Room Transfer History',
                value: activeFolioRoomChanges
                  .map(
                    (rc) =>
                      `Rm ${rc.previousRoomNumber} → Rm ${rc.newRoomNumber} (${formatLagosDateTime(rc.createdAt)} by ${rc.staffName})`
                  )
                  .join('; '),
              },
            ]
          : []),
        ...(activeFolio.corporateOrganizationName
          ? [
              {
                label: 'Corporate Account',
                value: `${activeFolio.corporateAccountNumber || ''} · ${activeFolio.corporateOrganizationName}`,
              },
            ]
          : []),
        ...(hasSurcharge
          ? [
              {
                label: 'Corporate Surcharge',
                value: `${activeFolio.surchargeType} (${surRateSummary}) — ${formatNgn(surAmt)}`,
              },
            ]
          : []),
      ],
      columns: [
        { header: 'Ref' },
        { header: 'Dept / Point' },
        { header: 'Description' },
        { header: 'Type' },
        { header: 'Amount (₦)', align: 'right' },
      ],
      rows: activeFolioEntries.map((e) => [
        e.transactionRef,
        `${e.department} (${e.salesPoint})`,
        e.description,
        e.isCorporateSurcharge
          ? `Surcharge (${e.surchargeMeta?.type || activeFolio.surchargeType || 'Fixed'})`
          : e.entryType,
        `${e.entryType === 'Payment' || e.entryType === 'Discount' || e.entryType === 'Refund' ? '-' : '+'}${formatNgn(
          e.amountNgn
        )}`,
      ]),
      totals: [
        ...(hasSurcharge
          ? [
              {
                label: 'Subtotal (Before Surcharge)',
                value: formatNgn(Math.max(0, activeFolio.totalChargesNgn - surAmt)),
              },
              {
                label: `Corporate Surcharge (${activeFolio.surchargeType} · ${surRateSummary})`,
                value: formatNgn(surAmt),
              },
            ]
          : []),
        { label: 'Total Charges', value: formatNgn(activeFolio.totalChargesNgn) },
        { label: 'Total Payments', value: formatNgn(activeFolio.totalPaymentsNgn) },
        { label: 'Total Discounts', value: formatNgn(activeFolio.totalDiscountsNgn) },
        { label: 'Outstanding Balance', value: formatNgn(activeFolio.balanceNgn), emphasis: true },
      ],
      footerNote: 'Gladmann Hotel · Victoria Island, Lagos · All amounts in NGN (₦).',
    });
  };

  const handleExportActiveFolioExcel = () => {
    if (!activeFolio) return;
    exportToExcel(
      `gladmann_folio_${activeFolio.folioNumber}`,
      activeFolio.folioNumber,
      [
        { header: 'Transaction Ref', value: (e) => e.transactionRef },
        { header: 'Timestamp (WAT)', value: (e) => formatLagosDateTime(e.createdAt) },
        { header: 'Entry Type', value: (e) => e.entryType },
        { header: 'Department', value: (e) => e.department },
        { header: 'Sales Point', value: (e) => e.salesPoint },
        { header: 'Description', value: (e) => e.description },
        { header: 'Payment Method', value: (e) => e.paymentMethod },
        { header: 'Amount (NGN)', value: (e) => e.amountNgn },
        { header: 'Staff', value: (e) => e.staffName },
      ],
      activeFolioEntries
    );
  };

  return (
    <div className="space-y-6">
      {/* Sub-navigation & Primary Action */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-4">
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'rack', label: 'Room Rack' },
            { id: 'charts', label: 'Occupancy & Sales Charts' },
            {
              id: 'pending_charges',
              label: `Pending Folio Charges (${waitingChargesCount})`,
            },
            { id: 'reservations', label: 'Reservations & Extensions' },
            { id: 'folios', label: 'Guest Folios' },
            {
              id: 'room_changes',
              label: `Room Changes (${(state.roomChanges || []).length})`,
            },
            { id: 'corporate', label: 'Corporate Accounts' },
            ...(user.role === 'Super Administrator' ||
            user.role === 'Administrator' ||
            user.role === 'Receptionist' ||
            (user.role === 'Supervisor' && user.supervisorUnit === 'Front Desk & Rooms')
              ? [{ id: 'events', label: 'Events & Halls' }]
              : []),
            { id: 'shifts', label: 'Front Desk Shift Records' },
            ...(user.role === 'Super Administrator' || user.role === 'Administrator'
              ? [{ id: 'config', label: 'Rooms & Rates Config' }]
              : []),
          ].map((t) => (
            <button
              key={t.id}
              type="button"
              onClick={() => setSubTab(t.id as any)}
              className={`px-3.5 py-2 text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer ${
                subTab === t.id
                  ? 'bg-[#0B192C] text-white'
                  : t.id === 'pending_charges' && waitingChargesCount > 0
                    ? 'bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100'
                    : 'text-slate-600 hover:bg-slate-100'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={busy}
            onClick={handleRunAutoCheckoutSweep}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 text-[#0B192C] text-xs font-semibold rounded-md hover:bg-slate-50 whitespace-nowrap cursor-pointer"
          >
            <Clock className="w-3.5 h-3.5 text-[#A8802B]" />
            Run 2:00 PM Checkout Sweep
          </button>
          {(user.role === 'Super Administrator' ||
            user.role === 'Administrator' ||
            user.role === 'Supervisor' ||
            user.role === 'Receptionist') && (
            <button
              type="button"
              onClick={() => setShowNewResModal(true)}
              className="inline-flex items-center gap-2 px-4 py-2 bg-[#C59B43] hover:bg-[#A8802B] text-[#0B192C] text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              New Reservation / Walk-In
            </button>
          )}
        </div>
      </div>

      {/* Enhanced Global Guest & Folio Search Bar (Current + Historical Stays) */}
      <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[260px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              type="text"
              value={globalGuestQuery}
              onChange={(e) => setGlobalGuestQuery(e.target.value)}
              placeholder="Enhanced Guest Lookup (current & historical): Folio #, Guest Name, Guest ID, Phone #, or Booking Ref..."
              className="w-full h-9 pl-9 pr-8 border border-slate-300 rounded-md text-xs focus:outline-none focus:border-[#0B192C]"
            />
            {globalGuestQuery && (
              <button
                type="button"
                onClick={() => {
                  setGlobalGuestQuery('');
                  setGlobalGuestResults([]);
                }}
                className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 cursor-pointer"
                aria-label="Clear guest search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>
          <span className="text-[11px] font-mono text-slate-500">
            {globalGuestQuery.trim()
              ? globalSearching
                ? 'Searching current & historical stays...'
                : `${globalGuestResults.length} guest stay match(es)`
              : 'Matches partial & exact Folio #, Name, ID #, Phone & Ref'}
          </span>
        </div>

        {globalGuestQuery.trim() && (
          <div className="border border-slate-200 rounded-md overflow-hidden">
            {globalGuestResults.length === 0 && !globalSearching ? (
              <p className="text-xs text-slate-500 py-4 text-center">
                No current or historical guest stays match "{globalGuestQuery.trim()}".
              </p>
            ) : (
              <div className="divide-y divide-slate-100 max-h-72 overflow-y-auto">
                {globalGuestResults.map((g) => {
                  const resObj = state.reservations.find((r) => r.id === g.reservationId);
                  return (
                    <div
                      key={g.reservationId}
                      className="px-4 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2 text-xs hover:bg-slate-50"
                    >
                      <div className="space-y-0.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-semibold text-[#0B192C]">{g.guestName}</span>
                          <span className="font-mono font-bold text-[#0B192C]">
                            {g.folioNumber || 'No Folio'}
                          </span>
                          <span className="font-mono text-slate-600">Rm {g.roomNumber}</span>
                          <span className="font-mono text-slate-500">{g.bookingRef}</span>
                          <span
                            className={`font-semibold ${
                              g.status === 'Checked In'
                                ? 'text-emerald-700'
                                : g.status === 'Confirmed'
                                  ? 'text-sky-700'
                                  : g.status === 'Cancelled'
                                    ? 'text-rose-700'
                                    : 'text-slate-600'
                            }`}
                          >
                            {g.status}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-500 font-mono">
                          Phone: {g.guestPhone || '—'} · ID ({g.guestIdType}): {g.guestIdMasked} · Stay:{' '}
                          {g.checkInDate} → {g.checkOutDate} · Bal: {formatNgn(g.balanceNgn)}
                          {g.roomChangeCount > 0 ? ` · ${g.roomChangeCount} room change(s)` : ''}
                        </p>
                      </div>
                      <div className="flex flex-wrap items-center gap-1.5 shrink-0">
                        {g.folioId && (
                          <button
                            type="button"
                            onClick={() => setActiveFolioId(g.folioId)}
                            className="px-2.5 py-1 bg-[#0B192C] text-white rounded text-[11px] font-semibold cursor-pointer"
                          >
                            Open Folio
                          </button>
                        )}
                        {resObj && (resObj.status === 'Checked In' || resObj.status === 'Confirmed') && (
                          <button
                            type="button"
                            onClick={() => openRoomChangeModal(resObj)}
                            className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 text-[#0B192C] rounded text-[11px] font-semibold hover:bg-slate-100 cursor-pointer"
                          >
                            <ArrowRightLeft className="w-3 h-3" />
                            Change Room
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 2:00 PM Automated Checkout Policy Banner */}
      <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2 text-[#0B192C]">
          <Clock className="w-4 h-4 text-[#C59B43] shrink-0" />
          <span>
            <strong>Standard 2:00 PM WAT Checkout Rule:</strong> Departures automatically close at{' '}
            <span className="font-mono font-semibold">14:00 WAT</span>
            {!hideRfidUi ? ', expire un-extended RFID keycards,' : ''} and mark rooms{' '}
            <span className="font-semibold">Awaiting Cleaning</span>. Due today:{' '}
            <span className="font-mono font-bold">
              {state.reservations.filter((r) => r.status === 'Checked In' && r.checkOutDate <= today).length}
            </span>{' '}
            active stay(s).
          </span>
        </div>
        <span className="font-mono text-[11px] text-slate-500">
          {state.reservations.filter((r) => r.extensionStatus === 'Pending Approval').length} pending stay extension(s)
        </span>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 rounded-md border text-sm flex items-center justify-between gap-3 ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="text-xs underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* OCCUPANCY & RESERVATION CHARTS TAB */}
      {subTab === 'charts' && (
        <RoomSalesChartsPanel state={state} />
      )}

      {/* ROOM RACK */}
      {subTab === 'rack' && (
        <div className="space-y-4">
          {/* Toggleable Room Sales Occupancy & Reservation Charts right on the Receptionist Rack */}
          <div className="space-y-2">
            <div className="flex items-center justify-between px-1">
              <span className="text-xs font-semibold text-[#0B192C] flex items-center gap-1.5">
                <BarChart3 className="w-3.5 h-3.5 text-[#A8802B]" />
                Live Occupancy &amp; Reservation Overview
              </span>
              <button
                type="button"
                onClick={() => setShowRackCharts((prev) => !prev)}
                className="text-xs font-semibold text-[#0B192C] hover:text-[#A8802B] underline cursor-pointer"
              >
                {showRackCharts ? 'Hide Charts' : 'Show Charts'}
              </button>
            </div>
            {showRackCharts && <RoomSalesChartsPanel state={state} compact />}
          </div>

          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="relative flex-1 min-w-[220px] max-w-sm">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                placeholder="Search room #, category, or guest..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="w-full h-9 pl-9 pr-3 border border-slate-300 rounded-md text-xs focus:outline-none focus:border-[#0B192C]"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value)}
                className="h-9 px-3 border border-slate-300 rounded-md text-xs bg-white text-[#0B192C]"
              >
                <option value="All">All Room Statuses ({state.rooms.length})</option>
                {ALL_STATUSES.map((st) => (
                  <option key={st} value={st}>
                    {st} ({state.rooms.filter((r) => r.status === st).length})
                  </option>
                ))}
              </select>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    `gladmann_room_rack_${today}`,
                    'Room Rack',
                    [
                      { header: 'Room #', value: (r) => r.roomNumber },
                      { header: 'Floor', value: (r) => r.floor },
                      { header: 'Category', value: (r) => r.roomType },
                      { header: 'Rate (NGN)', value: (r) => r.rateNgn },
                      { header: 'Status', value: (r) => r.status },
                      { header: 'Notes', value: (r) => r.notes },
                    ],
                    filteredRooms
                  )
                }
                className="inline-flex items-center gap-1.5 h-9 px-3 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Export Excel
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
            {filteredRooms.map((room) => {
              const tone = getRoomStatusTone(room.status);
              const res = state.reservations.find((r) => r.id === room.activeReservationId);
              const folio = state.folios.find((f) => f.id === room.activeFolioId);
              const rfid = state.rfidCards.find((c) => c.id === room.activeRfidCardId);
              const roomPendingCount = pendingFolioCharges.filter(
                (c) => c.roomNumber === room.roomNumber && c.status === 'Pending Front Desk Receipt'
              ).length;

              return (
                <div key={room.id} className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between">
                  <div>
                    <div className="flex items-start justify-between gap-3 mb-3">
                      <div>
                        <p className="text-xs text-slate-500">
                          Floor {room.floor} · {room.roomType}
                        </p>
                        <h3 className="text-lg font-bold text-[#0B192C] font-mono">
                          Room {room.roomNumber}
                        </h3>
                      </div>
                      <span
                        className={`px-2.5 py-1 text-[11px] font-semibold border ${tone.bg} ${tone.text} ${tone.border}`}
                      >
                        {room.status}
                      </span>
                    </div>

                    <p className="text-xs text-slate-600 font-mono tabular-nums mb-3">
                      {formatNgn(room.rateNgn)} / night · Max {room.capacity} guests
                    </p>

                    {res && (
                      <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded-md text-xs space-y-1 mb-3">
                        <p className="font-semibold text-[#0B192C]">{res.guestName}</p>
                        <p className="text-slate-500 font-mono tabular-nums">
                          {res.bookingRef} · {res.checkInDate} → {res.checkOutDate}
                        </p>
                        {folio && (
                          <p className="text-[#0B192C] font-mono tabular-nums font-medium">
                            Folio Balance: {formatNgn(folio.balanceNgn)}
                          </p>
                        )}
                        {roomPendingCount > 0 && (
                          <p className="text-amber-800 font-semibold">
                            {roomPendingCount} incoming room charge(s) awaiting Front Desk receipt
                          </p>
                        )}
                        {canManuallyEncodeRfid && rfid ? (
                          <p className="text-slate-600 flex items-center gap-1 font-mono">
                            <KeyRound className="w-3 h-3 text-[#A8802B]" />
                            RFID: {rfid.cardUid} ({rfid.lockSyncStatus || 'Synced'})
                          </p>
                        ) : room.status === 'Occupied' ? (
                          room.activeRfidCardId ? (
                            <p className="text-emerald-700 flex items-center gap-1 text-[11px] font-medium">
                              <KeyRound className="w-3 h-3" />
                              Keycard Active (Synced)
                            </p>
                          ) : (
                            <p className="text-amber-700 flex items-center gap-1 text-[11px] font-medium">
                              <KeyRound className="w-3 h-3" />
                              Pending ICT Card Binding
                            </p>
                          )
                        ) : null}
                      </div>
                    )}

                    {!res && room.notes && <p className="text-xs text-slate-500 mb-3">{room.notes}</p>}
                  </div>

                  <div className="pt-3 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {room.activeFolioId ? (
                        <button
                          type="button"
                          onClick={() => setActiveFolioId(room.activeFolioId)}
                          className="px-3 py-1.5 bg-[#0B192C] text-white text-xs font-semibold rounded hover:bg-[#132844] cursor-pointer"
                        >
                          Folio &amp; Check-Out
                        </button>
                      ) : room.status === 'Reserved' && res ? (
                        <button
                          type="button"
                          onClick={() => {
                            setCheckInTarget(res);
                            setCheckInIdType(res.idType || 'International Passport');
                            setCheckInIdNumber(res.idNumber || '');
                            setCheckInCorporateAccountId(res.corporateAccountId || '');
                            setCheckInTappedCardUid('');
                          }}
                          className="px-3 py-1.5 bg-[#C59B43] text-[#0B192C] text-xs font-semibold rounded hover:bg-[#A8802B] cursor-pointer"
                        >
                          Check In Guest
                        </button>
                      ) : room.status === 'Available' || room.status === 'Inspected' ? (
                        <button
                          type="button"
                          onClick={() => {
                            setResForm((prev) => ({
                              ...prev,
                              source: 'walk_in',
                              roomId: room.id,
                              checkInDate: today,
                              checkOutDate: addDaysToLagosDate(today, 1),
                              immediateCheckIn: true,
                              tappedCardUid: '',
                            }));
                            setShowNewResModal(true);
                          }}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 bg-[#C59B43] text-[#0B192C] text-xs font-semibold rounded hover:bg-[#A8802B] cursor-pointer whitespace-nowrap"
                        >
                          <KeyRound className="w-3 h-3" />
                          Sell Room
                        </button>
                      ) : (
                        <span className="text-xs text-slate-400">Ready for assignment</span>
                      )}
                      {res && (res.status === 'Checked In' || res.status === 'Confirmed') && (
                        <button
                          type="button"
                          onClick={() => openRoomChangeModal(res)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 text-[#0B192C] text-xs font-medium rounded hover:bg-slate-50 cursor-pointer"
                        >
                          <ArrowRightLeft className="w-3 h-3" />
                          Change Room
                        </button>
                      )}
                    </div>

                    {room.status !== 'Occupied' && user.role !== 'Receptionist' && (
                      <select
                        value={room.status}
                        disabled={busy}
                        onChange={(e) => handleRoomStatusChange(room, e.target.value as RoomStatus)}
                        className="h-8 px-2 border border-slate-300 rounded text-xs bg-white text-[#0B192C]"
                      >
                        {ALL_STATUSES.filter((s) => s !== 'Occupied').map((st) => (
                          <option key={st} value={st}>
                            Set: {st}
                          </option>
                        ))}
                      </select>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* PENDING FOLIO CHARGES APPROVAL QUEUE */}
      {subTab === 'pending_charges' && (
        <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Front Desk Room Charge Receipt &amp; Approval Queue
              </h3>
              <p className="text-xs text-slate-500">
                POS and Laundry room-charge orders must be received at the Front Desk before posting
                to the Guest Folio.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded text-xs">
                <button
                  type="button"
                  onClick={() => setChargeFilter('pending')}
                  className={`px-3 py-1 rounded font-semibold cursor-pointer ${
                    chargeFilter === 'pending' ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                  }`}
                >
                  Awaiting Receipt ({waitingChargesCount})
                </button>
                <button
                  type="button"
                  onClick={() => setChargeFilter('all')}
                  className={`px-3 py-1 rounded font-semibold cursor-pointer ${
                    chargeFilter === 'all' ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                  }`}
                >
                  All History ({pendingFolioCharges.length})
                </button>
              </div>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    `gladmann_folio_charge_queue_${today}`,
                    'Folio Charge Queue',
                    [
                      { header: 'Queue Ref', value: (c) => c.chargeRef },
                      { header: 'Source Type', value: (c) => c.sourceType },
                      { header: 'Source Order Ref', value: (c) => c.sourceOrderRef },
                      { header: 'Room', value: (c) => c.roomNumber },
                      { header: 'Guest', value: (c) => c.guestName },
                      { header: 'Department', value: (c) => `${c.department} · ${c.salesPoint}` },
                      { header: 'Items', value: (c) => c.items.map((i) => `${i.qty}x ${i.name}`).join('; ') },
                      { header: 'Amount (NGN)', value: (c) => c.amountNgn },
                      { header: 'Submitted By', value: (c) => c.submittedByName },
                      { header: 'Status', value: (c) => c.status },
                      { header: 'Reviewed By', value: (c) => c.reviewedByName || '—' },
                    ],
                    visiblePendingCharges
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Export Excel
              </button>
            </div>
          </div>

          {visiblePendingCharges.length === 0 ? (
            <p className="text-xs text-slate-500 py-8 text-center">
              No departmental room charges matching this filter.
            </p>
          ) : (
            <div className="divide-y divide-slate-200 border border-slate-200 rounded-md">
              {visiblePendingCharges.map((chg) => (
                <div key={chg.id} className="p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4 text-xs">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono font-bold text-[#0B192C]">{chg.chargeRef}</span>
                      <span className="font-mono text-slate-500">Order {chg.sourceOrderRef}</span>
                      <span className="font-semibold text-[#0B192C]">
                        Room {chg.roomNumber} · {chg.guestName}
                      </span>
                      <span
                        className={`px-2 py-0.5 border font-semibold ${
                          chg.status === 'Pending Front Desk Receipt'
                            ? 'bg-amber-50 border-amber-200 text-amber-800'
                            : chg.status === 'Received & Posted'
                              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                              : 'bg-rose-50 border-rose-200 text-rose-800'
                        }`}
                      >
                        {chg.status}
                      </span>
                    </div>
                    <p className="text-slate-700">
                      {chg.department} ({chg.salesPoint}) —{' '}
                      {chg.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      Submitted by {chg.submittedByName} · {formatLagosDateTime(chg.createdAt)}
                      {chg.reviewedByName ? ` · Reviewed by ${chg.reviewedByName}` : ''}
                      {chg.rejectionReason ? ` · Reason: ${chg.rejectionReason}` : ''}
                    </p>
                  </div>

                  <div className="flex flex-wrap items-center gap-2 shrink-0">
                    <span className="text-sm font-bold font-mono tabular-nums text-[#0B192C] mr-2">
                      {formatNgn(chg.amountNgn)}
                    </span>

                    <button
                      type="button"
                      onClick={() =>
                        printDocument({
                          format: 'docket',
                          title: 'Folio Transfer Docket',
                          docRef: chg.chargeRef,
                          subtitle: `${chg.department} · ${chg.salesPoint}`,
                          issuedAt: formatLagosDateTime(chg.createdAt),
                          issuedBy: chg.submittedByName,
                          meta: [
                            { label: 'Order Ref', value: chg.sourceOrderRef },
                            { label: 'Room', value: chg.roomNumber },
                            { label: 'Guest', value: chg.guestName },
                            { label: 'Status', value: chg.status },
                          ],
                          columns: [
                            { header: 'Item' },
                            { header: 'Qty', align: 'right' },
                            { header: 'Amount (₦)', align: 'right' },
                          ],
                          rows: chg.items.map((i) => [
                            i.name,
                            i.qty,
                            formatNgn(i.lineTotalNgn),
                          ]),
                          totals: [{ label: 'Charge Total', value: formatNgn(chg.amountNgn), emphasis: true }],
                        })
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 rounded text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                    >
                      <Printer className="w-3 h-3" />
                      Docket
                    </button>

                    {chg.status === 'Pending Front Desk Receipt' && (
                      <>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReceiveCharge(chg)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 bg-emerald-700 hover:bg-emerald-800 text-white font-semibold rounded cursor-pointer"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Receive &amp; Post to Folio
                        </button>
                        {rejectingId === chg.id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              placeholder="Reason..."
                              value={rejectReasons[chg.id] || ''}
                              onChange={(e) =>
                                setRejectReasons({ ...rejectReasons, [chg.id]: e.target.value })
                              }
                              className="h-8 px-2 border border-rose-300 rounded text-xs w-40"
                            />
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => handleRejectCharge(chg)}
                              className="px-2.5 py-1.5 bg-rose-700 text-white font-semibold rounded cursor-pointer"
                            >
                              Confirm
                            </button>
                            <button
                              type="button"
                              onClick={() => setRejectingId(null)}
                              className="px-2 py-1.5 text-slate-500 cursor-pointer"
                            >
                              Cancel
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            disabled={busy}
                            onClick={() => setRejectingId(chg.id)}
                            className="inline-flex items-center gap-1 px-3 py-1.5 border border-rose-200 text-rose-700 font-semibold rounded hover:bg-rose-50 cursor-pointer"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Reject
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* RESERVATIONS & ARRIVALS */}
      {subTab === 'reservations' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Reservations &amp; Arrivals ({filteredReservations.length})
            </h3>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={resSearchQuery}
                  onChange={(e) => setResSearchQuery(e.target.value)}
                  placeholder="Filter guest, folio #, ref, phone, ID..."
                  className="h-8 pl-8 pr-2.5 border border-slate-300 rounded text-xs w-56"
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  printDocument({
                    format: 'invoice',
                    title: 'Reservations & Arrivals Register',
                    docRef: `RES-${today}`,
                    issuedBy: user.name,
                    meta: [{ label: 'Total Records', value: String(filteredReservations.length) }],
                    columns: [
                      { header: 'Booking Ref' },
                      { header: 'Guest' },
                      { header: 'Room' },
                      { header: 'Dates' },
                      { header: 'Net Total (₦)', align: 'right' },
                      { header: 'Deposit (₦)', align: 'right' },
                      { header: 'Status' },
                    ],
                    rows: filteredReservations.map((r) => [
                      r.bookingRef,
                      r.guestName,
                      `Rm ${r.roomNumber}`,
                      `${r.checkInDate} → ${r.checkOutDate}`,
                      formatNgn(r.roomSubtotalNgn - r.discountNgn),
                      formatNgn(r.depositNgn),
                      r.status,
                    ]),
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                Print List
              </button>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    `gladmann_reservations_${today}`,
                    'Reservations',
                    [
                      { header: 'Booking Ref', value: (r) => r.bookingRef },
                      { header: 'Source', value: (r) => r.source },
                      { header: 'Guest Name', value: (r) => r.guestName },
                      { header: 'Phone', value: (r) => r.guestPhone },
                      { header: 'Room', value: (r) => r.roomNumber },
                      { header: 'Check-In', value: (r) => r.checkInDate },
                      { header: 'Check-Out', value: (r) => r.checkOutDate },
                      { header: 'Nights', value: (r) => r.nights },
                      { header: 'Net Room Total (NGN)', value: (r) => r.roomSubtotalNgn - r.discountNgn },
                      { header: 'Deposit (NGN)', value: (r) => r.depositNgn },
                      { header: 'Status', value: (r) => r.status },
                    ],
                    filteredReservations
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Export Excel
              </button>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#F8F9FA] border-b border-slate-200 text-left text-slate-600">
                  <th className="py-3 px-4 font-semibold">Ref</th>
                  <th className="py-3 px-4 font-semibold">Guest</th>
                  <th className="py-3 px-4 font-semibold">Room</th>
                  <th className="py-3 px-4 font-semibold">Dates &amp; 2:00 PM Cutoff</th>
                  <th className="py-3 px-4 font-semibold text-right">Room Total</th>
                  <th className="py-3 px-4 font-semibold text-right">Deposit</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredReservations.map((res) => {
                  const open = expandedResId === res.id;
                  const isExtending = extendTargetId === res.id;
                  const canExtend = res.status === 'Checked In' || res.status === 'Confirmed';
                  return (
                    <React.Fragment key={res.id}>
                      <tr className="hover:bg-slate-50">
                        <td className="py-3 px-4 font-mono font-semibold text-[#0B192C]">
                          <button
                            type="button"
                            onClick={() => setExpandedResId(open ? null : res.id)}
                            className="inline-flex items-center gap-1.5 text-left cursor-pointer"
                          >
                            {open ? (
                              <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                            ) : (
                              <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                            )}
                            <span>{res.bookingRef}</span>
                          </button>
                          <span className="block text-[11px] font-sans font-normal text-slate-500 pl-5">
                            {res.source}
                            {res.corporateOrganizationName ? ` · ${res.corporateOrganizationName}` : ''}
                          </span>
                        </td>
                        <td className="py-3 px-4">
                          <p className="font-medium text-[#0B192C]">{res.guestName}</p>
                          <p className="text-slate-500">{res.guestPhone}</p>
                        </td>
                        <td className="py-3 px-4 font-mono">Rm {res.roomNumber}</td>
                        <td className="py-3 px-4 font-mono tabular-nums">
                          <span>
                            {res.checkInDate} → {res.checkOutDate} ({res.nights}n)
                          </span>
                          <span className="block text-[10px] text-slate-500">
                            Cutoff: 2:00 PM WAT
                            {res.extensionStatus && res.extensionStatus !== 'None'
                              ? ` · ${res.extensionStatus}`
                              : ''}
                          </span>
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums font-medium">
                          {formatNgn(res.roomSubtotalNgn - res.discountNgn)}
                        </td>
                        <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                          {formatNgn(res.depositNgn)}
                        </td>
                        <td className="py-3 px-4 font-medium text-[#0B192C]">
                          <span>{res.status}</span>
                          {res.autoCheckedOut && (
                            <span className="block text-[10px] text-amber-700 font-semibold">
                              Auto-Checked Out (2PM)
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                          {res.status === 'Confirmed' && (
                            <>
                              <button
                                type="button"
                                onClick={() => {
                                  setCheckInTarget(res);
                                  setCheckInIdType(res.idType || 'International Passport');
                                  setCheckInIdNumber(res.idNumber || '');
                                  setCheckInTappedCardUid('');
                                }}
                                className="px-2.5 py-1 bg-[#0B192C] text-white rounded text-xs font-medium cursor-pointer"
                              >
                                Check In
                              </button>
                              <button
                                type="button"
                                onClick={() => handleCancelReservation(res)}
                                className="px-2.5 py-1 border border-rose-200 text-rose-700 rounded text-xs font-medium cursor-pointer"
                              >
                                Cancel
                              </button>
                            </>
                          )}
                          {canExtend && (
                            <>
                              <button
                                type="button"
                                onClick={() => openRoomChangeModal(res)}
                                className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 text-[#0B192C] bg-white rounded text-xs font-medium hover:bg-slate-50 cursor-pointer"
                              >
                                <ArrowRightLeft className="w-3 h-3" />
                                Change Room
                              </button>
                              <button
                                type="button"
                                onClick={() => {
                                  setExtendTargetId(isExtending ? null : res.id);
                                  setExtendDays(1);
                                  setExtendReason('');
                                }}
                                className="inline-flex items-center gap-1 px-2.5 py-1 border border-[#C59B43] text-[#0B192C] bg-[#F6EEDB]/60 rounded text-xs font-medium cursor-pointer"
                              >
                                <CalendarPlus className="w-3 h-3" />
                                Extend Stay
                              </button>
                            </>
                          )}
                          {res.folioId && (
                            <button
                              type="button"
                              onClick={() => setActiveFolioId(res.folioId)}
                              className="px-2.5 py-1 border border-slate-300 text-[#0B192C] rounded text-xs font-medium cursor-pointer"
                            >
                              Open Folio
                            </button>
                          )}
                        </td>
                      </tr>

                      {isExtending && (
                        <tr className="bg-amber-50/60">
                          <td colSpan={8} className="px-4 py-3">
                            <div className="flex flex-wrap items-center gap-2 text-xs">
                              <span className="font-semibold text-[#0B192C]">
                                Extend {res.bookingRef} ({res.guestName}) · Current Checkout:{' '}
                                {res.checkOutDate} 2:00 PM WAT
                              </span>
                              <input
                                type="number"
                                min={1}
                                max={30}
                                value={extendDays}
                                onChange={(e) => setExtendDays(Math.max(1, Number(e.target.value)))}
                                className="w-20 h-8 px-2 border border-slate-300 rounded bg-white font-mono text-center"
                                aria-label="Additional days"
                              />
                              <span className="text-slate-600">day(s)</span>
                              <input
                                type="text"
                                value={extendReason}
                                onChange={(e) => setExtendReason(e.target.value)}
                                placeholder="Extension reason (e.g. Conference extended 2 nights)"
                                className="flex-1 min-w-[200px] h-8 px-2.5 border border-slate-300 rounded bg-white"
                              />
                              <button
                                type="button"
                                disabled={busy}
                                onClick={() => handleExtendStay(res)}
                                className="h-8 px-3 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
                              >
                                Apply +{extendDays}d ({addDaysToLagosDate(res.checkOutDate, extendDays)} 2:00 PM)
                              </button>
                              <button
                                type="button"
                                onClick={() => setExtendTargetId(null)}
                                className="h-8 px-2.5 border border-slate-300 bg-white text-slate-600 rounded cursor-pointer"
                              >
                                Cancel
                              </button>
                            </div>
                          </td>
                        </tr>
                      )}

                      {open && (
                        <tr className="bg-[#F8F9FA]">
                          <td colSpan={8} className="px-6 py-3 text-xs">
                            <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
                              <div>
                                <p className="font-semibold text-[#0B192C] mb-1">Guest &amp; Identity</p>
                                <p className="text-slate-600">Email: {res.guestEmail || '—'}</p>
                                <p className="text-slate-600">
                                  ID ({res.idType}): <span className="font-mono">{res.idNumber}</span>
                                </p>
                                <p className="text-slate-600">
                                  Nightly Rate: <span className="font-mono">{formatNgn(res.nightlyRateNgn)}</span> · Discount:{' '}
                                  <span className="font-mono">{formatNgn(res.discountNgn)}</span>
                                </p>
                              </div>
                              <div>
                                <p className="font-semibold text-[#0B192C] mb-1">
                                  {hideRfidUi ? '2:00 PM Scheduled Checkout' : '2:00 PM Checkout & RFID Control'}
                                </p>
                                <p className="text-slate-600 font-mono">
                                  Scheduled Cutoff: {res.scheduledCheckOutAt ? formatLagosDateTime(res.scheduledCheckOutAt) : `${res.checkOutDate} 14:00 WAT`}
                                </p>
                                <p className="text-slate-600">
                                  Recorded By: {res.createdByName}
                                </p>
                                {res.checkedInAt && (
                                  <p className="text-slate-600 font-mono">
                                    Checked In: {formatLagosDateTime(res.checkedInAt)}
                                  </p>
                                )}
                              </div>
                              <div>
                                <p className="font-semibold text-[#0B192C] mb-1">
                                  Stay Extension &amp; Room Change History
                                </p>
                                {(!res.extensions || res.extensions.length === 0) &&
                                !(state.roomChanges || []).some((rc) => rc.reservationId === res.id) ? (
                                  <p className="text-slate-500">No extensions or room transfers logged.</p>
                                ) : (
                                  <div className="space-y-1">
                                    {(res.extensions || []).map((ext) => (
                                      <p key={ext.id} className="font-mono text-[11px] text-slate-700">
                                        {ext.extensionRef}: +{ext.additionalDays}d → {ext.newCheckOutDate} · {ext.status} ({ext.requestedByName})
                                      </p>
                                    ))}
                                    {(state.roomChanges || [])
                                      .filter((rc) => rc.reservationId === res.id)
                                      .map((rc) => (
                                        <p key={rc.id} className="font-mono text-[11px] text-[#0B192C]">
                                          {rc.changeRef}: Rm {rc.previousRoomNumber} → Rm {rc.newRoomNumber} · {formatLagosDateTime(rc.createdAt)} ({rc.staffName}) — {rc.reason}
                                        </p>
                                      ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* GUEST FOLIOS (OPEN & CLOSED WITH EXPANDABLE DETAILS) */}
      {subTab === 'folios' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Guest Folios ({filteredFolios.length})
              </h3>
              <p className="text-[11px] text-slate-500">
                Expand any folio row to inspect itemized charges and receipts. Closed folios remain strictly read-only.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={folioSearchQuery}
                  onChange={(e) => setFolioSearchQuery(e.target.value)}
                  placeholder="Search folio #, guest, phone, ID..."
                  className="h-8 pl-8 pr-2.5 border border-slate-300 rounded text-xs w-52"
                />
              </div>
              <div className="flex items-center gap-1 bg-slate-100 p-1 rounded text-xs">
                {(['All', 'Open', 'Closed'] as const).map((st) => (
                  <button
                    key={st}
                    type="button"
                    onClick={() => setFolioViewFilter(st)}
                    className={`px-2.5 py-1 rounded font-semibold cursor-pointer ${
                      folioViewFilter === st ? 'bg-[#0B192C] text-white' : 'text-slate-600'
                    }`}
                  >
                    {st} ({st === 'All' ? state.folios.length : state.folios.filter((f) => f.status === st).length})
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    `gladmann_guest_folios_${today}`,
                    'Guest Folios',
                    [
                      { header: 'Folio #', value: (f) => f.folioNumber },
                      { header: 'Room', value: (f) => f.roomNumber },
                      { header: 'Guest', value: (f) => f.guestName },
                      { header: 'Corporate Account', value: (f) => f.corporateOrganizationName || 'Individual' },
                      { header: 'Charges (NGN)', value: (f) => f.totalChargesNgn },
                      { header: 'Payments (NGN)', value: (f) => f.totalPaymentsNgn },
                      { header: 'Discounts (NGN)', value: (f) => f.totalDiscountsNgn },
                      { header: 'Balance (NGN)', value: (f) => f.balanceNgn },
                      { header: 'Status', value: (f) => f.status },
                    ],
                    filteredFolios
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Export Excel
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#F8F9FA] border-b border-slate-200 text-left text-slate-600">
                  <th className="py-3 px-4 font-semibold">Folio #</th>
                  <th className="py-3 px-4 font-semibold">Room</th>
                  <th className="py-3 px-4 font-semibold">Guest / Corporate</th>
                  <th className="py-3 px-4 font-semibold text-right">Charges</th>
                  <th className="py-3 px-4 font-semibold text-right">Payments</th>
                  <th className="py-3 px-4 font-semibold text-right">Discounts</th>
                  <th className="py-3 px-4 font-semibold text-right">Balance</th>
                  <th className="py-3 px-4 font-semibold">Status</th>
                  <th className="py-3 px-4 font-semibold text-right">Action</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredFolios.map((f) => {
                    const isOpenRow = expandedFolioId === f.id;
                    const rowEntries = state.folioEntries.filter((e) => e.folioId === f.id);
                    return (
                      <React.Fragment key={f.id}>
                        <tr className="hover:bg-slate-50">
                          <td className="py-3 px-4 font-mono font-semibold text-[#0B192C]">
                            <button
                              type="button"
                              onClick={() => setExpandedFolioId(isOpenRow ? null : f.id)}
                              className="inline-flex items-center gap-1.5 cursor-pointer"
                            >
                              {isOpenRow ? (
                                <ChevronDown className="w-3.5 h-3.5 text-slate-400" />
                              ) : (
                                <ChevronRight className="w-3.5 h-3.5 text-slate-400" />
                              )}
                              <span>{f.folioNumber}</span>
                            </button>
                          </td>
                          <td className="py-3 px-4 font-mono">Rm {f.roomNumber}</td>
                          <td className="py-3 px-4">
                            <span className="font-medium text-[#0B192C] block">{f.guestName}</span>
                            {f.corporateOrganizationName && (
                              <span className="text-[11px] font-mono text-[#A8802B]">
                                {f.corporateAccountNumber} · {f.corporateOrganizationName}
                              </span>
                            )}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums">
                            {formatNgn(f.totalChargesNgn)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                            {formatNgn(f.totalPaymentsNgn)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums text-amber-700">
                            {formatNgn(f.totalDiscountsNgn)}
                          </td>
                          <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-[#0B192C]">
                            {formatNgn(f.balanceNgn)}
                          </td>
                          <td className="py-3 px-4 font-semibold">
                            <span className={f.status === 'Open' ? 'text-emerald-700' : 'text-slate-500'}>
                              {f.status === 'Closed' ? 'Closed (Read-Only)' : 'Open'}
                            </span>
                          </td>
                          <td className="py-3 px-4 text-right">
                            <button
                              type="button"
                              onClick={() => setActiveFolioId(f.id)}
                              className="px-3 py-1 bg-[#0B192C] text-white rounded text-xs font-medium cursor-pointer"
                            >
                              {f.status === 'Closed' ? 'Inspect Folio' : 'Manage Folio'}
                            </button>
                          </td>
                        </tr>
                        {isOpenRow && (
                          <tr className="bg-[#F8F9FA]">
                            <td colSpan={9} className="px-6 py-3">
                              <div className="flex flex-wrap items-center justify-between gap-2 mb-2 text-[11px] text-slate-600">
                                <span>
                                  Opened: <strong className="font-mono">{formatLagosDateTime(f.openedAt)}</strong>
                                  {f.closedAt ? ` · Closed: ${formatLagosDateTime(f.closedAt)}` : ''}
                                </span>
                                <span className="font-mono">{rowEntries.length} itemized ledger lines</span>
                              </div>
                              <div className="bg-white border border-slate-200 rounded overflow-x-auto">
                                <table className="w-full text-[11px]">
                                  <thead>
                                    <tr className="border-b border-slate-200 text-left text-slate-500">
                                      <th className="py-1.5 px-2.5">Ref</th>
                                      <th className="py-1.5 px-2.5">Department</th>
                                      <th className="py-1.5 px-2.5">Description</th>
                                      <th className="py-1.5 px-2.5">Channel</th>
                                      <th className="py-1.5 px-2.5 text-right">Amount</th>
                                    </tr>
                                  </thead>
                                  <tbody className="divide-y divide-slate-100">
                                    {rowEntries.map((ent) => (
                                      <tr key={ent.id}>
                                        <td className="py-1.5 px-2.5 font-mono text-slate-600">{ent.transactionRef}</td>
                                        <td className="py-1.5 px-2.5">{ent.department}</td>
                                        <td className="py-1.5 px-2.5 text-[#0B192C]">{ent.description}</td>
                                        <td className="py-1.5 px-2.5 font-mono">
                                          {ent.entryType} ({ent.paymentMethod})
                                        </td>
                                        <td className="py-1.5 px-2.5 text-right font-mono tabular-nums font-semibold">
                                          {ent.entryType === 'Payment' || ent.entryType === 'Discount' ? '-' : '+'}
                                          {formatNgn(ent.amountNgn)}
                                        </td>
                                      </tr>
                                    ))}
                                  </tbody>
                                </table>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* ROOM CHANGE RECORDS (FRONT DESK AUDITABLE HISTORY) */}
      {subTab === 'room_changes' && (
        <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Front Desk Room Change &amp; Transfer Records ({filteredRoomChanges.length})
              </h3>
              <p className="text-[11px] text-slate-500">
                Immutable audit history of all guest room transfers. Previous room assignments are never overwritten.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={roomChangeSearch}
                  onChange={(e) => setRoomChangeSearch(e.target.value)}
                  placeholder="Search guest, folio #, room, staff..."
                  className="h-8 pl-8 pr-2.5 border border-slate-300 rounded text-xs w-56"
                />
              </div>
              <button
                type="button"
                onClick={() =>
                  printDocument({
                    format: 'invoice',
                    title: 'Front Desk Room Change Records',
                    docRef: `RMC-${today}`,
                    issuedBy: user.name,
                    meta: [{ label: 'Total Room Transfers', value: String(filteredRoomChanges.length) }],
                    columns: [
                      { header: 'Record Ref' },
                      { header: 'Guest Name' },
                      { header: 'Folio #' },
                      { header: 'Previous Room' },
                      { header: 'New Room' },
                      { header: 'Transfer Date/Time (WAT)' },
                      { header: 'Reason' },
                      { header: 'Processed By' },
                    ],
                    rows: filteredRoomChanges.map((rc) => [
                      rc.changeRef,
                      rc.guestName,
                      rc.folioNumber || '—',
                      `Rm ${rc.previousRoomNumber}`,
                      `Rm ${rc.newRoomNumber}`,
                      formatLagosDateTime(rc.createdAt),
                      rc.reason,
                      rc.staffName,
                    ]),
                  })
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                Print / PDF
              </button>
              <button
                type="button"
                onClick={() =>
                  exportToExcel(
                    `gladmann_room_changes_${today}`,
                    'Room Changes',
                    [
                      { header: 'Record Ref', value: (rc) => rc.changeRef },
                      { header: 'Guest Name', value: (rc) => rc.guestName },
                      { header: 'Folio Number', value: (rc) => rc.folioNumber || '—' },
                      { header: 'Booking Ref', value: (rc) => rc.bookingRef },
                      { header: 'Previous Room', value: (rc) => rc.previousRoomNumber },
                      { header: 'New Room', value: (rc) => rc.newRoomNumber },
                      { header: 'Transfer Timestamp (WAT)', value: (rc) => formatLagosDateTime(rc.createdAt) },
                      { header: 'Reason', value: (rc) => rc.reason },
                      { header: 'Staff Member', value: (rc) => `${rc.staffName} (${rc.staffRole})` },
                    ],
                    filteredRoomChanges
                  )
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                Export Excel
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-[#F8F9FA] border-b border-slate-200 text-left text-slate-600">
                  <th className="py-3 px-4 font-semibold">Record Ref</th>
                  <th className="py-3 px-4 font-semibold">Guest &amp; Folio</th>
                  <th className="py-3 px-4 font-semibold">Previous Room</th>
                  <th className="py-3 px-4 font-semibold">New Room</th>
                  <th className="py-3 px-4 font-semibold">Transfer Date/Time (WAT)</th>
                  <th className="py-3 px-4 font-semibold">Reason</th>
                  <th className="py-3 px-4 font-semibold">Processed By</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredRoomChanges.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="py-8 text-center text-slate-500">
                      No room transfer records match your filter.
                    </td>
                  </tr>
                ) : (
                  filteredRoomChanges.map((rc) => {
                    const prevRoomType = state.rooms.find((r) => r.id === rc.previousRoomId)?.roomType;
                    const nextRoomType = state.rooms.find((r) => r.id === rc.newRoomId)?.roomType;
                    return (
                      <tr key={rc.id} className="hover:bg-slate-50">
                        <td className="py-3 px-4 font-mono font-semibold text-[#0B192C]">
                          {rc.changeRef}
                        </td>
                        <td className="py-3 px-4">
                          <span className="font-semibold text-[#0B192C] block">{rc.guestName}</span>
                          <span className="font-mono text-[11px] text-slate-500">
                            {rc.folioNumber || 'No Folio'} · {rc.bookingRef}
                          </span>
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-600">
                          Rm {rc.previousRoomNumber}{prevRoomType ? ` (${prevRoomType})` : ''}
                        </td>
                        <td className="py-3 px-4 font-mono font-semibold text-emerald-800">
                          Rm {rc.newRoomNumber}{nextRoomType ? ` (${nextRoomType})` : ''}
                        </td>
                        <td className="py-3 px-4 font-mono text-slate-600">
                          {formatLagosDateTime(rc.createdAt)}
                        </td>
                        <td className="py-3 px-4 text-slate-700">{rc.reason}</td>
                        <td className="py-3 px-4 text-slate-700">
                          <span className="font-medium block">{rc.staffName}</span>
                          <span className="text-[11px] text-slate-500">{rc.staffRole}</span>
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* CORPORATE ACCOUNTS */}
      {subTab === 'corporate' && (
        <CorporateAccountsView state={state} user={user} onRefresh={onRefresh} />
      )}

      {/* EVENTS & HALLS */}
      {subTab === 'events' && (
        <EventsManagementView state={state} user={user} onRefresh={onRefresh} />
      )}

      {/* FRONT DESK SHIFT RECORDS */}
      {subTab === 'shifts' && (
        <ShiftRecordsPanel state={state} user={user} scope="front_desk" onRefresh={onRefresh} />
      )}

      {/* ADMIN ROOMS & RATES CONFIG */}
      {subTab === 'config' && (user.role === 'Super Administrator' || user.role === 'Administrator') && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg p-5 space-y-4">
            <h3 className="text-sm font-semibold text-[#0B192C]">Room Categories &amp; Nightly Rates</h3>
            <div className="divide-y divide-slate-200">
              {state.categories.map((cat) => (
                <div key={cat.id} className="py-3 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-[#0B192C]">
                      {cat.name} ({cat.code})
                    </p>
                    <p className="text-xs text-slate-500">Capacity: {cat.capacity} guests</p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      value={rateEdits[cat.id] ?? cat.baseRateNgn}
                      onChange={(e) => setRateEdits({ ...rateEdits, [cat.id]: Number(e.target.value) })}
                      className="w-32 h-9 px-2.5 border border-slate-300 rounded text-xs font-mono tabular-nums"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleUpdateCatRate(cat.id, rateEdits[cat.id] ?? cat.baseRateNgn)}
                      className="h-9 px-3 bg-[#0B192C] text-white text-xs font-semibold rounded cursor-pointer"
                    >
                      Save Rate
                    </button>
                  </div>
                </div>
              ))}
            </div>

            <form onSubmit={handleCreateCategory} className="pt-4 border-t border-slate-200 space-y-3">
              <p className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Create New Category
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-2">
                <input
                  type="text"
                  placeholder="Category Name"
                  required
                  value={newCatForm.name}
                  onChange={(e) => setNewCatForm({ ...newCatForm, name: e.target.value })}
                  className="h-9 px-2.5 border border-slate-300 rounded text-xs sm:col-span-2"
                />
                <input
                  type="text"
                  placeholder="Code (e.g. JR-ST)"
                  required
                  value={newCatForm.code}
                  onChange={(e) => setNewCatForm({ ...newCatForm, code: e.target.value })}
                  className="h-9 px-2.5 border border-slate-300 rounded text-xs"
                />
                <input
                  type="number"
                  placeholder="Rate (₦)"
                  required
                  value={newCatForm.baseRateNgn}
                  onChange={(e) => setNewCatForm({ ...newCatForm, baseRateNgn: Number(e.target.value) })}
                  className="h-9 px-2.5 border border-slate-300 rounded text-xs font-mono"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="px-4 py-2 bg-[#C59B43] text-[#0B192C] text-xs font-semibold rounded cursor-pointer"
              >
                Add Room Category
              </button>
            </form>
          </div>

          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5">
            <h3 className="text-sm font-semibold text-[#0B192C] mb-4">Add Physical Room</h3>
            <form onSubmit={handleCreateRoom} className="space-y-3">
              <div>
                <label className="block text-xs text-slate-600 mb-1">Room Number</label>
                <input
                  type="text"
                  required
                  placeholder="e.g. 304"
                  value={newRoomForm.roomNumber}
                  onChange={(e) => setNewRoomForm({ ...newRoomForm, roomNumber: e.target.value })}
                  className="w-full h-9 px-3 border border-slate-300 rounded text-xs font-mono"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-slate-600 mb-1">Floor</label>
                  <input
                    type="number"
                    min={1}
                    value={newRoomForm.floor}
                    onChange={(e) => setNewRoomForm({ ...newRoomForm, floor: Number(e.target.value) })}
                    className="w-full h-9 px-3 border border-slate-300 rounded text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs text-slate-600 mb-1">Category</label>
                  <select
                    value={newRoomForm.categoryId}
                    onChange={(e) => setNewRoomForm({ ...newRoomForm, categoryId: e.target.value })}
                    className="w-full h-9 px-2 border border-slate-300 rounded text-xs bg-white"
                  >
                    {state.categories.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs text-slate-600 mb-1">Notes</label>
                <input
                  type="text"
                  value={newRoomForm.notes}
                  onChange={(e) => setNewRoomForm({ ...newRoomForm, notes: e.target.value })}
                  className="w-full h-9 px-3 border border-slate-300 rounded text-xs"
                />
              </div>
              <button
                type="submit"
                disabled={busy}
                className="w-full h-10 bg-[#0B192C] text-white text-xs font-semibold rounded cursor-pointer"
              >
                Create Room
              </button>
            </form>
          </div>
        </div>
      )}

      {/* NEW RESERVATION / WALK-IN MODAL */}
      {showNewResModal && (
        <div className="fixed inset-0 z-50 bg-[#07111E]/70 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-lg max-w-2xl w-full p-6 shadow-xl">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-200">
              <h3 className="text-lg font-bold text-[#0B192C]">New Reservation / Walk-In Stay</h3>
              <button type="button" onClick={() => setShowNewResModal(false)} className="p-1.5 text-slate-500 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateReservation} className="space-y-4 text-xs">
              {/* Guest Profile Mode: New vs Returning Guest Auto-Retrieval */}
              <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-semibold text-[#0B192C]">Guest Profile Mode</span>
                  <div className="inline-flex border border-slate-300 rounded overflow-hidden">
                    <button
                      type="button"
                      onClick={() => {
                        setGuestEntryMode('new');
                        setSelectedReturningGuest(null);
                        setResForm((prev) => ({ ...prev, returningSourceReservationId: '' }));
                      }}
                      className={`px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                        guestEntryMode === 'new' ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600'
                      }`}
                    >
                      New Guest
                    </button>
                    <button
                      type="button"
                      onClick={() => setGuestEntryMode('returning')}
                      className={`px-3 py-1.5 text-xs font-semibold cursor-pointer ${
                        guestEntryMode === 'returning' ? 'bg-[#0B192C] text-white' : 'bg-white text-slate-600'
                      }`}
                    >
                      Returning Guest (Auto-Retrieve)
                    </button>
                  </div>
                </div>

                {guestEntryMode === 'returning' && (
                  <div className="space-y-2">
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={returningQuery}
                        onChange={(e) => setReturningQuery(e.target.value)}
                        placeholder="Search returning guest by name, phone, email, room #, or booking ref..."
                        className="w-full h-9 pl-8 pr-3 border border-slate-300 rounded bg-white text-xs"
                      />
                    </div>
                    <div className="max-h-36 overflow-y-auto divide-y divide-slate-200 border border-slate-200 rounded bg-white">
                      {returningProfiles.length === 0 ? (
                        <p className="p-3 text-center text-slate-400">No returning guest profiles found.</p>
                      ) : (
                        returningProfiles.map((prof) => {
                          const picked = selectedReturningGuest?.sourceReservationId === prof.sourceReservationId;
                          return (
                            <button
                              key={prof.sourceReservationId}
                              type="button"
                              onClick={() => selectReturningGuestProfile(prof)}
                              className={`w-full text-left px-3 py-2 flex items-center justify-between gap-2 hover:bg-slate-50 cursor-pointer ${
                                picked ? 'bg-amber-50' : ''
                              }`}
                            >
                              <div>
                                <p className="font-semibold text-[#0B192C]">
                                  {prof.guestName}{' '}
                                  {prof.corporateOrganizationName && (
                                    <span className="text-[10px] font-mono text-[#A8802B]">
                                      · {prof.corporateOrganizationName}
                                    </span>
                                  )}
                                </p>
                                <p className="text-[11px] font-mono text-slate-500">
                                  {prof.guestPhone} · {prof.idType} ({prof.idNumberMasked || 'On File'}) · Last: Rm{' '}
                                  {prof.lastRoomNumber} ({prof.lastCheckOutDate})
                                </p>
                              </div>
                              <span className="font-mono text-[11px] font-bold text-[#0B192C] shrink-0">
                                {prof.totalStays} stay(s)
                              </span>
                            </button>
                          );
                        })
                      )}
                    </div>
                    {selectedReturningGuest && (
                      <p className="text-[11px] text-emerald-800 font-medium">
                        Auto-populated details from {selectedReturningGuest.guestName} ({selectedReturningGuest.bookingRef}). Encrypted ID on file will carry forward automatically.
                      </p>
                    )}
                  </div>
                )}
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Booking Source</label>
                  <select
                    value={resForm.source}
                    onChange={(e) => setResForm({ ...resForm, source: e.target.value as 'front_desk' | 'walk_in' })}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="front_desk">Front Desk Advance</option>
                    <option value="walk_in">Walk-In Guest</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Room Selection</label>
                  <select
                    value={resForm.roomId}
                    onChange={(e) => setResForm({ ...resForm, roomId: e.target.value })}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    {state.rooms
                      .filter((r) => r.status !== 'Out of Service' && r.status !== 'Under Maintenance')
                      .map((r) => (
                        <option key={r.id} value={r.id}>
                          Room {r.roomNumber} · {r.roomType} ({formatNgn(r.rateNgn)}) [{r.status}]
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Guest Count</label>
                  <input
                    type="number"
                    min={1}
                    max={6}
                    value={resForm.guestCount}
                    onChange={(e) => setResForm({ ...resForm, guestCount: Number(e.target.value) })}
                    className="w-full h-10 px-3 border border-slate-300 rounded"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Guest Full Name</label>
                  <input
                    type="text"
                    required
                    value={resForm.guestName}
                    onChange={(e) => setResForm({ ...resForm, guestName: e.target.value })}
                    className="w-full h-10 px-3 border border-slate-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Phone</label>
                  <input
                    type="text"
                    required
                    value={resForm.guestPhone}
                    onChange={(e) => setResForm({ ...resForm, guestPhone: e.target.value })}
                    className="w-full h-10 px-3 border border-slate-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Email</label>
                  <input
                    type="email"
                    value={resForm.guestEmail}
                    onChange={(e) => setResForm({ ...resForm, guestEmail: e.target.value })}
                    className="w-full h-10 px-3 border border-slate-300 rounded"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Check-In</label>
                  <input
                    type="date"
                    required
                    value={resForm.checkInDate}
                    onChange={(e) => setResForm({ ...resForm, checkInDate: e.target.value })}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Check-Out</label>
                  <input
                    type="date"
                    required
                    value={resForm.checkOutDate}
                    onChange={(e) => setResForm({ ...resForm, checkOutDate: e.target.value })}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">ID Type</label>
                  <select
                    value={resForm.idType}
                    onChange={(e) => setResForm({ ...resForm, idType: e.target.value })}
                    className="w-full h-10 px-2 border border-slate-300 rounded bg-white"
                  >
                    <option>International Passport</option>
                    <option>NIN Slip</option>
                    <option>Driver License</option>
                    <option>Corporate ID</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">ID Number</label>
                  <input
                    type="text"
                    value={resForm.idNumber}
                    onChange={(e) => setResForm({ ...resForm, idNumber: e.target.value })}
                    className="w-full h-10 px-3 border border-slate-300 rounded"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Deposit (₦)</label>
                  <input
                    type="number"
                    min={0}
                    value={resForm.depositNgn}
                    onChange={(e) => setResForm({ ...resForm, depositNgn: Number(e.target.value) })}
                    className="w-full h-10 px-3 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Deposit Method</label>
                  <select
                    value={resForm.paymentMethod}
                    onChange={(e) => setResForm({ ...resForm, paymentMethod: e.target.value })}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="POS">POS Card</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Cash">Cash</option>
                    <option value="Corporate Account">Corporate / Company Account</option>
                    <option value="Complimentary">Complimentary</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Discount (₦)</label>
                  <input
                    type="number"
                    min={0}
                    value={resForm.discountNgn}
                    onChange={(e) => setResForm({ ...resForm, discountNgn: Number(e.target.value) })}
                    className="w-full h-10 px-3 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Discount Reason</label>
                  <input
                    type="text"
                    value={resForm.discountReason}
                    onChange={(e) => setResForm({ ...resForm, discountReason: e.target.value })}
                    placeholder="Corporate / VIP"
                    className="w-full h-10 px-3 border border-slate-300 rounded"
                  />
                </div>
              </div>

              {resForm.paymentMethod === 'Corporate Account' && (
                <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded space-y-2">
                  <label className="font-semibold text-[#0B192C] flex items-center gap-1.5">
                    <Building2 className="w-3.5 h-3.5 text-[#A8802B]" />
                    Select Corporate Guest / Company Account <span className="text-rose-600">*</span>
                  </label>
                  <select
                    required
                    value={resForm.corporateAccountId}
                    onChange={(e) => setResForm({ ...resForm, corporateAccountId: e.target.value })}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white text-xs"
                  >
                    <option value="">Choose an existing corporate account...</option>
                    {corporateAccounts.map((corp) => (
                      <option
                        key={corp.id}
                        value={corp.id}
                        disabled={corp.status === 'Suspended'}
                      >
                        {corp.accountNumber} · {corp.organizationName} ({corp.contactPerson}) —{' '}
                        {corp.paymentTerms} · Limit {formatNgn(corp.creditLimitNgn)}
                        {corp.status === 'Suspended' ? ' [SUSPENDED]' : ''}
                      </option>
                    ))}
                  </select>
                  {corporateAccounts.length === 0 && (
                    <p className="text-[11px] text-amber-800">
                      No corporate accounts exist yet for this branch. Create one under Front Desk → Corporate Accounts first.
                    </p>
                  )}
                  {selectedResCorporate && (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-600 pt-1">
                      <span>
                        Contact: <strong className="text-[#0B192C]">{selectedResCorporate.contactPerson}</strong>
                        {selectedResCorporate.contactPhone ? ` (${selectedResCorporate.contactPhone})` : ''} · Terms:{' '}
                        <strong>{selectedResCorporate.paymentTerms}</strong> · Discount:{' '}
                        <strong className="font-mono">{selectedResCorporate.agreedRateDiscountPct}%</strong>
                      </span>
                    </div>
                  )}
                </div>
              )}

              {resForm.paymentMethod === 'POS' && resForm.depositNgn > 0 && (
                <PosTerminalSelector
                  state={state}
                  salesPoint="Front Desk"
                  value={resTerminalSel}
                  onChange={setResTerminalSel}
                  compact
                />
              )}

              <label className="flex items-center gap-2.5 pt-1 text-slate-700 font-medium cursor-pointer">
                <input
                  type="checkbox"
                  checked={resForm.immediateCheckIn}
                  onChange={(e) => setResForm({ ...resForm, immediateCheckIn: e.target.checked })}
                />
                Immediate Check-In (Opens Guest Folio &amp; Auto-Activates Pre-Bound Keycard)
              </label>

              {resForm.immediateCheckIn ? (
                canManuallyEncodeRfid ? (
                  <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <label className="font-semibold text-[#0B192C] flex items-center gap-1.5">
                        <KeyRound className="w-3.5 h-3.5 text-[#C59B43]" />
                        Tap Pre-Bound / Standby RFID Keycard (ICT Encoder)
                      </label>
                      <span className="text-[10px] font-mono text-slate-500">
                        Leave blank to use room&apos;s Standby card
                      </span>
                    </div>
                    <input
                      type="text"
                      value={resForm.tappedCardUid}
                      onChange={(e) => setResForm({ ...resForm, tappedCardUid: e.target.value })}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') e.preventDefault();
                      }}
                      placeholder="Focus here and tap RFID card (e.g. GLM-RF-4821A)..."
                      className="w-full h-9 px-3 border border-slate-300 rounded bg-white font-mono"
                    />
                    {availableRfidPool.length > 0 && (
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-[10px] text-slate-500">Standby / unassigned stock:</span>
                        {availableRfidPool.slice(0, 4).map((c) => (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => setResForm((prev) => ({ ...prev, tappedCardUid: c.cardUid }))}
                            className={`px-2 py-0.5 border rounded font-mono text-[10px] cursor-pointer ${
                              resForm.tappedCardUid.toUpperCase() === c.cardUid.toUpperCase()
                                ? 'bg-[#0B192C] text-white border-[#0B192C]'
                                : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                            }`}
                          >
                            {c.cardUid}
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="p-3 bg-emerald-50/70 border border-emerald-200 rounded flex items-start gap-2 text-[11px] text-emerald-900">
                    <KeyRound className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                    <span>
                      <strong>Verified Check-In &amp; Auto-Activation:</strong> Once the room is Available/Inspected, government ID is recorded, and deposit or active Corporate Account is confirmed, this room&apos;s dedicated ICT-bound Standby keycard activates automatically (prior cards are revoked, revoked/lost cards are never reused, expires at 2:00 PM WAT checkout). If no Standby card is bound, check-in proceeds as Pending ICT Binding.
                    </span>
                  </div>
                )
              ) : (
                !canManuallyEncodeRfid && (
                  <div className="p-3 bg-slate-50 border border-slate-200 rounded flex items-start gap-2 text-[11px] text-slate-700">
                    <KeyRound className="w-4 h-4 text-slate-500 shrink-0 mt-0.5" />
                    <span>
                      <strong>Future Reservation:</strong> No keycard will be activated yet. This room&apos;s pre-bound ICT keycard activates automatically at check-in once ID and payment are verified.
                    </span>
                  </div>
                )
              )}

              <div className="pt-4 border-t border-slate-200 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setShowNewResModal(false)}
                  className="px-4 py-2 text-slate-600 font-medium cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2 bg-[#0B192C] text-white font-semibold rounded hover:bg-[#132844] cursor-pointer"
                >
                  {busy ? 'Saving...' : resForm.immediateCheckIn ? 'Complete Walk-In Check-In' : 'Create Reservation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* CHECK-IN MODAL */}
      {checkInTarget && (
        <div className="fixed inset-0 z-50 bg-[#07111E]/70 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-xl">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-200">
              <div>
                <p className="text-xs font-mono text-slate-500">{checkInTarget.bookingRef}</p>
                <h3 className="text-lg font-bold text-[#0B192C]">
                  Check In — Room {checkInTarget.roomNumber}
                </h3>
              </div>
              <button type="button" onClick={() => setCheckInTarget(null)} className="p-1 text-slate-500 cursor-pointer">
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCompleteCheckIn} className="space-y-4 text-xs">
              <p className="text-slate-600">
                Guest: <strong className="text-[#0B192C]">{checkInTarget.guestName}</strong> ·{' '}
                {checkInTarget.nights} nights ({formatNgn(checkInTarget.roomSubtotalNgn)})
              </p>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">ID Type</label>
                  <select
                    value={checkInIdType}
                    onChange={(e) => setCheckInIdType(e.target.value)}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    <option>International Passport</option>
                    <option>NIN Slip</option>
                    <option>Driver License</option>
                  </select>
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">ID Number</label>
                  <input
                    type="text"
                    required
                    value={checkInIdNumber}
                    onChange={(e) => setCheckInIdNumber(e.target.value)}
                    placeholder="Passport / NIN #"
                    className="w-full h-10 px-3 border border-slate-300 rounded"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Additional Payment (₦)</label>
                  <input
                    type="number"
                    min={0}
                    value={checkInExtraPay}
                    onChange={(e) => setCheckInExtraPay(Number(e.target.value))}
                    className="w-full h-10 px-3 border border-slate-300 rounded font-mono"
                  />
                </div>
                <div>
                  <label className="block font-medium text-slate-700 mb-1">Payment Method</label>
                  <select
                    value={checkInPayMethod}
                    onChange={(e) => setCheckInPayMethod(e.target.value as any)}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    <option value="POS">POS Card</option>
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="Cash">Cash</option>
                    <option value="Corporate Account">Corporate / Company Account</option>
                    <option value="Complimentary">Complimentary</option>
                  </select>
                </div>
              </div>

              {checkInPayMethod === 'Corporate Account' && (
                <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded space-y-2">
                  <label className="font-semibold text-[#0B192C] flex items-center gap-1.5">
                    <Building2 className="w-3.5 h-3.5 text-[#A8802B]" />
                    Corporate Guest / Company Account <span className="text-rose-600">*</span>
                  </label>
                  <select
                    required
                    value={checkInCorporateAccountId}
                    onChange={(e) => setCheckInCorporateAccountId(e.target.value)}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white text-xs"
                  >
                    <option value="">Choose an existing corporate account...</option>
                    {corporateAccounts.map((corp) => (
                      <option
                        key={corp.id}
                        value={corp.id}
                        disabled={corp.status === 'Suspended'}
                      >
                        {corp.accountNumber} · {corp.organizationName} ({corp.contactPerson}) —{' '}
                        {corp.paymentTerms}
                        {corp.status === 'Suspended' ? ' [SUSPENDED]' : ''}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {checkInPayMethod === 'POS' && checkInExtraPay > 0 && (
                <PosTerminalSelector
                  state={state}
                  salesPoint="Front Desk"
                  value={checkInTerminalSel}
                  onChange={setCheckInTerminalSel}
                  compact
                />
              )}

              {/* RFID Keycard Auto-Activation / ICT-Only Manual Tap */}
              {canManuallyEncodeRfid ? (
                <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded space-y-2">
                  <label className="block font-semibold text-[#0B192C] flex items-center gap-1.5">
                    <KeyRound className="w-3.5 h-3.5 text-[#C59B43]" />
                    Tap RFID Card to Issue (ICT Encoder / USB Reader)
                  </label>
                  <input
                    type="text"
                    autoFocus
                    value={checkInTappedCardUid}
                    onChange={(e) => setCheckInTappedCardUid(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') e.preventDefault();
                    }}
                    placeholder="Tap keycard or leave blank for next available card..."
                    className="w-full h-9 px-3 border border-slate-300 rounded bg-white font-mono"
                  />
                  {availableRfidPool.length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] text-slate-500">Available stock:</span>
                      {availableRfidPool.slice(0, 4).map((c) => (
                        <button
                          key={c.id}
                          type="button"
                          onClick={() => setCheckInTappedCardUid(c.cardUid)}
                          className={`px-2 py-0.5 border rounded font-mono text-[10px] cursor-pointer ${
                            checkInTappedCardUid.toUpperCase() === c.cardUid.toUpperCase()
                              ? 'bg-[#0B192C] text-white border-[#0B192C]'
                              : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-100'
                          }`}
                        >
                          {c.cardUid}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              ) : (
                <div className="p-3 bg-emerald-50/70 border border-emerald-200 rounded flex items-start gap-2 text-[11px] text-emerald-900">
                  <KeyRound className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
                  <span>
                    <strong>Verified Check-In &amp; Auto-Activation:</strong> With ID recorded and payment or active Corporate Account confirmed, this room&apos;s pre-bound ICT Standby keycard activates automatically (prior cards revoked, expires at 2:00 PM WAT checkout). Revoked/lost cards are never reused; if none is bound, check-in proceeds as Pending ICT Binding.
                  </span>
                </div>
              )}

              <div className="pt-3 border-t border-slate-200 flex justify-end gap-3">
                <button type="button" onClick={() => setCheckInTarget(null)} className="px-4 py-2 text-slate-600 cursor-pointer">
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy}
                  className="px-5 py-2 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
                >
                  {busy
                    ? 'Checking In...'
                    : canManuallyEncodeRfid
                      ? 'Confirm Check-In & Issue RFID'
                      : 'Confirm Check-In & Activate Keycard'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* ROOM CHANGE / TRANSFER MODAL */}
      {roomChangeTarget && (
        <div className="fixed inset-0 z-50 bg-[#07111E]/70 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-xl">
            <div className="flex items-center justify-between pb-3 mb-4 border-b border-slate-200">
              <div>
                <p className="text-xs font-mono text-slate-500">{roomChangeTarget.bookingRef}</p>
                <h3 className="text-lg font-bold text-[#0B192C]">
                  Room Transfer — {roomChangeTarget.guestName}
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setRoomChangeTarget(null)}
                className="p-1 text-slate-500 cursor-pointer"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleConfirmRoomChange} className="space-y-4 text-xs">
              <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
                <p className="text-slate-600">
                  Current Room:{' '}
                  <strong className="font-mono text-[#0B192C]">
                    Room {roomChangeTarget.roomNumber} (
                    {state.rooms.find((r) => r.id === roomChangeTarget.roomId)?.roomType ||
                      state.categories.find((c) => c.id === roomChangeTarget.categoryId)?.name ||
                      'Room'}
                    )
                  </strong>
                </p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Previous assignment will remain permanently recorded in Room Change Records and Guest Folio history.
                </p>
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Select New Room</label>
                {eligibleTransferRooms.length === 0 ? (
                  <p className="text-rose-700 font-medium py-2">
                    No Available or Inspected rooms are currently ready for transfer.
                  </p>
                ) : (
                  <select
                    required
                    value={roomChangeNewRoomId}
                    onChange={(e) => setRoomChangeNewRoomId(e.target.value)}
                    className="w-full h-10 px-2.5 border border-slate-300 rounded bg-white"
                  >
                    {eligibleTransferRooms.map((r) => (
                      <option key={r.id} value={r.id}>
                        Room {r.roomNumber} · Floor {r.floor} · {r.roomType} ({formatNgn(r.rateNgn)}/n) [{r.status}]
                      </option>
                    ))}
                  </select>
                )}
              </div>

              <div>
                <label className="block font-medium text-slate-700 mb-1">Reason for Room Change (Mandatory)</label>
                <textarea
                  required
                  rows={3}
                  value={roomChangeReason}
                  onChange={(e) => setRoomChangeReason(e.target.value)}
                  placeholder="e.g., Guest requested quieter upper-floor room / AC maintenance check"
                  className="w-full p-2.5 border border-slate-300 rounded resize-y"
                />
              </div>

              <div className="pt-3 border-t border-slate-200 flex justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setRoomChangeTarget(null)}
                  className="px-4 py-2 text-slate-600 cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={busy || eligibleTransferRooms.length === 0}
                  className="px-5 py-2 bg-[#0B192C] text-white font-semibold rounded hover:bg-[#132844] disabled:opacity-50 cursor-pointer"
                >
                  {busy ? 'Transferring...' : 'Confirm Room Change'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* GUEST FOLIO & CHECK-OUT MODAL */}
      {activeFolio && (
        <div className="fixed inset-0 z-50 bg-[#07111E]/75 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-lg max-w-4xl w-full p-6 shadow-2xl my-6">
            <div className="flex flex-wrap items-start justify-between gap-4 pb-4 mb-5 border-b border-slate-200">
              <div>
                <p className="text-xs font-mono text-slate-500">
                  {activeFolio.folioNumber} · Room {activeFolio.roomNumber} · Status: {activeFolio.status}
                </p>
                <h3 className="text-xl font-bold text-[#0B192C]">{activeFolio.guestName}</h3>
                <p className="text-xs text-slate-500">
                  {activeFolio.guestPhone} · {activeFolio.guestEmail}
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {activeFolio.status === 'Open' &&
                  activeFolioReservation &&
                  (activeFolioReservation.status === 'Checked In' ||
                    activeFolioReservation.status === 'Confirmed') && (
                    <button
                      type="button"
                      onClick={() => openRoomChangeModal(activeFolioReservation)}
                      className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                    >
                      <ArrowRightLeft className="w-3.5 h-3.5 text-[#A8802B]" />
                      Change Room
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => handlePrintFolio('docket')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Docket
                </button>
                <button
                  type="button"
                  onClick={() => handlePrintFolio('invoice')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Print Invoice
                </button>
                <button
                  type="button"
                  onClick={handleExportActiveFolioExcel}
                  className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Export Excel
                </button>
                <button
                  type="button"
                  onClick={() => setActiveFolioId(null)}
                  className="p-2 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>
            </div>

            {/* Pending Departmental Charges Alert Banner inside Folio */}
            {activeFolioWaitingCharges.length > 0 && (
              <div className="mb-4 p-3.5 bg-amber-50 border border-amber-200 rounded-md space-y-2 text-xs">
                <p className="font-semibold text-amber-950">
                  {activeFolioWaitingCharges.length} Incoming Departmental Room Charge(s) Awaiting
                  Front Desk Receipt
                </p>
                <div className="divide-y divide-amber-200">
                  {activeFolioWaitingCharges.map((chg) => (
                    <div key={chg.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <span className="font-mono font-bold text-[#0B192C] mr-2">
                          {chg.sourceOrderRef}
                        </span>
                        <span className="text-amber-900">
                          {chg.department}: {chg.items.map((i) => `${i.qty}× ${i.name}`).join(', ')}
                        </span>
                        <span className="ml-2 font-mono font-semibold text-[#0B192C]">
                          {formatNgn(chg.amountNgn)}
                        </span>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => handleReceiveCharge(chg)}
                          className="px-2.5 py-1 bg-emerald-700 text-white font-semibold rounded cursor-pointer"
                        >
                          Receive &amp; Post
                        </button>
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => {
                            setActiveFolioId(null);
                            setSubTab('pending_charges');
                            setRejectingId(chg.id);
                          }}
                          className="px-2.5 py-1 border border-rose-300 text-rose-800 font-semibold rounded cursor-pointer"
                        >
                          Review / Reject
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Totals Summary Strip */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 mb-4">
              <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
                <p className="text-[11px] text-slate-500">Total Charges</p>
                <p className="text-sm font-bold font-mono tabular-nums text-[#0B192C]">
                  {formatNgn(activeFolio.totalChargesNgn)}
                </p>
              </div>
              <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
                <p className="text-[11px] text-slate-500">Payments Received</p>
                <p className="text-sm font-bold font-mono tabular-nums text-emerald-700">
                  {formatNgn(activeFolio.totalPaymentsNgn)}
                </p>
              </div>
              <div className="p-3 bg-[#F8F9FA] border border-slate-200 rounded">
                <p className="text-[11px] text-slate-500">Discounts</p>
                <p className="text-sm font-bold font-mono tabular-nums text-amber-700">
                  {formatNgn(activeFolio.totalDiscountsNgn)}
                </p>
              </div>
              <div className="p-3 bg-[#0B192C] text-white rounded">
                <p className="text-[11px] text-slate-300">Outstanding Balance</p>
                <p className="text-sm font-bold font-mono tabular-nums text-[#D6B265]">
                  {formatNgn(activeFolio.balanceNgn)}
                </p>
              </div>
            </div>

            {/* Historical Room Assignments / Transfers on this Folio (Preserved Audit Trail) */}
            {activeFolioRoomChanges.length > 0 && (
              <div className="mb-4 p-3.5 bg-[#F8F9FA] border border-slate-200 rounded-md text-xs space-y-1.5">
                <p className="font-semibold text-[#0B192C] flex items-center gap-1.5">
                  <ArrowRightLeft className="w-3.5 h-3.5 text-[#A8802B]" />
                  Room Transfer History ({activeFolioRoomChanges.length}) — Previous Assignments Preserved
                </p>
                <div className="divide-y divide-slate-200">
                  {activeFolioRoomChanges.map((rc) => (
                    <div key={rc.id} className="py-1.5 flex flex-wrap items-center justify-between gap-2">
                      <span>
                        <strong className="font-mono">{rc.changeRef}</strong>: Room{' '}
                        <span className="font-mono">Rm {rc.previousRoomNumber}</span> →{' '}
                        <strong className="font-mono text-emerald-800">Rm {rc.newRoomNumber}</strong>{' '}
                        <span className="text-slate-600">— {rc.reason}</span>
                      </span>
                      <span className="font-mono text-[11px] text-slate-500">
                        {formatLagosDateTime(rc.createdAt)} · {rc.staffName}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Corporate Surcharge Policy, Editor & Audit Trail */}
            {(activeFolio.corporateAccountId ||
              (activeFolio.surchargeAmountNgn || 0) > 0 ||
              canConfigureSurcharge) && (
              <div className="mb-4 p-3.5 bg-[#F8F9FA] border border-slate-200 rounded-md space-y-3 text-xs">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="font-semibold text-[#0B192C]">
                      Corporate Folio Surcharge
                      {activeFolio.corporateOrganizationName
                        ? ` · ${activeFolio.corporateOrganizationName} (${activeFolio.corporateAccountNumber})`
                        : ''}
                    </p>
                    <p className="text-[11px] text-slate-600 font-mono mt-0.5">
                      {activeFolio.surchargeType &&
                      activeFolio.surchargeType !== 'None' &&
                      (activeFolio.surchargeAmountNgn || 0) > 0 ? (
                        <>
                          Active: <strong>{activeFolio.surchargeType}</strong> (
                          {activeFolio.surchargeType === 'Percentage'
                            ? `${activeFolio.surchargePct || 0}% on ₦${activeFolioBaseSubtotalNgn.toLocaleString('en-NG')}`
                            : activeFolio.surchargeType === 'Fixed'
                              ? `${formatNgn(activeFolio.surchargeFixedNgn || 0)} fixed`
                              : `${activeFolio.surchargePct || 0}% on subtotal first + ${formatNgn(activeFolio.surchargeFixedNgn || 0)} fixed`}
                          ) = <strong className="text-[#0B192C]">{formatNgn(activeFolio.surchargeAmountNgn || 0)}</strong>
                        </>
                      ) : (
                        'No corporate surcharge currently applied to this folio.'
                      )}
                      {activeFolio.surchargeUpdatedByName && activeFolio.surchargeUpdatedAt && (
                        <span className="text-slate-500">
                          {' '}· Applied/updated by {activeFolio.surchargeUpdatedByName} (
                          {formatLagosDateTime(activeFolio.surchargeUpdatedAt)})
                        </span>
                      )}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    {(activeFolio.surchargeAuditLog?.length || 0) > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowSurchargeHistory((prev) => !prev)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 border border-slate-300 bg-white rounded text-[11px] font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
                      >
                        <History className="w-3.5 h-3.5 text-[#A8802B]" />
                        Audit Log ({activeFolio.surchargeAuditLog?.length})
                      </button>
                    )}
                    {canConfigureSurcharge && activeFolio.status === 'Open' && (
                      <button
                        type="button"
                        onClick={() => openSurchargeEditorForFolio(activeFolio)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 bg-[#0B192C] text-white rounded text-[11px] font-semibold hover:bg-[#132844] cursor-pointer"
                      >
                        <SlidersHorizontal className="w-3.5 h-3.5 text-[#D6B265]" />
                        {showSurchargeEditor ? 'Close Surcharge Editor' : 'Configure Surcharge'}
                      </button>
                    )}
                  </div>
                </div>

                {showSurchargeEditor && canConfigureSurcharge && activeFolio.status === 'Open' && (
                  <form
                    onSubmit={handleSaveFolioSurcharge}
                    className="bg-white border border-slate-300 rounded p-3.5 space-y-3"
                  >
                    <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
                      <div>
                        <label className="block text-slate-600 mb-1">Surcharge Type</label>
                        <select
                          value={surType}
                          onChange={(e) => setSurType(e.target.value as SurchargeType)}
                          className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
                        >
                          <option value="None">None (Remove Surcharge)</option>
                          <option value="Percentage">Percentage (%)</option>
                          <option value="Fixed">Fixed Amount (₦)</option>
                          <option value="Both">Both (% + Fixed ₦)</option>
                        </select>
                      </div>
                      {(surType === 'Percentage' || surType === 'Both') && (
                        <div>
                          <label className="block text-slate-600 mb-1">Percentage (%)</label>
                          <input
                            type="number"
                            min={0}
                            max={100}
                            step={0.5}
                            value={surPct}
                            onChange={(e) => setSurPct(Number(e.target.value))}
                            className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                          />
                        </div>
                      )}
                      {(surType === 'Fixed' || surType === 'Both') && (
                        <div>
                          <label className="block text-slate-600 mb-1">Fixed Amount (₦)</label>
                          <input
                            type="number"
                            min={0}
                            value={surFixedNgn}
                            onChange={(e) => setSurFixedNgn(Number(e.target.value))}
                            className="w-full h-9 px-2.5 border border-slate-300 rounded font-mono"
                          />
                        </div>
                      )}
                      <div>
                        <label className="block text-slate-600 mb-1">Calculated Surcharge</label>
                        <div className="h-9 px-2.5 border border-slate-200 bg-slate-50 rounded flex items-center font-mono font-bold text-[#0B192C]">
                          {formatNgn(surchargePreview.total)}
                        </div>
                      </div>
                    </div>
                    {surType !== 'None' && (
                      <p className="text-[11px] font-mono text-slate-500">
                        Calculation Preview on Base Subtotal ({formatNgn(activeFolioBaseSubtotalNgn)}):{' '}
                        {surType === 'Both'
                          ? `${surPct}% = ${formatNgn(surchargePreview.pctPart)} + Fixed ${formatNgn(surchargePreview.fixedPart)} = ${formatNgn(surchargePreview.total)}`
                          : surType === 'Percentage'
                            ? `${surPct}% of ${formatNgn(activeFolioBaseSubtotalNgn)} = ${formatNgn(surchargePreview.total)}`
                            : `${formatNgn(surchargePreview.fixedPart)} fixed`}
                      </p>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
                      <input
                        type="text"
                        placeholder="Line item description (e.g. Corporate Service Surcharge)"
                        value={surDescription}
                        onChange={(e) => setSurDescription(e.target.value)}
                        className="h-9 px-2.5 border border-slate-300 rounded"
                      />
                      <input
                        type="text"
                        placeholder="Audit note / authorization reason"
                        value={surNote}
                        onChange={(e) => setSurNote(e.target.value)}
                        className="h-9 px-2.5 border border-slate-300 rounded"
                      />
                      <button
                        type="submit"
                        disabled={busy}
                        className="h-9 bg-[#C59B43] hover:bg-[#A8802B] text-[#0B192C] font-bold rounded cursor-pointer"
                      >
                        Apply Surcharge to Folio
                      </button>
                    </div>
                  </form>
                )}

                {showSurchargeHistory && (activeFolio.surchargeAuditLog?.length || 0) > 0 && (
                  <div className="bg-white border border-slate-200 rounded divide-y divide-slate-100 max-h-40 overflow-y-auto">
                    {activeFolio.surchargeAuditLog!.map((log) => (
                      <div key={log.id} className="px-3 py-2 flex flex-wrap justify-between gap-2 text-[11px]">
                        <div>
                          <span className="font-semibold text-[#0B192C]">
                            {log.actorName} ({log.actorRole})
                          </span>{' '}
                          changed surcharge{' '}
                          <span className="font-mono text-slate-500">
                            {log.previousType} → {log.newType} ({log.newPct}% + {formatNgn(log.newFixedNgn)})
                          </span>
                          {log.note && <span className="text-slate-600"> — {log.note}</span>}
                        </div>
                        <div className="font-mono text-slate-600">
                          {formatNgn(log.calculatedAmountNgn)} · {formatLagosDateTime(log.createdAt)}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* Itemized Folio Ledger */}
            <div className="border border-slate-200 rounded-md overflow-hidden mb-5 max-h-64 overflow-y-auto">
              <table className="w-full text-xs">
                <thead className="bg-[#F8F9FA] border-b border-slate-200 text-left text-slate-600 sticky top-0">
                  <tr>
                    <th className="py-2.5 px-3 font-semibold">Ref</th>
                    <th className="py-2.5 px-3 font-semibold">Time (WAT)</th>
                    <th className="py-2.5 px-3 font-semibold">Department / Point</th>
                    <th className="py-2.5 px-3 font-semibold">Description</th>
                    <th className="py-2.5 px-3 font-semibold">Type</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Amount</th>
                    <th className="py-2.5 px-3 font-semibold text-right">Void</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {activeFolioEntries.map((entry) => {
                    const isVoided = entry.voidStatus === 'Voided';
                    const isFlagged = entry.voidStatus === 'Flagged for Void';
                    return (
                      <React.Fragment key={entry.id}>
                        <tr
                          className={
                            isVoided
                              ? 'bg-rose-50/40 text-slate-400'
                              : entry.isCorporateSurcharge
                                ? 'bg-amber-50/60'
                                : ''
                          }
                        >
                          <td className="py-2 px-3 font-mono text-slate-600">
                            <span className={isVoided ? 'line-through text-rose-700' : ''}>
                              {entry.transactionRef}
                            </span>
                            {entry.voidStatus && entry.voidStatus !== 'None' && (
                              <span
                                className={`block text-[10px] font-semibold ${
                                  isVoided ? 'text-rose-700' : 'text-amber-700'
                                }`}
                              >
                                {entry.voidStatus}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-mono text-slate-500">
                            {formatLagosDateTime(entry.createdAt)}
                          </td>
                          <td className="py-2 px-3 text-slate-700">
                            {entry.department} · {entry.salesPoint}
                          </td>
                          <td className="py-2 px-3 text-[#0B192C]">
                            <span className={isVoided ? 'line-through' : ''}>{entry.description}</span>
                            {entry.isCorporateSurcharge && entry.surchargeMeta && (
                              <span className="block text-[10px] font-mono text-amber-800">
                                Surcharge Line · Type: {entry.surchargeMeta.type} (
                                {entry.surchargeMeta.pct}% on {formatNgn(entry.surchargeMeta.subtotalNgn)} +{' '}
                                {formatNgn(entry.surchargeMeta.fixedNgn)})
                              </span>
                            )}
                            {entry.terminalPayment && (
                              <span className="block text-[10px] font-mono text-slate-500">
                                {entry.terminalPayment.terminalId} · {entry.terminalPayment.provider} · RRN {entry.terminalPayment.rrn}
                              </span>
                            )}
                          </td>
                          <td className="py-2 px-3 font-medium">
                            {entry.isCorporateSurcharge ? 'Corp. Surcharge' : `${entry.entryType} (${entry.paymentMethod})`}
                          </td>
                          <td
                            className={`py-2 px-3 text-right font-mono tabular-nums font-semibold ${
                              isVoided
                                ? 'line-through text-rose-700'
                                : entry.entryType === 'Payment' || entry.entryType === 'Discount' || entry.entryType === 'Refund'
                                  ? 'text-emerald-700'
                                  : 'text-[#0B192C]'
                            }`}
                          >
                            {entry.entryType === 'Payment' || entry.entryType === 'Discount' || entry.entryType === 'Refund' ? '-' : '+'}
                            {formatNgn(entry.amountNgn)}
                          </td>
                          <td className="py-2 px-3 text-right whitespace-nowrap">
                            {!isVoided && !isFlagged && (
                              <button
                                type="button"
                                onClick={() => {
                                  setFlagVoidEntryId(flagVoidEntryId === entry.id ? null : entry.id);
                                  setFlagVoidReason('');
                                }}
                                className="inline-flex items-center gap-1 px-2 py-1 border border-rose-200 text-rose-700 rounded text-[11px] hover:bg-rose-50 cursor-pointer"
                              >
                                <Ban className="w-3 h-3" />
                                Flag Void
                              </button>
                            )}
                          </td>
                        </tr>
                        {flagVoidEntryId === entry.id && (
                          <tr className="bg-rose-50/70">
                            <td colSpan={7} className="px-3 py-2">
                              <div className="flex flex-wrap items-center gap-2 text-xs">
                                <span className="font-semibold text-rose-900">
                                  Flag {entry.transactionRef} for Void:
                                </span>
                                <input
                                  type="text"
                                  value={flagVoidReason}
                                  onChange={(e) => setFlagVoidReason(e.target.value)}
                                  placeholder="Mandatory reason (e.g. Posted to wrong room folio)"
                                  className="flex-1 min-w-[220px] h-8 px-2.5 border border-rose-300 rounded bg-white text-xs"
                                />
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => handleFlagVoidFolioEntry(entry)}
                                  className="h-8 px-3 bg-rose-700 text-white font-semibold rounded hover:bg-rose-800 cursor-pointer whitespace-nowrap shrink-0"
                                >
                                  Submit Void Flag
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setFlagVoidEntryId(null)}
                                  className="h-8 px-2.5 border border-slate-300 bg-white text-slate-600 rounded cursor-pointer"
                                >
                                  Cancel
                                </button>
                              </div>
                            </td>
                          </tr>
                        )}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {activeFolio.status === 'Open' ? (
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 pt-4 border-t border-slate-200">
                {/* Post Folio Entry */}
                <form onSubmit={handlePostFolioEntry} className="lg:col-span-7 space-y-3 text-xs">
                  <p className="font-semibold text-[#0B192C]">Post Payment, Charge or Discount</p>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2">
                    <select
                      value={folioEntryType}
                      onChange={(e) => setFolioEntryType(e.target.value as any)}
                      className="h-9 px-2 border border-slate-300 rounded bg-white"
                    >
                      <option value="Payment">Payment</option>
                      <option value="Charge">Other Service Charge</option>
                      <option value="Discount">Discount</option>
                    </select>
                    <select
                      value={folioEntryDept}
                      onChange={(e) => setFolioEntryDept(e.target.value)}
                      className="h-9 px-2 border border-slate-300 rounded bg-white"
                    >
                      <option value="Accommodation">Accommodation</option>
                      <option value="Other Services">Other Services</option>
                      <option value="Restaurant">Restaurant</option>
                      <option value="Bar">Bar</option>
                      <option value="Laundry">Laundry</option>
                    </select>
                    <select
                      value={folioEntryMethod}
                      onChange={(e) => setFolioEntryMethod(e.target.value as any)}
                      className="h-9 px-2 border border-slate-300 rounded bg-white"
                    >
                      <option value="POS">POS Card</option>
                      <option value="Bank Transfer">Bank Transfer</option>
                      <option value="Cash">Cash</option>
                      <option value="Corporate Account">Corporate / Company Account</option>
                      <option value="Complimentary">Complimentary</option>
                    </select>
                  </div>
                  {folioEntryType === 'Payment' && folioEntryMethod === 'Corporate Account' && (
                    <select
                      required
                      value={folioCorporateAccountId}
                      onChange={(e) => setFolioCorporateAccountId(e.target.value)}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white text-xs"
                    >
                      <option value="">Choose an existing corporate account...</option>
                      {corporateAccounts.map((corp) => (
                        <option
                          key={corp.id}
                          value={corp.id}
                          disabled={corp.status === 'Suspended'}
                        >
                          {corp.accountNumber} · {corp.organizationName} ({corp.contactPerson})
                          {corp.status === 'Suspended' ? ' [SUSPENDED]' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                  {folioEntryType === 'Payment' && folioEntryMethod === 'POS' && (
                    <PosTerminalSelector
                      state={state}
                      salesPoint="Front Desk"
                      value={folioTerminalSel}
                      onChange={setFolioTerminalSel}
                      compact
                    />
                  )}
                  <div className="flex gap-2">
                    <input
                      type="text"
                      required
                      placeholder="Description (e.g. Airport transfer / Interim payment)"
                      value={folioEntryDesc}
                      onChange={(e) => setFolioEntryDesc(e.target.value)}
                      className="flex-1 h-9 px-3 border border-slate-300 rounded"
                    />
                    <input
                      type="number"
                      min={1}
                      required
                      placeholder="Amount ₦"
                      value={folioEntryAmt || ''}
                      onChange={(e) => setFolioEntryAmt(Number(e.target.value))}
                      className="w-32 h-9 px-3 border border-slate-300 rounded font-mono"
                    />
                    <button
                      type="submit"
                      disabled={busy}
                      className="h-9 px-4 bg-[#0B192C] text-white font-semibold rounded cursor-pointer whitespace-nowrap"
                    >
                      Post
                    </button>
                  </div>
                </form>

                {/* Final Check-Out Settlement */}
                <div className="lg:col-span-5 bg-[#F8F9FA] border border-slate-200 rounded p-4 space-y-3 text-xs">
                  <p className="font-semibold text-[#0B192C]">Final Check-Out Settlement</p>
                  <div className="grid grid-cols-2 gap-2">
                    <select
                      value={checkoutPayMethod}
                      onChange={(e) => setCheckoutPayMethod(e.target.value as any)}
                      className="h-9 px-2 border border-slate-300 rounded bg-white"
                    >
                      <option value="POS">POS Card</option>
                      <option value="Bank Transfer">Bank Transfer</option>
                      <option value="Cash">Cash</option>
                      <option value="Corporate Account">Corporate / Company Account</option>
                      <option value="Complimentary">Complimentary</option>
                    </select>
                    <input
                      type="number"
                      min={0}
                      value={checkoutPayAmt !== null ? checkoutPayAmt : Math.max(0, activeFolio.balanceNgn)}
                      onChange={(e) => setCheckoutPayAmt(Number(e.target.value))}
                      className="h-9 px-3 border border-slate-300 rounded font-mono"
                    />
                  </div>
                  {checkoutPayMethod === 'Corporate Account' && (
                    <select
                      required
                      value={checkoutCorporateAccountId}
                      onChange={(e) => setCheckoutCorporateAccountId(e.target.value)}
                      className="w-full h-9 px-2.5 border border-slate-300 rounded bg-white text-xs"
                    >
                      <option value="">Choose an existing corporate account...</option>
                      {corporateAccounts.map((corp) => (
                        <option
                          key={corp.id}
                          value={corp.id}
                          disabled={corp.status === 'Suspended'}
                        >
                          {corp.accountNumber} · {corp.organizationName} ({corp.contactPerson})
                          {corp.status === 'Suspended' ? ' [SUSPENDED]' : ''}
                        </option>
                      ))}
                    </select>
                  )}
                  {checkoutPayMethod === 'POS' &&
                    (checkoutPayAmt !== null ? checkoutPayAmt : Math.max(0, activeFolio.balanceNgn)) > 0 && (
                      <PosTerminalSelector
                        state={state}
                        salesPoint="Front Desk"
                        value={checkoutTerminalSel}
                        onChange={setCheckoutTerminalSel}
                        compact
                      />
                    )}
                  {activeFolio.balanceNgn > 0 &&
                    (Boolean(activeFolio.corporateAccountId) ||
                      ['Super Administrator', 'Administrator', 'Supervisor'].includes(user.role)) && (
                      <label className="flex items-start gap-2 p-2 bg-white border border-slate-200 rounded text-[11px] text-slate-700 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={transferToCityLedger}
                          onChange={(e) => {
                            const checked = e.target.checked;
                            setTransferToCityLedger(checked);
                            if (checked && checkoutPayAmt === null) {
                              setCheckoutPayAmt(0);
                            } else if (!checked) {
                              setCheckoutPayAmt(null);
                            }
                          }}
                          className="mt-0.5"
                        />
                        <span>
                          Transfer unpaid balance ({formatNgn(activeFolio.balanceNgn)}) to{' '}
                          <strong>City Ledger</strong> &amp; check out guest.
                        </span>
                      </label>
                    )}
                  <button
                    type="button"
                    disabled={busy || activeFolioWaitingCharges.length > 0}
                    onClick={handleCheckout}
                    className="w-full h-10 bg-[#C59B43] hover:bg-[#A8802B] disabled:bg-slate-200 disabled:text-slate-500 text-[#0B192C] font-bold rounded transition-colors cursor-pointer"
                  >
                    {busy
                      ? 'Processing Check-Out...'
                      : activeFolioWaitingCharges.length > 0
                        ? 'Resolve Pending Room Charges First'
                        : transferToCityLedger
                          ? 'Check Out & Post Balance to City Ledger'
                          : hideRfidUi
                            ? 'Settle & Close Folio'
                            : 'Settle, Close Folio & Revoke RFID'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="p-4 bg-emerald-50 border border-emerald-200 rounded flex items-center gap-2 text-xs text-emerald-900">
                <CheckCircle2 className="w-4 h-4 shrink-0" />
                <span>
                  This folio was closed at {formatLagosDateTime(activeFolio.closedAt)}.{!hideRfidUi ? ' RFID access revoked.' : ''}
                </span>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
