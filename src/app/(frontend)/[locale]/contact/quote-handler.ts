import 'server-only'

import crypto from 'node:crypto'

import { getDictionary, isSupportedLocale, type SupportedLocale } from '@/i18n'
import type {
  PublicQuoteAttachmentData,
  PublicQuoteRequestData,
  QuoteAttemptCounts,
  RecentQuoteRequestFields,
} from '@/lib/cms/client'
import {
  checkQuoteAttachment,
  QUOTE_ATTACHMENT_MAX_FILES,
  QUOTE_ATTACHMENT_SIGNATURE_BYTES,
  QUOTE_MIN_FILL_TIME_MS,
  QUOTE_START_TOKEN_MAX_AGE_MS,
  QuoteAttachmentRejectedError,
  quoteAttachmentTail,
  type QuoteFieldErrorKey,
  type QuoteSubmissionPayload,
  quoteSubmissionSchema,
  sanitizeQuoteAttachmentDisplayName,
} from '@/lib/quote/schema'

/**
 * P5-T1 — the quote form's server-side decision logic (I1, I6, Z4, D2).
 *
 * It is written against injected dependencies so the unit tests can drive every branch without a
 * database; `actions.ts` wires the real ones (Postgres rate limit, Local API save, Turnstile).
 */

/** Limits from the P5-T1 card §1. */
export const QUOTE_RATE_LIMIT_PER_MINUTE = 3
export const QUOTE_RATE_LIMIT_PER_DAY = 20
/**
 * The fill-time limits live in the shared schema module, so the browser form reads the same
 * values (P5-T5 item 3). A start token older than the max age is stale.
 */
export { QUOTE_MIN_FILL_TIME_MS, QUOTE_START_TOKEN_MAX_AGE_MS }
/**
 * P5-T5 item 2. A request identical to one already saved from the same IP hash within this window
 * is answered with success and not saved again. This stops a double press or a retried send from
 * creating a second request.
 */
export const QUOTE_DUPLICATE_WINDOW_MS = 10 * 60 * 1000

/**
 * `attachments` (P5-T4 item 3): a file was refused (a 4th file, over 10 MB, empty, or not a real
 * PDF, JPEG or PNG). The visitor sees one generic message naming the limits, never which check
 * failed.
 */
export type QuoteFormErrorCode = 'invalid' | 'rateLimited' | 'unavailable' | 'attachments'

export type QuoteSubmissionResult =
  | { ok: true }
  | { ok: false; fieldErrors: Partial<Record<QuoteFieldErrorKey, string>> }
  | { ok: false; formError: QuoteFormErrorCode }

export interface QuoteHandlerDeps {
  nowMs: number
  ipHash: string
  userAgent: string
  signingKey: string
  turnstileEnabled: boolean
  recordAttempt: (ipHash: string, nowMs: number) => Promise<QuoteAttemptCounts>
  /** Saves the request and its checked attachments together, or nothing (P5-T4 item 3). */
  saveRequest: (
    data: PublicQuoteRequestData,
    attachments: readonly PublicQuoteAttachmentData[],
  ) => Promise<{ id: number }>
  verifyTurnstile: (token: string) => Promise<boolean>
  /** Requests saved since `sinceMs` from this IP hash with this email (P5-T5 item 2). */
  findRecentRequests: (
    ipHash: string,
    email: string,
    sinceMs: number,
  ) => Promise<RecentQuoteRequestFields[]>
}

const FIELD_ERROR_KEYS = new Set<string>([
  'projectType',
  'projectStage',
  'servicesNeeded',
  'projectLocation',
  'name',
  'company',
  'phone',
  'email',
  'preferredContact',
  'message',
  'consent',
])

function startTokenSignature(issuedAtMs: number, signingKey: string): string {
  return crypto
    .createHmac('sha256', signingKey)
    .update(`aljazira-quote-start:${String(issuedAtMs)}`, 'utf8')
    .digest('hex')
}

/** A server-signed "form opened at" token, so the minimum fill time never trusts the browser clock. */
export function issueQuoteStartToken(nowMs: number, signingKey: string): string {
  return `${String(nowMs)}.${startTokenSignature(nowMs, signingKey)}`
}

