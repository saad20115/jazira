import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { HeroBackgroundVideo } from '@/components/HeroBackgroundVideo'
import { getDictionary } from '@/i18n'

/**
 * R-3 / audit C-10 (WCAG 2.2.2): the hero background video never autoplays from markup, loads only
 * its metadata up front, shows the hero image as its poster when one is given, and comes with a
 * visible pause/play button labelled from the dictionaries. The button sits outside the
 * `aria-hidden` media layer so assistive technology can reach it. Playback starts from JavaScript
 * only when reduced motion is off (checked in the browser by `tests/e2e/r3-c10-hero-video.e2e.spec.ts`).
 */
function render(locale: 'ar' | 'en', poster?: string): string {
  return renderToStaticMarkup(
    React.createElement(
      HeroBackgroundVideo,
      {
        locale,
        src: '/api/videos/file/hero.webm',
        poster,
        layerClassName: 'layer',
        videoClassName: 'media',
        controlClassName: 'control',
      },
      React.createElement('div', { className: 'overlay' }),
    ),
  )
}

describe('R-3 C-10 — hero background video', () => {
  it('server markup: no autoplay attribute, preload="metadata", looped, inline, poster when given', () => {
    const html = render('en', '/api/media/file/hero.webp')
    expect(html).toContain('<video')
    expect(html).not.toMatch(/autoplay/i)
    expect(html).toContain('preload="metadata"')
    expect(html).toContain('poster="/api/media/file/hero.webp"')
    expect(html).toContain('loop=""')
    expect(html).toMatch(/playsinline=""/i)
    expect(render('en')).not.toContain('poster=')
  })

  it('the media layer stays aria-hidden and the control is a real button outside it', () => {
    const html = render('en')
    const layerStart = html.indexOf('<div aria-hidden="true" class="layer">')
    expect(layerStart).toBe(0)
    const buttonIndex = html.indexOf('<button')
    expect(buttonIndex).toBeGreaterThan(html.indexOf('</video>'))
    const layerHtml = html.slice(0, buttonIndex)
    expect(layerHtml.endsWith('</div>')).toBe(true)
    expect(html).toContain('type="button"')
    expect(html).toContain('data-hero-video-toggle=""')
  })

  for (const locale of ['en', 'ar'] as const) {
    it(`${locale}: the control is labelled from the dictionary (play until playback starts)`, () => {
      const dict = getDictionary(locale)
      expect(dict.home.playHeroVideo.trim().length).toBeGreaterThan(0)
      expect(dict.home.pauseHeroVideo.trim().length).toBeGreaterThan(0)
      expect(dict.home.playHeroVideo).not.toBe(dict.home.pauseHeroVideo)
      expect(render(locale)).toContain(`aria-label="${dict.home.playHeroVideo}"`)
    })
  }

  it('the two locales use their own labels', () => {
    expect(getDictionary('ar').home.pauseHeroVideo).not.toBe(
      getDictionary('en').home.pauseHeroVideo,
    )
  })
})
