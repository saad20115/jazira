import 'server-only'

import type { Where } from 'payload'
import { cache } from 'react'

import type { SupportedLocale } from '@/i18n'
import type { Brand, Material, Project, Service, Stat, Team } from '@/payload-types'

import {
  buildCollectionTags,
  cmsFind,
  cmsFindAllSmallCollection,
  getFallbackLocale,
  PUBLISHED_DRAFT_CONTEXT,
  type PublicDraftContext,
  resolvePublicDraftContext,
  withCmsCache,
} from './client'
import { MEDIA_COLLECTION_TAG, UPLOAD_COLLECTION_TAGS } from './tags'

export interface GetServicesOptions {
  tier?: Service['tier']
  featuredOnly?: boolean
  limit?: number
}

async function queryServicesDirect(
  locale: SupportedLocale,
  options: GetServicesOptions,
  draftContext: PublicDraftContext,
): Promise<Service[]> {
  const fallbackLocale = getFallbackLocale(locale)
  const clauses: Where[] = []

  if (options.tier) {
    clauses.push({ tier: { equals: options.tier } })
  }
  if (options.featuredOnly) {
    clauses.push({ featured: { equals: true } })
  }

  const where: Where | undefined =
    clauses.length === 1 ? clauses[0] : clauses.length > 1 ? { and: clauses } : undefined

  if (options.limit !== undefined) {
    const result = await cmsFind(
      {
        collection: 'services',
        locale,
        fallbackLocale,
        where,
        sort: 'order',
        limit: options.limit,
        depth: 2,
      },
      draftContext,
    )
    return result.docs
  }

  const result = await cmsFindAllSmallCollection(
    {
      collection: 'services',
      locale,
      fallbackLocale,
      where,
      sort: 'order',
      depth: 2,
    },
    draftContext,
  )
  return result.docs
}

export const getServices = cache(async function getServices(
  locale: SupportedLocale,
  options: GetServicesOptions = {},
): Promise<Service[]> {
  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return queryServicesDirect(locale, options, draftContext)
  }

  const tags = [
    ...buildCollectionTags('services'),
    `collection:services:${locale}`,
    ...UPLOAD_COLLECTION_TAGS,
  ]
  const keyParts = [
    'cms-services',
    locale,
    options.tier ?? 'all',
    options.featuredOnly ? 'featured' : 'all',
    String(options.limit ?? 'all'),
  ]
  const cachedGetter = withCmsCache(
    () => queryServicesDirect(locale, options, PUBLISHED_DRAFT_CONTEXT),
    keyParts,
    tags,
  )
  return cachedGetter()
})

async function queryServiceBySlugDirect(
  locale: SupportedLocale,
  slug: string,
  draftContext: PublicDraftContext,
): Promise<Service | null> {
  const fallbackLocale = getFallbackLocale(locale)
  const result = await cmsFind(
    {
      collection: 'services',
      locale,
      fallbackLocale,
      where: {
        slug: { equals: slug },
      },
      limit: 1,
      depth: 2,
    },
    draftContext,
  )
  return result.docs[0] ?? null
}

export const getServiceBySlug = cache(async function getServiceBySlug(
  locale: SupportedLocale,
  slug: string,
): Promise<Service | null> {
  const normalizedSlug = slug.trim()
  if (!normalizedSlug) return null

  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return queryServiceBySlugDirect(locale, normalizedSlug, draftContext)
  }

  const tags = [
    ...buildCollectionTags('services', [normalizedSlug]),
    `collection:services:${locale}`,
    ...UPLOAD_COLLECTION_TAGS,
  ]
  const cachedGetter = withCmsCache(
    () => queryServiceBySlugDirect(locale, normalizedSlug, PUBLISHED_DRAFT_CONTEXT),
    ['cms-service-by-slug', locale, normalizedSlug],
    tags,
  )
  return cachedGetter()
})

export interface GetProjectsOptions {
  featuredOnly?: boolean
  category?: Project['category']
  status?: Project['status']
  discipline?: NonNullable<Project['scope']>[number]
  requireCoverImage?: boolean
  limit?: number
  page?: number
}

export interface PaginatedProjectsResult {
  docs: Project[]
  totalDocs: number
  totalPages: number
  page: number
}

