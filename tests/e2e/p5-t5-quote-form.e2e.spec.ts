import { expect, type Page, type Request, test } from '@playwright/test'

import { ensureE2EAdminToken } from './global-setup'
import { answerQuoteStep1, QUOTE_STEP1_ANSWERS } from './quote-form-helpers'

/**
 * P5-T5 — quote form fixes, through the real form on a running build, in `en` and `ar` at 390 and
 * 1440 px. Items covered here: 1 (privacy link in a new tab), 2 (reset and no duplicate),
 * 3 (missing or expired start token), 4 (focus on the step heading), 8 (`?service=` /
 * `?project=` pre-fill) and 9 (hiding "Get in touch" keeps the form). Items 5, 6, 7, 10 and 11
 * have unit tests in `src/`.
 *
 * Every test sends its own `X-Real-IP` (what Nginx sets in production) from 198.18.0.0/15, a
 * range no other spec uses, so the rate-limit buckets never mix.
 */
const MIN_FILL_WAIT_MS = 3_500
const LOCALES = ['en', 'ar'] as const
const VIEWPORTS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
] as const

let ipCounter = 0
function nextIp(width: number): string {
  ipCounter += 1
  return `198.18.${String(width === 390 ? 1 : 2)}.${String(ipCounter)}`
}

function uniqueEmail(tag: string, locale: string, width: number): string {
  return `p5t5-${tag}-${locale}-${String(width)}-${String(Date.now())}@example.test`
}

