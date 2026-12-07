import 'server-only'

import { QUOTE_ATTACHMENT_MAX_FILES, QUOTE_SUBMISSION_MAX_BODY_BYTES } from '@/lib/quote/schema'

import {
  checkQuoteRateLimit,
  handleCountedQuoteSubmission,
  type QuoteAttachmentUpload,
  type QuoteHandlerDeps,
  type QuoteSubmissionResult,
} from './quote-handler'

/**
 * P5-T4 — `POST /api/quote-form`: the quote form's submission, with its files, as
 * `multipart/form-data` (field `payload`: the form answers as JSON; field `attachments`: up to
 * three files).
 *
 * Why a route handler and not the server action (item 3, body limit):
 * - Next 16.4.6 has one body limit for every server action (`experimental.serverActions.
 *   bodySizeLimit`, default 1 MB), so raising it for three 10 MB files would raise it site-wide.
 * - The quote form's page runs through `src/proxy.ts`, which buffers request bodies up to
 *   `experimental.proxyClientMaxBodySize` (default 10 MB, also global) and silently truncates the
 *   rest; `/api/*` is outside the proxy matcher.
 * - A route handler has no framework body limit, so this module sets its own, for this route
 *   only: the declared `Content-Length` and the bytes actually read are both capped at
 *   `QUOTE_SUBMISSION_MAX_BODY_BYTES` (three files at the limit plus framing). Every other route
 *   and every server action keeps Next's defaults.
 * Server actions check the request Origin; a route handler does not, so this one does: only a
 * same-origin browser request is accepted (CSRF).
 */

export const QUOTE_FORM_ENDPOINT = '/api/quote-form'
/** The JSON answers part; the form's text fields are far smaller than this. */
export const QUOTE_FORM_PAYLOAD_MAX_CHARS = 64 * 1024

export interface QuoteFormRequestDeps extends Omit<QuoteHandlerDeps, 'ipHash' | 'userAgent'> {
  /** The site's own origin (`SERVER_URL`); a request from any other origin is refused. */
  expectedOrigin: string
  /** Salted hash of the client IP (D2): the raw IP is never kept. */
  hashIp: (rawIp: string) => string
}

/**
 * The client IP as the reverse proxy saw it. In production Nginx sets `X-Real-IP` to
 * `$remote_addr` and overwrites any value a visitor sends (P6-T1 must keep that). Without a
 * proxy (local development) every visitor shares the "unknown" bucket, which only makes the
 * limit stricter. The raw IP is hashed at once and never stored or logged (D2).
 */
export function clientIpFromHeaders(requestHeaders: Headers): string {
  const realIp = requestHeaders.get('x-real-ip')?.trim()
  if (realIp) return realIp
  const forwarded = requestHeaders.get('x-forwarded-for')?.split(',')[0]?.trim()
  return forwarded ? forwarded : 'unknown'
}

function respond(result: QuoteSubmissionResult, status: number): Response {
  return Response.json(result, {
    status,
    headers: { 'Cache-Control': 'no-store' },
  })
}

function statusFor(result: QuoteSubmissionResult): number {
  if (result.ok) return 200
  if ('fieldErrors' in result) return 400
  switch (result.formError) {
    case 'rateLimited':
      return 429
    case 'unavailable':
      return 503
    case 'attachments':
    case 'invalid':
      return 400
  }
}

/** True only for a browser request from this site: same Origin, and not a cross-site fetch. */
export function isSameOriginQuoteRequest(requestHeaders: Headers, expectedOrigin: string): boolean {
  const origin = requestHeaders.get('origin')
  if (!origin || origin !== expectedOrigin) return false
  const fetchSite = requestHeaders.get('sec-fetch-site')
  return fetchSite === null || fetchSite === 'same-origin'
}

type BodyRead = { ok: true; bytes: Uint8Array<ArrayBuffer> } | { ok: false }

/**
 * Reads the body, but never more than `maxBytes`: a declared length over the cap is refused
 * before any byte is read, and a body that turns out longer is cancelled as soon as it passes the
 * cap. Nothing is written anywhere; the bytes stay in memory until every check has run.
 */
