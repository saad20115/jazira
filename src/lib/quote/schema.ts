import { z } from 'zod'

// P10-1: this module runs in the browser (QuoteForm), where the public CSP forbids eval. Zod v4
// probes `new Function('')` when it builds its first object schema unless JIT is off, and that
// probe raises a `securitypolicyviolation` on /contact. Must run before any `z.object` below.
z.config({ jitless: true })

/**
 * Pure phone & quote validation schema module (`R-6`, `R-12`).
 *
 * IMPORTANT: This module must ONLY import `zod` (never `payload`, `src/env.ts`,
 * or `src/lib/ipHash.ts`) so it can be safely imported by both `'use client'`
 * frontend form components (`P3-T9`) and server-side handlers/collections (`P2-T6`, `P5-T1`).
 */

export const INTERNATIONAL_PHONE_CHARS_REGEX = /^(?:\+|00)\s*[1-9][0-9\s()-]{6,28}$/
export const KSA_LOCAL_PHONE_CHARS_REGEX = /^0[15][0-9\s()-]{7,14}$/
export const E164_KSA_PHONE_REGEX = /^\+966[15]\d{8}$/
export const E164_GENERAL_PHONE_REGEX = /^\+[1-9]\d{7,14}$/
const REPEATED_DIGIT_RUN_REGEX = /(\d)\1{6,}/

/**
 * P5-T5 item 6: this turns Arabic-Indic (U+0660–U+0669) and Eastern Arabic / Persian
 * (U+06F0–U+06F9) digits into ASCII digits and leaves every other character as it is. A phone
 * typed on an Arabic keyboard is then validated and stored like any other. The browser form and
 * the server schema both use it.
 */
export function toAsciiDigits(value: string): string {
  return value.replace(/[\u0660-\u0669\u06F0-\u06F9]/g, (digit) => {
    const code = digit.charCodeAt(0)
    return String(code >= 0x06f0 ? code - 0x06f0 : code - 0x0660)
  })
}

/**
 * P5-T5 item 7: the length caps of the text fields. The schema below and the form's `maxLength`
 * attributes both read them, so the two cannot drift apart.
 */
export const QUOTE_FIELD_MAX_LENGTH = {
  name: 120,
  company: 160,
  phone: 30,
  email: 254,
  message: 3000,
} as const

/**
 * P5-T1 (I6): the minimum time between the server issuing the "form opened at" token and the
 * submission, and the age after which the token is stale. They live here, not in the server
 * handler, so the browser form can replace a stale token before it sends (P5-T5 item 3).
 */
export const QUOTE_MIN_FILL_TIME_MS = 3_000
export const QUOTE_START_TOKEN_MAX_AGE_MS = 24 * 60 * 60 * 1000

export const QUOTE_PHONE_ERROR_MESSAGE =
  'يرجى إدخال رقم هاتف سعودي أو دولي صالح (مثال: +966 57 353 4185 أو 05XXXXXXXX). / Please provide a valid KSA or international phone number.'

/**
 * Normalizes a KSA local (`05XXXXXXXX` / `01XXXXXXXX`) or international (`+...` / `00...`)
 * phone string to canonical E.164 format (`+9665XXXXXXXX`, `+971501234567`) by stripping
 * whitespace, parentheses, and hyphens, converting leading `00` to `+`, converting
 * 10-digit KSA local `05`/`01` numbers to `+9665`/`+9661`, and stripping an optional
 * trunk `0` after `+966` (`+966 0573534185` -> `+966573534185`) (`R-3`, `R-12`, `R-16`).
 */
export function normalizeQuotePhone(value: string): string {
  const trimmed = toAsciiDigits(value).trim()
  const compact = trimmed.replace(/[\s()-]+/g, '')
  let normalized = compact
  if (normalized.startsWith('00')) {
    normalized = `+${normalized.slice(2)}`
  } else if (/^0[15]\d{8}$/.test(normalized)) {
    normalized = `+966${normalized.slice(1)}`
  }
  if (/^\+9660[15]\d{8}$/.test(normalized)) {
    normalized = `+966${normalized.slice(5)}`
  }
  return normalized
}

