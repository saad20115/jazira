import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, getPayload, type Payload, type PayloadRequest } from 'payload'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

/** The CSV row cap is lowered so the cap can be seen with a handful of requests. */
vi.mock('../../src/admin/quoteExport', () => ({ QUOTE_CSV_MAX_ROWS: 2 }))

/** The SMTP side is replaced by a recorder; Payload, the jobs runner and Postgres are real. */
const smtp = vi.hoisted(() => ({ sent: [] as { to: string; subject: string }[] }))

vi.mock('../../src/security/emailAdapter', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/security/emailAdapter')>()
  return {
    ...original,
    sendEmailAndWait: (_payload: object, message: { to: string; subject: string }) => {
      smtp.sent.push({ to: message.to, subject: message.subject })
      return Promise.resolve()
    },
  }
})

import {
  loadDashboardData,
  quoteStatusWhere,
  quoteWindowStart,
  whereToQueryString,
} from '../../src/admin/dashboardData'
import { createPublicQuoteRequest } from '../../src/lib/cms/client'

type RouteHandler = (
  request: Request,
  context: { params: Promise<{ slug: string[] }> },
) => Promise<Response>

const SALES_INBOX = 'sales-inbox-p2t10@example.test'

let payload: Payload
const routes: Partial<Record<'GET' | 'POST' | 'PATCH', RouteHandler>> = {}
let adminToken = ''
let editorToken = ''
let adminUser: Record<string, unknown> = {}
let editorUser: Record<string, unknown> = {}
let serviceId = 0

async function callApi(
  method: 'GET' | 'POST' | 'PATCH',
  slugPath: string[],
  options: { token?: string; search?: string; body?: unknown } = {},
): Promise<Response> {
  const headers = new Headers({ Origin: 'http://localhost:3000' })
  if (options.token) headers.set('Authorization', `JWT ${options.token}`)
  if (options.body !== undefined) headers.set('Content-Type', 'application/json')
  const url = `http://localhost:3000/api/${slugPath.join('/')}${options.search ?? ''}`
  const request = new Request(url, {
    method,
    headers,
    ...(options.body === undefined ? {} : { body: JSON.stringify(options.body) }),
  })
  const handler = routes[method]
  if (!handler) throw new Error(`no ${method} route`)
  return handler(request, { params: Promise.resolve({ slug: slugPath }) })
}

function db(): { execute: (query: ReturnType<typeof sql>) => Promise<unknown> } {
  return (
    payload.db as unknown as {
      drizzle: { execute: (query: ReturnType<typeof sql>) => Promise<unknown> }
    }
  ).drizzle
}

async function backdate(id: number, interval: string): Promise<void> {
  await db().execute(
    sql`UPDATE "quote_requests" SET "created_at" = now() - ${interval}::interval WHERE "id" = ${id}`,
  )
}

async function staffReq(user: Record<string, unknown> | null): Promise<PayloadRequest> {
  return createLocalReq(
    user
      ? { user: { ...user, collection: 'users' } as unknown as NonNullable<PayloadRequest['user']> }
      : {},
    payload,
  )
}

async function newRequest(overrides: Record<string, unknown> = {}): Promise<number> {
  const { id } = await createPublicQuoteRequest({
    name: 'P2T10 Visitor',
    email: 'p2t10-visitor@example.test',
    phone: '+966573534185',
    consent: true,
    locale: 'en',
    ...overrides,
  })
  return id
}

async function readRequest(id: number) {
  return payload.findByID({ collection: 'quote-requests', id, overrideAccess: true, depth: 0 })
}

async function runJobs(): Promise<void> {
  await payload.jobs.run({ queue: 'default', limit: 20, overrideAccess: true, silent: true })
}

