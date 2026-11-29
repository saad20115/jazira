import { expect, type Page, test } from '@playwright/test'

/**
 * R-5 §1 (external review 2026-11-19, reproduced 2026-11-29): the live 3D card needs
 * `'wasm-unsafe-eval'`, which only Home's CSP carries, and a CSP belongs to the document. Every link
 * to Home must therefore load Home as a new document with its own CSP, not as a client navigation.
 */
async function followToHome(page: Page, click: () => Promise<void>): Promise<string> {
  const homeDocument = page.waitForResponse(
    (response) =>
      response.request().resourceType() === 'document' &&
      new URL(response.url()).pathname === '/en',
    { timeout: 15_000 },
  )
  await click()
  const response = await homeDocument
  await page.waitForURL(/\/en\/?$/)
  return response.headers()['content-security-policy'] ?? ''
}

test.describe('R-5 §1 — links to Home load Home with its own CSP', () => {
  test.use({ viewport: { width: 1440, height: 900 } })

  test.beforeEach(async ({ context }) => {
    await context.addInitScript(() => {
      window.sessionStorage.setItem('aljazira_intro_seen', '1')
    })
  })

  test('the header logo from an inner page', async ({ page }) => {
    await page.goto('/en/services', { waitUntil: 'networkidle' })
    const csp = await followToHome(page, () => page.locator('header a[href="/en"]').first().click())
    expect(csp).toContain("'wasm-unsafe-eval'")
    expect(csp).toContain("worker-src 'self'")
  })

  test('the Home breadcrumb from an inner page', async ({ page }) => {
    await page.goto('/en/about', { waitUntil: 'networkidle' })
    const crumb = page.locator('nav ol a[href="/en"]').first()
    await expect(crumb).toBeVisible()
    const csp = await followToHome(page, () => crumb.click())
    expect(csp).toContain("'wasm-unsafe-eval'")
  })

  test('the phone menu logo from an inner page', async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 })
    await page.goto('/en/projects', { waitUntil: 'networkidle' })
    await page.locator('header button[aria-controls]').first().click()
    const drawerLogo = page.locator('[role="dialog"] a[href="/en"]').first()
    await expect(drawerLogo).toBeVisible()
    const csp = await followToHome(page, () => drawerLogo.click())
    expect(csp).toContain("'wasm-unsafe-eval'")
  })
})
