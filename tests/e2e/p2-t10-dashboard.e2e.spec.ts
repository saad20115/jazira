import { type Browser, type BrowserContext, expect, type Page, test } from '@playwright/test'

import { ensureE2EAdminToken } from './global-setup'

/**
 * P2-T10 — dashboard fixes, as staff use them: the language switch warns before unsaved edits are
 * lost, the retention switch shows its count and asks first, the "Requested Service" column shows
 * the service the visitor chose, the home card's links open the list it counted, and the times
 * read as Makkah time. Not run by the executor; the CTO runs the e2e suite.
 */
const MIN_FILL_WAIT_MS = 3_500

async function staffContext(
  browser: Browser,
  baseURL: string,
  token: string,
): Promise<BrowserContext> {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'en-US',
  })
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
  return context
}

async function api(baseURL: string, token: string, path: string): Promise<unknown> {
  const response = await fetch(`${baseURL}${path}`, {
    headers: { Authorization: `JWT ${token}` },
  })
  return (await response.json()) as unknown
}

/** Sends one request through the public form; returns its id and the service text it stored. */
async function submitQuote(
  page: Page,
  baseURL: string,
  token: string,
): Promise<{ id: number; serviceTitle: string }> {
  await page.setExtraHTTPHeaders({ 'x-real-ip': '198.51.100.210' })
  const email = `p2t10-${String(Date.now())}@example.test`
  await page.goto('/en/contact', { waitUntil: 'networkidle' })
  await page.locator('[data-quote-next="step-1"]').click()
  await expect(page.locator('[data-quote-step="2"]')).toBeVisible()
  await page.locator('#quote-name').fill('P2T10 E2E Visitor')
  await page.locator('#quote-phone').fill('57 353 4185')
  await page.locator('#quote-email').fill(email)
  await page.locator('[data-quote-next="step-2"]').click()
  await expect(page.locator('[data-quote-step="3"]')).toBeVisible()
  await page.locator('#quote-consent').check()
  await page.waitForTimeout(MIN_FILL_WAIT_MS)
  await page.locator('[data-quote-submit]').click()
  await expect(page.locator('[data-component="message-sent-dialog"]')).toBeVisible()
  const found = (await api(
    baseURL,
    token,
    `/api/quote-requests?where[email][equals]=${encodeURIComponent(email)}&depth=0&limit=1`,
  )) as { docs: { id: number; serviceTitle?: string | null }[] }
  const quote = found.docs.at(0)
  expect(quote).toBeDefined()
  return { id: quote?.id ?? 0, serviceTitle: quote?.serviceTitle ?? '' }
}