/** Returns the signed issue time, or null when the token is missing, forged or malformed. */
export function readQuoteStartToken(token: string, signingKey: string): number | null {
  const match = /^(\d{10,16})\.([a-f0-9]{64})$/.exec(token)
  if (!match?.[1] || !match[2]) return null
  const issuedAtMs = Number(match[1])
  if (!Number.isSafeInteger(issuedAtMs)) return null
  const expected = Buffer.from(startTokenSignature(issuedAtMs, signingKey), 'hex')
  const given = Buffer.from(match[2], 'hex')
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null
  return issuedAtMs
}

function localeOf(rawInput: unknown): SupportedLocale {
  if (typeof rawInput === 'object' && rawInput !== null && 'locale' in rawInput) {
    const { locale } = rawInput
    if (isSupportedLocale(locale)) return locale
  }
  return 'en'
}

function sortedServices(services: readonly string[] | null | undefined): string {
  return [...(services ?? [])].sort().join(',')
}

/**
 * True when a saved request carries the same answers as a new one: the same person, the same
 * contact details, the same project answers and the same message. A request that differs in any
 * of them is a new request and is saved.
 */
export function isSameQuoteRequest(
  saved: RecentQuoteRequestFields,
  incoming: RecentQuoteRequestFields,
): boolean {
  return (
    saved.name === incoming.name &&
    (saved.company ?? '') === (incoming.company ?? '') &&
    saved.email === incoming.email &&
    saved.phone === incoming.phone &&
    (saved.projectType ?? null) === (incoming.projectType ?? null) &&
    (saved.projectStage ?? null) === (incoming.projectStage ?? null) &&
    sortedServices(saved.servicesNeeded) === sortedServices(incoming.servicesNeeded) &&
    (saved.projectLocation ?? null) === (incoming.projectLocation ?? null) &&
    (saved.preferredContact ?? null) === (incoming.preferredContact ?? null) &&
    (saved.message ?? '') === (incoming.message ?? '') &&
    saved.locale === incoming.locale
  )
}

function serviceTitleFor(data: QuoteSubmissionPayload): string {
  const labels = getDictionary(data.locale).quoteForm.services
  return data.servicesNeeded
    .map((value) => labels[value])
    .join(', ')
    .slice(0, 200)
}

/** P5-T4: one file as it arrived with the submission, before any check. */
export interface QuoteAttachmentUpload {
  name: string
  size: number
  data: Uint8Array
}

/**
 * P5-T4 items 2, 3 and 4: every file against the owner limits, on the server. The count, then
 * each file's size and content (magic bytes, with an extension of the same type). Returns the
 * files ready to store, with sanitised display names, or null when any file is refused: one bad
 * file refuses the whole request, so nothing is stored half-way.
 */
export function acceptQuoteAttachments(
  uploads: readonly QuoteAttachmentUpload[],
): PublicQuoteAttachmentData[] | null {
  if (uploads.length > QUOTE_ATTACHMENT_MAX_FILES) return null
  const accepted: PublicQuoteAttachmentData[] = []
  for (const upload of uploads) {
    const checked = checkQuoteAttachment({
      name: upload.name,
      size: Math.max(upload.size, upload.data.byteLength),
      header: upload.data.subarray(0, QUOTE_ATTACHMENT_SIGNATURE_BYTES),
      tail: quoteAttachmentTail(upload.data),
    })
    if (!checked.ok) return null
    accepted.push({
      originalName: sanitizeQuoteAttachmentDisplayName(upload.name, checked.mimeType),
      mimeType: checked.mimeType,
      data: Buffer.from(upload.data.buffer, upload.data.byteOffset, upload.data.byteLength),
    })
  }
  return accepted
}

/**
 * Step 1 on its own: counts this attempt and says whether the IP hash is over the limit. The
 * multipart route calls it before it reads the request body, so a flood is refused without
 * reading its files.
 */
export async function checkQuoteRateLimit(
  deps: Pick<QuoteHandlerDeps, 'recordAttempt' | 'ipHash' | 'nowMs'>,
): Promise<QuoteSubmissionResult | null> {
  const counts = await deps.recordAttempt(deps.ipHash, deps.nowMs)
  if (
    counts.lastMinute > QUOTE_RATE_LIMIT_PER_MINUTE ||
    counts.lastDay > QUOTE_RATE_LIMIT_PER_DAY
  ) {
    return { ok: false, formError: 'rateLimited' }
  }
  return null
}

