export const HOTEL_TIMEZONE = 'Africa/Lagos';
export const HOTEL_CURRENCY = 'NGN';
export const SHIFT_WINDOW_LABEL = '24h Shift (07:30 - 07:30 WAT)';

export function getLagosDateString(date: Date = new Date()): string {
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: HOTEL_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  });
  return formatter.format(date);
}

/**
 * Operational 24-hour hotel shift runs from 07:30 AM WAT to 07:30 AM WAT the next day.
 * Any timestamp prior to 07:30 WAT belongs to the previous operational shift date.
 */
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
    return addDaysToDateString(calendarDate, -1);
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

export function addDaysToDateString(dateStr: string, days: number): string {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + days));
  return dt.toISOString().slice(0, 10);
}

export function diffDays(startStr: string, endStr: string): number {
  const [sy, sm, sd] = startStr.split('-').map(Number);
  const [ey, em, ed] = endStr.split('-').map(Number);
  const startMs = Date.UTC(sy, sm - 1, sd);
  const endMs = Date.UTC(ey, em - 1, ed);
  return Math.round((endMs - startMs) / (1000 * 60 * 60 * 24));
}

export function datesOverlap(aStart: string, aEnd: string, bStart: string, bEnd: string): boolean {
  return aStart < bEnd && bStart < aEnd;
}

export function formatNgn(amount: number): string {
  return `₦${Math.round(amount).toLocaleString('en-NG')}`;
}
