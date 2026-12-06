import crypto from 'crypto'

import {
  checkQuoteAttachment,
  QUOTE_ATTACHMENT_EXTENSIONS,
  QUOTE_ATTACHMENT_SIGNATURE_BYTES,
  type QuoteAttachmentCheck,
  type QuoteAttachmentMimeType,
} from '../lib/quote/schema'

/**
 * P5-T4 — server-side helpers for the quote form's private attachments (I5).
 *
 * No Payload import here: the collection (`src/collections/QuoteAttachments.ts`) turns a refusal
 * into a `ValidationError`, and the quote handler turns it into the generic form message.
 */

/**
 * A stored file name is always server-made: `quote-` + 128 random bits + the canonical extension
 * of the type found in the content. The visitor's own name is never used on disk (item 4).
 */
export const QUOTE_ATTACHMENT_STORED_NAME_PATTERN = /^quote-[0-9a-f]{32}\.(?:pdf|jpg|png)$/

export function generateQuoteAttachmentStoredName(mimeType: QuoteAttachmentMimeType): string {
  return `quote-${crypto.randomBytes(16).toString('hex')}.${QUOTE_ATTACHMENT_EXTENSIONS[mimeType][0]}`
}

export function isQuoteAttachmentStoredName(
  name: unknown,
  mimeType: QuoteAttachmentMimeType,
): boolean {
  return (
    typeof name === 'string' &&
    QUOTE_ATTACHMENT_STORED_NAME_PATTERN.test(name) &&
    name.endsWith(`.${QUOTE_ATTACHMENT_EXTENSIONS[mimeType][0]}`)
  )
}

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