async function queryProjectsDirect(
  locale: SupportedLocale,
  options: GetProjectsOptions,
  draftContext: PublicDraftContext,
): Promise<PaginatedProjectsResult> {
  const fallbackLocale = getFallbackLocale(locale)
  const clauses: Where[] = []

  if (options.featuredOnly) {
    clauses.push({ featured: { equals: true } })
  }
  if (options.category) {
    clauses.push({ category: { equals: options.category } })
  }
  if (options.status) {
    clauses.push({ status: { equals: options.status } })
  }
  if (options.discipline) {
    clauses.push({ scope: { equals: options.discipline } })
  }
  if (options.requireCoverImage) {
    clauses.push({ coverImage: { exists: true } })
  }

  const where: Where | undefined =
    clauses.length === 1 ? clauses[0] : clauses.length > 1 ? { and: clauses } : undefined

  const result = await cmsFind(
    {
      collection: 'projects',
      locale,
      fallbackLocale,
      where,
      sort: 'order',
      limit: options.limit ?? 24,
      page: options.page ?? 1,
      depth: 2,
    },
    draftContext,
  )

  return {
    docs: result.docs,
    totalDocs: result.totalDocs,
    totalPages: result.totalPages,
    page: result.page ?? 1,
  }
}

export const getProjects = cache(async function getProjects(
  locale: SupportedLocale,
  options: GetProjectsOptions = {},
): Promise<PaginatedProjectsResult> {
  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return queryProjectsDirect(locale, options, draftContext)
  }

  const tags = [
    ...buildCollectionTags('projects'),
    `collection:projects:${locale}`,
    ...UPLOAD_COLLECTION_TAGS,
  ]
  const keyParts = [
    'cms-projects',
    locale,
    options.featuredOnly ? 'featured' : 'all',
    options.category ?? 'all',
    options.status ?? 'all',
    options.discipline ?? 'all',
    options.requireCoverImage ? 'with-cover' : 'any-cover',
    String(options.limit ?? 24),
    String(options.page ?? 1),
  ]
  const cachedGetter = withCmsCache(
    () => queryProjectsDirect(locale, options, PUBLISHED_DRAFT_CONTEXT),
    keyParts,
    tags,
  )
  return cachedGetter()
})

async function queryProjectBySlugDirect(
  locale: SupportedLocale,
  slug: string,
  draftContext: PublicDraftContext,
): Promise<Project | null> {
  const fallbackLocale = getFallbackLocale(locale)
  const result = await cmsFind(
    {
      collection: 'projects',
      locale,
      fallbackLocale,
      where: {
        slug: { equals: slug },
      },
      limit: 1,
      depth: 2,
    },
    draftContext,
  )
  return result.docs[0] ?? null
}

export const getProjectBySlug = cache(async function getProjectBySlug(
  locale: SupportedLocale,
  slug: string,
): Promise<Project | null> {
  const normalizedSlug = slug.trim()
  if (!normalizedSlug) return null

  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return queryProjectBySlugDirect(locale, normalizedSlug, draftContext)
  }

  const tags = [
    ...buildCollectionTags('projects', [normalizedSlug]),
    `collection:projects:${locale}`,
    ...UPLOAD_COLLECTION_TAGS,
  ]
  const cachedGetter = withCmsCache(
    () => queryProjectBySlugDirect(locale, normalizedSlug, PUBLISHED_DRAFT_CONTEXT),
    ['cms-project-by-slug', locale, normalizedSlug],
    tags,
  )
  return cachedGetter()
})

export interface ProjectCategoryCounts {
  all: number
  mep: number
  'fire-fighting': number
  'low-current': number
  'data-center': number
  'civil-mep': number
}

export interface GetProjectCategoryCountsOptions {
  status?: Project['status']
  discipline?: NonNullable<Project['scope']>[number]
  requireCoverImage?: boolean
}

