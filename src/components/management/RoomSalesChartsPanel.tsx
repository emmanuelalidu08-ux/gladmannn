import React, { useMemo, useState } from 'react';
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { BarChart3, BedDouble, CalendarRange, TrendingUp } from 'lucide-react';
import { addDaysToLagosDate, formatNgn, getLagosToday } from '../../lib/format';
import type { ManagementStateSnapshot } from '../../types/hotel';

interface RoomSalesChartsPanelProps {
  state: ManagementStateSnapshot;
  compact?: boolean;
}

type WindowPreset = '7d' | '14d' | '30d';

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function formatShortDate(isoDate: string): string {
  const parts = isoDate.split('-');
  if (parts.length !== 3) return isoDate;
  const m = Number(parts[1]) - 1;
  const d = Number(parts[2]);
  return `${SHORT_MONTHS[m] || parts[1]} ${String(d).padStart(2, '0')}`;
}

export const RoomSalesChartsPanel: React.FC<RoomSalesChartsPanelProps> = ({
  state,
  compact = false,
}) => {
  const today = getLagosToday();
  const [windowPreset, setWindowPreset] = useState<WindowPreset>('14d');
  const [resMetricMode, setResMetricMode] = useState<'count' | 'revenue'>('count');

  const dateRange = useMemo(() => {
    const offsets: Record<WindowPreset, { back: number; forward: number }> = {
      '7d': { back: 3, forward: 3 },
      '14d': { back: 6, forward: 7 },
      '30d': { back: 19, forward: 10 },
    };
    const { back, forward } = offsets[windowPreset];
    const dates: string[] = [];
    for (let i = -back; i <= forward; i++) {
      dates.push(addDaysToLagosDate(today, i));
    }
    return dates;
  }, [today, windowPreset]);

  const totalRooms = Math.max(1, state.rooms.length);
  const liveOccupied = state.rooms.filter((r) => r.status === 'Occupied').length;
  const liveReserved = state.rooms.filter((r) => r.status === 'Reserved').length;
  const liveAvailable = state.rooms.filter(
    (r) => r.status === 'Available' || r.status === 'Inspected'
  ).length;
  const liveOccupancyPct = Math.round((liveOccupied / totalRooms) * 100);

  const occupancySeries = useMemo(() => {
    const activeReservations = state.reservations.filter(
      (r) => r.status !== 'Cancelled' && r.status !== 'No Show'
    );

    return dateRange.map((dateStr) => {
      if (dateStr === today) {
        return {
          date: dateStr,
          label: `${formatShortDate(dateStr)}*`,
          occupied: liveOccupied,
          reserved: liveReserved,
          available: Math.max(0, state.rooms.length - liveOccupied - liveReserved),
          occupancyPct: liveOccupancyPct,
        };
      }

      const occupiedRoomIds = new Set<string>();
      const reservedRoomIds = new Set<string>();

      for (const r of activeReservations) {
        if (r.checkInDate <= dateStr && dateStr < r.checkOutDate) {
          if (r.status === 'Checked In' || (r.status === 'Checked Out' && dateStr < today)) {
            occupiedRoomIds.add(r.roomId);
          } else if (r.status === 'Confirmed') {
            reservedRoomIds.add(r.roomId);
          }
        }
      }

      for (const id of occupiedRoomIds) {
        reservedRoomIds.delete(id);
      }

      const occupied = occupiedRoomIds.size;
      const reserved = reservedRoomIds.size;
      const occupancyPct = Math.min(100, Math.round((occupied / totalRooms) * 100));

      return {
        date: dateStr,
        label: formatShortDate(dateStr),
        occupied,
        reserved,
        available: Math.max(0, state.rooms.length - occupied - reserved),
        occupancyPct,
      };
    });
  }, [dateRange, liveOccupied, liveOccupancyPct, liveReserved, state.reservations, state.rooms.length, today, totalRooms]);

  const reservationSeries = useMemo(() => {
    return dateRange.map((dateStr) => {
      const dayRes = state.reservations.filter((r) => r.checkInDate === dateStr);
      const checkedIn = dayRes.filter((r) => r.status === 'Checked In').length;
      const confirmed = dayRes.filter((r) => r.status === 'Confirmed').length;
      const checkedOut = dayRes.filter((r) => r.status === 'Checked Out').length;
      const cancelled = dayRes.filter(
        (r) => r.status === 'Cancelled' || r.status === 'No Show'
      ).length;

      const activeDayRes = dayRes.filter(
        (r) => r.status !== 'Cancelled' && r.status !== 'No Show'
      );
      const roomSalesNgn = activeDayRes.reduce(
        (sum, r) => sum + Math.max(0, r.roomSubtotalNgn - (r.discountNgn || 0)),
        0
      );
      const depositsNgn = activeDayRes.reduce((sum, r) => sum + (r.depositNgn || 0), 0);

      return {
        date: dateStr,
        label: dateStr === today ? `${formatShortDate(dateStr)}*` : formatShortDate(dateStr),
        checkedIn,
        confirmed,
        checkedOut,
        cancelled,
        totalCount: checkedIn + confirmed + checkedOut,
        roomSalesNgn,
        depositsNgn,
      };
    });
  }, [dateRange, state.reservations, today]);

  const windowStats = useMemo(() => {
    const avgOcc =
      occupancySeries.length > 0
        ? Math.round(
            occupancySeries.reduce((s, d) => s + d.occupancyPct, 0) / occupancySeries.length
          )
        : 0;
    const totalReservations = reservationSeries.reduce((s, d) => s + d.totalCount, 0);
    const totalRoomSalesNgn = reservationSeries.reduce((s, d) => s + d.roomSalesNgn, 0);
    const totalCancelled = reservationSeries.reduce((s, d) => s + d.cancelled, 0);
    return { avgOcc, totalReservations, totalRoomSalesNgn, totalCancelled };
  }, [occupancySeries, reservationSeries]);

  const chartHeight = compact ? 220 : 270;

  return (
    <div className="bg-white border border-slate-200 rounded-lg p-5 space-y-5">
      {/* Header & Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 pb-3 border-b border-slate-100">
        <div>
          <div className="flex items-center gap-2">
            <BarChart3 className="w-4 h-4 text-[#A8802B]" />
            <h3 className="text-sm font-semibold text-[#0B192C]">
              Room Sales — Occupancy &amp; Reservation Charts
            </h3>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Live room utilization and reservation demand across past stays, today (*), and upcoming arrivals.
          </p>
        </div>

        <div className="flex items-center gap-1 border border-slate-200 rounded p-0.5 bg-slate-50 text-xs">
          {(
            [
              { id: '7d', label: '7D Window' },
              { id: '14d', label: '14D Window' },
              { id: '30d', label: '30D Trend' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setWindowPreset(opt.id)}
              className={`px-3 py-1.5 rounded font-semibold transition-colors whitespace-nowrap cursor-pointer ${
                windowPreset === opt.id
                  ? 'bg-[#0B192C] text-white'
                  : 'text-slate-600 hover:text-[#0B192C]'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {/* Compact KPI Row */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 text-xs">
        <div className="p-3 border border-slate-200 rounded bg-slate-50/50">
          <p className="text-slate-500 flex items-center justify-between">
            <span>Live Occupancy</span>
            <BedDouble className="w-3.5 h-3.5 text-[#0B192C]" />
          </p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {liveOccupancyPct}%
          </p>
          <p className="text-[11px] text-slate-500 font-mono tabular-nums">
            {liveOccupied} occ · {liveReserved} res · {liveAvailable} open
          </p>
        </div>
        <div className="p-3 border border-slate-200 rounded bg-slate-50/50">
          <p className="text-slate-500 flex items-center justify-between">
            <span>Avg Window Occupancy</span>
            <TrendingUp className="w-3.5 h-3.5 text-emerald-700" />
          </p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {windowStats.avgOcc}%
          </p>
          <p className="text-[11px] text-slate-500">Across {dateRange.length} days ({state.rooms.length} rooms)</p>
        </div>
        <div className="p-3 border border-slate-200 rounded bg-slate-50/50">
          <p className="text-slate-500 flex items-center justify-between">
            <span>Reservations (Window)</span>
            <CalendarRange className="w-3.5 h-3.5 text-[#A8802B]" />
          </p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {windowStats.totalReservations}
          </p>
          <p className="text-[11px] text-slate-500">
            {windowStats.totalCancelled} cancelled / no-show
          </p>
        </div>
        <div className="p-3 border border-slate-200 rounded bg-slate-50/50">
          <p className="text-slate-500 flex items-center justify-between">
            <span>Booked Room Sales</span>
            <BarChart3 className="w-3.5 h-3.5 text-[#A8802B]" />
          </p>
          <p className="text-lg font-bold font-mono tabular-nums text-[#0B192C] mt-1">
            {formatNgn(windowStats.totalRoomSalesNgn)}
          </p>
          <p className="text-[11px] text-slate-500">Net of approved discounts</p>
        </div>
      </div>

      {/* Dual Charts */}
      <div className="grid grid-cols-1 xl:grid-cols-2 gap-5">
        {/* Occupancy Chart */}
        <div className="border border-slate-200 rounded-md p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#0B192C]">
                Occupancy Chart
              </h4>
              <p className="text-[11px] text-slate-500">
                Occupied &amp; reserved rooms with Occupancy % trend line
              </p>
            </div>
            <span className="text-[11px] font-mono tabular-nums text-slate-600">
              {state.rooms.length} Total Rooms
            </span>
          </div>

          <div style={{ width: '100%', height: chartHeight }}>
            <ResponsiveContainer width="100%" height="100%">
              <ComposedChart data={occupancySeries} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 10, fill: '#475569' }}
                  interval="preserveStartEnd"
                />
                <YAxis
                  yAxisId="rooms"
                  allowDecimals={false}
                  tick={{ fontSize: 10, fill: '#475569' }}
                />
                <YAxis
                  yAxisId="pct"
                  orientation="right"
                  domain={[0, 100]}
                  tickFormatter={(v) => `${v}%`}
                  tick={{ fontSize: 10, fill: '#0F766E' }}
                />
                <Tooltip
                  contentStyle={{
                    fontSize: '11px',
                    borderColor: '#CBD5E1',
                    borderRadius: '6px',
                  }}
                  formatter={(value: unknown, name: unknown) => {
                    const label = String(name ?? '');
                    if (label === 'Occupancy %') return [`${Number(value ?? 0)}%`, label];
                    return [`${Number(value ?? 0)} rooms`, label];
                  }}
                />
                <Legend wrapperStyle={{ fontSize: '11px' }} />
                <Bar
                  yAxisId="rooms"
                  dataKey="occupied"
                  name="Occupied"
                  stackId="occ"
                  fill="#0B192C"
                  radius={[0, 0, 0, 0]}
                />
                <Bar
                  yAxisId="rooms"
                  dataKey="reserved"
                  name="Reserved"
                  stackId="occ"
                  fill="#C59B43"
                  radius={[2, 2, 0, 0]}
                />
                <Line
                  yAxisId="pct"
                  type="monotone"
                  dataKey="occupancyPct"
                  name="Occupancy %"
                  stroke="#0F766E"
                  strokeWidth={2.5}
                  dot={{ r: 3 }}
                  activeDot={{ r: 5 }}
                />
              </ComposedChart>
            </ResponsiveContainer>
          </div>
        </div>

        {/* Reservation Chart for Room Sales */}
        <div className="border border-slate-200 rounded-md p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#0B192C]">
                Reservation Chart (Room Sales)
              </h4>
              <p className="text-[11px] text-slate-500">
                {resMetricMode === 'count'
                  ? 'Daily reservations grouped by stay status'
                  : 'Booked room sales revenue vs collected deposits'}
              </p>
            </div>
            <div className="flex items-center gap-1 border border-slate-200 rounded p-0.5 bg-slate-50 text-[11px]">
              <button
                type="button"
                onClick={() => setResMetricMode('count')}
                className={`px-2.5 py-1 rounded font-semibold cursor-pointer whitespace-nowrap ${
                  resMetricMode === 'count'
                    ? 'bg-[#0B192C] text-white'
                    : 'text-slate-600 hover:text-[#0B192C]'
                }`}
              >
                Bookings
              </button>
              <button
                type="button"
                onClick={() => setResMetricMode('revenue')}
                className={`px-2.5 py-1 rounded font-semibold cursor-pointer whitespace-nowrap ${
                  resMetricMode === 'revenue'
                    ? 'bg-[#0B192C] text-white'
                    : 'text-slate-600 hover:text-[#0B192C]'
                }`}
              >
                Revenue (₦)
              </button>
            </div>
          </div>

          <div style={{ width: '100%', height: chartHeight }}>
            <ResponsiveContainer width="100%" height="100%">
              {resMetricMode === 'count' ? (
                <ComposedChart data={reservationSeries} margin={{ top: 8, right: 8, left: -16, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 10, fill: '#475569' }}
                    interval="preserveStartEnd"
                  />
                  <YAxis allowDecimals={false} tick={{ fontSize: 10, fill: '#475569' }} />
                  <Tooltip
                    contentStyle={{
                      fontSize: '11px',
                      borderColor: '#CBD5E1',
                      borderRadius: '6px',
                    }}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar dataKey="checkedIn" name="Checked In" stackId="res" fill="#0B192C" />
                  <Bar dataKey="confirmed" name="Confirmed" stackId="res" fill="#C59B43" />
                  <Bar dataKey="checkedOut" name="Checked Out" stackId="res" fill="#0F766E" />
                  <Bar dataKey="cancelled" name="Cancelled" stackId="res" fill="#E11D48" radius={[2, 2, 0, 0]} />
                </ComposedChart>
              ) : (
                <ComposedChart data={reservationSeries} margin={{ top: 8, right: 8, left: 6, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 10, fill: '#475569' }}
                    interval="preserveStartEnd"
                  />
                  <YAxis
                    tickFormatter={(v) =>
                      Number(v) >= 1_000_000
                        ? `₦${(Number(v) / 1_000_000).toFixed(1)}M`
                        : Number(v) >= 1_000
                          ? `₦${Math.round(Number(v) / 1_000)}k`
                          : `₦${v}`
                    }
                    tick={{ fontSize: 10, fill: '#475569' }}
                  />
                  <Tooltip
                    contentStyle={{
                      fontSize: '11px',
                      borderColor: '#CBD5E1',
                      borderRadius: '6px',
                    }}
                    formatter={(value: unknown, name: unknown) => [
                      formatNgn(Number(value ?? 0)),
                      String(name ?? ''),
                    ]}
                  />
                  <Legend wrapperStyle={{ fontSize: '11px' }} />
                  <Bar
                    dataKey="roomSalesNgn"
                    name="Room Sales (₦)"
                    fill="#0B192C"
                    radius={[2, 2, 0, 0]}
                  />
                  <Line
                    type="monotone"
                    dataKey="depositsNgn"
                    name="Deposits Collected (₦)"
                    stroke="#C59B43"
                    strokeWidth={2.5}
                    dot={{ r: 3 }}
                  />
                </ComposedChart>
              )}
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
};