describe('P2-T10 integration — dashboard fixes', { shuffle: false }, () => {
  beforeAll(async () => {
    process.env.SALES_INBOX = SALES_INBOX
    const tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'aljazira-p2t10-'))
    process.env.MEDIA_DIR = path.join(tmpBase, 'media')
    process.env.VIDEOS_DIR = path.join(tmpBase, 'videos')
    process.env.UPLOAD_TMP_DIR = path.join(tmpBase, 'tmp')
    for (const dir of [process.env.MEDIA_DIR, process.env.VIDEOS_DIR, process.env.UPLOAD_TMP_DIR]) {
      await fs.mkdir(dir, { recursive: true })
    }
    const configModule = await import('../../src/payload.config')
    const routesModule = await import('@payloadcms/next/routes')
    const { assertTestDatabaseIsolation, generateEphemeralTestPassword } =
      await import('./_helpers/testDbIsolation')
    assertTestDatabaseIsolation()
    routes.GET = routesModule.REST_GET(configModule.default)
    routes.POST = routesModule.REST_POST(configModule.default)
    routes.PATCH = routesModule.REST_PATCH(configModule.default)
    payload = await getPayload({ config: configModule.default })
    await payload.db.migrateFresh({ forceAcceptWarning: true })

    for (const role of ['admin', 'editor'] as const) {
      const email = `${role}-p2t10@aljazira.co`
      const password = generateEphemeralTestPassword(`p2t10${role}`)
      const created = await payload.create({
        collection: 'users',
        data: { name: `P2-T10 ${role}`, email, password, role },
        overrideAccess: true,
      })
      const login = await payload.login({ collection: 'users', data: { email, password } })
      if (role === 'admin') {
        adminToken = login.token ?? ''
        adminUser = created as unknown as Record<string, unknown>
      } else {
        editorToken = login.token ?? ''
        editorUser = created as unknown as Record<string, unknown>
      }
    }

    const service = await payload.create({
      collection: 'services',
      draft: false,
      locale: 'en',
      data: {
        title: 'P2T10 Integrated MEP Works',
        slug: 'p2t10-integrated-mep-works',
        tier: 'main',
        icon: 'mep',
        shortDescription: 'Execution of all HVAC, electrical, and plumbing systems.',
        order: 1,
        _status: 'published',
      },
      context: { disableRevalidate: true },
      overrideAccess: true,
    })
    serviceId = service.id
  }, 180_000)

  beforeEach(() => {
    smtp.sent.length = 0
  })

  afterAll(async () => {
    for (const dir of [process.env.MEDIA_DIR, process.env.VIDEOS_DIR, process.env.UPLOAD_TMP_DIR]) {
      await fs.rm(dir ?? '', { recursive: true, force: true })
    }
  }, 60_000)

  it('§1 staff see the number of waiting scheduled publishes; the job queue stays closed to the API', async () => {
    const future = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    const doc = { relationTo: 'services', value: serviceId }
    const waiting = await payload.create({
      collection: 'payload-jobs',
      data: { taskSlug: 'schedulePublish', input: { type: 'publish', doc }, waitUntil: future },
      overrideAccess: true,
    })
    const done = await payload.create({
      collection: 'payload-jobs',
      data: {
        taskSlug: 'schedulePublish',
        input: { type: 'publish', doc },
        completedAt: new Date().toISOString(),
      },
      overrideAccess: true,
    })
    try {
      for (const user of [editorUser, adminUser]) {
        const data = await loadDashboardData(await staffReq(user))
        expect(data.scheduledPublishes).toBe(1)
      }
      expect((await loadDashboardData(await staffReq(null))).scheduledPublishes).toBeNull()

      for (const token of [editorToken, adminToken]) {
        const listed = await callApi('GET', ['payload-jobs'], { token })
        expect(listed.status).toBe(403)
      }
    } finally {
      await payload.delete({
        collection: 'payload-jobs',
        where: { id: { in: [waiting.id, done.id] } },
        overrideAccess: true,
      })
    }
  })

  it('§2 a published document with newer unpublished edits counts as a draft', async () => {
    const before = await loadDashboardData(await staffReq(editorUser))
    expect(before.drafts?.collections.find((entry) => entry.slug === 'services')?.count).toBe(0)

    await payload.update({
      collection: 'services',
      id: serviceId,
      locale: 'en',
      draft: true,
      data: { shortDescription: 'An edit that is not published yet.' },
      context: { disableRevalidate: true },
      overrideAccess: true,
    })
    const published = await payload.findByID({
      collection: 'services',
      id: serviceId,
      depth: 0,
      overrideAccess: true,
    })
    expect(published._status).toBe('published')

    const after = await loadDashboardData(await staffReq(editorUser))
    expect(after.drafts?.collections.find((entry) => entry.slug === 'services')?.count).toBe(1)

    // The card's link opens the list with the same filter: the list (latest versions) shows it.
    const listed = await callApi('GET', ['services'], {
      token: editorToken,
      search: `?draft=true&depth=0&${whereToQueryString({ _status: { equals: 'draft' } })}`,
    })
    expect(listed.status).toBe(200)
    expect(((await listed.json()) as { totalDocs: number }).totalDocs).toBe(1)
  })

  it('§3 a card number equals the total of the list its link opens', async () => {
    await newRequest({ name: 'P2T10 Recent New' })
    const old = await newRequest({ name: 'P2T10 Old New' })
    await backdate(old, '10 days')

    const now = new Date()
    const data = await loadDashboardData(await staffReq(adminUser), now)
    expect(data.quotes).not.toBeNull()
    const since = data.quotes?.since ?? ''
    expect(since).toBe(quoteWindowStart(now))

    const linked = await callApi('GET', ['quote-requests'], {
      token: adminToken,
      search: `?depth=0&limit=1&${whereToQueryString(quoteStatusWhere('new', since))}`,
    })
    const linkedTotal = ((await linked.json()) as { totalDocs: number }).totalDocs
    expect(linkedTotal).toBe(data.quotes?.new)

    const unwindowed = await callApi('GET', ['quote-requests'], {
      token: adminToken,
      search: '?depth=0&limit=1&where[status][equals]=new',
    })
    expect(((await unwindowed.json()) as { totalDocs: number }).totalDocs).toBe(linkedTotal + 1)
  })

  it('§7 a body pasted from Word (tab, underline) autosaves and publishes', async () => {
    const pasted = {
      root: {
        type: 'root',
        direction: 'ltr',
        format: '',
        indent: 0,
        version: 1,
        children: [
          {
            type: 'paragraph',
            direction: 'ltr',
            format: '',
            indent: 0,
            version: 1,
            children: [
              {
                type: 'text',
                text: 'Scope',
                format: 9,
                detail: 0,
                mode: 'normal',
                style: '',
                version: 1,
              },
              {
                type: 'tab',
                text: '\t',
                format: 0,
                detail: 2,
                mode: 'normal',
                style: '',
                version: 1,
              },
              {
                type: 'text',
                text: 'HVAC',
                format: 8,
                detail: 0,
                mode: 'normal',
                style: '',
                version: 1,
              },
            ],
          },
        ],
      },
    }
    const autosave = await callApi('PATCH', ['services', String(serviceId)], {
      token: editorToken,
      search: '?locale=en&draft=true&autosave=true',
      body: { body: pasted, _status: 'draft' },
    })
    expect(autosave.status).toBe(200)

    const publish = await callApi('PATCH', ['services', String(serviceId)], {
      token: editorToken,
      search: '?locale=en',
      body: { body: pasted, _status: 'published' },
    })
    expect(publish.status).toBe(200)

    const stored = await payload.findByID({
      collection: 'services',
      id: serviceId,
      locale: 'en',
      depth: 0,
      overrideAccess: true,
    })
    const paragraph = (stored.body as typeof pasted | null | undefined)?.root.children[0]
    expect(paragraph?.children.map((child) => [child.type, child.text, child.format])).toEqual([
      ['text', 'Scope', 1],
      ['text', ' ', 0],
      ['text', 'HVAC', 0],
    ])
  })

  it('§8 an item can be duplicated twice (services, brands, materials)', async () => {
    const editor = { ...editorUser, collection: 'users' } as unknown as PayloadRequest['user']
    const original = await payload.findByID({
      collection: 'services',
      id: serviceId,
      depth: 0,
      overrideAccess: true,
    })
    const firstService = await payload.duplicate({
      collection: 'services',
      id: serviceId,
      draft: true,
      context: { disableRevalidate: true },
      overrideAccess: false,
      user: editor,
    })
    const secondService = await payload.duplicate({
      collection: 'services',
      id: serviceId,
      draft: true,
      context: { disableRevalidate: true },
      overrideAccess: false,
      user: editor,
    })
    expect(new Set([original.slug, firstService.slug, secondService.slug]).size).toBe(3)

    const brand = await payload.create({
      collection: 'brands',
      locale: 'en',
      data: { name: 'P2T10 Brand', origin: 'Japan', showInMarquee: false, order: 1 },
      context: { disableRevalidate: true },
      overrideAccess: true,
    })
    const brandCopies = []
    for (let copy = 0; copy < 2; copy += 1) {
      brandCopies.push(
        await payload.duplicate({
          collection: 'brands',
          id: brand.id,
          context: { disableRevalidate: true },
          overrideAccess: false,
          user: editor,
        }),
      )
    }
    expect(brandCopies.map((copy) => copy.name)).toEqual([
      'P2T10 Brand - Copy',
      'P2T10 Brand - Copy 2',
    ])

    const material = await payload.create({
      collection: 'materials',
      locale: 'en',
      data: {
        itemNo: 7,
        system: 'electrical',
        description: 'P2T10 cable tray',
        brands: [brand.id],
      },
      context: { disableRevalidate: true },
      overrideAccess: true,
    })
    const materialCopies = []
    for (let copy = 0; copy < 2; copy += 1) {
      materialCopies.push(
        await payload.duplicate({
          collection: 'materials',
          id: material.id,
          context: { disableRevalidate: true },
          overrideAccess: false,
          user: editor,
        }),
      )
    }
    expect(materialCopies.map((copy) => copy.itemNo)).toEqual([8, 9])
  })

  it('§9 a request whose e-mail job never queued can be re-sent once; a waiting job cannot', async () => {
    const queueSpy = vi
      .spyOn(payload.jobs, 'queue')
      .mockRejectedValueOnce(new Error('the job queue is down'))
    const unqueued = await newRequest({ name: 'P2T10 Never Queued' })
    queueSpy.mockRestore()
    expect(await readRequest(unqueued)).toMatchObject({ emailStatus: 'pending' })

    const resend = (id: number, token?: string) =>
      callApi('POST', ['quote-requests', String(id), 'resend-notification'], { token })

    // Too fresh: the first queue may still be on its way.
    expect((await resend(unqueued, adminToken)).status).toBe(409)
    await backdate(unqueued, '10 minutes')
    expect((await resend(unqueued, editorToken)).status).toBe(403)

    const [first, second] = await Promise.all([
      resend(unqueued, adminToken),
      resend(unqueued, adminToken),
    ])
    expect([first.status, second.status].sort()).toEqual([202, 409])

    // A pending request whose job is waiting to run is not re-sent (no double e-mail).
    const queued = await newRequest({ name: 'P2T10 Queued' })
    await backdate(queued, '10 minutes')
    expect((await resend(queued, adminToken)).status).toBe(409)

    await runJobs()
    await runJobs()
    expect(await readRequest(unqueued)).toMatchObject({ emailStatus: 'sent', emailAttempts: 1 })
    expect(await readRequest(queued)).toMatchObject({ emailStatus: 'sent', emailAttempts: 1 })
    const sentFor = (id: number) =>
      smtp.sent.filter((message) => message.subject.includes(`#${String(id)} `))
    expect(sentFor(unqueued)).toHaveLength(1)
    expect(sentFor(queued)).toHaveLength(1)
    expect(smtp.sent.every((message) => message.to === SALES_INBOX)).toBe(true)
  })

  it('§11 a phone typed the local way finds the E.164 record (list, search and export)', async () => {
    const id = await newRequest({ name: 'P2T10 Phone', phone: '0571112233' })
    expect((await readRequest(id)).phone).toBe('+966571112233')

    const listed = await callApi('GET', ['quote-requests'], {
      token: adminToken,
      search: '?depth=0&where[or][0][name][like]=0571112233&where[or][1][phone][like]=0571112233',
    })
    const body = (await listed.json()) as { docs: { id: number }[] }
    expect(body.docs.map((doc) => doc.id)).toEqual([id])

    const spaced = await callApi('GET', ['quote-requests'], {
      token: adminToken,
      search: `?depth=0&where[phone][like]=${encodeURIComponent('057 111 2233')}`,
    })
    expect(((await spaced.json()) as { docs: { id: number }[] }).docs.map((doc) => doc.id)).toEqual(
      [id],
    )

    const exported = await callApi('GET', ['quote-requests', 'export-csv'], {
      token: adminToken,
      search: '?search=0571112233',
    })
    expect(await exported.text()).toContain('P2T10 Phone')
  })

  it('§12 the CSV export stops at the row cap (newest first) and says so', async () => {
    const all = await payload.find({
      collection: 'quote-requests',
      depth: 0,
      limit: 0,
      pagination: false,
      sort: '-createdAt',
      overrideAccess: true,
    })
    expect(all.docs.length).toBeGreaterThan(2)
    const response = await callApi('GET', ['quote-requests', 'export-csv'], { token: adminToken })
    expect(response.status).toBe(200)
    expect(response.headers.get('x-export-truncated')).toBe('true')
    expect(response.headers.get('x-export-row-cap')).toBe('2')
    expect(response.headers.get('content-disposition')).toContain('-newest-2.csv')
    const rows = (await response.text()).slice(1).split('\r\n').filter(Boolean)
    expect(rows).toHaveLength(3) // header + 2
    const newestIds = all.docs.slice(0, 2).map((doc) => `"${String(doc.id)}"`)
    expect(rows.slice(1).map((row) => row.split(',')[0])).toEqual(newestIds)
  })

  it('§13 the retention preview counts the requests the next run would delete (admin only)', async () => {
    const old = await newRequest({ name: 'P2T10 Very Old' })
    await backdate(old, '25 months')

    const byEditor = await callApi('GET', ['quote-requests', 'retention-preview'], {
      token: editorToken,
    })
    expect(byEditor.status).toBe(403)
    const anonymous = await callApi('GET', ['quote-requests', 'retention-preview'])
    expect(anonymous.status).toBe(403)

    const byAdmin = await callApi('GET', ['quote-requests', 'retention-preview'], {
      token: adminToken,
    })
    expect(byAdmin.status).toBe(200)
    const body = (await byAdmin.json()) as { olderThanCutoff: number; months: number }
    expect(body).toMatchObject({ olderThanCutoff: 1, months: 24 })
    expect(JSON.stringify(body)).not.toContain('P2T10 Very Old')
  })
})
