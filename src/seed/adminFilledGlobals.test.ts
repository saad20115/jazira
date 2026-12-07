import { describe, expect, it } from 'vitest'

import { hasAdminContent, isNavigationFilled, isSiteSettingsFilled } from './adminFilledGlobals'

describe('P2-T10 §14 the seed keeps site settings and navigation an admin filled in', () => {
  it('an empty global, or one holding only defaults and switches, is not filled', () => {
    expect(isSiteSettingsFilled({})).toBe(false)
    expect(isSiteSettingsFilled(null)).toBe(false)
    // What Payload stores the first time the global is saved (e.g. the Arabic switch turned on).
    expect(
      isSiteSettingsFilled({
        id: 1,
        arabicEnabled: true,
        quoteRetentionDeleteEnabled: false,
        companyName: 'Al Jazira for Imdad Smart Co.',
        email: 'info@aljazira.co',
        phone: '+966 57 353 4185',
        whatsapp: '966573534185',
        office: { mapImage: null },
        socials: [],
        globalType: 'site-settings',
        updatedAt: '2026-11-20T09:00:00.000Z',
      }),
    ).toBe(false)
    expect(isNavigationFilled({ id: 1, header: [], footer: [], headerCta: { link: { type: 'internal', internalRoute: '/', newTab: false } } })).toBe(false)
  })

  it('any text an admin typed, an image or a list row counts as filled', () => {
    expect(isSiteSettingsFilled({ phone: '+966 12 000 0000' })).toBe(true)
    expect(isSiteSettingsFilled({ office: { address: 'Jeddah' } })).toBe(true)
    expect(isSiteSettingsFilled({ defaultSeo: { image: 7 } })).toBe(true)
    expect(isSiteSettingsFilled({ socials: [{ platform: 'x', url: 'https://x.com/a' }] })).toBe(true)
    expect(isNavigationFilled({ header: [{ label: 'Home' }] })).toBe(true)
    expect(isNavigationFilled({ headerCta: { label: 'Call us' } })).toBe(true)
    expect(hasAdminContent('   ')).toBe(false)
    expect(hasAdminContent(false)).toBe(false)
  })
})
