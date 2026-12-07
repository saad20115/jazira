/**
 * P2-T10 §15 — one wording per quote status, in both languages, for every screen that shows it:
 * the collection's select options, the list pills, the status filter, the dashboard home and the
 * CSV export all read these. Plain words only: no English term inside an Arabic label, no field
 * names, no abbreviations.
 *
 * A pure module: the client cells and the server code import it alike.
 */
export interface BilingualLabel {
  ar: string
  en: string
}

export const QUOTE_STATUS_LABELS = {
  new: { ar: 'جديد', en: 'New' },
  contacted: { ar: 'تم التواصل', en: 'Contacted' },
  quoted: { ar: 'تم إرسال العرض', en: 'Quoted' },
  closed: { ar: 'مغلق', en: 'Closed' },
  spam: { ar: 'غير مرغوب', en: 'Spam' },
} as const satisfies Record<string, BilingualLabel>

export type QuoteStatusKey = keyof typeof QUOTE_STATUS_LABELS

/** The state of the e-mail that tells the sales inbox about a new request. */
export const QUOTE_EMAIL_STATUS_LABELS = {
  pending: { ar: 'قيد الإرسال', en: 'Pending' },
  sent: { ar: 'تم الإرسال', en: 'Sent' },
  failed: { ar: 'فشل الإرسال', en: 'Failed' },
} as const satisfies Record<string, BilingualLabel>

export type QuoteEmailStatusKey = keyof typeof QUOTE_EMAIL_STATUS_LABELS

export function quoteStatusLabel(status: string, language: 'ar' | 'en'): string {
  return status in QUOTE_STATUS_LABELS
    ? QUOTE_STATUS_LABELS[status as QuoteStatusKey][language]
    : status
}

export function quoteEmailStatusLabel(status: string, language: 'ar' | 'en'): string {
  return status in QUOTE_EMAIL_STATUS_LABELS
    ? QUOTE_EMAIL_STATUS_LABELS[status as QuoteEmailStatusKey][language]
    : status
}
