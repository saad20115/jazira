import type { TaskConfig } from 'payload'

import { quoteAttachmentIdsOf } from '../collections/QuoteRequests'
import type { QuoteNotificationInput } from '../email/quoteNotification'
import { sendEmailAndWait } from '../security/emailAdapter'
import { withQuoteEmailStateLock } from './quoteEmailState'
import { QUOTE_NOTIFICATION_RETRIES, runQuoteNotification } from './quoteNotificationCore'

export const NOTIFY_QUOTE_REQUEST_TASK_SLUG = 'notifyQuoteRequest'

/**
 * P5-T2 §1 — the job queued after every saved quote request (P5-T1 queued it as a no-op). It
 * e-mails the P5-T1 template to `SALES_INBOX` only (Q1), retries with exponential backoff, and
 * is idempotent (Q2). The rules live in `quoteNotificationCore.ts`; this file wires them to
 * Payload, Postgres and the SMTP adapter.
 *
 * A failed attempt throws a sanitized error so the job runner schedules the retry; the runner
 * logs that error and the job input (the request ID only — no PII, D2).
 */
export const notifyQuoteRequestTask: TaskConfig<{
  input: { quoteRequestId: number }
  output: { handled: boolean; outcome: string }
}> = {
  slug: NOTIFY_QUOTE_REQUEST_TASK_SLUG,
  label: 'Notify the sales inbox about a quote request',
  inputSchema: [{ name: 'quoteRequestId', type: 'number', required: true }],
  outputSchema: [
    { name: 'handled', type: 'checkbox' },
    { name: 'outcome', type: 'text' },
  ],
  retries: QUOTE_NOTIFICATION_RETRIES,
  handler: async ({ input, job, req }) => {
    const { payload } = req
    const outcome = await runQuoteNotification(
      {
        loadRequest: async (id) => {
          // z6-allow-override-access: server-side job reading the customer fields of one request; nothing is returned to a client
          const doc = await payload.findByID({
            collection: 'quote-requests',
            id,
            depth: 0,
            disableErrors: true,
            overrideAccess: true,
          })
          if (!doc) {
            return null
          }
          // P5-T4 item 7: the e-mail lists the attachments by display name; files are never attached.
          const attachmentIds = quoteAttachmentIdsOf(doc.attachments)
          const attachmentNames: string[] = []
          if (attachmentIds.length > 0) {
            // z6-allow-override-access: server-side job reading the display names of one request's attachments; nothing is returned to a client
            const found = await payload.find({
              collection: 'quote-attachments',
              where: { id: { in: attachmentIds } },
              depth: 0,
              limit: attachmentIds.length,
              pagination: false,
              select: { originalName: true },
              overrideAccess: true,
            })
            const nameById = new Map(found.docs.map((file) => [file.id, file.originalName]))
            for (const attachmentId of attachmentIds) {
              const name = nameById.get(attachmentId)
              if (name) attachmentNames.push(name)
            }
          }
          const data: QuoteNotificationInput = {
            id: doc.id,
            name: doc.name,
            company: doc.company,
            email: doc.email,
            phone: doc.phone,
            preferredContact: doc.preferredContact,
            projectType: doc.projectType,
            projectStage: doc.projectStage,
            projectLocation: doc.projectLocation,
            servicesNeeded: doc.servicesNeeded,
            message: doc.message,
            locale: doc.locale,
            attachmentNames,
          }
          return data
        },
        withEmailStateLock: (id, fn) => withQuoteEmailStateLock(payload, id, fn),
        send: (message) =>
          sendEmailAndWait(payload, {
            to: message.to,
            subject: message.subject,
            html: message.html,
            text: message.text,
          }),
        salesInbox: process.env.SALES_INBOX,
        adminBaseUrl: payload.config.serverURL,
        secrets: [
          process.env.SMTP_USER,
          process.env.SMTP_PASS,
          process.env.SMTP_HOST,
          process.env.SALES_INBOX,
        ],
      },
      { quoteRequestId: input.quoteRequestId, attempt: (job.totalTried ?? 0) + 1 },
    )

    if (outcome.kind === 'failed-will-retry' || outcome.kind === 'failed-final') {
      throw new Error(
        `quote notification for request ${String(input.quoteRequestId)} failed: ${outcome.error}`,
      )
    }
    if (outcome.kind === 'missing') {
      payload.logger.info(
        { quoteRequestId: input.quoteRequestId },
        'quote notification skipped: the request no longer exists',
      )
    }
    return {
      output: {
        handled: outcome.kind === 'sent' || outcome.kind === 'already-sent',
        outcome: outcome.kind,
      },
    }
  },
}