/**
 * Formats a stored E.164 phone number (`+966573534185`) for human-readable UI display
 * (`+966 57 353 4185`) (`R-12`).
 */
export function formatPhoneForDisplay(value: string): string {
  const normalized = normalizeQuotePhone(value)
  const ksaMobileMatch = /^\+966(5\d)(\d{3})(\d{4})$/.exec(normalized)
  if (ksaMobileMatch) {
    return `+966 ${ksaMobileMatch[1]} ${ksaMobileMatch[2]} ${ksaMobileMatch[3]}`
  }
  const ksaLandlineMatch = /^\+966(1\d)(\d{3})(\d{4})$/.exec(normalized)
  if (ksaLandlineMatch) {
    return `+966 ${ksaLandlineMatch[1]} ${ksaLandlineMatch[2]} ${ksaLandlineMatch[3]}`
  }
  return normalized
}

/**
 * Validates KSA (`+966 5X XXX XXXX`, `00966 5X XXX XXXX`, `05XXXXXXXX`, `011XXXXXXX`)
 * and international E.164 phone numbers (`R-3`, `R-12`).
 *
 * Rules:
 * - International numbers must start with `+` or `00` (bare `966573534185` without `+` is rejected).
 * - KSA local numbers must start with `05` or `01` and have 10 digits (`05XXXXXXXX` -> `+9665XXXXXXXX`).
 * - Repeated-digit runs of 7+ identical digits (`+111111111111111`) are rejected.
 * - After normalizing to E.164 via `normalizeQuotePhone`, KSA numbers (`+966...`) must match
 *   `^\+966[15]\d{8}$` (country code `966` + 9 national digits), and other international numbers
 *   must match `^\+[1-9]\d{6,14}$`.
 */
export function isValidKsaOrInternationalPhone(value: unknown): boolean {
  if (typeof value !== 'string') {
    return false
  }
  const trimmed = toAsciiDigits(value).trim()
  if (trimmed.length === 0 || trimmed.length > 30) {
    return false
  }

  const isInternationalInput = INTERNATIONAL_PHONE_CHARS_REGEX.test(trimmed)
  const isKsaLocalInput = KSA_LOCAL_PHONE_CHARS_REGEX.test(trimmed)
  if (!isInternationalInput && !isKsaLocalInput) {
    return false
  }

  const normalized = normalizeQuotePhone(trimmed)
  if (!E164_GENERAL_PHONE_REGEX.test(normalized)) {
    return false
  }

  const digitsOnly = normalized.slice(1)
  if (REPEATED_DIGIT_RUN_REGEX.test(digitsOnly)) {
    return false
  }

  if (normalized.startsWith('+966')) {
    return E164_KSA_PHONE_REGEX.test(normalized)
  }

  return true
}

/**
 * Shared Zod phone schema for reuse in `QuoteRequests` (`P2-T6`), the client Quote Form UI
 * (`P3-T9`), and the server quote submission handler (`P5-T1`) (`R-3`, `R-6`, `R-12`).
 * Validates the input and transforms it to canonical E.164 format (`+9665XXXXXXXX`).
 */
export const quotePhoneSchema = z
  .string()
  .trim()
  .min(1, 'رقم الجوال مطلوب. / Phone number is required.')
  .max(QUOTE_FIELD_MAX_LENGTH.phone, 'رقم الجوال طويل جداً. / Phone number is too long.')
  .refine((val) => isValidKsaOrInternationalPhone(val), {
    message: QUOTE_PHONE_ERROR_MESSAGE,
  })
  .transform((val) => normalizeQuotePhone(val))

// ============================================================================
// 3-Step Quote Form Schema (`103:422` & `P3-T9` / `P5-T1`)
// ============================================================================

