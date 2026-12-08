import fs from 'node:fs'
import path from 'node:path'

import { type Browser, type BrowserContext, expect, test } from '@playwright/test'

import { ensureE2EAdminToken, setArabicEnabledViaApi } from './global-setup'

/**
 * R-3 / audit C-05, on a running production build: the font preloads rendered in `<head>` of
 * `/en` and `/ar` are exactly the build-time list for that locale, and every one is served.
 */
function resolveBaseURL(): string {
  return (process.env.SERVER_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
}

const FONT_PRELOAD_MANIFEST = path.resolve(
  process.cwd(),
  '.next',
  'static',
  'aljazira-font-preloads.json',
)

async function newVisitorContext(
  browser: Browser,
  options: Parameters<Browser['newContext']>[0] = {},
): Promise<BrowserContext> {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 }, ...options })
  await context.addInitScript(() => {
    window.sessionStorage.setItem('aljazira_intro_seen', '1')
  })
  return context
}

async function renderedFontPreloads(
  browser: Browser,
  baseURL: string,
  locale: 'ar' | 'en',
): Promise<string[]> {
  const context = await newVisitorContext(browser)
  try {
    const page = await context.newPage()
    const response = await page.goto(`${baseURL}/${locale}`, { waitUntil: 'load' })
    expect(response?.status()).toBe(200)
    expect(new URL(page.url()).pathname).toBe(`/${locale}`)
    return await page.$$eval('head link[rel="preload"][as="font"]', (links) =>
      links.map((link) => link.getAttribute('href') ?? ''),
    )
  } finally {
    await context.close()
  }
}

test.describe('R-3 C-05 — font preloads come from the build-time list', () => {
  test('/en and /ar preload exactly their own build-time fonts, and every one is served', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const baseURL = resolveBaseURL()
    expect(fs.existsSync(FONT_PRELOAD_MANIFEST)).toBe(true)
    const manifest = JSON.parse(fs.readFileSync(FONT_PRELOAD_MANIFEST, 'utf8')) as {
      ar: string[]
      en: string[]
    }
    expect(manifest.en.length).toBeGreaterThan(0)
    expect(manifest.ar.length).toBeGreaterThan(0)

    const token = await ensureE2EAdminToken(baseURL)
    const en = await renderedFontPreloads(browser, baseURL, 'en')
    let ar: string[] = []
    await setArabicEnabledViaApi(baseURL, token, true)
    try {
      ar = await renderedFontPreloads(browser, baseURL, 'ar')
    } finally {
      await setArabicEnabledViaApi(baseURL, token, false)
    }

    expect([...en].sort()).toEqual([...manifest.en].sort())
    expect([...ar].sort()).toEqual([...manifest.ar].sort())
    expect(en.filter((href) => ar.includes(href))).toEqual([])

    for (const href of [...en, ...ar]) {
      const response = await fetch(`${baseURL}${href}`)
      expect(response.status, href).toBe(200)
      expect(response.headers.get('content-type') ?? '', href).toContain('font/woff2')
    }
  })
})
