import type { Endpoint, PayloadRequest, Where } from 'payload'

import { QUOTE_RETENTION_MONTHS, quoteRetentionCutoff } from '../jobs/purgeExpiredQuoteRequests'
import {
  claimFailedQuoteForResend,
  queueUnqueuedPendingQuote,
  restoreFailedQuoteAfterResendError,
} from '../jobs/quoteEmailState'
import { QUOTE_CSV_MAX_ROWS, quoteRequestsToCsv } from './quoteRequestsCsv'

/**
 * P5-T2 §2 and §4 — admin-only endpoints on `quote-requests`:
 * - `POST /api/quote-requests/:id/resend-notification` re-queues the sales-inbox e-mail for a
 *   request whose `emailStatus` is `failed`;
 * - `GET /api/quote-requests/export-csv` downloads the requests matching the list view's current
 *   filter as a formula-safe CSV (Q3). Every export is logged with the user ID and row count only.
 * Editors (and everyone else) get 403 from both: the check is here, on the server, not only in
 * the admin UI.
 */

const json = (body: Record<string, unknown>, status: number): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store' } })

function isAdminUser(req: PayloadRequest): boolean {
  const user = req.user as { role?: string } | null | undefined
  return user?.role === 'admin'
}

function readRequestId(req: PayloadRequest): number | null {
  const raw = req.routeParams?.id
  if (typeof raw !== 'string' || !/^\d+$/.test(raw)) {
    return null
  }
  const id = Number(raw)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

export const resendQuoteNotificationEndpoint: Endpoint = {
  path: '/:id/resend-notification',
  method: 'post',
  handler: async (req) => {
    if (!isAdminUser(req)) {
      return json({ message: 'Forbidden' }, 403)
    }
    const id = readRequestId(req)
    if (id === null) {
      return json({ message: 'Invalid request ID' }, 400)
    }
    const queueNotification = async (): Promise<void> => {
      await req.payload.jobs.queue({
        task: 'notifyQuoteRequest',
        input: { quoteRequestId: id },
        queue: 'default',
        overrideAccess: true,
      })
    }
    const claimed = await claimFailedQuoteForResend(req.payload, id)
    if (!claimed) {
      // P2-T10 §9: a `pending` request whose job never queued is re-sent too. The check and the
      // queue run under the request's row lock, so two clicks cannot queue two jobs.
      let queuedUnqueued: boolean
      try {
        queuedUnqueued = await queueUnqueuedPendingQuote(
          req.payload,
          id,
          new Date(),
          queueNotification,
        )
      } catch {
        req.payload.logger.error(
          { quoteRequestId: id },
          'quote notification resend could not be queued',
        )
        return json({ message: 'The resend could not be queued' }, 500)
      }
      if (!queuedUnqueued) {
        // Sent, gone, or a job will still send it: nothing is queued, so nothing can double-send.
        return json(
          { message: 'Only a request whose notification failed or never queued can be resent' },
          409,
        )
      }
      req.payload.logger.info(
        { quoteRequestId: id, userId: req.user?.id },
        'quote notification resend queued (the first job never queued)',
      )
      return json({ queued: true }, 202)
    }
    try {
      await queueNotification()
    } catch {
      await restoreFailedQuoteAfterResendError(req.payload, id)
      req.payload.logger.error(
        { quoteRequestId: id },
        'quote notification resend could not be queued',
      )
      return json({ message: 'The resend could not be queued' }, 500)
    }
    req.payload.logger.info(
      { quoteRequestId: id, userId: req.user?.id },
      'quote notification resend queued',
    )
    return json({ queued: true }, 202)
  },
}

const SEARCH_FIELDS = ['name', 'company', 'email', 'phone'] as const

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** The list view's filter (`where[...]`) plus its search box (`search`), as one `Where`. */
export function exportWhereFromQuery(query: Record<string, unknown>): Where {
  const clauses: Where[] = []
  if (isPlainObject(query.where)) {
    clauses.push(query.where as Where)
  }
  const search = typeof query.search === 'string' ? query.search.trim() : ''
  if (search) {
    clauses.push({ or: SEARCH_FIELDS.map((field) => ({ [field]: { like: search } })) })
  }
  if (clauses.length === 0) {
    return {}
  }
  return clauses.length === 1 ? (clauses[0] ?? {}) : { and: clauses }
}

export const exportQuoteRequestsCsvEndpoint: Endpoint = {
  path: '/export-csv',
  method: 'get',
  handler: async (req) => {
    if (!isAdminUser(req)) {
      return json({ message: 'Forbidden' }, 403)
    }
    const where = exportWhereFromQuery(req.query)
    // Runs as the logged-in admin with normal access rules (overrideAccess: false). P2-T10 §12: at
    // most QUOTE_CSV_MAX_ROWS rows, newest first, so one click cannot load the whole table.
    const result = await req.payload.find({
      collection: 'quote-requests',
      where,
      depth: 1,
      limit: QUOTE_CSV_MAX_ROWS,
      pagination: true,
      sort: '-createdAt',
      overrideAccess: false,
      user: req.user,
      req,
    })
    const truncated = result.totalDocs > result.docs.length
    const language = req.i18n.language === 'ar' ? 'ar' : 'en'
    const csv = quoteRequestsToCsv(result.docs, language)
    req.payload.logger.info(
      { userId: req.user?.id, rows: result.docs.length, truncated, at: new Date().toISOString() },
      'quote-requests CSV export',
    )
    const day = new Date().toISOString().slice(0, 10)
    const filename = truncated
      ? `quote-requests-${day}-newest-${String(QUOTE_CSV_MAX_ROWS)}.csv`
      : `quote-requests-${day}.csv`
    return new Response(csv, {
      status: 200,
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="${filename}"`,
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'X-Export-Row-Cap': String(QUOTE_CSV_MAX_ROWS),
        'X-Export-Truncated': truncated ? 'true' : 'false',
      },
    })
  },
}

/**
 * P2-T10 §13 — `GET /api/quote-requests/retention-preview` (admin only): how many requests the
 * next retention run would delete (older than 24 months), shown next to the switch in site
 * settings. Counts only; no request data is returned.
 */
export const retentionPreviewEndpoint: Endpoint = {
  path: '/retention-preview',
  method: 'get',
  handler: async (req) => {
    if (!isAdminUser(req)) {
      return json({ message: 'Forbidden' }, 403)
    }
    const cutoff = quoteRetentionCutoff(new Date())
    const { totalDocs } = await req.payload.count({
      collection: 'quote-requests',
      where: { createdAt: { less_than: cutoff.toISOString() } },
      overrideAccess: false,
      user: req.user,
      req,
    })
    return json(
      { olderThanCutoff: totalDocs, cutoff: cutoff.toISOString(), months: QUOTE_RETENTION_MONTHS },
      200,
    )
  },
}

export const quoteRequestEndpoints: Endpoint[] = [
  exportQuoteRequestsCsvEndpoint,
  retentionPreviewEndpoint,
  resendQuoteNotificationEndpoint,
]
