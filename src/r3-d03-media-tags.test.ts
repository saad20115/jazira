import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * R-3 / audit D-03: a media or video edit purges `collection:media` / `collection:videos`
 * (`src/hooks/revalidate.ts`). Every cached getter that returns documents with populated uploads
 * must therefore carry those tags, so the pages that embed the upload show the new alt text,
 * caption or file without a restart. The about page also reads a stat (`story.badgeStat`).
 */
const cachedReads: { keyParts: string[]; tags: string[] }[] = []

vi.mock('server-only', () => ({}))
vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
vi.mock('payload', async (importOriginal) => {
  const actual = await importOriginal<typeof import('payload')>()
  return {
    ...actual,
    getPayload: () =>
      Promise.resolve({
        auth: () => Promise.resolve({ user: null }),
        find: () =>
          Promise.resolve({
            docs: [],
            totalDocs: 0,
            totalPages: 0,
            page: 1,
            limit: 10,
            pagingCounter: 1,
            hasPrevPage: false,
            hasNextPage: false,
          }),
        findGlobal: () => Promise.resolve({}),
        logger: { warn: () => undefined },
      }),
  }
})
vi.mock('next/headers', () => ({
  draftMode: () => Promise.resolve({ isEnabled: false }),
  headers: () => Promise.resolve(new Headers()),
}))
vi.mock('next/cache', () => ({
  unstable_cache: (
    fn: () => Promise<unknown>,
    keyParts: string[],
    options: { tags?: string[] },
  ): (() => Promise<unknown>) => {
    cachedReads.push({ keyParts, tags: options.tags ?? [] })
    return fn
  },
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))

import {
  getAboutPage,
  getBrands,
  getContactPage,
  getHomePage,
  getMaterials,
  getNavigation,
  getPrivacyPage,
  getProjectBySlug,
  getProjects,
  getProjectsPage,
  getRelatedProjects,
  getServiceBySlug,
  getServices,
  getServicesPage,
  getSiteSettings,
  getTeamMembers,
} from '@/lib/cms'

async function tagsOf(read: () => Promise<unknown>): Promise<string[]> {
  cachedReads.length = 0
  await read()
  expect(cachedReads).toHaveLength(1)
  return cachedReads[0]?.tags ?? []
}

const MEDIA = 'collection:media'
const VIDEOS = 'collection:videos'

describe('R-3 D-03 — getters that return uploads are purged by media and video edits', () => {
  beforeEach(() => {
    cachedReads.length = 0
  })

  const globals: [string, () => Promise<unknown>][] = [
    ['site-settings', () => getSiteSettings('en')],
    ['navigation', () => getNavigation('en')],
    ['home-page', () => getHomePage('en')],
    ['services-page', () => getServicesPage('en')],
    ['about-page', () => getAboutPage('en')],
    ['projects-page', () => getProjectsPage('en')],
    ['contact-page', () => getContactPage('en')],
    ['privacy-page', () => getPrivacyPage('ar')],
  ]

  for (const [slug, read] of globals) {
    it(`global ${slug} carries collection:media and collection:videos`, async () => {
      const tags = await tagsOf(read)
      expect(tags).toContain(`global:${slug}`)
      expect(tags).toContain(MEDIA)
      expect(tags).toContain(VIDEOS)
    })
  }

  it('the about page also carries collection:stats (story.badgeStat)', async () => {
    const tags = await tagsOf(() => getAboutPage('en'))
    expect(tags).toContain('collection:stats')
  })

  const withMediaAndVideos: [string, () => Promise<unknown>][] = [
    ['getServices', () => getServices('en', { tier: 'main' })],
    ['getServiceBySlug', () => getServiceBySlug('en', 'general-contracting')],
    ['getProjects', () => getProjects('en', { featuredOnly: true, limit: 6 })],
    ['getProjectBySlug', () => getProjectBySlug('en', 'some-project')],
    ['getRelatedProjects', () => getRelatedProjects('en', 'mep', 'some-project')],
  ]
  for (const [name, read] of withMediaAndVideos) {
    it(`${name} carries collection:media and collection:videos`, async () => {
      const tags = await tagsOf(read)
      expect(tags).toContain(MEDIA)
      expect(tags).toContain(VIDEOS)
    })
  }

  const withMedia: [string, () => Promise<unknown>][] = [
    ['getBrands', () => getBrands('en', { marqueeOnly: true })],
    ['getMaterials', () => getMaterials('en')],
    ['getTeamMembers', () => getTeamMembers('en')],
  ]
  for (const [name, read] of withMedia) {
    it(`${name} carries collection:media`, async () => {
      const tags = await tagsOf(read)
      expect(tags).toContain(MEDIA)
    })
  }
})
