import crypto from 'node:crypto'

import { getPayload, type Payload } from 'payload'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { assertTestDatabaseIsolation } from './_helpers/testDbIsolation'

process.env.DATABASE_URL = assertTestDatabaseIsolation()
process.env.PAYLOAD_SECRET = 'test_payload_secret_with_at_least_forty_eight_random_bytes_1234567890'
process.env.IP_HASH_SALT = 'test_ip_hash_salt_with_at_least_forty_eight_random_bytes_1234567890ab'
process.env.SERVER_URL = 'http://localhost:3000'
const JOBS_CRON_SECRET = crypto.randomBytes(48).toString('base64url')
process.env.JOBS_CRON_SECRET = JOBS_CRON_SECRET

type RouteHandler = (
  request: Request,
  context: { params: Promise<{ slug: string[] }> },
) => Promise<Response>

/**
 * R-5 §2: a scheduled publish must run where revalidation reaches the Next cache, i.e. through
 * `GET /api/payload-jobs/run` (a Next route handler), called by a server cron with JOBS_CRON_SECRET.
 * This suite proves the cron path runs a due schedulePublish job and refuses anyone without the
 * secret or an admin session. That the published page then refreshes is checked on a running build.
 */
describe('R-5 §2 — scheduled publish through the cron run endpoint', { shuffle: false }, () => {
  let payload: Payload
  let restGet: RouteHandler
  let adminId = 0
  let serviceId = 0

  async function run(authorization?: string): Promise<number> {
    const headers = new Headers({ Origin: 'http://localhost:3000' })
    if (authorization) {
      headers.set('Authorization', authorization)
    }
    const response = await restGet(
      new Request('http://localhost:3000/api/payload-jobs/run?queue=default', { headers }),
      { params: Promise.resolve({ slug: ['payload-jobs', 'run'] }) },
    )
    return response.status
  }

  async function status(): Promise<unknown> {
    const doc = await payload.findByID({
      collection: 'services',
      id: serviceId,
      depth: 0,
      draft: false,
      overrideAccess: true,
    })
    return doc._status
  }

  beforeAll(async () => {
    const configModule = await import('../../src/payload.config')
    const routesModule = await import('@payloadcms/next/routes')
    restGet = routesModule.REST_GET(configModule.default)
    payload = await getPayload({ config: configModule.default })
    await payload.db.migrateFresh({ forceAcceptWarning: true })

    const admin = await payload.create({
      collection: 'users',
      data: {
        name: 'R-5 Admin',
        email: 'admin-r5@aljazira.co',
        password: crypto.randomBytes(24).toString('base64url'),
        role: 'admin',
      },
      overrideAccess: true,
    })
    adminId = admin.id

    const service = await payload.create({
      collection: 'services',
      draft: true,
      locale: 'en',
      data: {
        title: 'Scheduled Service',
        slug: 'r5-scheduled-service',
        tier: 'main',
        icon: 'mep',
        shortDescription: 'Published by a scheduled job.',
        order: 1,
        _status: 'draft',
      },
      overrideAccess: true,
    })
    serviceId = service.id

    await payload.jobs.queue({
      task: 'schedulePublish',
      input: {
        type: 'publish',
        doc: { relationTo: 'services', value: serviceId },
        user: { relationTo: 'users', value: adminId },
      },
      waitUntil: new Date(Date.now() - 1000),
      queue: 'default',
    })
  }, 120_000)

  afterAll(async () => {
    await payload.destroy()
  })

  it('refuses to run jobs without the secret or with a wrong one, and nothing is published', async () => {
    expect(await run()).not.toBe(200)
    expect(await run('Bearer wrong-secret')).not.toBe(200)
    expect(await run(`Basic ${JOBS_CRON_SECRET}`)).not.toBe(200)
    expect(await status()).toBe('draft')
  })

  it('runs the due schedulePublish job for the cron that presents JOBS_CRON_SECRET', async () => {
    expect(await run(`Bearer ${JOBS_CRON_SECRET}`)).toBe(200)
    expect(await status()).toBe('published')
  })

  it('runs a due scheduled unpublish the same way', async () => {
    await payload.jobs.queue({
      task: 'schedulePublish',
      input: {
        type: 'unpublish',
        doc: { relationTo: 'services', value: serviceId },
        user: { relationTo: 'users', value: adminId },
      },
      waitUntil: new Date(Date.now() - 1000),
      queue: 'default',
    })
    expect(await run('Bearer wrong-secret')).not.toBe(200)
    expect(await status()).toBe('published')
    expect(await run(`Bearer ${JOBS_CRON_SECRET}`)).toBe(200)
    expect(await status()).toBe('draft')
  })
})
