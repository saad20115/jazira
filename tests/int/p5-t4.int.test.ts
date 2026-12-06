import fs from 'fs/promises'
import os from 'os'
import path from 'path'
import { sql } from '@payloadcms/db-postgres'
import { createLocalReq, getPayload, type Payload } from 'payload'
import { renderToStaticMarkup } from 'react-dom/server'
import sharp from 'sharp'
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

/**
 * P5-T4 integration — quote form attachments against the real Payload, Postgres, REST routes,
 * the quote route `POST /api/quote-form` and the disk:
 * - item 1: private storage and access (no API create, staff-only read, admin-only delete,
 *   anonymous file URL refused, files outside `public/`);
 * - item 2: the type comes from the content, and the extension must agree;
 * - item 3: the server limits, all or nothing (no orphan file, no request without its files) and
 *   the route's own body cap;
 * - item 4: server-made stored names and sanitised display names;
 * - item 6: files deleted with their request, by an admin and by the retention job;
 * - item 9: a submission refused by the anti-abuse checks stores no file.
 *
 * Every module that reads `src/env.ts` is imported after the storage folders are pointed at a
 * temporary directory, so no test writes into the repository.
 */
type RestHandler = (
  request: Request,
  context: { params: Promise<{ slug: string[] }> },
) => Promise<Response>

const ORIGIN = 'http://localhost:3000'

let payload: Payload
let restGet: RestHandler
let restPost: RestHandler
let restPatch: RestHandler
let restDelete: RestHandler
let routePost: (request: Request) => Promise<Response>
let issueStartToken: (issuedAtMs: number, key: string) => string
let sanitizeDisplayName: (
  rawName: string,
  mime: 'application/pdf' | 'image/jpeg' | 'image/png',
) => string
let signingKey = ''
let attachmentsDir = ''
let tmpBase = ''
let adminToken = ''
let editorToken = ''

let pdfBytes: Uint8Array = new Uint8Array()
let pngBytes: Uint8Array = new Uint8Array()
let jpgBytes: Uint8Array = new Uint8Array()
const HTML_BYTES = new TextEncoder().encode('<!doctype html><html><script>alert(1)</script></html>')
const SVG_BYTES = new TextEncoder().encode(
  '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
)