async function queryProjectCategoryCountsDirect(
  locale: SupportedLocale,
  options: GetProjectCategoryCountsOptions,
  draftContext: PublicDraftContext,
): Promise<ProjectCategoryCounts> {
  const fallbackLocale = getFallbackLocale(locale)
  const clauses: Where[] = []
  if (options.status) {
    clauses.push({ status: { equals: options.status } })
  }
  if (options.discipline) {
    clauses.push({ scope: { equals: options.discipline } })
  }
  if (options.requireCoverImage) {
    clauses.push({ coverImage: { exists: true } })
  }
  const where: Where | undefined =
    clauses.length === 1 ? clauses[0] : clauses.length > 1 ? { and: clauses } : undefined

  const result = await cmsFind(
    {
      collection: 'projects',
      locale,
      fallbackLocale,
      where,
      sort: 'order',
      limit: 100,
      page: 1,
      depth: 0,
    },
    draftContext,
  )

  const counts: ProjectCategoryCounts = {
    all: result.totalDocs,
    mep: 0,
    'fire-fighting': 0,
    'low-current': 0,
    'data-center': 0,
    'civil-mep': 0,
  }

  for (const doc of result.docs) {
    if (doc.category in counts) {
      counts[doc.category] += 1
    }
  }

  return counts
}

export const getProjectCategoryCounts = cache(async function getProjectCategoryCounts(
  locale: SupportedLocale,
  options: GetProjectCategoryCountsOptions = {},
): Promise<ProjectCategoryCounts> {
  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return queryProjectCategoryCountsDirect(locale, options, draftContext)
  }

  const tags = [...buildCollectionTags('projects'), `collection:projects:${locale}`]
  const keyParts = [
    'cms-project-category-counts',
    locale,
    options.status ?? 'all',
    options.discipline ?? 'all',
    options.requireCoverImage ? 'with-cover' : 'any-cover',
  ]
  const cachedGetter = withCmsCache(
    () => queryProjectCategoryCountsDirect(locale, options, PUBLISHED_DRAFT_CONTEXT),
    keyParts,
    tags,
  )
  return cachedGetter()
})

async function queryRelatedProjectsDirect(
  locale: SupportedLocale,
  category: Project['category'],
  excludeSlug: string,
  limit: number,
  draftContext: PublicDraftContext,
): Promise<Project[]> {
  const fallbackLocale = getFallbackLocale(locale)
  const result = await cmsFind(
    {
      collection: 'projects',
      locale,
      fallbackLocale,
      where: {
        and: [
          { category: { equals: category } },
          { slug: { not_equals: excludeSlug } },
          { coverImage: { exists: true } },
        ],
      },
      sort: 'order',
      limit,
      page: 1,
      depth: 2,
    },
    draftContext,
  )
  return result.docs
}

export const getRelatedProjects = cache(async function getRelatedProjects(
  locale: SupportedLocale,
  category: Project['category'],
  excludeSlug: string,
  limit = 3,
): Promise<Project[]> {
  const normalizedSlug = excludeSlug.trim()
  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return queryRelatedProjectsDirect(locale, category, normalizedSlug, limit, draftContext)
  }

  const tags = [
    ...buildCollectionTags('projects'),
    `collection:projects:${locale}`,
    ...UPLOAD_COLLECTION_TAGS,
  ]
  const keyParts = ['cms-related-projects', locale, category, normalizedSlug, String(limit)]
  const cachedGetter = withCmsCache(
    () =>
      queryRelatedProjectsDirect(locale, category, normalizedSlug, limit, PUBLISHED_DRAFT_CONTEXT),
    keyParts,
    tags,
  )
  return cachedGetter()
})

export const getPublishedProjectSlugs = cache(async function getPublishedProjectSlugs(): Promise<
  string[]
> {
  const fetchDirect = async (draftContext: PublicDraftContext): Promise<string[]> => {
    const result = await cmsFind(
      {
        collection: 'projects',
        locale: 'en',
        fallbackLocale: false,
        sort: 'order',
        limit: 100,
        page: 1,
        depth: 0,
      },
      draftContext,
    )
    return result.docs
      .map((doc) => (typeof doc.slug === 'string' ? doc.slug.trim() : ''))
      .filter((s) => s.length > 0)
  }

  const tags = buildCollectionTags('projects')
  const cachedGetter = withCmsCache(
    () => fetchDirect(PUBLISHED_DRAFT_CONTEXT),
    ['cms-published-project-slugs'],
    tags,
  )
  return cachedGetter()
})

export interface GetBrandsOptions {
  marqueeOnly?: boolean
}

