import { randomBytes } from 'node:crypto'
import { readFile } from 'node:fs/promises'

import { type Browser, expect, type Page, test } from '@playwright/test'
import sharp from 'sharp'

import { arDictionary } from '../../src/i18n/ar'
import { enDictionary } from '../../src/i18n/en'
import { ensureE2EAdminToken } from './global-setup'
import { answerQuoteStep1 } from './quote-form-helpers'

/**
 * P5-T4 — quote form attachments through the real form on a running build, in `en` and `ar` at
 * 390 and 1440 px:
 * - one PDF and two images are chosen, listed with name and size, and sent with the request;
 * - a renamed HTML file and a 4th file are refused in the browser, and the same two are refused
 *   by the server when sent with the form's own answers and start token;
 * - an admin and an editor see the files in the dashboard and download them (as attachments,
 *   with `nosniff`); an anonymous visitor gets 401/403/404 and never the bytes.
 *
 * Every test sends its own `X-Real-IP` from 198.19.0.0/16, a range no other spec uses, so the
 * rate-limit buckets never mix. Each test makes at most three sends from its address (two
 * refused by the server, one saved), which the per-minute limit allows.
 */
const MIN_FILL_WAIT_MS = 3_500
const LOCALES = ['en', 'ar'] as const
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
] as const
const DICTIONARIES = { en: enDictionary, ar: arDictionary } as const

let ipCounter = 0
function nextIp(width: number): string {
  ipCounter += 1
  return `198.19.${String(width === 390 ? 1 : 2)}.${String(ipCounter)}`
}

function resolveBaseURL(): string {
  return (process.env.SERVER_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
}

interface FixtureFile {
  name: string
  mimeType: string
  buffer: Buffer
}

/** A small, well-formed PDF: header, one empty page, cross-reference table and trailer. */
function makePdf(): Buffer {
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >>',
  ]
  let body = '%PDF-1.4\n'
  const offsets: number[] = []
  objects.forEach((object, index) => {
    offsets.push(Buffer.byteLength(body))
    body += `${String(index + 1)} 0 obj\n${object}\nendobj\n`
  })
  const xrefOffset = Buffer.byteLength(body)
  body += `xref\n0 ${String(objects.length + 1)}\n0000000000 65535 f \n`
  for (const offset of offsets) {
    body += `${String(offset).padStart(10, '0')} 00000 n \n`
  }
  body += `trailer\n<< /Size ${String(objects.length + 1)} /Root 1 0 R >>\nstartxref\n${String(xrefOffset)}\n%%EOF\n`
  return Buffer.from(body, 'latin1')
}

async function makeFixtures(): Promise<{
  pdf: FixtureFile
  png: FixtureFile
  jpg: FixtureFile
  extraPng: FixtureFile
  renamedHtml: FixtureFile
}> {
  const image = () =>
    sharp({ create: { width: 16, height: 16, channels: 3, background: '#c8a24a' } })
  return {
    pdf: { name: 'Floor plan.pdf', mimeType: 'application/pdf', buffer: makePdf() },
    png: { name: 'site-photo.png', mimeType: 'image/png', buffer: await image().png().toBuffer() },
    jpg: {
      name: 'riser detail.jpg',
      mimeType: 'image/jpeg',
      buffer: await image().jpeg().toBuffer(),
    },
    extraPng: {
      name: 'fourth.png',
      mimeType: 'image/png',
      buffer: await image().png({ compressionLevel: 1 }).toBuffer(),
    },
    renamedHtml: {
      name: 'drawing.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('<!doctype html><html><script>alert(1)</script></html>'),
    },
  }
}

/** The `payload` part of a multipart body the form sent: its answers and its start token. */
function payloadPartOf(body: Buffer): string {
  const text = body.toString('latin1')
  const marker = 'name="payload"'
  const start = text.indexOf('\r\n\r\n', text.indexOf(marker))
  const end = text.indexOf('\r\n--', start + 4)
  expect(text.indexOf(marker)).toBeGreaterThanOrEqual(0)
  return Buffer.from(text.slice(start + 4, end), 'latin1').toString('utf8')
}