/** A small, well-formed PDF: header, one empty page, cross-reference table and trailer. */
function makePdf(): Uint8Array {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((object, index) => {
    offsets.push(body.length)
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`
  })
  const xrefOffset = body.length
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  body += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xrefOffset)}\n%%EOF\n`
  return new TextEncoder().encode(body)
}

let sendSeq = 0

interface UploadFile {
  name: string
  data: Uint8Array
}

/** Sends the quote form to the route, as the browser does, from its own IP and e-mail. */
async function submit(
  files: readonly UploadFile[],
  overrides: Record<string, unknown> = {},
): Promise<{ status: number; json: unknown; email: string }> {
  sendSeq += 1
  const now = Date.now()
  const email = `p5t4-int-${String(sendSeq)}-${String(now)}@example.test`
  const body = new FormData()
  body.append(
    'payload',
    JSON.stringify({
      projectType: 'hotel-tower',
      projectStage: 'design',
      servicesNeeded: ['hvac'],
      projectLocation: 'makkah',
      name: 'P5T4 Int Visitor',
      company: '',
      phone: '+966 57 353 4185',
      email,
      preferredContact: 'email',
      message: '',
      consent: true,
      locale: 'en',
      sourcePage: '/en/contact',
      honeypot: '',
      startedAtMs: now - 10_000,
      startToken: issueStartToken(now - 10_000, signingKey),
      ...overrides,
    }),
  )
  for (const file of files) {
    body.append('attachments', new Blob([new Uint8Array(file.data)]), file.name)
  }
  const response = await routePost(
    new Request(`${ORIGIN}/api/quote-form`, {
      method: 'POST',
      body,
      headers: { Origin: ORIGIN, 'x-real-ip': `203.0.113.${String(sendSeq)}` },
    }),
  )
  return { status: response.status, json: await response.json(), email }
}

async function callApi(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  slugPath: string[],
  options: { token?: string; body?: BodyInit; contentType?: string } = {},
): Promise<Response> {
  const headers = new Headers({ Origin: ORIGIN })
  if (options.token) headers.set('Authorization', `JWT ${options.token}`)
  if (options.contentType) headers.set('Content-Type', options.contentType)
  const request = new Request(`${ORIGIN}/api/${slugPath.join('/')}`, {
    method,
    headers,
    body: options.body,
  })
  const context = { params: Promise.resolve({ slug: slugPath }) }
  const handler =
    method === 'GET'
      ? restGet
      : method === 'POST'
        ? restPost
        : method === 'PATCH'
          ? restPatch
          : restDelete
  return handler(request, context)
}

async function storedFiles(): Promise<string[]> {
  return (await fs.readdir(attachmentsDir)).sort()
}

async function counts(): Promise<{ requests: number; attachments: number; files: number }> {
  const requests = await payload.count({ collection: 'quote-requests', overrideAccess: true })
  const attachments = await payload.count({ collection: 'quote-attachments', overrideAccess: true })
  return {
    requests: requests.totalDocs,
    attachments: attachments.totalDocs,
    files: (await storedFiles()).length,
  }
}

async function requestByEmail(email: string) {
  const found = await payload.find({
    collection: 'quote-requests',
    where: { email: { equals: email } },
    depth: 0,
    overrideAccess: true,
  })
  expect(found.docs).toHaveLength(1)
  const doc = found.docs[0]
  return doc
}

async function attachmentsOf(email: string) {
  const request = await requestByEmail(email)
  const ids = (request.attachments ?? []).map((value) =>
    typeof value === 'number' ? value : value.id,
  )
  const docs = []
  for (const id of ids) {
    docs.push(await payload.findByID({ collection: 'quote-attachments', id, overrideAccess: true }))
  }
  return { request, docs }
}

const ATTACHMENTS_REFUSED = { ok: false, formError: 'attachments' }

describe('P5-T4 integration — quote form attachments', { shuffle: false }, () => {
  beforeAll(async () => {
    tmpBase = await fs.mkdtemp(path.join(os.tmpdir(), 'aljazira-p5t4-'))
    process.env.MEDIA_DIR = path.join(tmpBase, 'media')
    process.env.VIDEOS_DIR = path.join(tmpBase, 'videos')
    process.env.UPLOAD_TMP_DIR = path.join(tmpBase, 'tmp')
    process.env.QUOTE_ATTACHMENTS_DIR = path.join(tmpBase, 'quote-attachments')
    for (const dir of [
      process.env.MEDIA_DIR,
      process.env.VIDEOS_DIR,
      process.env.UPLOAD_TMP_DIR,
      process.env.QUOTE_ATTACHMENTS_DIR,
    ]) {
      await fs.mkdir(dir, { recursive: true })
    }
    attachmentsDir = process.env.QUOTE_ATTACHMENTS_DIR

    const configModule = await import('../../src/payload.config')
    const routesModule = await import('@payloadcms/next/routes')
    const { assertTestDatabaseIsolation } = await import('./_helpers/testDbIsolation')
    assertTestDatabaseIsolation()
    const envModule = await import('../../src/env')
    expect(envModule.env.QUOTE_ATTACHMENTS_DIR).toBe(attachmentsDir)
    signingKey = envModule.env.PAYLOAD_SECRET
    const handlerModule = await import('../../src/app/(frontend)/[locale]/contact/quote-handler')
    issueStartToken = handlerModule.issueQuoteStartToken
    const schemaModule = await import('../../src/lib/quote/schema')
    sanitizeDisplayName = schemaModule.sanitizeQuoteAttachmentDisplayName
    const routeModule = await import('../../src/app/api/quote-form/route')
    routePost = routeModule.POST

    restGet = routesModule.REST_GET(configModule.default)
    restPost = routesModule.REST_POST(configModule.default)
    restPatch = routesModule.REST_PATCH(configModule.default)
    restDelete = routesModule.REST_DELETE(configModule.default)
    payload = await getPayload({ config: configModule.default })
    await payload.db.migrateFresh({ forceAcceptWarning: true })

    for (const [role, email, password] of [
      ['admin', 'admin-p5t4@aljazira.co', 'Str0ng!Admin#Pass2026$P5t4'],
      ['editor', 'editor-p5t4@aljazira.co', 'Str0ng!Editor#Pass2026$P5t4'],
    ] as const) {
      await payload.create({
        collection: 'users',
        data: { name: `P5-T4 ${role}`, email, password, role },
        overrideAccess: true,
      })
      const login = await payload.login({ collection: 'users', data: { email, password } })
      if (role === 'admin') adminToken = login.token ?? ''
      else editorToken = login.token ?? ''
    }

    const image = () =>
      sharp({ create: { width: 16, height: 16, channels: 3, background: '#c8a24a' } })
    pdfBytes = makePdf()
    pngBytes = new Uint8Array(await image().png().toBuffer())
    jpgBytes = new Uint8Array(await image().jpeg().toBuffer())
  }, 120_000)

  beforeEach(() => {
    vi.restoreAllMocks()
  })

  afterAll(async () => {
    await fs.rm(tmpBase, { recursive: true, force: true })
  }, 60_000)

  describe('item 1 — private storage', () => {
    it('one PDF and two images are stored with the request, in the private folder and not under public/', async () => {
      const sent = await submit([
        { name: 'Floor plan.pdf', data: pdfBytes },
        { name: 'site photo.png', data: pngBytes },
        { name: 'riser.jpg', data: jpgBytes },
      ])
      expect(sent.status).toBe(200)
      expect(sent.json).toEqual({ ok: true })
      const { docs } = await attachmentsOf(sent.email)
      expect(docs.map((doc) => doc.originalName)).toEqual([
        'Floor plan.pdf',
        'site photo.png',
        'riser.jpg',
      ])
      expect(docs.map((doc) => doc.mimeType)).toEqual([
        'application/pdf',
        'image/png',
        'image/jpeg',
      ])
      const files = await storedFiles()
      for (const doc of docs) {
        expect(files).toContain(doc.filename)
        const onDisk = await fs.readFile(path.join(attachmentsDir, doc.filename ?? ''))
        expect(onDisk.length).toBe(doc.filesize)
      }
      // Outside public/ (on another drive, or reached only by going up from it).
      const fromPublic = path.relative(path.resolve('public'), attachmentsDir)
      expect(fromPublic.startsWith('..') || path.isAbsolute(fromPublic)).toBe(true)
      // The file is not served from the public site: only the access-checked API route has it.
      const publicFiles = await fs.readdir(path.resolve('public'), { recursive: true })
      for (const doc of docs) expect(publicFiles.join('\n')).not.toContain(doc.filename)
    })

    it('nobody creates through the API: anonymous and admin REST creates are refused and store nothing', async () => {
      const before = await counts()
      for (const token of [undefined, editorToken, adminToken]) {
        const body = new FormData()
        body.append('file', new Blob([new Uint8Array(pdfBytes)]), 'direct.pdf')
        body.append('_payload', JSON.stringify({ originalName: 'direct.pdf' }))
        const response = await callApi('POST', ['quote-attachments'], { token, body })
        expect(response.status).toBe(403)
      }
      expect(await counts()).toEqual(before)
    })

    it('staff read and download with safe headers; anonymous gets 401/403/404 and never the file', async () => {
      const sent = await submit([{ name: 'Download me.pdf', data: pdfBytes }])
      expect(sent.status).toBe(200)
      const { docs } = await attachmentsOf(sent.email)
      const doc = docs[0]
      const filename = doc.filename ?? ''
      expect(filename).not.toBe('')

      for (const token of [adminToken, editorToken]) {
        const meta = await callApi('GET', ['quote-attachments', String(doc.id)], { token })
        expect(meta.status).toBe(200)
        const file = await callApi('GET', ['quote-attachments', 'file', filename], { token })
        expect(file.status).toBe(200)
        expect(file.headers.get('content-disposition')).toMatch(/^attachment/)
        expect(file.headers.get('x-content-type-options')).toBe('nosniff')
        expect(file.headers.get('content-security-policy')).toContain("default-src 'none'")
        expect(file.headers.get('cache-control')).toContain('no-store')
        expect(new Uint8Array(await file.arrayBuffer())).toEqual(pdfBytes)
      }

      const anonymousFile = await callApi('GET', ['quote-attachments', 'file', filename])
      expect([401, 403, 404]).toContain(anonymousFile.status)
      const anonymousBody = Buffer.from(await anonymousFile.arrayBuffer())
      expect(anonymousBody.includes(Buffer.from(pdfBytes))).toBe(false)
      const anonymousMeta = await callApi('GET', ['quote-attachments', String(doc.id)])
      expect([401, 403, 404]).toContain(anonymousMeta.status)
      const anonymousList = await callApi('GET', ['quote-attachments'])
      expect([401, 403, 404]).toContain(anonymousList.status)
    })

    it('nobody updates a file; an editor cannot delete one', async () => {
      const sent = await submit([{ name: 'Keep me.pdf', data: pdfBytes }])
      const { docs } = await attachmentsOf(sent.email)
      const id = String(docs[0]?.id)
      for (const token of [editorToken, adminToken]) {
        const response = await callApi('PATCH', ['quote-attachments', id], {
          token,
          body: JSON.stringify({ originalName: 'renamed.pdf' }),
          contentType: 'application/json',
        })
        expect(response.status).toBe(403)
      }
      const editorDelete = await callApi('DELETE', ['quote-attachments', id], {
        token: editorToken,
      })
      expect(editorDelete.status).toBe(403)
      const after = await payload.findByID({
        collection: 'quote-attachments',
        id,
        overrideAccess: true,
      })
      expect(after.originalName).toBe('Keep me.pdf')
      expect(await storedFiles()).toContain(after.filename)
    })
  })

  describe('item 2 — type from content', () => {
    it('refuses renamed HTML and SVG, a file with no extension and an extension that disagrees with the content', async () => {
      const cases: Array<[string, UploadFile]> = [
        ['HTML renamed .pdf', { name: 'drawing.pdf', data: HTML_BYTES }],
        ['HTML renamed .jpg', { name: 'photo.jpg', data: HTML_BYTES }],
        ['SVG renamed .png', { name: 'plan.png', data: SVG_BYTES }],
        ['PDF with no extension', { name: 'drawing', data: pdfBytes }],
        ['PNG named .pdf', { name: 'plan.pdf', data: pngBytes }],
        ['PDF named .jpg', { name: 'plan.jpg', data: pdfBytes }],
      ]
      for (const [label, file] of cases) {
        const before = await counts()
        const sent = await submit([file])
        expect(sent.status, label).toBe(400)
        expect(sent.json, label).toEqual(ATTACHMENTS_REFUSED)
        expect(await counts(), label).toEqual(before)
      }
    })

    it('the collection itself refuses content that is not an allowed type, even from server code', async () => {
      const before = await counts()
      await expect(
        payload.create({
          collection: 'quote-attachments',
          data: { originalName: 'drawing.pdf' },
          file: {
            data: Buffer.from(HTML_BYTES),
            mimetype: 'application/pdf',
            name: `quote-${'a'.repeat(32)}.pdf`,
            size: HTML_BYTES.length,
          },
          overrideAccess: true,
        }),
      ).rejects.toThrow()
      expect(await counts()).toEqual(before)
    })

    it('V-P5T4-2: a PDF that fails Payload validatePDF (no xref or %%EOF at its end) gets 400 attachments; nothing is stored', async () => {
      const encode = (text: string) => new TextEncoder().encode(text)
      const cases: Array<[string, Uint8Array]> = [
        ['no xref, no %%EOF', encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n')],
        ['no xref', encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n')],
        // Markers present, but more than 1 KB from the end, where Payload does not look.
        ['markers too far from the end', encode(`%PDF-1.7\nxref\n%%EOF\n${'x'.repeat(2000)}`)],
      ]
      for (const [label, data] of cases) {
        const before = await counts()
        const sent = await submit([
          { name: 'site photo.png', data: pngBytes },
          { name: 'damaged.pdf', data },
        ])
        expect(sent.status, label).toBe(400)
        expect(sent.json, label).toEqual(ATTACHMENTS_REFUSED)
        expect(await counts(), label).toEqual(before)
      }
    })

    it('V-P5T4-2: a file the upload refuses during the save also gets 400 attachments; nothing is stored', async () => {
      // The route's own check passes; the stored copy is then damaged on its way into the save, so
      // the upload's own validation refuses it inside the transaction.
      const before = await counts()
      const original = payload.create.bind(payload)
      const spy = vi.spyOn(payload, 'create').mockImplementation((args) => {
        // The PNG is stored first; the PDF after it is refused, so the PNG must be removed too.
        if (args.collection === 'quote-attachments' && args.file?.mimetype === 'application/pdf') {
          const data = args.file.data.subarray(0, 64)
          return original({ ...args, file: { ...args.file, data, size: data.length } })
        }
        return original(args)
      })
      const sent = await submit([
        { name: 'site photo.png', data: pngBytes },
        { name: 'plan.pdf', data: pdfBytes },
      ])
      expect(
        spy.mock.calls.filter(([args]) => args.collection === 'quote-attachments'),
      ).toHaveLength(2)
      spy.mockRestore()
      expect(sent.status).toBe(400)
      expect(sent.json).toEqual(ATTACHMENTS_REFUSED)
      expect(await counts()).toEqual(before)
    })
  })

  describe('item 3 — server-side limits, all or nothing', () => {
    it('a 4th file, an 11 MB file and a wrong type are refused with the generic message; nothing is stored', async () => {
      const elevenMb = new Uint8Array(11 * 1024 * 1024)
      elevenMb.set(pdfBytes.slice(0, 8))
      const cases: Array<[string, UploadFile[]]> = [
        [
          '4 files',
          [
            { name: 'a.pdf', data: pdfBytes },
            { name: 'b.png', data: pngBytes },
            { name: 'c.jpg', data: jpgBytes },
            { name: 'd.png', data: pngBytes },
          ],
        ],
        ['11 MB', [{ name: 'big.pdf', data: elevenMb }]],
        [
          'one wrong type among good files',
          [
            { name: 'a.pdf', data: pdfBytes },
            { name: 'b.png', data: SVG_BYTES },
          ],
        ],
      ]
      for (const [label, files] of cases) {
        const before = await counts()
        const sent = await submit(files)
        expect(sent.status, label).toBe(400)
        expect(sent.json, label).toEqual(ATTACHMENTS_REFUSED)
        expect(await counts(), label).toEqual(before)
      }
    })

    it('a failure after the files are written leaves no request, no attachment row and no file', async () => {
      const before = await counts()
      const original = payload.create.bind(payload)
      const spy = vi.spyOn(payload, 'create').mockImplementation((args) => {
        if (args.collection === 'quote-requests') {
          return Promise.reject(new Error('forced failure after the files were written'))
        }
        return original(args)
      })
      const sent = await submit([
        { name: 'a.pdf', data: pdfBytes },
        { name: 'b.png', data: pngBytes },
      ])
      // The two files were written before the forced failure.
      expect(
        spy.mock.calls.filter(([args]) => args.collection === 'quote-attachments'),
      ).toHaveLength(2)
      spy.mockRestore()
      expect(sent.status).toBe(503)
      expect(await counts()).toEqual(before)
    })

    it('a body over the route cap is refused without being stored', async () => {
      const schemaModule = await import('../../src/lib/quote/schema')
      const before = await counts()
      const oversized = new Uint8Array(schemaModule.QUOTE_SUBMISSION_MAX_BODY_BYTES + 1024)
      const response = await routePost(
        new Request(`${ORIGIN}/api/quote-form`, {
          method: 'POST',
          body: oversized,
          headers: {
            Origin: ORIGIN,
            'Content-Type': 'multipart/form-data; boundary=p5t4',
            'x-real-ip': '203.0.113.250',
          },
        }),
      )
      expect(response.status).toBe(413)
      expect(await response.json()).toEqual(ATTACHMENTS_REFUSED)
      expect(await counts()).toEqual(before)
    })
  })

  describe('item 4 — sanitised names', () => {
    it('the stored name is made by the server; the display name has no path parts, no control characters and a length cap', async () => {
      const rawNames = [
        '../../etc/evil\u0007name.pdf',
        `${'x'.repeat(300)}.pdf`,
        'C:\\Users\\visitor\\plan\u202e.pdf',
      ]
      const sent = await submit(rawNames.map((name) => ({ name, data: pdfBytes })))
      expect(sent.status).toBe(200)
      const { docs } = await attachmentsOf(sent.email)
      expect(docs).toHaveLength(3)
      for (const [index, doc] of docs.entries()) {
        const raw = rawNames[index] ?? ''
        expect(doc.filename).toMatch(/^quote-[0-9a-f]{32}\.pdf$/)
        expect(doc.filename).not.toContain('evil')
        // The multipart parser may already drop backslashes from a name; the rest must hold either way.
        if (!raw.includes('\\')) {
          expect(doc.originalName).toBe(sanitizeDisplayName(raw, 'application/pdf'))
        }
        expect(doc.originalName).not.toMatch(/[/\\]/)
        expect(doc.originalName).not.toMatch(/[\u0000-\u001f\u007f\u202e]/)
        expect(doc.originalName.length).toBeLessThanOrEqual(120)
        expect(doc.originalName.endsWith('.pdf')).toBe(true)
      }
      expect(docs[0]?.originalName).toBe('evilname.pdf')
    })
  })

  describe('item 6 — deleted with the request', () => {
    it('an admin deleting a request deletes its attachment rows and files', async () => {
      const sent = await submit([
        { name: 'a.pdf', data: pdfBytes },
        { name: 'b.png', data: pngBytes },
      ])
      const { request, docs } = await attachmentsOf(sent.email)
      const filenames = docs.map((doc) => doc.filename ?? '')
      for (const filename of filenames) expect(await storedFiles()).toContain(filename)

      const response = await callApi('DELETE', ['quote-requests', String(request.id)], {
        token: adminToken,
      })
      expect(response.status).toBe(200)
      const left = await payload.count({
        collection: 'quote-attachments',
        where: { id: { in: docs.map((doc) => doc.id) } },
        overrideAccess: true,
      })
      expect(left.totalDocs).toBe(0)
      const files = await storedFiles()
      for (const filename of filenames) expect(files).not.toContain(filename)
    })

    it('the retention job deleting an expired request deletes its attachment rows and files', async () => {
      const sent = await submit([{ name: 'old.pdf', data: pdfBytes }])
      const { request, docs } = await attachmentsOf(sent.email)
      const filename = docs[0]?.filename ?? ''
      await (
        payload.db as unknown as {
          drizzle: { execute: (query: ReturnType<typeof sql>) => Promise<unknown> }
        }
      ).drizzle.execute(
        sql`UPDATE "quote_requests" SET "created_at" = now() - interval '25 months' WHERE "id" = ${request.id}`,
      )
      await payload.updateGlobal({
        slug: 'site-settings',
        data: { quoteRetentionDeleteEnabled: true },
        overrideAccess: true,
      })
      await payload.jobs.queue({
        task: 'purgeExpiredQuoteRequests',
        input: {},
        queue: 'retention-test',
        overrideAccess: true,
      })
      await payload.jobs.run({ queue: 'retention-test', overrideAccess: true, silent: true })

      const requestsLeft = await payload.count({
        collection: 'quote-requests',
        where: { id: { equals: request.id } },
        overrideAccess: true,
      })
      expect(requestsLeft.totalDocs).toBe(0)
      const attachmentsLeft = await payload.count({
        collection: 'quote-attachments',
        where: { id: { equals: docs[0]?.id } },
        overrideAccess: true,
      })
      expect(attachmentsLeft.totalDocs).toBe(0)
      expect(await storedFiles()).not.toContain(filename)
      await payload.updateGlobal({
        slug: 'site-settings',
        data: { quoteRetentionDeleteEnabled: false },
        overrideAccess: true,
      })
    })
  })

  describe('V-P5T4-3 — the request edit view names its attachments', () => {
    it('admin and editor see the original names, in order, linked to each attachment; anonymous sees none', async () => {
      const { QuoteAttachmentNamesField } =
        await import('../../src/collections/admin/QuoteAttachmentNamesField')
      const sent = await submit([
        { name: 'Floor plan.pdf', data: pdfBytes },
        { name: 'مخطط الموقع.png', data: pngBytes },
      ])
      expect(sent.status).toBe(200)
      const { request, docs } = await attachmentsOf(sent.email)

      const render = async (email: string | null, language: 'ar' | 'en') => {
        const user = email
          ? (
              await payload.find({
                collection: 'users',
                where: { email: { equals: email } },
                overrideAccess: true,
              })
            ).docs[0]
          : undefined
        const req = await createLocalReq(
          user ? { user: { ...user, collection: 'users' } } : {},
          payload,
        )
        const element = await QuoteAttachmentNamesField({
          data: request,
          i18n: { language },
          req,
        } as unknown as Parameters<typeof QuoteAttachmentNamesField>[0])
        return renderToStaticMarkup(element)
      }

      for (const [email, language] of [
        ['admin-p5t4@aljazira.co', 'en'],
        ['editor-p5t4@aljazira.co', 'ar'],
      ] as const) {
        const html = await render(email, language)
        expect(html.indexOf('Floor plan.pdf'), email).toBeGreaterThanOrEqual(0)
        expect(html.indexOf('Floor plan.pdf'), email).toBeLessThan(html.indexOf('مخطط الموقع.png'))
        for (const doc of docs) {
          expect(html, email).toContain(`/admin/collections/quote-attachments/${String(doc.id)}`)
          // Each file has its download link (the file route under the stored name).
          expect(html, email).toContain(
            `/api/quote-attachments/file/${encodeURIComponent(String(doc.filename))}" download`,
          )
          // The stored name only appears inside the download link, never as the visible name.
          expect(html, email).not.toContain(`>${String(doc.filename)}<`)
        }
      }
      const anonymous = await render(null, 'en')
      expect(anonymous).not.toContain('Floor plan.pdf')
      expect(anonymous).not.toContain('<li')
    })
  })

  describe('item 9 — anti-abuse runs before any file is stored', () => {
    it('a filled honeypot, a missing start token and a too-fast send store no file', async () => {
      const now = Date.now()
      const cases: Array<[string, Record<string, unknown>]> = [
        ['honeypot', { honeypot: 'https://spam.example' }],
        ['no start token', { startToken: '' }],
        ['too fast', { startedAtMs: now, startToken: issueStartToken(now, signingKey) }],
      ]
      for (const [label, overrides] of cases) {
        const before = await counts()
        await submit([{ name: 'a.pdf', data: pdfBytes }], overrides)
        expect(await counts(), label).toEqual(before)
      }
    })
  })
})