export const QUOTE_PROJECT_TYPE_VALUES = [
  'hotel-tower',
  'commercial-office',
  'hospital-healthcare',
  'industrial-warehouse',
  'residential-compound',
  'infrastructure-data-center',
  'other',
] as const
export type QuoteProjectType = (typeof QUOTE_PROJECT_TYPE_VALUES)[number]

export const QUOTE_PROJECT_STAGE_VALUES = [
  'design',
  'tender',
  'construction',
  'retrofit',
  'maintenance',
] as const
export type QuoteProjectStage = (typeof QUOTE_PROJECT_STAGE_VALUES)[number]

export const QUOTE_SERVICE_NEEDED_VALUES = [
  'hvac',
  'fire-fighting',
  'plumbing',
  'electrical',
  'low-current',
  'smart-systems',
  'supply-only',
] as const
export type QuoteServiceNeeded = (typeof QUOTE_SERVICE_NEEDED_VALUES)[number]

export const QUOTE_PROJECT_LOCATION_VALUES = [
  'makkah',
  'riyadh',
  'jeddah',
  'madinah',
  'eastern-province',
  'neom-red-sea',
  'other',
] as const
export type QuoteProjectLocation = (typeof QUOTE_PROJECT_LOCATION_VALUES)[number]

export const QUOTE_PREFERRED_CONTACT_VALUES = ['whatsapp', 'phone', 'email'] as const
export type QuotePreferredContact = (typeof QUOTE_PREFERRED_CONTACT_VALUES)[number]

export const QUOTE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/

export const quoteStep1Schema = z.object({
  // P5-T5 item 5: the form pre-selects nothing, so an empty or unknown answer is refused here.
  projectType: z.enum(QUOTE_PROJECT_TYPE_VALUES, {
    error: 'يرجى اختيار نوع المشروع. / Please select a project type.',
  }),
  projectStage: z.enum(QUOTE_PROJECT_STAGE_VALUES, {
    error: 'يرجى اختيار مرحلة المشروع. / Please select a project stage.',
  }),
  servicesNeeded: z
    .array(z.enum(QUOTE_SERVICE_NEEDED_VALUES))
    .min(1, 'يرجى اختيار خدمة واحدة على الأقل. / Please select at least one service.')
    .max(7),
  projectLocation: z.enum(QUOTE_PROJECT_LOCATION_VALUES, {
    error: 'يرجى اختيار موقع المشروع. / Please select a project location.',
  }),
})
export type QuoteStep1Input = z.infer<typeof quoteStep1Schema>

export const quoteStep2Schema = z.object({
  name: z
    .string()
    .trim()
    .min(1, 'الاسم الكامل مطلوب. / Full name is required.')
    .max(
      QUOTE_FIELD_MAX_LENGTH.name,
      'الاسم الكامل طويل جداً. / Full name must be at most 120 characters.',
    ),
  company: z
    .string()
    .trim()
    .max(
      QUOTE_FIELD_MAX_LENGTH.company,
      'اسم الشركة طويل جداً. / Company name must be at most 160 characters.',
    )
    .optional()
    .default(''),
  phone: quotePhoneSchema,
  email: z
    .string()
    .trim()
    .min(1, 'البريد الإلكتروني مطلوب. / Email is required.')
    .max(QUOTE_FIELD_MAX_LENGTH.email, 'البريد الإلكتروني طويل جداً. / Email is too long.')
    .refine((val) => QUOTE_EMAIL_REGEX.test(val), {
      message: 'يرجى إدخال بريد إلكتروني صالح. / Please provide a valid email address.',
    }),
  preferredContact: z.enum(QUOTE_PREFERRED_CONTACT_VALUES),
})
export type QuoteStep2Input = z.infer<typeof quoteStep2Schema>

export const quoteStep3Schema = z.object({
  message: z
    .string()
    .trim()
    .max(
      QUOTE_FIELD_MAX_LENGTH.message,
      'الرسالة يجب ألا تتجاوز 3000 حرف. / Message must not exceed 3000 characters.',
    )
    .optional()
    .default(''),
  consent: z.boolean().refine((val) => val, {
    message:
      'يجب الموافقة على سياسة الخصوصية ومعالجة البيانات. / Consent to the privacy policy is required.',
  }),
})
export type QuoteStep3Input = z.infer<typeof quoteStep3Schema>

