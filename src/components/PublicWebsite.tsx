import React, { useEffect, useState } from 'react';
import { Calendar, CheckCircle2, Search, ShieldCheck, ArrowRight, X, Printer } from 'lucide-react';
import { api, subscribeToHotelEvents } from '../lib/api';
import { addDaysToLagosDate, formatNgn, getLagosToday } from '../lib/format';
import type { PublicHotelCatalog, RoomCategory } from '../types/hotel';

interface PublicWebsiteProps {
  onOpenStaffPortal: () => void;
}

export const PublicWebsite: React.FC<PublicWebsiteProps> = ({ onOpenStaffPortal }) => {
  const [catalog, setCatalog] = useState<PublicHotelCatalog | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const today = getLagosToday();
  const [checkIn, setCheckIn] = useState(today);
  const [checkOut, setCheckOut] = useState(addDaysToLagosDate(today, 2));
  const [guests, setGuests] = useState(2);
  const [availability, setAvailability] = useState<
    Array<{
      category: RoomCategory;
      availableCount: number;
      nights: number;
      estimatedTotalNgn: number;
    }> | null
  >(null);
  const [checkingAvail, setCheckingAvail] = useState(false);

  // Booking Modal State
  const [bookingCategory, setBookingCategory] = useState<RoomCategory | null>(null);
  const [guestName, setGuestName] = useState('');
  const [guestPhone, setGuestPhone] = useState('');
  const [guestEmail, setGuestEmail] = useState('');
  const [depositPercent, setDepositPercent] = useState<0 | 50 | 100>(50);
  const [paymentMethod, setPaymentMethod] = useState<'Bank Transfer' | 'POS'>('Bank Transfer');
  const [submittingBooking, setSubmittingBooking] = useState(false);
  const [bookingError, setBookingError] = useState<string | null>(null);
  const [confirmedReservation, setConfirmedReservation] = useState<any | null>(null);

  // Booking Lookup State
  const [lookupRef, setLookupRef] = useState('');
  const [lookupContact, setLookupContact] = useState('');
  const [lookupResult, setLookupResult] = useState<any | null>(null);
  const [lookupError, setLookupError] = useState<string | null>(null);
  const [lookingUp, setLookingUp] = useState(false);

  const loadCatalog = async () => {
    try {
      const data = await api.getPublicCatalog();
      setCatalog(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load hotel catalog.');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadCatalog();
    const unsub = subscribeToHotelEvents(() => {
      loadCatalog();
    });
    return unsub;
  }, []);

  const handleSearchAvailability = async (e?: React.FormEvent) => {
    e?.preventDefault();
    setCheckingAvail(true);
    setError(null);
    try {
      const res = await api.checkAvailability(checkIn, checkOut, guests);
      setAvailability(res.results);
      document.getElementById('suites')?.scrollIntoView({ behavior: 'smooth' });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to check availability.');
    } finally {
      setCheckingAvail(false);
    }
  };

  const handleCreateBooking = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!bookingCategory) return;
    setSubmittingBooking(true);
    setBookingError(null);
    try {
      const nightsRes = await api.checkAvailability(checkIn, checkOut, guests);
      const matched = nightsRes.results.find((r) => r.category.id === bookingCategory.id);
      const total = matched ? matched.estimatedTotalNgn : bookingCategory.baseRateNgn;
      const depositNgn = Math.round((total * depositPercent) / 100);

      const res = await api.createPublicReservation({
        categoryId: bookingCategory.id,
        checkInDate: checkIn,
        checkOutDate: checkOut,
        guestName,
        guestPhone,
        guestEmail,
        guestCount: guests,
        depositNgn,
        paymentMethod,
      });

      setConfirmedReservation({
        ...res.reservation,
        categoryName: bookingCategory.name,
      });
      setBookingCategory(null);
      setGuestName('');
      setGuestPhone('');
      setGuestEmail('');
      loadCatalog();
      if (availability) {
        const refreshed = await api.checkAvailability(checkIn, checkOut, guests);
        setAvailability(refreshed.results);
      }
    } catch (err) {
      setBookingError(err instanceof Error ? err.message : 'Booking could not be completed.');
    } finally {
      setSubmittingBooking(false);
    }
  };

  const handleLookup = async (e: React.FormEvent) => {
    e.preventDefault();
    setLookingUp(true);
    setLookupError(null);
    setLookupResult(null);
    try {
      const res = await api.lookupPublicReservation(lookupRef, lookupContact);
      setLookupResult(res);
    } catch (err) {
      setLookupError(err instanceof Error ? err.message : 'Reservation not found.');
    } finally {
      setLookingUp(false);
    }
  };

  const categories = catalog?.categories ?? [];
  const availSummary = catalog?.availabilitySummary ?? [];

  return (
    <div className="min-h-screen bg-[#F8F9FA] text-[#0B192C]">
      {/* Top Bar Contract: 3 zones separated by gap-8 */}
      <header className="sticky top-0 z-40 bg-white/95 backdrop-blur border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 h-16 flex items-center justify-between gap-8">
          <a
            href="#top"
            style={{ fontFamily: 'var(--font-display)' }}
            className="text-2xl font-semibold tracking-tight text-[#0B192C] whitespace-nowrap shrink-0"
          >
            Gladmann Hotel
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-600">
            <a href="#suites" className="hover:text-[#0B192C] transition-colors whitespace-nowrap shrink-0">
              Suites
            </a>
            <a href="#dining" className="hover:text-[#0B192C] transition-colors whitespace-nowrap shrink-0">
              Dining
            </a>
            <a href="#reservations" className="hover:text-[#0B192C] transition-colors whitespace-nowrap shrink-0">
              Reservations
            </a>
            <button
              type="button"
              onClick={onOpenStaffPortal}
              className="hover:text-[#0B192C] transition-colors whitespace-nowrap shrink-0 cursor-pointer"
            >
              Management
            </button>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <a
              href="#availability-bar"
              className="px-4 py-2.5 text-xs font-semibold tracking-wide text-white bg-[#0B192C] hover:bg-[#132844] rounded-md transition-colors whitespace-nowrap shrink-0"
            >
              Book a Stay
            </a>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section id="top" className="bg-[#0B192C] text-white">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-12 lg:py-20 grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
          <div className="lg:col-span-5 flex flex-col justify-between py-2">
            <div>
              <p className="text-xs font-medium tracking-widest uppercase text-[#D6B265] mb-4">
                Victoria Island, Lagos · West Africa
              </p>
              <h1
                style={{ fontFamily: 'var(--font-display)', textWrap: 'balance' }}
                className="text-4xl sm:text-5xl lg:text-[3.5rem] font-semibold leading-[1.08] tracking-tight text-white mb-6"
              >
                Quiet luxury and precision hospitality on the Lagos waterfront.
              </h1>
              <p className="text-base text-slate-300 leading-relaxed max-w-md mb-8">
                Thoughtfully appointed suites, private Sky Lounge dining, and seamless RFID keyless
                entry backed by real-time guest service.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-4 pt-4 border-t border-white/10">
              <a
                href="#suites"
                className="inline-flex items-center gap-2 px-5 py-3 bg-[#C59B43] hover:bg-[#A8802B] text-[#0B192C] text-sm font-semibold rounded-md transition-colors whitespace-nowrap"
              >
                Explore Suites
                <ArrowRight className="w-4 h-4" />
              </a>
              <button
                type="button"
                onClick={onOpenStaffPortal}
                className="inline-flex items-center gap-2 px-5 py-3 border border-white/25 hover:border-white/50 text-white text-sm font-medium rounded-md transition-colors whitespace-nowrap cursor-pointer"
              >
                Staff Portal
              </button>
            </div>
          </div>

          <div className="lg:col-span-7">
            <div className="relative h-72 sm:h-96 lg:h-full min-h-[360px] rounded-lg overflow-hidden bg-[#132844]">
              <img
                src="/src/assets/images/hero_gladmann_facade_1794833976677.jpg"
                alt="Gladmann Hotel exterior entrance at twilight in Lagos"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#07111E]/75 via-transparent to-transparent" />
              <div className="absolute bottom-5 left-5 right-5 flex flex-wrap items-center justify-between gap-4 text-xs text-slate-200">
                <span>Check-in 14:00 WAT · Check-out 12:00 WAT</span>
                <span className="font-mono tabular-nums">Rates in NGN (₦)</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Full-width 4-column Live Availability Strip */}
      <section id="availability-bar" className="bg-white border-b border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          <form
            onSubmit={handleSearchAvailability}
            className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 items-end"
          >
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">Check-in Date</label>
              <input
                type="date"
                value={checkIn}
                min={today}
                onChange={(e) => setCheckIn(e.target.value)}
                required
                className="w-full h-11 px-3 border border-slate-300 rounded-md text-sm text-[#0B192C] bg-white focus:outline-none focus:border-[#0B192C]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">Check-out Date</label>
              <input
                type="date"
                value={checkOut}
                min={addDaysToLagosDate(checkIn, 1)}
                onChange={(e) => setCheckOut(e.target.value)}
                required
                className="w-full h-11 px-3 border border-slate-300 rounded-md text-sm text-[#0B192C] bg-white focus:outline-none focus:border-[#0B192C]"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-600 mb-1.5">Guests</label>
              <select
                value={guests}
                onChange={(e) => setGuests(Number(e.target.value))}
                className="w-full h-11 px-3 border border-slate-300 rounded-md text-sm text-[#0B192C] bg-white focus:outline-none focus:border-[#0B192C]"
              >
                <option value={1}>1 Adult</option>
                <option value={2}>2 Adults</option>
                <option value={3}>3 Guests</option>
                <option value={4}>4 Guests</option>
              </select>
            </div>
            <button
              type="submit"
              disabled={checkingAvail}
              className="h-11 px-5 bg-[#0B192C] hover:bg-[#132844] disabled:opacity-60 text-white text-sm font-semibold rounded-md transition-colors flex items-center justify-center gap-2 cursor-pointer"
            >
              <Search className="w-4 h-4" />
              {checkingAvail ? 'Checking...' : 'Check Availability'}
            </button>
          </form>

          {error && (
            <p className="mt-3 text-sm text-rose-700" role="alert">
              {error}
            </p>
          )}
        </div>
      </section>

      {/* Suites & Accommodation Showcase */}
      <section id="suites" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-10 pb-6 border-b border-slate-200">
          <div>
            <p className="text-xs font-semibold tracking-wider uppercase text-[#A8802B] mb-2">
              Accommodation
            </p>
            <h2
              style={{ fontFamily: 'var(--font-display)' }}
              className="text-3xl sm:text-4xl font-semibold text-[#0B192C]"
            >
              Suites &amp; Residences
            </h2>
          </div>
          <p className="text-sm text-slate-600 max-w-md">
            Live room inventory synchronized directly with the Gladmann Front Desk. Double booking is
            strictly prevented at reservation commit.
          </p>
        </div>

        {loading ? (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {[1, 2, 3, 4].map((n) => (
              <div key={n} className="h-96 bg-white border border-slate-200 rounded-lg animate-pulse" />
            ))}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-8">
            {categories.map((cat) => {
              const liveSummary = availSummary.find((a) => a.categoryId === cat.id);
              const dateAvail = availability?.find((a) => a.category.id === cat.id);
              const availableCount = dateAvail ? dateAvail.availableCount : liveSummary?.availableNow ?? 0;

              return (
                <article
                  key={cat.id}
                  className="bg-white border border-slate-200 rounded-lg overflow-hidden flex flex-col justify-between"
                >
                  <div>
                    <div className="aspect-[4/3] bg-slate-100 overflow-hidden">
                      <img
                        src={cat.imageUrl}
                        alt={cat.name}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover transition-transform duration-300 hover:scale-[1.02]"
                      />
                    </div>
                    <div className="p-6">
                      <div className="flex items-baseline justify-between gap-4 mb-2">
                        <h3
                          style={{ fontFamily: 'var(--font-display)' }}
                          className="text-2xl font-semibold text-[#0B192C]"
                        >
                          {cat.name}
                        </h3>
                        <span className="font-mono tabular-nums text-base font-semibold text-[#0B192C] whitespace-nowrap">
                          {formatNgn(cat.baseRateNgn)} / night
                        </span>
                      </div>

                      <div className="text-xs text-slate-500 mb-4 flex flex-wrap items-center gap-2">
                        <span>Up to {cat.capacity} guests</span>
                        <span aria-hidden="true">·</span>
                        <span>Code {cat.code}</span>
                        <span aria-hidden="true">·</span>
                        <span className={availableCount > 0 ? 'text-emerald-700 font-medium' : 'text-rose-700 font-medium'}>
                          {availableCount > 0
                            ? `${availableCount} ${availableCount === 1 ? 'room' : 'rooms'} available`
                            : 'Sold out for dates'}
                        </span>
                      </div>

                      <p className="text-sm text-slate-600 leading-relaxed mb-4">{cat.description}</p>

                      <p className="text-xs text-slate-500 leading-relaxed">
                        {cat.amenities.join(' · ')}
                      </p>
                    </div>
                  </div>

                  <div className="px-6 py-4 border-t border-slate-100 flex items-center justify-between gap-4">
                    <div className="text-xs text-slate-600 font-mono tabular-nums">
                      {dateAvail
                        ? `${dateAvail.nights} nights total: ${formatNgn(dateAvail.estimatedTotalNgn)}`
                        : 'Instant online confirmation'}
                    </div>
                    <button
                      type="button"
                      disabled={availableCount <= 0}
                      onClick={() => {
                        setBookingCategory(cat);
                        setBookingError(null);
                      }}
                      className="px-4 py-2.5 bg-[#0B192C] hover:bg-[#132844] disabled:bg-slate-200 disabled:text-slate-500 text-white text-xs font-semibold rounded-md transition-colors whitespace-nowrap cursor-pointer"
                    >
                      {availableCount > 0 ? 'Reserve Suite' : 'Unavailable'}
                    </button>
                  </div>
                </article>
              );
            })}
          </div>
        )}
      </section>

      {/* Culinary & Sky Lounge Section */}
      <section id="dining" className="bg-white border-y border-slate-200">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16 grid grid-cols-1 lg:grid-cols-12 gap-10 items-stretch">
          <div className="lg:col-span-6">
            <div className="h-full min-h-[320px] rounded-lg overflow-hidden bg-slate-100">
              <img
                src="/src/assets/images/dining_lounge_bar_1794833979681.jpg"
                alt="Gladmann Hotel Main Restaurant and Sky Lounge Bar"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
            </div>
          </div>

          <div className="lg:col-span-6 flex flex-col justify-between py-2">
            <div>
              <p className="text-xs font-semibold tracking-wider uppercase text-[#A8802B] mb-2">
                Culinary &amp; Lounges
              </p>
              <h2
                style={{ fontFamily: 'var(--font-display)' }}
                className="text-3xl sm:text-4xl font-semibold text-[#0B192C] mb-4"
              >
                The Goldroom Dining &amp; Sky Lounge Bar
              </h2>
              <p className="text-sm text-slate-600 leading-relaxed mb-6">
                Contemporary West African coastal cuisine and dry-aged steaks served alongside rare
                single malts. Resident guests may charge dining and lounge orders directly to their
                suite folio.
              </p>
            </div>

            <div className="divide-y divide-slate-200 border-y border-slate-200">
              {(catalog?.menuHighlights ?? []).map((item) => (
                <div key={item.id} className="py-3 flex items-baseline justify-between gap-4">
                  <div>
                    <p className="text-sm font-medium text-[#0B192C]">{item.name}</p>
                    <p className="text-xs text-slate-500">
                      {item.salesPoint} · {item.category}
                    </p>
                  </div>
                  <span className="font-mono tabular-nums text-sm font-medium text-[#0B192C] whitespace-nowrap">
                    {formatNgn(item.priceNgn)}
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* Guest Reservation Lookup */}
      <section id="reservations" className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-16">
        <div className="bg-white border border-slate-200 rounded-lg p-6 sm:p-10 grid grid-cols-1 lg:grid-cols-12 gap-8 items-start">
          <div className="lg:col-span-5">
            <p className="text-xs font-semibold tracking-wider uppercase text-[#A8802B] mb-2">
              Guest Services
            </p>
            <h2
              style={{ fontFamily: 'var(--font-display)' }}
              className="text-3xl font-semibold text-[#0B192C] mb-3"
            >
              Verify Your Reservation
            </h2>
            <p className="text-sm text-slate-600 leading-relaxed">
              Enter your Gladmann booking reference (for example, <span className="font-mono">GLM-2611-0104</span>)
              along with the email address or phone number used at booking.
            </p>
          </div>

          <div className="lg:col-span-7">
            <form onSubmit={handleLookup} className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <input
                type="text"
                placeholder="Booking Ref (GLM-...)"
                value={lookupRef}
                onChange={(e) => setLookupRef(e.target.value)}
                required
                className="h-11 px-3 border border-slate-300 rounded-md text-sm font-mono uppercase focus:outline-none focus:border-[#0B192C]"
              />
              <input
                type="text"
                placeholder="Email or Phone"
                value={lookupContact}
                onChange={(e) => setLookupContact(e.target.value)}
                required
                className="h-11 px-3 border border-slate-300 rounded-md text-sm focus:outline-none focus:border-[#0B192C]"
              />
              <button
                type="submit"
                disabled={lookingUp}
                className="h-11 px-5 bg-[#0B192C] hover:bg-[#132844] text-white text-sm font-semibold rounded-md transition-colors cursor-pointer"
              >
                {lookingUp ? 'Searching...' : 'Retrieve Booking'}
              </button>
            </form>

            {lookupError && <p className="mt-3 text-sm text-rose-700">{lookupError}</p>}

            {lookupResult && (
              <div className="mt-5 p-5 bg-[#F8F9FA] border border-slate-200 rounded-md">
                <div className="flex flex-wrap items-center justify-between gap-3 pb-3 mb-3 border-b border-slate-200">
                  <div>
                    <p className="text-xs text-slate-500 font-mono">{lookupResult.bookingRef}</p>
                    <p className="text-base font-semibold text-[#0B192C]">{lookupResult.guestName}</p>
                  </div>
                  <span className="text-xs font-semibold text-[#0B192C] uppercase tracking-wider">
                    Status: {lookupResult.status}
                  </span>
                </div>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 text-xs">
                  <div>
                    <p className="text-slate-500">Suite</p>
                    <p className="font-medium text-[#0B192C]">
                      {lookupResult.categoryName} · Rm {lookupResult.roomNumber}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Dates</p>
                    <p className="font-medium text-[#0B192C] font-mono tabular-nums">
                      {lookupResult.checkInDate} → {lookupResult.checkOutDate}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Room Total</p>
                    <p className="font-medium text-[#0B192C] font-mono tabular-nums">
                      {formatNgn(lookupResult.roomSubtotalNgn - lookupResult.discountNgn)}
                    </p>
                  </div>
                  <div>
                    <p className="text-slate-500">Deposit Paid</p>
                    <p className="font-medium text-emerald-700 font-mono tabular-nums">
                      {formatNgn(lookupResult.depositNgn)}
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>
      </section>

      {/* Quiet Footer */}
      <footer className="bg-[#0B192C] text-slate-300 border-t border-white/10">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 flex flex-col sm:flex-row items-start sm:items-center justify-between gap-6">
          <div>
            <p
              style={{ fontFamily: 'var(--font-display)' }}
              className="text-xl font-semibold text-white"
            >
              Gladmann Hotel
            </p>
            <p className="text-xs text-slate-400 mt-1">
              14 Adeola Odeku Crescent, Victoria Island, Lagos · +234 1 271 8800
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-6 text-xs">
            <a href="#suites" className="hover:text-white transition-colors">
              Suites
            </a>
            <a href="#dining" className="hover:text-white transition-colors">
              Dining
            </a>
            <button
              type="button"
              onClick={onOpenStaffPortal}
              className="text-[#D6B265] hover:text-white font-medium transition-colors cursor-pointer"
            >
              Employee &amp; Management Portal
            </button>
          </div>
        </div>
      </footer>

      {/* Public Booking Modal */}
      {bookingCategory && (
        <div className="fixed inset-0 z-50 bg-[#07111E]/70 flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-white border border-slate-200 rounded-lg max-w-lg w-full p-6 shadow-xl">
            <div className="flex items-start justify-between gap-4 pb-4 mb-5 border-b border-slate-200">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[#A8802B]">
                  Online Reservation
                </p>
                <h3
                  style={{ fontFamily: 'var(--font-display)' }}
                  className="text-2xl font-semibold text-[#0B192C]"
                >
                  {bookingCategory.name}
                </h3>
                <p className="text-xs text-slate-500 mt-1 font-mono tabular-nums">
                  {checkIn} → {checkOut} · {formatNgn(bookingCategory.baseRateNgn)} / night
                </p>
              </div>
              <button
                type="button"
                onClick={() => setBookingCategory(null)}
                className="p-2 text-slate-500 hover:text-[#0B192C] cursor-pointer"
                aria-label="Close booking dialog"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateBooking} className="space-y-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Full Name</label>
                <input
                  type="text"
                  required
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                  placeholder="e.g. Adebayo Ogunlesi"
                  className="w-full h-11 px-3 border border-slate-300 rounded-md text-sm focus:outline-none focus:border-[#0B192C]"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Phone Number</label>
                  <input
                    type="tel"
                    required
                    value={guestPhone}
                    onChange={(e) => setGuestPhone(e.target.value)}
                    placeholder="+234 803 ..."
                    className="w-full h-11 px-3 border border-slate-300 rounded-md text-sm focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Email Address</label>
                  <input
                    type="email"
                    required
                    value={guestEmail}
                    onChange={(e) => setGuestEmail(e.target.value)}
                    placeholder="guest@domain.com"
                    className="w-full h-11 px-3 border border-slate-300 rounded-md text-sm focus:outline-none focus:border-[#0B192C]"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Advance Deposit Option
                  </label>
                  <select
                    value={depositPercent}
                    onChange={(e) => setDepositPercent(Number(e.target.value) as 0 | 50 | 100)}
                    className="w-full h-11 px-3 border border-slate-300 rounded-md text-sm bg-white focus:outline-none focus:border-[#0B192C]"
                  >
                    <option value={0}>Pay at Check-in (0% Deposit)</option>
                    <option value={50}>50% Confirmation Deposit</option>
                    <option value={100}>100% Full Prepayment</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Payment Channel</label>
                  <select
                    value={paymentMethod}
                    disabled={depositPercent === 0}
                    onChange={(e) => setPaymentMethod(e.target.value as 'Bank Transfer' | 'POS')}
                    className="w-full h-11 px-3 border border-slate-300 rounded-md text-sm bg-white disabled:bg-slate-100 focus:outline-none focus:border-[#0B192C]"
                  >
                    <option value="Bank Transfer">Bank Transfer</option>
                    <option value="POS">Card / POS</option>
                  </select>
                </div>
              </div>

              {bookingError && (
                <p className="text-sm text-rose-700 bg-rose-50 border border-rose-200 rounded-md px-3 py-2">
                  {bookingError}
                </p>
              )}

              <div className="pt-3 flex items-center justify-end gap-3 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setBookingCategory(null)}
                  className="px-4 py-2.5 text-sm font-medium text-slate-700 hover:text-[#0B192C] cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submittingBooking}
                  className="px-5 py-2.5 bg-[#0B192C] hover:bg-[#132844] text-white text-sm font-semibold rounded-md transition-colors cursor-pointer"
                >
                  {submittingBooking ? 'Confirming...' : 'Confirm Reservation'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Booking Confirmation Modal */}
      {confirmedReservation && (
        <div className="fixed inset-0 z-50 bg-[#07111E]/70 flex items-center justify-center p-4">
          <div className="bg-white border border-slate-200 rounded-lg max-w-md w-full p-6 shadow-xl">
            <div className="flex items-center gap-3 text-emerald-700 mb-4">
              <CheckCircle2 className="w-6 h-6 shrink-0" />
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider">Reservation Confirmed</p>
                <h3 className="text-lg font-bold text-[#0B192C] font-mono">
                  {confirmedReservation.bookingRef}
                </h3>
              </div>
            </div>

            <div className="space-y-2.5 text-sm border-y border-slate-200 py-4 mb-5">
              <div className="flex justify-between">
                <span className="text-slate-500">Guest</span>
                <span className="font-medium text-[#0B192C]">{confirmedReservation.guestName}</span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Accommodation</span>
                <span className="font-medium text-[#0B192C]">
                  {confirmedReservation.categoryName} · Room {confirmedReservation.roomNumber}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Stay Dates</span>
                <span className="font-mono tabular-nums text-[#0B192C]">
                  {confirmedReservation.checkInDate} → {confirmedReservation.checkOutDate} ({confirmedReservation.nights}n)
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Room Subtotal</span>
                <span className="font-mono tabular-nums font-semibold text-[#0B192C]">
                  {formatNgn(confirmedReservation.roomSubtotalNgn)}
                </span>
              </div>
              <div className="flex justify-between">
                <span className="text-slate-500">Deposit Recorded</span>
                <span className="font-mono tabular-nums font-semibold text-emerald-700">
                  {formatNgn(confirmedReservation.depositNgn)}
                </span>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-2 px-4 py-2.5 border border-slate-300 rounded-md text-xs font-semibold text-[#0B192C] hover:bg-slate-50 cursor-pointer"
              >
                <Printer className="w-4 h-4" />
                Print Confirmation
              </button>
              <button
                type="button"
                onClick={() => setConfirmedReservation(null)}
                className="px-5 py-2.5 bg-[#0B192C] text-white text-xs font-semibold rounded-md hover:bg-[#132844] cursor-pointer"
              >
                Done
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
