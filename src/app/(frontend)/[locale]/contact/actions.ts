'use server'

import { env } from '@/env'

import { issueQuoteStartToken } from './quote-handler'

/**
 * P5-T1 — the quote form's server action: the signed "form opened at" token.
 *
 * P5-T4: the submission itself moved to the route handler `POST /api/quote-form`
 * (`src/app/api/quote-form/route.ts`), because it now carries up to 3 files. A server action's
 * body limit (`experimental.serverActions.bodySizeLimit`) is one setting for every action on the
 * site; the route keeps its own cap and checks the request Origin itself.
 */

/** Issues the signed "form opened at" token when the quote form mounts. */
export async function startQuoteFormAction(): Promise<string> {
  await Promise.resolve()
  return issueQuoteStartToken(Date.now(), env.PAYLOAD_SECRET)
}
