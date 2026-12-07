import 'server-only'

import { cache } from 'react'

import type { SupportedLocale } from '@/i18n'
import type {
  AboutPage,
  Config,
  ContactPage,
  HomePage,
  Navigation,
  PrivacyPage,
  ProjectsPage,
  ServicesPage,
  SiteSetting,
} from '@/payload-types'

import {
  buildGlobalTags,
  cmsFindGlobal,
  getFallbackLocale,
  PUBLISHED_DRAFT_CONTEXT,
  type PublicDraftContext,
  resolvePublicDraftContext,
  withCmsCache,
} from './client'
import { UPLOAD_COLLECTION_TAGS } from './tags'

type GlobalSlug = keyof Config['globals']

async function fetchGlobalDirect<TSlug extends GlobalSlug>(
  slug: TSlug,
  locale: SupportedLocale,
  depth: number,
  draftContext: PublicDraftContext,
): Promise<Config['globals'][TSlug]> {
  const fallbackLocale = getFallbackLocale(locale)
  return cmsFindGlobal(
    {
      slug,
      locale,
      fallbackLocale,
      depth,
    },
    draftContext,
  )
}

async function getCachedOrDraftGlobal<TSlug extends GlobalSlug>(
  slug: TSlug,
  locale: SupportedLocale,
  extraTags: string[] = [],
  depth = 2,
): Promise<Config['globals'][TSlug]> {
  // Audit C-07: the draft context is resolved once per request (React `cache()`) and passed on.
  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return fetchGlobalDirect(slug, locale, depth, draftContext)
  }

  const tags = Array.from(
    new Set([
      ...buildGlobalTags(slug),
      `global:${slug}:${locale}`,
      // Audit D-03: every global is read at depth 2 with its uploads populated.
      ...UPLOAD_COLLECTION_TAGS,
      ...extraTags,
    ]),
  )
  const cachedGetter = withCmsCache(
    () => fetchGlobalDirect(slug, locale, depth, PUBLISHED_DRAFT_CONTEXT),
    ['cms-global', slug, locale, `depth-${String(depth)}`],
    tags,
  )
  return cachedGetter()
}

/**
 * Audit C-07: every public getter is wrapped in React `cache()`, so one server render reads each
 * global once however many components ask for it (layout, header, footer, metadata, page).
 */

export const getSiteSettings = cache(async function getSiteSettings(
  locale: SupportedLocale,
): Promise<SiteSetting> {
  return getCachedOrDraftGlobal('site-settings', locale, [], 2)
})

/**
 * Reads `site-settings.arabicEnabled` through the cached, tagged `site-settings` global
 * (`global:site-settings`) so it never executes a per-request DB query and updates
 * immediately when `site-settings` is saved (`handoff/tasks/P3-T12.md` §2–§5).
 */
export const isArabicEnabled = cache(async function isArabicEnabled(): Promise<boolean> {
  const settings = await getSiteSettings('en')
  return settings.arabicEnabled === true
})

export const getNavigation = cache(async function getNavigation(
  locale: SupportedLocale,
): Promise<Navigation> {
  return getCachedOrDraftGlobal('navigation', locale, [], 2)
})

export const getHomePage = cache(async function getHomePage(
  locale: SupportedLocale,
): Promise<HomePage> {
  return getCachedOrDraftGlobal(
    'home-page',
    locale,
    ['collection:services', 'collection:projects', 'collection:stats', 'collection:brands'],
    2,
  )
})

export const getServicesPage = cache(async function getServicesPage(
  locale: SupportedLocale,
): Promise<ServicesPage> {
  return getCachedOrDraftGlobal(
    'services-page',
    locale,
    ['collection:services', 'collection:materials', 'collection:brands'],
    2,
  )
})

export const getAboutPage = cache(async function getAboutPage(
  locale: SupportedLocale,
): Promise<AboutPage> {
  return getCachedOrDraftGlobal(
    'about-page',
    locale,
    // Audit D-03: `story.badgeStat` is a stat relation.
    ['collection:team', 'collection:stats'],
    2,
  )
})

export const getProjectsPage = cache(async function getProjectsPage(
  locale: SupportedLocale,
): Promise<ProjectsPage> {
  return getCachedOrDraftGlobal(
    'projects-page',
    locale,
    ['collection:projects', 'collection:stats'],
    2,
  )
})

export const getContactPage = cache(async function getContactPage(
  locale: SupportedLocale,
): Promise<ContactPage> {
  return getCachedOrDraftGlobal('contact-page', locale, ['collection:services'], 2)
})

export const getPrivacyPage = cache(async function getPrivacyPage(
  locale: SupportedLocale,
): Promise<PrivacyPage> {
  return getCachedOrDraftGlobal('privacy-page', locale, [], 2)
})
