import { type Browser, type BrowserContext, expect, test } from '@playwright/test'

import { ensureE2EAdminToken } from './global-setup'

/**
 * R-3 / audit D-03, on a running production build: editing a media alt text shows on the page that
 * embeds it without a restart (the cached project getter carries `collection:media`).
 */
function resolveBaseURL(): string {
  return (process.env.SERVER_URL ?? 'http://localhost:3000').replace(/\/+$/, '')
}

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

test.describe('R-3 D-03 — a media edit reaches the page that embeds it', () => {
  test('editing a project cover alt shows on /en/projects/<slug> without a restart', async ({
    browser,
  }) => {
    test.setTimeout(120_000)
    const baseURL = resolveBaseURL()
    const token = await ensureE2EAdminToken(baseURL)
    const auth = { Authorization: `JWT ${token}` }

    const listed = await fetch(
      `${baseURL}/api/projects?locale=en&depth=1&limit=1&where[_status][equals]=published&where[coverImage][exists]=true`,
      { headers: auth },
    )
    expect(listed.status).toBe(200)
    const project = (
      (await listed.json()) as { docs: { slug: string; coverImage: { id: number; alt: string } }[] }
    ).docs.at(0)
    if (!project) {
      throw new Error('the seed has no published project with a cover image')
    }
    const mediaId = project.coverImage.id
    const originalAlt = project.coverImage.alt
    const editedAlt = `${originalAlt} (R-3 D-03 ${String(Date.now())})`

    const setAlt = async (alt: string): Promise<void> => {
      const response = await fetch(`${baseURL}/api/media/${String(mediaId)}?locale=en`, {
        method: 'PATCH',
        headers: { ...auth, 'content-type': 'application/json' },
        body: JSON.stringify({ alt }),
      })
      expect(response.status).toBe(200)
    }

    const context = await newVisitorContext(browser)
    try {
      const page = await context.newPage()
      const projectUrl = `${baseURL}/en/projects/${project.slug}`
      await page.goto(projectUrl, { waitUntil: 'load' })
      await expect(page.locator(`img[alt="${originalAlt}"]`).first()).toBeAttached()

      await setAlt(editedAlt)
      const savedAt = Date.now()
      const afterEdit = await page.goto(projectUrl, { waitUntil: 'load' })
      // V-R3-1 diagnostics: what served the read, and how long after the save.
      test.info().annotations.push({
        type: 'read-after-alt-edit',
        description: JSON.stringify({
          msSinceSave: Date.now() - savedAt,
          status: afterEdit?.status() ?? null,
          xNextjsCache: afterEdit?.headers()['x-nextjs-cache'] ?? null,
          cacheControl: afterEdit?.headers()['cache-control'] ?? null,
        }),
      })
      await expect(page.locator(`img[alt="${editedAlt}"]`).first()).toBeAttached()
    } finally {
      await setAlt(originalAlt)
      await context.close()
    }
  })
})