export const quoteSubmissionSchema = quoteStep1Schema
  .extend(quoteStep2Schema.shape)
  .extend(quoteStep3Schema.shape)
  .extend({
    locale: z.enum(['en', 'ar']).default('en'),
    sourcePage: z.string().trim().max(240).default('/en/contact'),
    honeypot: z.string().max(240).optional().default(''),
    startedAtMs: z.number().int().nonnegative(),
    // P5-T1: the server-signed "form opened at" token; the server never trusts `startedAtMs`.
    startToken: z.string().trim().max(200).optional().default(''),
    // P5-T1 §6: Cloudflare Turnstile response, checked only when TURNSTILE_ENABLED is on.
    turnstileToken: z.string().trim().max(2048).optional().default(''),
  })
export type QuoteSubmissionPayload = z.infer<typeof quoteSubmissionSchema>

export type QuoteFieldErrorKey =
  | 'projectType'
  | 'projectStage'
  | 'servicesNeeded'
  | 'projectLocation'
  | 'name'
  | 'company'
  | 'phone'
  | 'email'
  | 'preferredContact'
  | 'message'
  | 'consent'

// ============================================================================
// P5-T4 — quote form attachments (owner limits 2026-12-01: PDF, JPG, PNG; 3 files; 10 MB each)
//
// The browser form and the server read the same limits and the same content check, so the form
// refuses what the server would refuse. The server is the authority: it repeats every check.
// ============================================================================

export const QUOTE_ATTACHMENT_MAX_FILES = 3
export const QUOTE_ATTACHMENT_MAX_BYTES = 10 * 1024 * 1024

export const QUOTE_ATTACHMENT_MIME_TYPES = ['application/pdf', 'image/jpeg', 'image/png'] as const
export type QuoteAttachmentMimeType = (typeof QUOTE_ATTACHMENT_MIME_TYPES)[number]

/** The file-name extensions each type may carry. A stored file gets the first one. */
export const QUOTE_ATTACHMENT_EXTENSIONS: Readonly<
  Record<QuoteAttachmentMimeType, readonly [string, ...string[]]>
> = {
  'application/pdf': ['pdf'],
  'image/jpeg': ['jpg', 'jpeg'],
  'image/png': ['png'],
}

/** The file picker's `accept` list: the same three types, by extension and by MIME type. */
export const QUOTE_ATTACHMENT_ACCEPT = [
  ...Object.values(QUOTE_ATTACHMENT_EXTENSIONS).flatMap((extensions) =>
    extensions.map((extension) => `.${extension}`),
  ),
  ...QUOTE_ATTACHMENT_MIME_TYPES,
].join(',')

/** How many bytes from the start of a file the type check reads. */
export const QUOTE_ATTACHMENT_SIGNATURE_BYTES = 8

/**
 * How many bytes from the end of a PDF the integrity check reads. It matches Payload 3.91's own
 * `validatePDF` (`payload/dist/utilities/validatePDF.js`), which the upload runs on every PDF:
 * the last 1024 bytes (or the whole file, if shorter) must contain `xref` and `%%EOF`.
 */
export const QUOTE_ATTACHMENT_PDF_TAIL_BYTES = 1024

/** The last bytes of a file, as the PDF integrity check reads them. */
export function quoteAttachmentTail(data: Uint8Array): Uint8Array {
  return data.subarray(Math.max(0, data.length - QUOTE_ATTACHMENT_PDF_TAIL_BYTES))
}

function includesAscii(bytes: Uint8Array, text: string): boolean {
  const needle = Array.from(text, (char) => char.charCodeAt(0))
  for (let start = 0; start + needle.length <= bytes.length; start += 1) {
    if (needle.every((byte, offset) => bytes[start + offset] === byte)) return true
  }
  return false
}

