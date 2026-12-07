/**
 * P2-T10 §4 — every time the dashboard shows is Makkah time. The server runs in UTC (Docker), and a
 * member of staff may open the dashboard from a laptop set to another zone, so the zone is named
 * here instead of taken from the machine. Saudi Arabia has no daylight saving time.
 *
 * A pure module: the client cells and the server code import it alike.
 */
export const MAKKAH_TIME_ZONE = 'Asia/Riyadh'

function toDate(value: Date | string): Date | null {
  const date = value instanceof Date ? value : new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

/** A date and time for reading, in the dashboard's language ("12 Nov 2026, 15:30"). */
export function formatMakkahDateTime(value: Date | string, language: 'ar' | 'en'): string {
  const date = toDate(value)
  if (!date) {
    return ''
  }
  return new Intl.DateTimeFormat(language === 'ar' ? 'ar-SA-u-ca-gregory' : 'en-GB', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: MAKKAH_TIME_ZONE,
  }).format(date)
}

/** A sortable Makkah date and time for a spreadsheet cell ("2026-11-12 15:30"). */
export function makkahSortableDateTime(value: Date | string): string {
  const date = toDate(value)
  if (!date) {
    return ''
  }
  const parts = new Intl.DateTimeFormat('en-CA', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
    timeZone: MAKKAH_TIME_ZONE,
  }).formatToParts(date)
  const part = (type: Intl.DateTimeFormatPartTypes): string =>
    parts.find((entry) => entry.type === type)?.value ?? ''
  return `${part('year')}-${part('month')}-${part('day')} ${part('hour')}:${part('minute')}`
}
