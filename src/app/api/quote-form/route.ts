import { handleQuoteFormRequest } from '@/app/(frontend)/[locale]/contact/quote-form-request'
import { verifyTurnstileToken } from '@/app/(frontend)/[locale]/contact/turnstile'
import { env } from '@/env'
import {
  createPublicQuoteRequest,
  findRecentQuoteRequests,
  recordQuoteSubmissionAttempt,
} from '@/lib/cms/client'
import { hashIp } from '@/lib/ipHash'

/**
 * P5-T4 — the quote form's submission with its attachments. The checks, the order they run in,
 * and why this is a route handler with its own body cap rather than the server action, are in
 * `src/app/(frontend)/[locale]/contact/quote-form-request.ts`.
 */
export async function POST(request: Request): Promise<Response> {
  return handleQuoteFormRequest(request, {
    expectedOrigin: new URL(env.SERVER_URL).origin,
    hashIp,
    nowMs: Date.now(),
    signingKey: env.PAYLOAD_SECRET,
    turnstileEnabled: env.TURNSTILE_ENABLED,
    recordAttempt: recordQuoteSubmissionAttempt,
    saveRequest: createPublicQuoteRequest,
    verifyTurnstile: (token) => verifyTurnstileToken(token, env.TURNSTILE_SECRET_KEY),
    findRecentRequests: findRecentQuoteRequests,
  })
}
