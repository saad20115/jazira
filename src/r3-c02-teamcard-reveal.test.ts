import fs from 'node:fs'
import path from 'node:path'

import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it } from 'vitest'

import { isTeamCardContentEntered, TeamCard } from '@/components/TeamCard'

/**
 * R-3 / audit C-02: the TeamCard scroll reveal is progressive enhancement (docs/05-design.md §20).
 * The pending ("before reveal") state may hide the card only under `html[data-motion="on"]`, which
 * the motion controller sets only when JavaScript runs, `IntersectionObserver` exists and reduced
 * motion is off. Without JavaScript, or without the observer, the portrait stays visible.
 */
const TEAM_CARD_CSS = fs.readFileSync(
  path.resolve(process.cwd(), 'src', 'components', 'TeamCard.module.css'),
  'utf8',
)

const MOTION_GATE = ":global(html[data-motion='on'])"

function rulesHidingPendingContent(css: string): string[] {
  const hiding: string[] = []
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '')
  for (const match of withoutComments.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    const selectorList = match[1]
    const body = match[2]
    if (!/opacity\s*:\s*0\s*;/.test(body)) continue
    for (const selector of selectorList.split(',')) {
      if (selector.includes('.scrollPending')) {
        hiding.push(selector.trim())
      }
    }
  }
  return hiding
}

const SAMPLE_MEMBER = {
  name: 'Eng. Sample Member',
  position: 'Engineer',
  photo: null,
  linkedin: null,
  bio: null,
}

describe('R-3 C-02 — TeamCard reveal is hidden only under html[data-motion="on"]', () => {
  it('every rule that hides a pending card is scoped to the motion gate', () => {
    const hiding = rulesHidingPendingContent(TEAM_CARD_CSS)
    expect(hiding.length).toBeGreaterThan(0)
    for (const selector of hiding) {
      expect(selector.startsWith(MOTION_GATE), selector).toBe(true)
    }
  })

  it('the server HTML of a pending card hides nothing by itself (no inline style, no hidden attribute)', () => {
    const html = renderToStaticMarkup(
      React.createElement(TeamCard, { member: SAMPLE_MEMBER, locale: 'en', animateOnScroll: true }),
    )
    expect(html).toContain('data-scroll-entered="false"')
    expect(html).not.toContain('style=')
    expect(html).not.toMatch(/\shidden(?:=|\s|>)/)
  })

  it('a card counts as entered when IntersectionObserver is missing', () => {
    expect(
      isTeamCardContentEntered({
        animateOnScroll: true,
        prefersReducedMotion: false,
        hasEntered: false,
        observerSupported: false,
      }),
    ).toBe(true)
    expect(
      isTeamCardContentEntered({
        animateOnScroll: true,
        prefersReducedMotion: false,
        hasEntered: false,
        observerSupported: true,
      }),
    ).toBe(false)
    expect(
      isTeamCardContentEntered({
        animateOnScroll: true,
        prefersReducedMotion: true,
        hasEntered: false,
        observerSupported: true,
      }),
    ).toBe(true)
    expect(
      isTeamCardContentEntered({
        animateOnScroll: false,
        prefersReducedMotion: false,
        hasEntered: false,
        observerSupported: true,
      }),
    ).toBe(true)
  })
})
