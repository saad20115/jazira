import { type Browser, type BrowserContext, expect, test } from '@playwright/test'

import { arDictionary } from '../../src/i18n/ar'
import { enDictionary } from '../../src/i18n/en'
import { ensureE2EAdminToken, setArabicEnabledViaApi } from './global-setup'

/**
 * R-3 / audit C-10 (WCAG 2.2.2), on a running production build: with a hero background video set,
 * the video has a labelled, keyboard-operable pause/play control, uses `preload="metadata"`, never
 * carries `autoplay`, and stays still under reduced motion. The test uploads a short WebM it
 * records in the browser, sets it as the hero video, and restores the home page afterwards.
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

/** Records a short WebM in the browser (no file fixture needed). */
async function recordWebm(browser: Browser): Promise<Buffer> {
  const context = await browser.newContext()
  try {
    const page = await context.newPage()
    await page.goto('about:blank')
    const base64 = await page.evaluate(async () => {
      const canvas = document.createElement('canvas')
      canvas.width = 320
      canvas.height = 180
      const ctx = canvas.getContext('2d')
      if (!ctx) throw new Error('no 2d context')
      const stream = canvas.captureStream(15)
      const recorder = new MediaRecorder(stream, { mimeType: 'video/webm' })
      const chunks: Blob[] = []
      recorder.ondataavailable = (event) => {
        chunks.push(event.data)
      }
      let frame = 0
      const timer = window.setInterval(() => {
        ctx.fillStyle = frame % 2 === 0 ? 'navy' : 'goldenrod'
        ctx.fillRect(0, 0, canvas.width, canvas.height)
        frame += 1
      }, 66)
      const stopped = new Promise<void>((resolve) => {
        recorder.onstop = () => {
          resolve()
        }
      })
      recorder.start(250)
      await new Promise((resolve) => window.setTimeout(resolve, 2000))
      recorder.stop()
      await stopped
      window.clearInterval(timer)
      const bytes = new Uint8Array(await new Blob(chunks, { type: 'video/webm' }).arrayBuffer())
      let binary = ''
      for (const byte of bytes) binary += String.fromCharCode(byte)
      return window.btoa(binary)
    })
    return Buffer.from(base64, 'base64')
  } finally {
    await context.close()
  }
}

test.describe('R-3 C-10 — hero background video: pause control, reduced motion, preload', () => {
  test.describe.configure({ mode: 'serial' })
  test.setTimeout(180_000)

  const baseURL = resolveBaseURL()
  let token = ''
  let videoId: number | string | null = null
  let originalBackground: number | null = null

  const setHeroMedia = async (
    background: number | null,
    backgroundVideo: number | string | null,
  ): Promise<void> => {
    const response = await fetch(`${baseURL}/api/globals/home-page?locale=en`, {
      method: 'POST',
      headers: { Authorization: `JWT ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ hero: { background, backgroundVideo }, _status: 'published' }),
    })
    expect(response.status).toBe(200)
  }

  test.beforeAll(async ({ browser }) => {
    token = await ensureE2EAdminToken(baseURL)
    const before = await fetch(`${baseURL}/api/globals/home-page?locale=en&depth=0`, {
      headers: { Authorization: `JWT ${token}` },
    })
    expect(before.status).toBe(200)
    const home = (await before.json()) as { hero?: { background?: number | null } }
    originalBackground = home.hero?.background ?? null

    const webm = await recordWebm(browser)
    const form = new FormData()
    form.append('file', new Blob([new Uint8Array(webm)], { type: 'video/webm' }), 'r3-hero.webm')
    form.append('_payload', JSON.stringify({ title: 'R-3 hero video (e2e)' }))
    const created = await fetch(`${baseURL}/api/videos?locale=en`, {
      method: 'POST',
      headers: { Authorization: `JWT ${token}` },
      body: form,
    })
    expect(created.status).toBe(201)
    videoId = ((await created.json()) as { doc: { id: number | string } }).doc.id
    await setHeroMedia(null, videoId)
  })

  test.afterAll(async () => {
    if (videoId === null) return
    await setHeroMedia(originalBackground, null)
    await fetch(`${baseURL}/api/videos/${String(videoId)}`, {
      method: 'DELETE',
      headers: { Authorization: `JWT ${token}` },
    })
  })

  test('en: preload="metadata", no autoplay attribute, plays, and the control pauses and plays by click and keyboard', async ({
    browser,
  }) => {
    const context = await newVisitorContext(browser, { reducedMotion: 'no-preference' })
    try {
      const page = await context.newPage()
      await page.goto(`${baseURL}/en`, { waitUntil: 'load' })
      const video = page.locator('[data-home-section="hero"] video')
      await expect(video).toHaveCount(1)
      await expect(video).toHaveAttribute('preload', 'metadata')
      expect(await video.getAttribute('autoplay')).toBeNull()

      const isPlaying = (): Promise<boolean> =>
        video.evaluate((node) => {
          const el = node as HTMLVideoElement
          return !el.paused && !el.ended
        })
      await expect.poll(isPlaying, { timeout: 15_000 }).toBe(true)

      const toggle = page.locator('[data-hero-video-toggle]')
      await expect(toggle).toBeVisible()
      await expect(toggle).toHaveAccessibleName(enDictionary.home.pauseHeroVideo)

      await toggle.click()
      await expect.poll(isPlaying).toBe(false)
      await expect(toggle).toHaveAccessibleName(enDictionary.home.playHeroVideo)

      await toggle.focus()
      await page.keyboard.press('Enter')
      await expect.poll(isPlaying).toBe(true)
      await expect(toggle).toHaveAccessibleName(enDictionary.home.pauseHeroVideo)

      await page.keyboard.press('Space')
      await expect.poll(isPlaying).toBe(false)
      await expect(toggle).toHaveAccessibleName(enDictionary.home.playHeroVideo)
    } finally {
      await context.close()
    }
  })

  test('reduced motion: the video does not play by itself; the control offers play', async ({
    browser,
  }) => {
    const context = await newVisitorContext(browser, { reducedMotion: 'reduce' })
    try {
      const page = await context.newPage()
      await page.goto(`${baseURL}/en`, { waitUntil: 'load' })
      const video = page.locator('[data-home-section="hero"] video')
      await expect(video).toHaveCount(1)
      await page.waitForTimeout(2_000)
      const state = await video.evaluate((node) => {
        const el = node as HTMLVideoElement
        return { paused: el.paused, currentTime: el.currentTime }
      })
      expect(state.paused).toBe(true)
      expect(state.currentTime).toBe(0)
      const toggle = page.locator('[data-hero-video-toggle]')
      await expect(toggle).toBeVisible()
      await expect(toggle).toHaveAccessibleName(enDictionary.home.playHeroVideo)
    } finally {
      await context.close()
    }
  })

  test('ar: the control is labelled from the Arabic dictionary', async ({ browser }) => {
    await setArabicEnabledViaApi(baseURL, token, true)
    const context = await newVisitorContext(browser, { reducedMotion: 'reduce' })
    try {
      const page = await context.newPage()
      await page.goto(`${baseURL}/ar`, { waitUntil: 'load' })
      const toggle = page.locator('[data-hero-video-toggle]')
      await expect(toggle).toBeVisible()
      await expect(toggle).toHaveAccessibleName(arDictionary.home.playHeroVideo)
    } finally {
      await context.close()
      await setArabicEnabledViaApi(baseURL, token, false)
    }
  })
})