/**
 * V-P5T4-2: the same PDF check Payload runs at upload, on the file's last bytes (see
 * `QUOTE_ATTACHMENT_PDF_TAIL_BYTES`). Run before anything is stored, so a damaged PDF gets the
 * attachments message, in the browser and from the server, instead of failing inside the save.
 */
export function isIntactQuotePdfTail(tail: Uint8Array): boolean {
  const end = tail.subarray(Math.max(0, tail.length - QUOTE_ATTACHMENT_PDF_TAIL_BYTES))
  return includesAscii(end, '%%EOF') && includesAscii(end, 'xref')
}

/**
 * The largest quote submission body the server reads: three files at the limit, plus room for the
 * multipart framing and the form's text fields. Anything longer is refused before it is parsed.
 */
export const QUOTE_SUBMISSION_MAX_BODY_BYTES =
  QUOTE_ATTACHMENT_MAX_FILES * QUOTE_ATTACHMENT_MAX_BYTES + 256 * 1024

/** The longest original file name kept for display (stem shortened, extension kept). */
export const QUOTE_ATTACHMENT_DISPLAY_NAME_MAX_LENGTH = 120

/**
 * Item 4. A stored file name is always made by the server: `quote-`, 128 random bits, and the
 * canonical extension of the type found in the content. The visitor's own name never reaches the
 * disk; it is kept only as a sanitised display name. (Web Crypto, available in Node and browsers,
 * keeps this module dependency-free; only the server calls it.)
 */
export const QUOTE_ATTACHMENT_STORED_NAME_PATTERN = /^quote-[0-9a-f]{32}\.(?:pdf|jpg|png)$/