function resolveBaseURL(): string {
  return (process.env.SERVER_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
}

async function findQuotes(
  baseURL: string,
  token: string,
  email: string,
): Promise<Array<Record<string, unknown>>> {
  const url = `${baseURL}/api/quote-requests?where[email][equals]=${encodeURIComponent(email)}&depth=0&limit=10`
  const response = await fetch(url, { headers: { Authorization: `JWT ${token}` } })
  expect(response.status).toBe(200)
  return ((await response.json()) as { docs: Array<Record<string, unknown>> }).docs
}

/**
 * The start-token server action (Next sends the `next-action` header). Since P5-T4 the form is
 * sent to the route `POST /api/quote-form` instead (see isQuoteSendRequest).
 */
function isStartActionRequest(request: Request): boolean {
  return (
    request.method() === 'POST' &&
    'next-action' in request.headers() &&
    !(request.postData() ?? '').includes('projectType')
  )
}

/** P5-T4: the form's answers and files go to the quote route as multipart/form-data. */
function isQuoteSendRequest(request: Request): boolean {
  return request.method() === 'POST' && new URL(request.url()).pathname === '/api/quote-form'
}

async function fillStep2(page: Page, email: string): Promise<void> {
  await page.locator('#quote-name').fill('P5T5 E2E Visitor')
  await page.locator('#quote-company').fill('P5T5 E2E Company')
  await page.locator('#quote-phone').fill('57 353 4185')
  await page.locator('#quote-email').fill(email)
}

/** From an open contact page to step 3 with consent given. */
async function fillToStep3(page: Page, email: string): Promise<void> {
  await answerQuoteStep1(page)
  await page.locator('[data-quote-next="step-1"]').click()
  await expect(page.locator('[data-quote-step="2"]')).toBeVisible()
  await fillStep2(page, email)
  await page.locator('[data-quote-next="step-2"]').click()
  await expect(page.locator('[data-quote-step="3"]')).toBeVisible()
  await page.locator('#quote-consent').check()
}

for (const locale of LOCALES) {
  for (const viewport of VIEWPORTS) {
    test.describe(`P5-T5 — quote form (${locale}, ${String(viewport.width)} px)`, () => {
      test.setTimeout(120_000)
      test.use({ viewport })

      let baseURL = 'http://localhost:3000'
      let token = ''

      test.beforeAll(async () => {
        baseURL = resolveBaseURL()
        token = await ensureE2EAdminToken(baseURL)
      })

      test('item 4: Continue and Back move focus to the new step heading', async ({ page }) => {
        await page.setExtraHTTPHeaders({ 'x-real-ip': nextIp(viewport.width) })
        await page.goto(`/${locale}/contact`, { waitUntil: 'networkidle' })
        const heading = page.locator('[data-step-heading]')
        await expect(heading).toHaveAttribute('tabindex', '-1')

        await answerQuoteStep1(page)
        await page.locator('[data-quote-next="step-1"]').click()
        await expect(page.locator('[data-quote-step="2"]')).toBeVisible()
        await expect(heading).toBeFocused()

        await fillStep2(page, uniqueEmail('focus', locale, viewport.width))
        await page.locator('[data-quote-next="step-2"]').click()
        await expect(page.locator('[data-quote-step="3"]')).toBeVisible()
        await expect(heading).toBeFocused()

        await page.locator('[data-quote-back="step-3"]').click()
        await expect(page.locator('[data-quote-step="2"]')).toBeVisible()
        await expect(heading).toBeFocused()

        await page.locator('[data-quote-back="step-2"]').click()
        await expect(page.locator('[data-quote-step="1"]')).toBeVisible()
        await expect(heading).toBeFocused()
        // Back keeps the answers.
        await expect(page.locator('#quote-project-type')).toHaveValue(
          QUOTE_STEP1_ANSWERS.projectType,
        )

        // An invalid Continue focuses the first invalid control instead (item 5).
        await page.goto(`/${locale}/contact`, { waitUntil: 'networkidle' })
        await page.locator('[data-quote-next="step-1"]').click()
        await expect(page.locator('[data-quote-step="1"]')).toBeVisible()
        await expect(page.locator('[data-error-for="projectType"]')).toBeVisible()
        await expect(page.locator('#quote-project-type')).toBeFocused()
      })

      test('item 1: the privacy link opens a new tab and the form keeps its state', async ({
        page,
        context,
      }) => {
        await page.setExtraHTTPHeaders({ 'x-real-ip': nextIp(viewport.width) })
        const email = uniqueEmail('privacy', locale, viewport.width)
        await page.goto(`/${locale}/contact`, { waitUntil: 'networkidle' })
        await fillToStep3(page, email)
        await page.locator('#quote-message').fill('Keep this message.')

        const link = page.locator('[data-privacy-link]')
        await expect(link).toHaveAttribute('href', `/${locale}/privacy`)
        await expect(link).toHaveAttribute('target', '_blank')
        await expect(link).toHaveAttribute('rel', 'noopener noreferrer')

        const [popup] = await Promise.all([context.waitForEvent('page'), link.click()])
        await popup.waitForLoadState('domcontentloaded')
        expect(new URL(popup.url()).pathname).toBe(`/${locale}/privacy`)
        await popup.close()

        expect(new URL(page.url()).pathname).toBe(`/${locale}/contact`)
        await expect(page.locator('[data-quote-step="3"]')).toBeVisible()
        await expect(page.locator('#quote-message')).toHaveValue('Keep this message.')
        await expect(page.locator('#quote-consent')).toBeChecked()
        await expect(page.locator('[data-quote-summary]')).toContainText('P5T5 E2E Visitor')
      })

      test('item 2: a sent form resets, a double press saves once, and the same request sent again is not saved twice', async ({
        page,
      }) => {
        await page.setExtraHTTPHeaders({ 'x-real-ip': nextIp(viewport.width) })
        const email = uniqueEmail('reset', locale, viewport.width)
        await page.goto(`/${locale}/contact`, { waitUntil: 'networkidle' })
        await fillToStep3(page, email)
        await page.waitForTimeout(MIN_FILL_WAIT_MS)
        await page.locator('[data-quote-submit]').dblclick()
        await expect(page.locator('[data-component="message-sent-dialog"]')).toBeVisible()
        await page.locator('[data-modal-close]').click()
        await expect(page.locator('[data-component="message-sent-dialog"]')).toHaveCount(0)

        // The form is back on step 1 and empty, and focus is on its heading.
        await expect(page.locator('[data-quote-step="1"]')).toBeVisible()
        await expect(page.locator('[data-step-heading]')).toBeFocused()
        for (const id of [
          '#quote-project-type',
          '#quote-project-stage',
          '#quote-project-location',
        ]) {
          await expect(page.locator(id)).toHaveValue('')
        }
        await expect(page.locator('[data-service-chip][aria-pressed="true"]')).toHaveCount(0)
        expect(await findQuotes(baseURL, token, email)).toHaveLength(1)

        // The same request again, inside the server's duplicate window: success, no second row.
        await fillToStep3(page, email)
        await page.waitForTimeout(MIN_FILL_WAIT_MS)
        await page.locator('[data-quote-submit]').click()
        await expect(page.locator('[data-component="message-sent-dialog"]')).toBeVisible()
        expect(await findQuotes(baseURL, token, email)).toHaveLength(1)
      })

      test('item 3: a missing start token is fetched again before the send', async ({ page }) => {
        await page.setExtraHTTPHeaders({ 'x-real-ip': nextIp(viewport.width) })
        const email = uniqueEmail('missing-token', locale, viewport.width)
        let startCalls = 0
        let blocked = false
        await page.route(
          (url) => url.pathname === `/${locale}/contact`,
          async (route) => {
            const request = route.request()
            if (isStartActionRequest(request)) {
              startCalls += 1
              if (!blocked) {
                blocked = true
                await route.abort('failed')
                return
              }
            }
            await route.continue()
          },
        )
        await page.goto(`/${locale}/contact`, { waitUntil: 'networkidle' })
        expect(blocked).toBe(true)
        await fillToStep3(page, email)
        // No wait for the fill time here: the form itself waits it out for the new token.
        await page.locator('[data-quote-submit]').click()
        await expect(page.locator('[data-component="message-sent-dialog"]')).toBeVisible({
          timeout: 15_000,
        })
        expect(startCalls).toBeGreaterThanOrEqual(2)
        expect(await findQuotes(baseURL, token, email)).toHaveLength(1)
      })

      test('item 3: a start token older than its max age is fetched again before the send', async ({
        page,
      }) => {
        await page.setExtraHTTPHeaders({ 'x-real-ip': nextIp(viewport.width) })
        const email = uniqueEmail('stale-token', locale, viewport.width)
        let startCalls = 0
        // The order of the form's calls: a start-token fetch (server action) or the send (route).
        const actionCalls: ('start' | 'send')[] = []
        page.on('request', (request) => {
          if (isStartActionRequest(request)) {
            startCalls += 1
            actionCalls.push('start')
          } else if (isQuoteSendRequest(request)) {
            actionCalls.push('send')
          }
        })
        await page.clock.install()
        await page.goto(`/${locale}/contact`, { waitUntil: 'networkidle' })
        await expect.poll(() => startCalls).toBe(1)
        await fillToStep3(page, email)
        await page.waitForTimeout(MIN_FILL_WAIT_MS)
        // The browser's clock jumps a day ahead: the token it holds is now stale.
        await page.clock.setSystemTime(Date.now() + 25 * 60 * 60 * 1000)
        await page.locator('[data-quote-submit]').click()
        await expect(page.locator('[data-component="message-sent-dialog"]')).toBeVisible({
          timeout: 15_000,
        })
        // Exactly one new token is fetched between the page's first fetch and the send. After the
        // success the form resets and fetches another (item 2); that call follows the send.
        expect(actionCalls.slice(0, actionCalls.indexOf('send') + 1)).toEqual([
          'start',
          'start',
          'send',
        ])
        expect(await findQuotes(baseURL, token, email)).toHaveLength(1)
      })

      test('item 8: ?service= pre-selects a clearly matching service; unknown values are ignored', async ({
        page,
      }) => {
        await page.setExtraHTTPHeaders({ 'x-real-ip': nextIp(viewport.width) })
        const pressed = page.locator('[data-service-chip][aria-pressed="true"]')

        const mapped = await page.goto(
          `/${locale}/contact?service=hvac-ventilation-refrigeration#quote`,
          { waitUntil: 'networkidle' },
        )
        expect(mapped?.status()).toBe(200)
        await expect(pressed).toHaveCount(1)
        await expect(page.locator('[data-service-chip="hvac"]')).toHaveAttribute(
          'aria-pressed',
          'true',
        )
        // Only the service: the other questions still wait for the visitor.
        await expect(page.locator('#quote-project-type')).toHaveValue('')

        for (const ignored of [
          'mep-works',
          'no-such-service',
          '%3Cscript%3Ealert(1)%3C%2Fscript%3E',
          'HVAC',
          '..%2F..%2Fadmin',
        ]) {
          const response = await page.goto(`/${locale}/contact?service=${ignored}`, {
            waitUntil: 'networkidle',
          })
          expect(response?.status(), ignored).toBe(200)
          await expect(page.locator('[data-component="quote-form"]'), ignored).toBeVisible()
          await expect(pressed, ignored).toHaveCount(0)
        }
      })

      test('item 8: ?project= is kept in sourcePage; an unknown project is ignored', async ({
        page,
      }) => {
        await page.setExtraHTTPHeaders({ 'x-real-ip': nextIp(viewport.width) })

        const known = uniqueEmail('project', locale, viewport.width)
        await page.goto(`/${locale}/contact?project=sofitel-makkah-hotel#quote`, {
          waitUntil: 'networkidle',
        })
        await fillToStep3(page, known)
        await page.waitForTimeout(MIN_FILL_WAIT_MS)
        await page.locator('[data-quote-submit]').click()
        await expect(page.locator('[data-component="message-sent-dialog"]')).toBeVisible()
        const knownDocs = await findQuotes(baseURL, token, known)
        expect(knownDocs).toHaveLength(1)
        expect(knownDocs[0].sourcePage).toBe(`/${locale}/contact?project=sofitel-makkah-hotel`)

        const unknown = uniqueEmail('no-project', locale, viewport.width)
        await page.goto(`/${locale}/contact?project=no-such-project-p5t5`, {
          waitUntil: 'networkidle',
        })
        await fillToStep3(page, unknown)
        await page.waitForTimeout(MIN_FILL_WAIT_MS)
        await page.locator('[data-quote-submit]').click()
        await expect(page.locator('[data-component="message-sent-dialog"]')).toBeVisible()
        const unknownDocs = await findQuotes(baseURL, token, unknown)
        expect(unknownDocs).toHaveLength(1)
        expect(unknownDocs[0].sourcePage).toBe(`/${locale}/contact`)
      })

      test('item 9: hiding "Get in touch" in the CMS keeps the quote form', async ({ page }) => {
        await page.setExtraHTTPHeaders({ 'x-real-ip': nextIp(viewport.width) })
        const headers = { Authorization: `JWT ${token}`, 'content-type': 'application/json' }
        const before = await fetch(
          `${baseURL}/api/globals/contact-page?locale=en&draft=true&depth=0`,
          { headers },
        )
        expect(before.status).toBe(200)
        const original = (await before.json()) as { getInTouch?: { enabled?: boolean | null } }
        const originalEnabled = original.getInTouch?.enabled !== false

        const setEnabled = async (enabled: boolean): Promise<void> => {
          const response = await fetch(`${baseURL}/api/globals/contact-page?locale=en`, {
            method: 'POST',
            headers,
            body: JSON.stringify({ getInTouch: { enabled }, _status: 'published' }),
          })
          expect(response.status).toBe(200)
        }

        try {
          await setEnabled(false)
          const response = await page.goto(`/${locale}/contact`, { waitUntil: 'networkidle' })
          expect(response?.status()).toBe(200)
          const section = page.locator('[data-section="get-in-touch"]')
          await expect(section).toHaveAttribute('data-get-in-touch-intro', 'hidden')
          await expect(section.locator('[data-channel]')).toHaveCount(0)
          await expect(page.locator('[data-component="quote-form"]')).toBeVisible()
          await expect(page.locator('#quote')).toBeVisible()
          // The form still works: step 1 to step 2.
          await answerQuoteStep1(page)
          await page.locator('[data-quote-next="step-1"]').click()
          await expect(page.locator('[data-quote-step="2"]')).toBeVisible()
        } finally {
          await setEnabled(originalEnabled)
        }

        await page.goto(`/${locale}/contact`, { waitUntil: 'networkidle' })
        await expect(page.locator('[data-section="get-in-touch"]')).toHaveAttribute(
          'data-get-in-touch-intro',
          originalEnabled ? 'shown' : 'hidden',
        )
      })
    })
  }
}
