import crypto from 'node:crypto'

import type { PayloadRequest } from 'payload'

import { isAdmin } from '../access/index'
import { env } from '../env'

/**
 * R-5 §2 (external review 2026-11-19): a scheduled publish or unpublish never refreshed the public
 * pages. `jobs.autoRun` runs jobs from a timer outside any request, where Next's `revalidateTag`
 * throws "static generation store missing" and the hook can only skip it. Jobs run through Payload's
 * `GET /api/payload-jobs/run` endpoint execute inside a Next route handler, where revalidation works.
 * A server cron calls that endpoint with `Authorization: Bearer <JOBS_CRON_SECRET>`; admins keep
 * access too. Queue and cancel stay admin-only.
 */
export function hasJobsCronSecret(
  req: Pick<PayloadRequest, 'headers'>,
  secret: string | undefined = env.JOBS_CRON_SECRET,
): boolean {
  if (!secret) {
    return false
  }
  const header = req.headers.get('authorization') ?? ''
  const presented = /^Bearer (\S+)$/.exec(header)?.[1]
  if (!presented) {
    return false
  }
  const presentedDigest = crypto.createHash('sha256').update(presented).digest()
  const secretDigest = crypto.createHash('sha256').update(secret).digest()
  return crypto.timingSafeEqual(presentedDigest, secretDigest)
}

export const canRunJobs = ({ req }: { req: PayloadRequest }): boolean =>
  isAdmin({ req }) === true || hasJobsCronSecret(req)
