/**
 * P2-T10 §9 — when the dashboard offers "Resend notification" for a quote request. A pure module:
 * the client button and the server check share it.
 *
 * - `failed`: every attempt failed; the admin may resend.
 * - `pending` for longer than `UNQUEUED_PENDING_GRACE_MS`: the job may never have been queued (the
 *   public handler keeps the request and only logs a failed queue). The button is offered; the
 *   server makes the final call under a row lock and refuses while a job is still waiting to run.
 *
 * The public handler saves a request and queues its job a moment later; the margin keeps a resend
 * from racing that first queue.
 */
export const UNQUEUED_PENDING_GRACE_MS = 5 * 60 * 1000

export function isPastUnqueuedGrace(createdAt: unknown, now: Date): boolean {
  if (typeof createdAt !== 'string' && !(createdAt instanceof Date)) {
    return false
  }
  const created = new Date(createdAt).getTime()
  return Number.isFinite(created) && now.getTime() - created > UNQUEUED_PENDING_GRACE_MS
}

export type ResendOffer = 'failed' | 'never-queued' | null

export function resendOffer(emailStatus: unknown, createdAt: unknown, now: Date): ResendOffer {
  if (emailStatus === 'failed') {
    return 'failed'
  }
  if (emailStatus === 'pending' && isPastUnqueuedGrace(createdAt, now)) {
    return 'never-queued'
  }
  return null
}