export function generateQuoteAttachmentStoredName(mimeType: QuoteAttachmentMimeType): string {
  const random = Array.from(globalThis.crypto.getRandomValues(new Uint8Array(16)), (byte) =>
    byte.toString(16).padStart(2, '0'),
  ).join('')
  return `quote-${random}.${QUOTE_ATTACHMENT_EXTENSIONS[mimeType][0]}`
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

function startsWithBytes(header: Uint8Array, signature: readonly number[]): boolean {
  return (
    header.length >= signature.length && signature.every((byte, index) => header[index] === byte)
  )
}

/**
 * The file's type from its first bytes (I5), never from its name or the browser's MIME type:
 * `%PDF-` for PDF, `FF D8 FF` for JPEG, the 8-byte PNG signature for PNG. Anything else (HTML,
 * SVG, an empty file, another format) is null.
 */
export function detectQuoteAttachmentType(header: Uint8Array): QuoteAttachmentMimeType | null {
  if (startsWithBytes(header, [0x25, 0x50, 0x44, 0x46, 0x2d])) return 'application/pdf'
  if (startsWithBytes(header, [0xff, 0xd8, 0xff])) return 'image/jpeg'
  if (startsWithBytes(header, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return 'image/png'
  return null
}

/** The lower-case extension of the last path segment of a file name; '' when there is none. */
export function quoteAttachmentExtension(fileName: string): string {
  const base = fileName.slice(Math.max(fileName.lastIndexOf('/'), fileName.lastIndexOf('\\')) + 1)
  const dot = base.lastIndexOf('.')
  return dot > 0 && dot < base.length - 1 ? base.slice(dot + 1).toLowerCase() : ''
}

export type QuoteAttachmentProblem = 'empty' | 'tooLarge' | 'type' | 'damaged'

export type QuoteAttachmentCheck =
  { ok: true; mimeType: QuoteAttachmentMimeType } | { ok: false; problem: QuoteAttachmentProblem }

/**
 * One file against the owner limits: not empty, at most 10 MB, and content and extension of the
 * same allowed type. A file with no extension, an HTML file renamed `.pdf` or `.jpg`, an SVG
 * renamed `.png`, or a real PNG renamed `.pdf` is refused. A PDF must also pass Payload's own PDF
 * check (`isIntactQuotePdfTail`, on `tail`, the file's last bytes), or it is `damaged`.
 */
export function checkQuoteAttachment(file: {
  name: string
  size: number
  header: Uint8Array
  tail: Uint8Array
}): QuoteAttachmentCheck {
  if (!Number.isFinite(file.size) || file.size <= 0) return { ok: false, problem: 'empty' }
  if (file.size > QUOTE_ATTACHMENT_MAX_BYTES) return { ok: false, problem: 'tooLarge' }
  const mimeType = detectQuoteAttachmentType(file.header)
  if (!mimeType) return { ok: false, problem: 'type' }
  if (!QUOTE_ATTACHMENT_EXTENSIONS[mimeType].includes(quoteAttachmentExtension(file.name))) {
    return { ok: false, problem: 'type' }
  }
  if (mimeType === 'application/pdf' && !isIntactQuotePdfTail(file.tail)) {
    return { ok: false, problem: 'damaged' }
  }
  return { ok: true, mimeType }
}

/**
 * V-P5T4-2: thrown by the save when the upload itself refuses a file (Payload's `ValidationError`
 * on a quote attachment), so the handler answers with the attachments message, not "try again".
 * Pure (no Payload import), so the handler and its tests can recognise it without a database.
 */
export class QuoteAttachmentRejectedError extends Error {
  constructor(options?: ErrorOptions) {
    super('quote request: an attachment was refused by the upload', options)
    this.name = 'QuoteAttachmentRejectedError'
  }
}

/**
 * Characters never kept in a display name: C0 and C1 controls, and the invisible format
 * characters (zero-width, line/paragraph separators, bidi embeddings, overrides and isolates,
 * the Arabic letter mark, the BOM) that can make `cod.exe` read as `exe.doc`.
 */
const DISPLAY_NAME_INVISIBLE_CHARS =
  /[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u2028-\u202e\u2060-\u206f\ufeff]/g
/** Half of a surrogate pair with no partner: not a character, dropped. */
const DISPLAY_NAME_LONE_SURROGATES =
  /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g
/** Characters that have a meaning in paths or shells; each becomes `_`. */
const DISPLAY_NAME_RESERVED_CHARS = /[<>:"|?*]/g

/**
 * The visitor's file name as staff see it (P5-T4 item 4): no path parts, no control or invisible
 * format characters, no path or shell punctuation, at most 120 characters with the extension
 * kept. This name is only displayed; the file is stored under a random server-made name.
 */
export function sanitizeQuoteAttachmentDisplayName(
  rawName: string,
  mimeType: QuoteAttachmentMimeType,
): string {
  const base = rawName.slice(Math.max(rawName.lastIndexOf('/'), rawName.lastIndexOf('\\')) + 1)
  const cleaned = base
    .replace(DISPLAY_NAME_LONE_SURROGATES, '')
    .normalize('NFC')
    .replace(DISPLAY_NAME_INVISIBLE_CHARS, '')
    .replace(DISPLAY_NAME_RESERVED_CHARS, '_')
    .replace(/\s+/g, ' ')
    .trim()
  const dot = cleaned.lastIndexOf('.')
  const givenExtension = dot >= 0 ? cleaned.slice(dot + 1).toLowerCase() : ''
  const keepsExtension = QUOTE_ATTACHMENT_EXTENSIONS[mimeType].includes(givenExtension)
  const extension = keepsExtension ? givenExtension : QUOTE_ATTACHMENT_EXTENSIONS[mimeType][0]
  // Leading dots would make a hidden file name; they go after the extension is split off.
  const rawStem = (keepsExtension ? cleaned.slice(0, dot) : cleaned).replace(/^[.\s]+/, '')
  // The cap counts UTF-16 units, as the stored field's `maxLength` does; whole code points only.
  const maxStem = QUOTE_ATTACHMENT_DISPLAY_NAME_MAX_LENGTH - extension.length - 1
  let stem = ''
  for (const codePoint of rawStem) {
    if (stem.length + codePoint.length > maxStem) break
    stem += codePoint
  }
  return `${stem.trim() || 'attachment'}.${extension}`
}