async function postToQuoteRoute(
  baseURL: string,
  ip: string,
  payload: string,
  files: readonly FixtureFile[],
): Promise<{ status: number; json: unknown }> {
  const body = new FormData()
  body.append('payload', payload)
  for (const file of files) {
    body.append('attachments', new Blob([new Uint8Array(file.buffer)]), file.name)
  }
  const response = await fetch(`${baseURL}/api/quote-form`, {
    method: 'POST',
    body,
    headers: { Origin: baseURL, 'x-real-ip': ip, Accept: 'application/json' },
  })
  return { status: response.status, json: await response.json() }
}

async function staffPage(browser: Browser, baseURL: string, token: string): Promise<Page> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  await context.addCookies([
    {
      name: 'payload-token',
      value: token,
      domain: new URL(baseURL).hostname,
      path: '/',
      httpOnly: true,
      sameSite: 'Lax',
    },
  ])
  return context.newPage()
}

async function login(baseURL: string, email: string, password: string): Promise<string> {
  const response = await fetch(`${baseURL}/api/users/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email, password }),
  })
  expect(response.status).toBe(200)
  const json = (await response.json()) as { token?: string }
  expect(json.token).toBeTruthy()
  return json.token ?? ''
}

for (const locale of LOCALES) {
  for (const viewport of VIEWPORTS) {
    test.describe(`P5-T4 — quote attachments (${locale}, ${String(viewport.width)} px)`, () => {
      test.setTimeout(180_000)
      test.use({ viewport })

      const dict = DICTIONARIES[locale]
      let baseURL = 'http://localhost:3000'
      let adminToken = ''
      let editorToken = ''
      let editorId: number | string | null = null

      test.beforeAll(async () => {
        baseURL = resolveBaseURL()
        adminToken = await ensureE2EAdminToken(baseURL)
        // An editor made for this describe block; its password is random and never printed.
        const editorEmail = `p5t4-editor-${locale}-${String(viewport.width)}-${String(Date.now())}@example.test`
        const editorPassword = `${randomBytes(18).toString('base64url')}Aa1!`
        const created = await fetch(`${baseURL}/api/users`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', Authorization: `JWT ${adminToken}` },
          body: JSON.stringify({
            name: 'P5T4 E2E Editor',
            email: editorEmail,
            password: editorPassword,
            role: 'editor',
          }),
        })
        expect(created.status).toBe(201)
        const createdJson = (await created.json()) as { doc: { id: number | string; role: string } }
        expect(createdJson.doc.role).toBe('editor')
        editorId = createdJson.doc.id
        editorToken = await login(baseURL, editorEmail, editorPassword)
      })

      test.afterAll(async () => {
        if (editorId === null) return
        await fetch(`${baseURL}/api/users/${String(editorId)}`, {
          method: 'DELETE',
          headers: { Authorization: `JWT ${adminToken}` },
        })
      })

      test('one PDF and two images are sent; a renamed HTML file and a 4th file are refused in the browser and by the server; staff download, anonymous cannot', async ({
        page,
        browser,
      }) => {
        const ip = nextIp(viewport.width)
        await page.setExtraHTTPHeaders({ 'x-real-ip': ip })
        const email = `p5t4-${locale}-${String(viewport.width)}-${String(Date.now())}@example.test`
        const files = await makeFixtures()
        const sent = [files.pdf, files.png, files.jpg]

        await page.goto(`/${locale}/contact`, { waitUntil: 'networkidle' })
        await answerQuoteStep1(page)

        // Item 8: the limits text from the dictionary, inside the upload box.
        const limits = page.locator('[data-quote-attachment-limits]')
        await expect(limits).toBeVisible()
        await expect(limits).toHaveText(dict.quoteForm.uploadSubtitle)
        const picker = page.locator('#quote-attachment')
        await expect(picker).toHaveAttribute('aria-describedby', /quote-attachment-limits/)

        // Browser refusal 1: an HTML file renamed .pdf adds nothing and says why.
        await picker.setInputFiles([files.renamedHtml])
        await expect(page.locator('[data-quote-attachment-error]')).toHaveText(
          dict.quoteForm.uploadErrorType,
        )
        await expect(page.locator('[data-quote-attachment]')).toHaveCount(0)

        // One PDF and two images: each listed with its name and size.
        await picker.setInputFiles(sent)
        await expect(page.locator('[data-quote-attachment-error]')).toHaveCount(0)
        const items = page.locator('[data-quote-attachment]')
        await expect(items).toHaveCount(3)
        for (const [index, file] of sent.entries()) {
          await expect(items.nth(index)).toContainText(file.name)
          await expect(items.nth(index)).toContainText(
            new RegExp(`${dict.quoteForm.uploadSizeKb}|${dict.quoteForm.uploadSizeMb}`),
          )
        }

        // Browser refusal 2: a 4th file adds nothing and says why.
        await picker.setInputFiles([files.extraPng])
        await expect(page.locator('[data-quote-attachment-error]')).toHaveText(
          dict.quoteForm.uploadErrorTooMany,
        )
        await expect(items).toHaveCount(3)

        // Remove one before sending, by keyboard: focus moves to the next remove button.
        const removeButtons = page.locator('[data-quote-attachment-remove]')
        await removeButtons.nth(1).focus()
        await expect(removeButtons.nth(1)).toHaveAccessibleName(
          dict.quoteForm.uploadRemoveLabel.replace('{name}', files.png.name),
        )
        await page.keyboard.press('Enter')
        await expect(items).toHaveCount(2)
        await expect(removeButtons.nth(1)).toBeFocused()
        await expect(items.nth(1)).toContainText(files.jpg.name)
        // Choose it again: the list is back to the three files.
        await picker.setInputFiles([files.png])
        await expect(items).toHaveCount(3)
        const order = [files.pdf, files.jpg, files.png]

        await page.locator('[data-quote-next="step-1"]').click()
        await expect(page.locator('[data-quote-step="2"]')).toBeVisible()
        await page.locator('#quote-name').fill('P5T4 E2E Visitor')
        await page.locator('#quote-company').fill('P5T4 E2E Company')
        await page.locator('#quote-phone').fill('57 353 4185')
        await page.locator('#quote-email').fill(email)
        await page.locator('[data-quote-next="step-2"]').click()
        await expect(page.locator('[data-quote-step="3"]')).toBeVisible()
        // Item 8: the step-3 summary shows the real count.
        await expect(page.locator('[data-quote-summary-files]')).toHaveText(
          dict.quoteForm.summaryThreeFilesAttached,
        )
        await page.locator('#quote-consent').check()
        await page.waitForTimeout(MIN_FILL_WAIT_MS)

        // Server refusals: before the form's own send goes through, the same answers and start
        // token are sent with a 4th file and with a renamed HTML file. Both are refused with the
        // generic attachments message and nothing is saved.
        const serverRefusals: Array<{ status: number; json: unknown }> = []
        await page.route('**/api/quote-form', async (route) => {
          const request = route.request()
          const body = request.postDataBuffer()
          expect(body).not.toBeNull()
          const payload = payloadPartOf(body ?? Buffer.alloc(0))
          serverRefusals.push(
            await postToQuoteRoute(baseURL, ip, payload, [...sent, files.extraPng]),
          )
          serverRefusals.push(await postToQuoteRoute(baseURL, ip, payload, [files.renamedHtml]))
          await route.continue()
        })

        const sendResponse = page.waitForResponse(
          (response) =>
            new URL(response.url()).pathname === '/api/quote-form' &&
            response.request().method() === 'POST',
        )
        await page.locator('[data-quote-submit]').click()
        expect((await sendResponse).status()).toBe(200)
        await expect(page.locator('[data-component="message-sent-dialog"]')).toBeVisible()
        await page.unroute('**/api/quote-form')

        expect(serverRefusals).toEqual([
          { status: 400, json: { ok: false, formError: 'attachments' } },
          { status: 400, json: { ok: false, formError: 'attachments' } },
        ])

        // Exactly one request was saved, with the three files in the order they were listed.
        const found = await fetch(
          `${baseURL}/api/quote-requests?where[email][equals]=${encodeURIComponent(email)}&depth=0&limit=10`,
          { headers: { Authorization: `JWT ${adminToken}` } },
        )
        expect(found.status).toBe(200)
        const docs = (
          (await found.json()) as { docs: Array<{ id: number; attachments?: unknown }> }
        ).docs
        expect(docs).toHaveLength(1)
        const requestDoc = docs[0]
        const attachmentIds = requestDoc.attachments
        expect(Array.isArray(attachmentIds)).toBe(true)
        expect(attachmentIds).toHaveLength(3)

        const admin = await staffPage(browser, baseURL, adminToken)
        const editor = await staffPage(browser, baseURL, editorToken)
        try {
          for (const [index, attachmentId] of (attachmentIds as Array<number | string>).entries()) {
            const meta = await fetch(
              `${baseURL}/api/quote-attachments/${String(attachmentId)}?depth=0`,
              { headers: { Authorization: `JWT ${adminToken}` } },
            )
            expect(meta.status).toBe(200)
            const doc = (await meta.json()) as {
              originalName: string
              filename: string
              url: string
              mimeType: string
            }
            const expected = order[index]
            expect(doc.originalName).toBe(expected.name)
            expect(doc.mimeType).toBe(expected.mimeType)
            // The stored name is made by the server, never the visitor's name.
            expect(doc.filename).toMatch(/^quote-[0-9a-f]{32}\.(?:pdf|jpg|png)$/)
            const fileUrl = new URL(doc.url, baseURL).toString()

            // An admin and an editor see the file in the dashboard and download it.
            for (const staff of [admin, editor]) {
              await staff.goto(
                `${baseURL}/admin/collections/quote-attachments/${String(attachmentId)}`,
                { waitUntil: 'networkidle' },
              )
              await expect(staff.getByText(doc.originalName).first()).toBeVisible()
              // A real click in the staff's browser downloads the exact bytes.
              const [browserDownload] = await Promise.all([
                staff.waitForEvent('download'),
                staff.evaluate((url) => {
                  const link = document.createElement('a')
                  link.href = url
                  document.body.append(link)
                  link.click()
                  link.remove()
                }, fileUrl),
              ])
              expect(await browserDownload.failure()).toBeNull()
              expect(
                Buffer.compare(await readFile(await browserDownload.path()), expected.buffer),
              ).toBe(0)
              // The response headers, read through the context's API client. Payload accepts the
              // cookie without an Origin only with a browser's `Sec-Fetch-Site` (the API client
              // sends none), so the header a same-origin browser sends is set here, and the
              // cross-site value is refused.
              const download = await staff.request.get(fileUrl, {
                headers: { 'Sec-Fetch-Site': 'same-origin' },
              })
              expect(download.status()).toBe(200)
              const headers = download.headers()
              expect(headers['content-disposition']).toMatch(/^attachment/)
              expect(headers['x-content-type-options']).toBe('nosniff')
              expect(Buffer.compare(await download.body(), expected.buffer)).toBe(0)
              const crossSite = await staff.request.get(fileUrl, {
                headers: { 'Sec-Fetch-Site': 'cross-site' },
              })
              expect([401, 403, 404]).toContain(crossSite.status())
            }

            // An anonymous visitor gets 401, 403 or 404 and never the file.
            const anonymous = await fetch(fileUrl)
            expect([401, 403, 404]).toContain(anonymous.status)
            const anonymousBody = Buffer.from(await anonymous.arrayBuffer())
            expect(anonymousBody.includes(expected.buffer)).toBe(false)
            const anonymousMeta = await fetch(
              `${baseURL}/api/quote-attachments/${String(attachmentId)}`,
            )
            expect([401, 403, 404]).toContain(anonymousMeta.status)
          }
        } finally {
          await admin.context().close()
          await editor.context().close()
        }
      })
    })
  }
}