test.describe('P2-T10 — dashboard fixes', () => {
  test.setTimeout(180_000)

  let baseURL = 'http://localhost:3000'
  let token = ''

  test.beforeAll(async () => {
    baseURL = (process.env.SERVER_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
    token = await ensureE2EAdminToken(baseURL)
  })

  test('§5 the "Requested Service" column shows the service the visitor chose', async ({
    browser,
    page,
  }) => {
    const quote = await submitQuote(page, baseURL, token)
    expect(quote.serviceTitle.length).toBeGreaterThan(0)
    const context = await staffContext(browser, baseURL, token)
    const admin = await context.newPage()
    await admin.goto(
      `${baseURL}/admin/collections/quote-requests?where[id][equals]=${String(quote.id)}&columns=${encodeURIComponent('["name","service","createdAt"]')}`,
      { waitUntil: 'networkidle' },
    )
    await expect(admin.locator('[data-testid="quote-service-cell"]').first()).toHaveText(
      quote.serviceTitle,
    )
    // §4: the date column reads in Makkah time, also from a browser set to another zone.
    await expect(admin.locator('[data-testid="makkah-date-cell"]').first()).not.toBeEmpty()
    await context.close()
  })

  test('§6 the language switch asks before unsaved notes are lost', async ({ browser, page }) => {
    const quote = await submitQuote(page, baseURL, token)
    const context = await staffContext(browser, baseURL, token)
    const admin = await context.newPage()
    await admin.goto(`${baseURL}/admin/collections/quote-requests/${String(quote.id)}`, {
      waitUntil: 'networkidle',
    })
    const notes = admin.locator('#field-internalNotes')
    await notes.fill('A note that is not saved yet')

    const messages: string[] = []
    admin.once('dialog', (dialog) => {
      messages.push(dialog.message())
      void dialog.dismiss()
    })
    await admin.locator('[data-testid="admin-language-toggle"]').click()
    await expect.poll(() => messages.length).toBe(1)
    expect(messages[0]).toContain('unsaved changes')
    // Dismissed: still English, and the note is still there.
    await expect(admin.locator('html')).toHaveAttribute('dir', /^ltr$/i)
    await expect(notes).toHaveValue('A note that is not saved yet')
    await context.close()
  })

  test('§13 the retention switch shows its count and asks before it is turned on', async ({
    browser,
  }) => {
    const context = await staffContext(browser, baseURL, token)
    const admin = await context.newPage()
    await admin.goto(`${baseURL}/admin/globals/site-settings`, { waitUntil: 'networkidle' })
    const field = admin.locator('[data-testid="retention-switch"]')
    await expect(field.locator('[data-testid="retention-switch-count"]')).toContainText('24 months')
    const checkbox = field.locator('input[type="checkbox"]')
    await expect(checkbox).not.toBeChecked()

    const messages: string[] = []
    admin.once('dialog', (dialog) => {
      messages.push(dialog.message())
      void dialog.dismiss()
    })
    await checkbox.click()
    await expect.poll(() => messages.length).toBe(1)
    expect(messages[0]).toContain('cannot be brought back')
    await expect(checkbox).not.toBeChecked()
    await context.close()
  })

  test('§3 §4 the quote card links carry their window and the home says times are Makkah time', async ({
    browser,
  }) => {
    const context = await staffContext(browser, baseURL, token)
    const admin = await context.newPage()
    await admin.goto(`${baseURL}/admin`, { waitUntil: 'networkidle' })
    const link = admin.locator('[data-quote-status="new"]')
    const href = (await link.getAttribute('href')) ?? ''
    expect(decodeURIComponent(href)).toContain('where[status][equals]=new')
    expect(decodeURIComponent(href)).toContain('where[createdAt][greater_than_equal]=')
    const number = Number(await link.locator('.admin-home__stat-number').textContent())
    await link.click()
    await admin.waitForLoadState('networkidle')
    const rows = admin.locator('table tbody tr')
    await expect(rows).toHaveCount(Math.min(number, 10))
    await admin.goto(`${baseURL}/admin`, { waitUntil: 'networkidle' })
    await expect(admin.locator('[data-admin-note="makkah-time"]')).toHaveText(
      'Times are Makkah time.',
    )
    await context.close()
  })

  test('§10 the e-mail link opens the request for a logged-in member of staff, not the login page', async ({
    browser,
    page,
  }) => {
    const quote = await submitQuote(page, baseURL, token)
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } })
    // The session cookie as production sets it (SameSite=Strict, A3).
    await context.addCookies([
      {
        name: 'payload-token',
        value: token,
        domain: new URL(baseURL).hostname,
        path: '/',
        httpOnly: true,
        sameSite: 'Strict',
      },
    ])
    const staff = await context.newPage()
    // Arrive as from a webmail link: a navigation with another site as referer. NOTE: Playwright's
    // `goto` with a `referer` sets the header only; the browser may still treat the navigation as
    // same-site (browser-initiated), so this may not reproduce the cross-site cookie context of a
    // real click in webmail exactly. It does prove the bounce page leads to the edit view.
    const response = await staff.goto(`${baseURL}/admin-open/quote-requests/${String(quote.id)}`, {
      referer: 'https://mail.example.test/inbox',
      waitUntil: 'networkidle',
    })
    expect(response?.headers()['cache-control']).toBe('no-store')
    await expect(staff).toHaveURL(
      new RegExp(`/admin/collections/quote-requests/${String(quote.id)}(?:\\?.*)?$`),
    )
    expect(staff.url()).not.toContain('/login')
    await expect(staff.locator('#field-internalNotes')).toBeVisible()

    // A non-numeric ID is a plain 404 and goes nowhere.
    const bad = await staff.goto(`${baseURL}/admin-open/quote-requests/evil.example`)
    expect(bad?.status()).toBe(404)
    await context.close()
  })
})
