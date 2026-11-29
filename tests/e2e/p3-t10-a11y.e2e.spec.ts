import AxeBuilder from '@axe-core/playwright'
import { type BrowserContext, expect, type Page, test } from '@playwright/test'

import { blockingViolations } from './a11y-exceptions'
import {
  ensureE2EAdminToken,
  restoreSiteSettingsViaApi,
  setArabicEnabledViaApi,
  type SiteSettingsFullSnapshot,
  snapshotSiteSettingsViaApi,
} from './global-setup'

/**
 * P3-T10 §4 + Phase 3 acceptance:
 * - axe-core on every public page in `en` and `ar`: zero serious or critical violations
 *   (WCAG 2.0/2.1/2.2 A and AA rules), except the owner-approved Figma colour pairs
 *   (docs/05-design.md decision 19, owner 2026-11-10; see ./a11y-exceptions.ts);
 * - zero CSP violations and zero hydration warnings in the console on every page;
 * - 404 and the sitemap/robots basics.
 * Arabic is switched on for the Arabic pass and the site settings are restored afterwards.
 */
const WCAG_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa']

interface ConsoleProblem {
  page: string
  text: string
}

function isCspOrHydrationProblem(text: string): boolean {
  return (
    /content security policy/i.test(text) ||
    /refused to (load|execute|apply)/i.test(text) ||
    /hydrat/i.test(text) ||
    /did not match/i.test(text)
  )
}

async function newQuietContext(
  browser: import('@playwright/test').Browser,
  locale: 'en' | 'ar',
): Promise<BrowserContext> {
  const context = await browser.newContext({
    reducedMotion: 'reduce',
    locale: locale === 'ar' ? 'ar-SA' : 'en-US',
  })
  // Skip the one-time intro splash so the page content itself is audited.
  await context.addInitScript(() => {
    window.sessionStorage.setItem('aljazira_intro_seen', '1')
  })
  // P10-1: a blocked eval raises a `securitypolicyviolation` event and may write nothing to the
  // console, so record the events themselves from the first script on every document.
  await context.addInitScript(() => {
    const seen: string[] = []
    ;(window as unknown as { __cspViolations: string[] }).__cspViolations = seen
    document.addEventListener('securitypolicyviolation', (event) => {
      seen.push(`${event.effectiveDirective} blocked ${event.blockedURI || '(inline)'}`)
    })
  })
  return context
}

async function cspViolationsOf(page: Page): Promise<string[]> {
  return await page.evaluate(
    () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? [],
  )
}

async function firstSlug(baseURL: string, kind: 'projects' | 'services'): Promise<string | null> {
  const response = await fetch(`${baseURL}/sitemap.xml`)
  const xml = await response.text()
  const match = new RegExp(`<loc>[^<]*/en/${kind}/([^<]+)</loc>`).exec(xml)
  return match?.[1] ? decodeURIComponent(match[1]) : null
}

async function auditPage(
  page: Page,
  path: string,
  problems: ConsoleProblem[],
): Promise<{ path: string; violations: string[] }> {
  const onConsole = (message: import('@playwright/test').ConsoleMessage): void => {
    if (
      (message.type() === 'error' || message.type() === 'warning') &&
      isCspOrHydrationProblem(message.text())
    ) {
      problems.push({ page: path, text: message.text() })
    }
  }
  page.on('console', onConsole)
  try {
    const response = await page.goto(path, { waitUntil: 'networkidle' })
    expect(response?.status(), `${path} status`).toBeLessThan(400)
    const results = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze()
    for (const violation of await cspViolationsOf(page)) {
      problems.push({ page: path, text: `securitypolicyviolation: ${violation}` })
    }
    // P10-4: the layout template must not repeat a part the page title already ends with.
    const documentTitle = await page.title()
    const titleParts = documentTitle.split(' | ').map((part) => part.trim())
    if (new Set(titleParts).size !== titleParts.length) {
      problems.push({ page: path, text: `document title repeats a part: ${documentTitle}` })
    }
    return { path, violations: blockingViolations(results.violations) }
  } finally {
    page.off('console', onConsole)
  }
}

