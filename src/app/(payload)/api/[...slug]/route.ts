/* THIS FILE WAS GENERATED AUTOMATICALLY BY PAYLOAD. */
/* R-3 / V-R3-1: the handlers that can save content are wrapped in `withCmsCacheEpochsAfterCommit`
   (src/lib/cms/cacheEpochs.ts). Keep the wrapper if Payload regenerates this file. */
import config from '@payload-config'
import '@payloadcms/next/css'
import {
  REST_DELETE,
  REST_GET,
  REST_OPTIONS,
  REST_PATCH,
  REST_POST,
  REST_PUT,
} from '@payloadcms/next/routes'

import { withCmsCacheEpochsAfterCommit } from '@/lib/cms/cacheEpochs'

// GET is wrapped too: `/api/payload-jobs/run` runs scheduled publishes inside a GET.
export const GET = withCmsCacheEpochsAfterCommit(REST_GET(config))
export const POST = withCmsCacheEpochsAfterCommit(REST_POST(config))
export const DELETE = withCmsCacheEpochsAfterCommit(REST_DELETE(config))
export const PATCH = withCmsCacheEpochsAfterCommit(REST_PATCH(config))
export const PUT = withCmsCacheEpochsAfterCommit(REST_PUT(config))
export const OPTIONS = REST_OPTIONS(config)