export const getBrands = cache(async function getBrands(
  locale: SupportedLocale,
  options: GetBrandsOptions = {},
): Promise<Brand[]> {
  const fetchDirect = async (draftContext: PublicDraftContext): Promise<Brand[]> => {
    const fallbackLocale = getFallbackLocale(locale)
    const where: Where | undefined = options.marqueeOnly
      ? { showInMarquee: { equals: true } }
      : undefined
    const result = await cmsFindAllSmallCollection(
      {
        collection: 'brands',
        locale,
        fallbackLocale,
        where,
        sort: 'order',
        depth: 1,
      },
      draftContext,
    )
    return result.docs
  }

  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return fetchDirect(draftContext)
  }

  const tags = [
    ...buildCollectionTags('brands'),
    `collection:brands:${locale}`,
    MEDIA_COLLECTION_TAG,
  ]
  const cachedGetter = withCmsCache(
    () => fetchDirect(PUBLISHED_DRAFT_CONTEXT),
    ['cms-brands', locale, options.marqueeOnly ? 'marquee' : 'all'],
    tags,
  )
  return cachedGetter()
})

export const getMaterials = cache(async function getMaterials(
  locale: SupportedLocale,
): Promise<Material[]> {
  const fetchDirect = async (draftContext: PublicDraftContext): Promise<Material[]> => {
    const fallbackLocale = getFallbackLocale(locale)
    const result = await cmsFindAllSmallCollection(
      {
        collection: 'materials',
        locale,
        fallbackLocale,
        sort: 'itemNo',
        depth: 2,
      },
      draftContext,
    )
    return result.docs
  }

  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return fetchDirect(draftContext)
  }

  const tags = [
    ...buildCollectionTags('materials'),
    `collection:materials:${locale}`,
    'collection:brands',
    MEDIA_COLLECTION_TAG,
  ]
  const cachedGetter = withCmsCache(
    () => fetchDirect(PUBLISHED_DRAFT_CONTEXT),
    ['cms-materials', locale],
    tags,
  )
  return cachedGetter()
})

export const getStats = cache(async function getStats(locale: SupportedLocale): Promise<Stat[]> {
  const fetchDirect = async (draftContext: PublicDraftContext): Promise<Stat[]> => {
    const fallbackLocale = getFallbackLocale(locale)
    const result = await cmsFindAllSmallCollection(
      {
        collection: 'stats',
        locale,
        fallbackLocale,
        sort: 'order',
        depth: 1,
      },
      draftContext,
    )
    return result.docs
  }

  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return fetchDirect(draftContext)
  }

  const tags = [...buildCollectionTags('stats'), `collection:stats:${locale}`]
  const cachedGetter = withCmsCache(
    () => fetchDirect(PUBLISHED_DRAFT_CONTEXT),
    ['cms-stats', locale],
    tags,
  )
  return cachedGetter()
})

export interface GetTeamOptions {
  tier?: Team['tier']
  includeInactive?: boolean
}

export const getTeamMembers = cache(async function getTeamMembers(
  locale: SupportedLocale,
  options: GetTeamOptions = {},
): Promise<Team[]> {
  const fetchDirect = async (
    draftContext: PublicDraftContext,
    includeInactive = false,
  ): Promise<Team[]> => {
    const fallbackLocale = getFallbackLocale(locale)
    const clauses: Where[] = includeInactive ? [] : [{ active: { equals: true } }]
    if (options.tier) {
      clauses.push({ tier: { equals: options.tier } })
    }
    const where: Where | undefined =
      clauses.length === 1 ? clauses[0] : clauses.length > 1 ? { and: clauses } : undefined
    const result = await cmsFindAllSmallCollection(
      {
        collection: 'team',
        locale,
        fallbackLocale,
        where,
        sort: 'order',
        depth: 1,
      },
      draftContext,
    )
    return result.docs
  }

  const draftContext = await resolvePublicDraftContext()
  if (draftContext.draft) {
    return fetchDirect(draftContext, Boolean(options.includeInactive))
  }

  const tags = [...buildCollectionTags('team'), `collection:team:${locale}`, MEDIA_COLLECTION_TAG]
  const cachedGetter = withCmsCache(
    () => fetchDirect(PUBLISHED_DRAFT_CONTEXT, Boolean(options.includeInactive)),
    ['cms-team', locale, options.tier ?? 'all', options.includeInactive ? 'all' : 'active'],
    tags,
  )
  return cachedGetter()
})
