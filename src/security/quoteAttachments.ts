import {
  checkQuoteAttachment,
  QUOTE_ATTACHMENT_SIGNATURE_BYTES,
  type QuoteAttachmentCheck,
  quoteAttachmentTail,
} from '../lib/quote/schema'

/**
 * P5-T4 — server-side helpers for the quote form's private attachments (I5).
 *
 * No Payload import here: the collection (`src/collections/QuoteAttachments.ts`) turns a refusal
 * into a `ValidationError`, and the quote handler turns it into the generic form message.
 */

/**
 * The same check as the browser form, on the bytes the server holds. `size` is the larger of the
 * declared size and the real buffer length, so a file cannot claim to be smaller than it is.
 */
export function checkQuoteAttachmentBuffer(file: {
  name: string
  size: number
  data: Uint8Array
}): QuoteAttachmentCheck {
  return checkQuoteAttachment({
    name: file.name,
    size: Math.max(file.size, file.data.length),
    header: file.data.subarray(0, QUOTE_ATTACHMENT_SIGNATURE_BYTES),
    tail: quoteAttachmentTail(file.data),
  })
}

/**
 * Item 5. A staff download is always a download, never rendered in the browser: `attachment`
 * disposition, no MIME sniffing, and a sandboxed `default-src 'none'` policy on the file response
 * itself (the site's page CSP is not changed). `no-store` keeps the files out of shared caches.
 */
export const QUOTE_ATTACHMENT_DOWNLOAD_HEADERS: Readonly<Record<string, string>> = {
  'Cache-Control': 'private, no-store',
  'Content-Disposition': 'attachment',
  'Content-Security-Policy': "default-src 'none'; sandbox",
  'X-Content-Type-Options': 'nosniff',
}

export function applyQuoteAttachmentDownloadHeaders({ headers }: { headers: Headers }): Headers {
  for (const [key, value] of Object.entries(QUOTE_ATTACHMENT_DOWNLOAD_HEADERS)) {
    headers.set(key, value)
  }
  return headers
}