export async function readBodyWithinLimit(request: Request, maxBytes: number): Promise<BodyRead> {
  const declared = request.headers.get('content-length')
  if (declared !== null) {
    const length = Number(declared)
    if (!Number.isSafeInteger(length) || length < 0 || length > maxBytes) return { ok: false }
  }
  if (!request.body) return { ok: true, bytes: new Uint8Array(0) }
  const reader = request.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      return { ok: false }
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { ok: true, bytes }
}

type ParsedQuoteForm =
  | { ok: true; rawInput: unknown; uploads: QuoteAttachmentUpload[] }
  | { ok: false; formError: 'invalid' | 'attachments' }

/**
 * Splits the multipart body into the answers (exactly one `payload` text part holding JSON) and
 * the files (`attachments` parts only). Any other part, a text `attachments` part or a file
 * `payload` part makes the request invalid. More than three files are refused here already, so
 * their bytes are not copied; the handler checks the count again.
 */
async function parseQuoteForm(
  bytes: Uint8Array<ArrayBuffer>,
  contentType: string,
): Promise<ParsedQuoteForm> {
  let form: FormData
  try {
    form = await new Response(bytes, { headers: { 'content-type': contentType } }).formData()
  } catch {
    return { ok: false, formError: 'invalid' }
  }
  const payloadParts = form.getAll('payload')
  const answers = payloadParts[0]
  if (
    payloadParts.length !== 1 ||
    typeof answers !== 'string' ||
    answers.length > QUOTE_FORM_PAYLOAD_MAX_CHARS
  ) {
    return { ok: false, formError: 'invalid' }
  }
  const files: File[] = []
  for (const [key, value] of form.entries()) {
    if (key === 'payload') continue
    if (key !== 'attachments' || typeof value === 'string')
      return { ok: false, formError: 'invalid' }
    files.push(value)
  }
  if (files.length > QUOTE_ATTACHMENT_MAX_FILES) return { ok: false, formError: 'attachments' }
  let rawInput: unknown
  try {
    rawInput = JSON.parse(answers)
  } catch {
    return { ok: false, formError: 'invalid' }
  }
  const uploads: QuoteAttachmentUpload[] = []
  for (const file of files) {
    uploads.push({
      name: file.name,
      size: file.size,
      data: new Uint8Array(await file.arrayBuffer()),
    })
  }
  return { ok: true, rawInput, uploads }
}

/**
 * The order (items 3 and 9):
 * 1. same-origin check, then the content type;
 * 2. the attempt is counted against the rate limit before the body is read;
 * 3. the body is read within the cap (413 past it);
 * 4. the multipart parts are split; the handler then runs the honeypot, the signed start token
 *    (minimum fill time), Turnstile, the field checks and the file checks, and only then stores
 *    the request and its files together.
 */
export async function handleQuoteFormRequest(
  request: Request,
  deps: QuoteFormRequestDeps,
): Promise<Response> {
  if (!isSameOriginQuoteRequest(request.headers, deps.expectedOrigin)) {
    return respond({ ok: false, formError: 'invalid' }, 403)
  }
  const contentType = request.headers.get('content-type') ?? ''
  if (!/^multipart\/form-data;\s*boundary=/i.test(contentType)) {
    return respond({ ok: false, formError: 'invalid' }, 415)
  }

  const handlerDeps: QuoteHandlerDeps = {
    ...deps,
    ipHash: deps.hashIp(clientIpFromHeaders(request.headers)),
    userAgent: request.headers.get('user-agent') ?? '',
  }
  const limited = await checkQuoteRateLimit(handlerDeps)
  if (limited) return respond(limited, statusFor(limited))

  const body = await readBodyWithinLimit(request, QUOTE_SUBMISSION_MAX_BODY_BYTES)
  if (!body.ok) return respond({ ok: false, formError: 'attachments' }, 413)

  const parsed = await parseQuoteForm(body.bytes, contentType)
  if (!parsed.ok) {
    const refused: QuoteSubmissionResult = { ok: false, formError: parsed.formError }
    return respond(refused, statusFor(refused))
  }

  const result = await handleCountedQuoteSubmission(parsed.rawInput, handlerDeps, parsed.uploads)
  return respond(result, statusFor(result))
}