/**
 * Order matters:
 * 1. every attempt is counted first, valid or not, so invalid floods are limited too;
 * 2. the payload is parsed with the shared schema (unknown keys stripped, every string bounded);
 * 3. a filled honeypot gets a generic success and nothing is saved;
 * 4. the signed start token enforces the minimum fill time;
 * 5. Turnstile is checked only when switched on;
 * 6. the attachments are checked (P5-T4: count, size, content); any refusal saves nothing;
 * 7. a request identical to one saved from the same IP hash within the duplicate window gets a
 *    generic success and is not saved again (P5-T5 item 2);
 * 8. the request and its files are saved together, and the visitor sees success as soon as the
 *    save succeeds.
 * Nothing is stored before step 8, so every anti-abuse check runs before any file is written
 * (P5-T4 item 9).
 */
export async function handleQuoteSubmission(
  rawInput: unknown,
  deps: QuoteHandlerDeps,
  attachments: readonly QuoteAttachmentUpload[] = [],
): Promise<QuoteSubmissionResult> {
  const limited = await checkQuoteRateLimit(deps)
  if (limited) return limited
  return handleCountedQuoteSubmission(rawInput, deps, attachments)
}

/** Steps 2 to 8, for a caller that has already counted the attempt (`checkQuoteRateLimit`). */
export async function handleCountedQuoteSubmission(
  rawInput: unknown,
  deps: QuoteHandlerDeps,
  attachments: readonly QuoteAttachmentUpload[],
): Promise<QuoteSubmissionResult> {
  const parsed = quoteSubmissionSchema.safeParse(rawInput)
  if (!parsed.success) {
    const dict = getDictionary(localeOf(rawInput))
    const fieldErrors: Partial<Record<QuoteFieldErrorKey, string>> = {}
    let hasNonFieldIssue = false
    for (const issue of parsed.error.issues) {
      const key = issue.path[0]
      if (typeof key === 'string' && FIELD_ERROR_KEYS.has(key)) {
        const fieldKey = key as QuoteFieldErrorKey
        fieldErrors[fieldKey] ??= dict.quoteForm.errors[fieldKey]
      } else {
        hasNonFieldIssue = true
      }
    }
    if (hasNonFieldIssue || Object.keys(fieldErrors).length === 0) {
      return { ok: false, formError: 'invalid' }
    }
    return { ok: false, fieldErrors }
  }
  const data = parsed.data

  if (data.honeypot.trim().length > 0) {
    return { ok: true }
  }

  const issuedAtMs = readQuoteStartToken(data.startToken, deps.signingKey)
  if (
    issuedAtMs === null ||
    issuedAtMs > deps.nowMs ||
    deps.nowMs - issuedAtMs < QUOTE_MIN_FILL_TIME_MS ||
    deps.nowMs - issuedAtMs > QUOTE_START_TOKEN_MAX_AGE_MS
  ) {
    return { ok: false, formError: 'invalid' }
  }

  if (deps.turnstileEnabled && !(await deps.verifyTurnstile(data.turnstileToken))) {
    return { ok: false, formError: 'invalid' }
  }

  const acceptedAttachments = acceptQuoteAttachments(attachments)
  if (!acceptedAttachments) {
    return { ok: false, formError: 'attachments' }
  }

  const record: PublicQuoteRequestData = {
    name: data.name,
    company: data.company,
    email: data.email,
    phone: data.phone,
    serviceTitle: serviceTitleFor(data),
    projectType: data.projectType,
    projectStage: data.projectStage,
    servicesNeeded: data.servicesNeeded,
    projectLocation: data.projectLocation,
    preferredContact: data.preferredContact,
    message: data.message,
    locale: data.locale,
    sourcePage: data.sourcePage,
    consent: data.consent,
    ipHash: deps.ipHash,
    userAgent: deps.userAgent.slice(0, 300),
  }

  try {
    const recent = await deps.findRecentRequests(
      deps.ipHash,
      record.email,
      deps.nowMs - QUOTE_DUPLICATE_WINDOW_MS,
    )
    if (recent.some((saved) => isSameQuoteRequest(saved, record))) {
      return { ok: true }
    }
    await deps.saveRequest(record, acceptedAttachments)
  } catch (error) {
    // V-P5T4-2: the upload refused a file during the save; nothing was kept. Same message as the
    // file check above, so a visitor is not told to retry a file that will never be accepted.
    if (error instanceof QuoteAttachmentRejectedError) {
      return { ok: false, formError: 'attachments' }
    }
    return { ok: false, formError: 'unavailable' }
  }
  return { ok: true }
}