test.describe('P3-T10 — accessibility (axe), CSP and hydration on every public page', () => {
  test.setTimeout(600_000)

  let baseURL = 'http://localhost:3000'
  let adminToken = ''
  let snapshot: SiteSettingsFullSnapshot | null = null
  const pages: string[] = ['', '/services', '/about', '/projects', '/contact']

  test.beforeAll(async () => {
    baseURL = (process.env.SERVER_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
    adminToken = await ensureE2EAdminToken(baseURL)
    snapshot = await snapshotSiteSettingsViaApi(baseURL, adminToken)
    const projectSlug = await firstSlug(baseURL, 'projects')
    const serviceSlug = await firstSlug(baseURL, 'services')
    expect(projectSlug, 'a published project in the sitemap').not.toBeNull()
    expect(serviceSlug, 'a published service in the sitemap').not.toBeNull()
    pages.push(`/projects/${String(projectSlug)}`, `/services/${String(serviceSlug)}`)
  })

  test.afterAll(async () => {
    if (snapshot && adminToken) {
      await restoreSiteSettingsViaApi(snapshot, adminToken)
    }
  })

  for (const locale of ['en', 'ar'] as const) {
    test(`${locale}: zero serious/critical axe violations, zero CSP and hydration messages`, async ({
      browser,
    }) => {
      await setArabicEnabledViaApi(baseURL, adminToken, locale === 'ar')
      const context = await newQuietContext(browser, locale)
      const page = await context.newPage()
      const problems: ConsoleProblem[] = []
      const results: { path: string; violations: string[] }[] = []
      try {
        for (const subpath of pages) {
          results.push(await auditPage(page, `/${locale}${subpath}`, problems))
        }
        const missing = await page.goto(`/${locale}/p3-t10-this-page-does-not-exist`)
        expect(missing?.status()).toBe(404)
        await expect(page.locator('h1')).toHaveCount(1)
        const notFoundAudit = await new AxeBuilder({ page }).withTags(WCAG_TAGS).analyze()
        results.push({
          path: `/${locale}/<404>`,
          violations: blockingViolations(notFoundAudit.violations),
        })
        await expect(page.locator('html')).toHaveAttribute('lang', locale)
        await expect(page.locator('html')).toHaveAttribute('dir', locale === 'ar' ? 'rtl' : 'ltr')
      } finally {
        await context.close()
      }
      // One assertion for both, so a failing run always shows the axe findings and the console findings.
      expect({
        axe: results.filter((r) => r.violations.length > 0),
        console: problems,
      }).toEqual({ axe: [], console: [] })
    })
  }

  test('WCAG 2.5.8: the footer language switcher is at least 24 x 24 at 1440 (en and ar)', async ({
    browser,
  }) => {
    await setArabicEnabledViaApi(baseURL, adminToken, true)
    for (const locale of ['en', 'ar'] as const) {
      const context = await newQuietContext(browser, locale)
      const page = await context.newPage()
      try {
        await page.setViewportSize({ width: 1440, height: 900 })
        await page.goto(`/${locale}`)
        const switcher = page.getByTestId('footer-language-switcher')
        await switcher.scrollIntoViewIfNeeded()
        const box = await switcher.boundingBox()
        expect(box, `${locale} switcher box`).not.toBeNull()
        expect(box?.width ?? 0).toBeGreaterThanOrEqual(24)
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(24)
      } finally {
        await context.close()
      }
    }
  })

  test('robots.txt points to the sitemap; the sitemap lists English pages and hreflang', async ({
    request,
  }) => {
    await setArabicEnabledViaApi(baseURL, adminToken, false)
    const robots = await (await request.get('/robots.txt')).text()
    expect(robots).toContain(`Sitemap: ${baseURL}/sitemap.xml`)
    expect(robots).toContain('Disallow: /admin')
    const sitemap = await (await request.get('/sitemap.xml')).text()
    expect(sitemap).toContain(`<loc>${baseURL}/en/projects</loc>`)
    expect(sitemap).toContain('hreflang="x-default"')
    expect(sitemap).not.toContain(`<loc>${baseURL}/ar`)
  })
})
