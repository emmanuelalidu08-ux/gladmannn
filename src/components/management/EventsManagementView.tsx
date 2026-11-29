import React, { useMemo, useState } from 'react';
import {
  CalendarDays,
  ChevronDown,
  ChevronRight,
  FileSpreadsheet,
  Plus,
  Printer,
  Trash2,
} from 'lucide-react';
import { api } from '../../lib/api';
import { exportToExcel, printDocument } from '../../lib/exportPrint';
import { formatNgn, getLagosShiftDate } from '../../lib/format';
import type { EventBooking, EventServiceLine, ManagementStateSnapshot, StaffUser } from '../../types/hotel';

interface EventsManagementViewProps {
  state: ManagementStateSnapshot;
  user: StaffUser;
  onRefresh: () => Promise<void>;
}

const SERVICE_CATEGORIES: Array<EventServiceLine['category']> = [
  'Hall Rental',
  'Food & Catering',
  'Drinks & Beverages',
  'Accommodation',
  'Laundry',
  'Other Services',
];

export const EventsManagementView: React.FC<EventsManagementViewProps> = ({
  state,
  user,
  onRefresh,
}) => {
  const halls = state.halls || [];
  const bookings = state.eventBookings || [];
  const today = getLagosShiftDate();

  const canManage =
    user.role === 'Super Administrator' ||
    user.role === 'Administrator' ||
    (user.role === 'Supervisor' && user.supervisorUnit === 'Front Desk & Rooms');

  const [expandedEventId, setExpandedEventId] = useState<string | null>(bookings[0]?.id || null);
  const [selectedEventId, setSelectedEventId] = useState<string>(bookings[0]?.id || '');
  const [showBookingForm, setShowBookingForm] = useState(false);

  const [form, setForm] = useState({
    hallId: halls[0]?.id || '',
    clientName: '',
    clientPhone: '',
    clientEmail: '',
    organizationName: '',
    eventType: 'Corporate Conference & Banquet',
    eventDate: today,
    startTime: '09:00',
    endTime: '18:00',
    durationHours: 9,
    guestCount: 120,
    notes: '',
  });
  const [lines, setLines] = useState<Array<{ category: EventServiceLine['category']; description: string; amountNgn: number }>>([
    { category: 'Hall Rental', description: 'Main Banquet Hall Full-Day Charter', amountNgn: 1200000 },
    { category: 'Food & Catering', description: 'Banquet Buffet Catering', amountNgn: 850000 },
    { category: 'Drinks & Beverages', description: 'Bar & Soft Drinks Package', amountNgn: 300000 },
  ]);

  const [payMethod, setPayMethod] = useState<'Bank Transfer' | 'POS' | 'Cash' | 'Corporate Account'>('Bank Transfer');
  const [linePayments, setLinePayments] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const selectedBooking = bookings.find((b) => b.id === selectedEventId) || bookings[0] || null;

  const totalQuoteNgn = useMemo(
    () => lines.reduce((sum, l) => sum + Math.max(0, Number(l.amountNgn || 0)), 0),
    [lines]
  );

  const totalPayAllocNgn = useMemo(() => {
    if (!selectedBooking) return 0;
    return selectedBooking.serviceLines.reduce(
      (sum, l) => sum + Math.max(0, Number(linePayments[l.id] || 0)),
      0
    );
  }, [selectedBooking, linePayments]);

  const handleCreateEvent = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFeedback(null);
    try {
      const res = await api.createEventBooking({ ...form, serviceLines: lines });
      setSelectedEventId(res.booking.id);
      setExpandedEventId(res.booking.id);
      setShowBookingForm(false);
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Event booking ${res.booking.eventRef} confirmed for ${res.booking.hallName} on ${res.booking.eventDate}.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to create event booking.' });
    } finally {
      setBusy(false);
    }
  };

  const handlePostEventPayment = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedBooking) return;
    const allocations = selectedBooking.serviceLines
      .map((l) => ({ serviceLineId: l.id, amountNgn: Math.round(Number(linePayments[l.id] || 0)) }))
      .filter((a) => a.amountNgn > 0);
    if (allocations.length === 0) {
      setFeedback({ type: 'err', text: 'Enter payment allocation amounts against one or more service lines.' });
      return;
    }
    setBusy(true);
    setFeedback(null);
    try {
      await api.postEventPayment(selectedBooking.id, {
        paymentMethod: payMethod,
        allocations,
      });
      setLinePayments({});
      await onRefresh();
      setFeedback({
        type: 'ok',
        text: `Event payment allocated across ${allocations.length} department(s) without duplicating revenue.`,
      });
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Unable to record event payment.' });
    } finally {
      setBusy(false);
    }
  };

  const handlePrintEventInvoice = (eb: EventBooking) => {
    printDocument({
      format: 'invoice',
      title: 'Event & Banquet Multi-Department Invoice',
      docRef: eb.eventRef,
      subtitle: `${eb.hallName} · ${eb.eventDate} (${eb.startTime}–${eb.endTime})`,
      issuedBy: user.name,
      meta: [
        { label: 'Client / Organization', value: `${eb.clientName}${eb.organizationName ? ` (${eb.organizationName})` : ''}` },
        { label: 'Event Type', value: eb.eventType },
        { label: 'Guest Capacity', value: `${eb.guestCount} guests` },
        { label: 'Status', value: eb.status },
      ],
      columns: [
        { header: 'Service Line' },
        { header: 'Allocated Dept' },
        { header: 'Billed (₦)', align: 'right' },
        { header: 'Paid (₦)', align: 'right' },
        { header: 'Balance (₦)', align: 'right' },
      ],
      rows: eb.serviceLines.map((l) => [
        `${l.category}: ${l.description}`,
        l.department,
        formatNgn(l.amountNgn),
        formatNgn(l.paidNgn),
        formatNgn(l.amountNgn - l.paidNgn),
      ]),
      totals: [
        { label: 'Total Event Invoice', value: formatNgn(eb.totalCostNgn) },
        { label: 'Total Deposits / Payments', value: formatNgn(eb.amountPaidNgn) },
        { label: 'Outstanding Balance', value: formatNgn(eb.outstandingBalanceNgn), emphasis: true },
      ],
    });
  };

  const handleExportEvents = () => {
    exportToExcel(
      'gladmann_events_hall_bookings',
      'Event Bookings',
      [
        { header: 'Event Ref', value: (e) => e.eventRef },
        { header: 'Hall', value: (e) => e.hallName },
        { header: 'Event Date', value: (e) => e.eventDate },
        { header: 'Client', value: (e) => e.clientName },
        { header: 'Organization', value: (e) => e.organizationName },
        { header: 'Guests', value: (e) => e.guestCount },
        { header: 'Status', value: (e) => e.status },
        { header: 'Total Cost (NGN)', value: (e) => e.totalCostNgn },
        { header: 'Paid (NGN)', value: (e) => e.amountPaidNgn },
        { header: 'Balance (NGN)', value: (e) => e.outstandingBalanceNgn },
      ],
      bookings
    );
  };

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-base font-semibold text-[#0B192C]">
            Event &amp; Hall Management (Front Desk Supervisor Control)
          </h2>
          <p className="text-xs text-slate-500">
            Banquet halls, event calendar, and single-invoice departmental allocations (Hall Rental → Events/Hall, Food → Restaurant, Drinks → Bar, Rooms → Accommodation, Laundry → Laundry).
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <button
            type="button"
            onClick={handleExportEvents}
            className="inline-flex items-center gap-1.5 px-3 py-2 border border-slate-300 rounded font-semibold hover:bg-slate-50 cursor-pointer"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Export Excel
          </button>
          {canManage && (
            <button
              type="button"
              onClick={() => setShowBookingForm(!showBookingForm)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 bg-[#0B192C] text-white rounded font-semibold cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" />
              {showBookingForm ? 'Close Form' : 'New Event Booking'}
            </button>
          )}
        </div>
      </div>

      {feedback && (
        <div
          className={`px-4 py-3 rounded border text-xs flex justify-between items-center ${
            feedback.type === 'ok'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-200 text-rose-900'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline cursor-pointer">
            Dismiss
          </button>
        </div>
      )}

      {/* Hall Availability Directory */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {halls.map((h) => {
          const upcoming = bookings.filter((b) => b.hallId === h.id && b.status !== 'Cancelled');
          return (
            <div key={h.id} className="bg-white border border-slate-200 rounded-lg p-4 text-xs space-y-2">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-[#0B192C]">{h.name}</p>
                  <p className="text-slate-500">Capacity: {h.capacity} guests · {h.status}</p>
                </div>
                <span className="font-mono font-bold text-[#0B192C]">{formatNgn(h.dailyRateNgn)}/day</span>
              </div>
              <p className="text-[11px] text-slate-500">{h.amenities.join(' · ')}</p>
              <p className="text-[11px] font-mono text-[#A8802B]">
                {upcoming.length} scheduled booking(s)
              </p>
            </div>
          );
        })}
      </div>

      {showBookingForm && canManage && (
        <form
          onSubmit={handleCreateEvent}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs"
        >
          <h3 className="text-sm font-semibold text-[#0B192C]">Create Event Quotation / Booking</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div>
              <label className="block text-slate-600 mb-1">Event Hall</label>
              <select
                value={form.hallId}
                onChange={(e) => setForm({ ...form, hallId: e.target.value })}
                className="w-full h-9 px-2 border border-slate-300 rounded bg-white"
              >
                {halls.map((h) => (
                  <option key={h.id} value={h.id}>
                    {h.name} ({h.capacity} pax)
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Client Contact Name</label>
              <input
                type="text"
                required
                value={form.clientName}
                onChange={(e) => setForm({ ...form, clientName: e.target.value })}
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Organization</label>
              <input
                type="text"
                value={form.organizationName}
                onChange={(e) => setForm({ ...form, organizationName: e.target.value })}
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Event Date</label>
              <input
                type="date"
                required
                value={form.eventDate}
                onChange={(e) => setForm({ ...form, eventDate: e.target.value })}
                className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
              />
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Start / End Time</label>
              <div className="flex gap-1.5">
                <input
                  type="text"
                  value={form.startTime}
                  onChange={(e) => setForm({ ...form, startTime: e.target.value })}
                  className="w-1/2 h-9 px-2 border border-slate-300 rounded font-mono"
                />
                <input
                  type="text"
                  value={form.endTime}
                  onChange={(e) => setForm({ ...form, endTime: e.target.value })}
                  className="w-1/2 h-9 px-2 border border-slate-300 rounded font-mono"
                />
              </div>
            </div>
            <div>
              <label className="block text-slate-600 mb-1">Expected Guests</label>
              <input
                type="number"
                min={1}
                value={form.guestCount}
                onChange={(e) => setForm({ ...form, guestCount: Number(e.target.value) })}
                className="w-full h-9 px-3 border border-slate-300 rounded font-mono"
              />
            </div>
            <div className="sm:col-span-2">
              <label className="block text-slate-600 mb-1">Event Type</label>
              <input
                type="text"
                value={form.eventType}
                onChange={(e) => setForm({ ...form, eventType: e.target.value })}
                className="w-full h-9 px-3 border border-slate-300 rounded"
              />
            </div>
          </div>

          {/* Departmental Service Lines */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="font-semibold text-[#0B192C]">Multi-Department Event Service Breakdown</span>
              <button
                type="button"
                onClick={() =>
                  setLines([...lines, { category: 'Accommodation', description: 'Event VIP Rooms', amountNgn: 0 }])
                }
                className="text-xs font-semibold text-[#0B192C] underline cursor-pointer"
              >
                + Add Service Line
              </button>
            </div>
            {lines.map((line, idx) => (
              <div key={idx} className="grid grid-cols-12 gap-2 items-center">
                <select
                  value={line.category}
                  onChange={(e) => {
                    const next = [...lines];
                    next[idx] = { ...next[idx], category: e.target.value as EventServiceLine['category'] };
                    setLines(next);
                  }}
                  className="col-span-3 h-9 px-2 border border-slate-300 rounded bg-white"
                >
                  {SERVICE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  required
                  value={line.description}
                  onChange={(e) => {
                    const next = [...lines];
                    next[idx] = { ...next[idx], description: e.target.value };
                    setLines(next);
                  }}
                  placeholder="Line description..."
                  className="col-span-6 h-9 px-2.5 border border-slate-300 rounded"
                />
                <input
                  type="number"
                  min={0}
                  value={line.amountNgn}
                  onChange={(e) => {
                    const next = [...lines];
                    next[idx] = { ...next[idx], amountNgn: Number(e.target.value) };
                    setLines(next);
                  }}
                  className="col-span-2 h-9 px-2 border border-slate-300 rounded font-mono text-right"
                />
                <button
                  type="button"
                  onClick={() => setLines(lines.filter((_, i) => i !== idx))}
                  className="col-span-1 text-rose-600 hover:text-rose-800 flex justify-center cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            ))}
          </div>

          <div className="flex items-center justify-between pt-2 border-t border-slate-200">
            <span className="font-mono font-bold text-[#0B192C]">
              Total Invoice Value: {formatNgn(totalQuoteNgn)}
            </span>
            <button
              type="submit"
              disabled={busy}
              className="px-5 h-9 bg-[#0B192C] text-white font-semibold rounded cursor-pointer"
            >
              Confirm Event Booking
            </button>
          </div>
        </form>
      )}

      {/* Expandable Event Bookings Table */}
      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <CalendarDays className="w-4 h-4 text-[#C59B43]" />
          <h3 className="text-sm font-semibold text-[#0B192C]">Event Calendar &amp; Bookings Ledger</h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                <th className="py-2.5 px-4 w-8"></th>
                <th className="py-2.5 px-4 font-semibold">Event &amp; Client</th>
                <th className="py-2.5 px-4 font-semibold">Hall &amp; Date</th>
                <th className="py-2.5 px-4 font-semibold text-right">Total Cost</th>
                <th className="py-2.5 px-4 font-semibold text-right">Paid</th>
                <th className="py-2.5 px-4 font-semibold text-right">Balance</th>
                <th className="py-2.5 px-4 font-semibold">Status</th>
                <th className="py-2.5 px-4 font-semibold text-right">Invoice</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {bookings.map((eb) => {
                const isOpen = expandedEventId === eb.id;
                const isSelected = selectedBooking?.id === eb.id;
                return (
                  <React.Fragment key={eb.id}>
                    <tr
                      onClick={() => {
                        setSelectedEventId(eb.id);
                        setExpandedEventId(isOpen ? null : eb.id);
                      }}
                      className={`cursor-pointer ${isSelected ? 'bg-[#0B192C]/5' : 'hover:bg-slate-50'}`}
                    >
                      <td className="py-3 px-4 text-slate-400">
                        {isOpen ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                      </td>
                      <td className="py-3 px-4">
                        <p className="font-semibold text-[#0B192C]">
                          <span className="font-mono">{eb.eventRef}</span> · {eb.organizationName || eb.clientName}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {eb.eventType} · {eb.clientName} ({eb.guestCount} guests)
                        </p>
                      </td>
                      <td className="py-3 px-4 text-slate-600">
                        <p className="font-medium text-[#0B192C]">{eb.hallName}</p>
                        <p className="font-mono text-[11px]">
                          {eb.eventDate} ({eb.startTime}–{eb.endTime})
                        </p>
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold">
                        {formatNgn(eb.totalCostNgn)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-emerald-700">
                        {formatNgn(eb.amountPaidNgn)}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-bold text-amber-700">
                        {formatNgn(eb.outstandingBalanceNgn)}
                      </td>
                      <td className="py-3 px-4 font-semibold text-[#0B192C]">{eb.status}</td>
                      <td className="py-3 px-4 text-right" onClick={(e) => e.stopPropagation()}>
                        <button
                          type="button"
                          onClick={() => handlePrintEventInvoice(eb)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 border border-slate-300 rounded text-[11px] hover:bg-slate-50 cursor-pointer"
                        >
                          <Printer className="w-3 h-3" />
                          Print
                        </button>
                      </td>
                    </tr>
                    {isOpen && (
                      <tr className="bg-[#F8F9FA]">
                        <td colSpan={8} className="px-6 py-4 space-y-3">
                          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                            Departmental Revenue Allocation Lines (Zero Revenue Duplication)
                          </p>
                          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2">
                            {eb.serviceLines.map((l) => (
                              <div
                                key={l.id}
                                className="p-2.5 bg-white border border-slate-200 rounded text-xs space-y-1"
                              >
                                <div className="flex justify-between font-semibold text-[#0B192C]">
                                  <span>{l.category}</span>
                                  <span className="font-mono text-[11px] text-[#A8802B]">
                                    → {l.department}
                                  </span>
                                </div>
                                <p className="text-slate-600">{l.description}</p>
                                <p className="font-mono text-[11px] text-slate-500">
                                  Billed: {formatNgn(l.amountNgn)} · Paid: {formatNgn(l.paidNgn)} · Bal:{' '}
                                  <strong className="text-[#0B192C]">{formatNgn(l.amountNgn - l.paidNgn)}</strong>
                                </p>
                              </div>
                            ))}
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

      {/* Multi-Department Event Payment Allocation */}
      {selectedBooking && canManage && selectedBooking.outstandingBalanceNgn > 0 && (
        <form
          onSubmit={handlePostEventPayment}
          className="bg-white border border-slate-200 rounded-lg p-5 space-y-4 text-xs"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-[#0B192C]">
                Post Event Deposit / Settlement Allocation — {selectedBooking.eventRef}
              </h3>
              <p className="text-slate-500">
                Payments credit each mapped department ledger directly so Hall, Restaurant, Bar, and Room revenue never duplicate.
              </p>
            </div>
            <button
              type="button"
              onClick={() => {
                const full: Record<string, number> = {};
                for (const l of selectedBooking.serviceLines) {
                  if (l.amountNgn - l.paidNgn > 0) full[l.id] = l.amountNgn - l.paidNgn;
                }
                setLinePayments(full);
              }}
              className="text-xs font-semibold text-[#0B192C] underline cursor-pointer"
            >
              Fill Full Remaining Balances
            </button>
          </div>

          <div className="border border-slate-200 rounded overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-left text-slate-500">
                  <th className="py-2 px-3 font-semibold">Service Line</th>
                  <th className="py-2 px-3 font-semibold">Target Department</th>
                  <th className="py-2 px-3 font-semibold text-right">Remaining (₦)</th>
                  <th className="py-2 px-3 font-semibold text-right">Allocate Payment (₦)</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {selectedBooking.serviceLines.map((l) => {
                  const rem = l.amountNgn - l.paidNgn;
                  return (
                    <tr key={l.id}>
                      <td className="py-2 px-3">
                        <p className="font-semibold text-[#0B192C]">{l.category}</p>
                        <p className="text-[11px] text-slate-500">{l.description}</p>
                      </td>
                      <td className="py-2 px-3 font-mono text-[#0B192C]">{l.department}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold">
                        {formatNgn(rem)}
                      </td>
                      <td className="py-2 px-3 text-right">
                        <input
                          type="number"
                          min={0}
                          max={rem}
                          disabled={rem <= 0}
                          value={linePayments[l.id] ?? ''}
                          placeholder="0"
                          onChange={(e) =>
                            setLinePayments({ ...linePayments, [l.id]: Number(e.target.value) })
                          }
                          className="w-32 h-8 px-2 border border-slate-300 rounded font-mono text-right"
                        />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-200">
            <div className="flex items-center gap-3">
              <label className="text-slate-600">Channel:</label>
              <select
                value={payMethod}
                onChange={(e) => setPayMethod(e.target.value as any)}
                className="h-9 px-2.5 border border-slate-300 rounded bg-white"
              >
                <option value="Bank Transfer">Bank Transfer</option>
                <option value="POS">POS Terminal</option>
                <option value="Cash">Cash</option>
                <option value="Corporate Account">Corporate / Company Account</option>
                <option value="Complimentary">Complimentary</option>
              </select>
            </div>
            <div className="flex items-center gap-4">
              <span className="font-mono font-bold text-[#0B192C]">
                Payment Total: {formatNgn(totalPayAllocNgn)}
              </span>
              <button
                type="submit"
                disabled={busy || totalPayAllocNgn <= 0}
                className="px-5 h-9 bg-[#0B192C] disabled:opacity-50 text-white font-semibold rounded cursor-pointer"
              >
                Post Departmental Allocations
              </button>
            </div>
          </div>
        </form>
      )}
    </div>
  );
};
