import 'server-only'

import fs from 'node:fs/promises'
import path from 'node:path'

import { unstable_cache } from 'next/cache'
import { draftMode, headers } from 'next/headers'
import { cache } from 'react'
import {
  commitTransaction,
  createLocalReq,
  getPayload,
  initTransaction,
  killTransaction,
  type Payload,
  ValidationError,
  type Where,
} from 'payload'

import { env } from '@/env'
import {
  generateQuoteAttachmentStoredName,
  QUOTE_ATTACHMENT_STORED_NAME_PATTERN,
  QuoteAttachmentRejectedError,
  type QuoteAttachmentMimeType,
} from '@/lib/quote/schema'
import type { Config } from '@/payload-types'
import configPromise from '@payload-config'

import { cmsCacheEpochKey } from './cacheEpochs'
import { CMS_CACHE_MAX_AGE_SECONDS, cmsCacheScope } from './cacheScope'

export const CMS_CLIENT_SERVER_ONLY_SENTINEL =
  '__ALJAZIRA_SERVER_ONLY_MODULE_SENTINEL_S4_CMS_CLIENT__'

/** Alias retained for barrel compatibility (`src/lib/cms/index.ts`). */
export const CMS_SERVER_ONLY_SENTINEL = CMS_CLIENT_SERVER_ONLY_SENTINEL

export type SupportedCmsLocale = 'ar' | 'en'
export type CmsCollectionSlug = keyof Config['collections']
export type CmsGlobalSlug = keyof Config['globals']

/**
 * Maximum `limit` allowed on paginated `cmsFind` queries (`R-23`).
 */
export const MAX_CMS_QUERY_LIMIT = 100

/**
 * Fetch limit used by `cmsFindAllSmallCollection` (`MAX_CMS_QUERY_LIMIT + 1 = 101`) so that
 * `pagination: false` can detect when more than `MAX_CMS_QUERY_LIMIT` (`100`) documents exist,
 * log a warning, and slice to the first `100` documents without throwing (`R-15`).
 */
export const SMALL_COLLECTION_FETCH_LIMIT = MAX_CMS_QUERY_LIMIT + 1

/**
 * Default `limit` applied when `limit` is omitted or invalid on `cmsFind` (`R-23`).
 */
export const DEFAULT_CMS_QUERY_LIMIT = 10

import {
  buildCollectionTags,
  buildGlobalTags,
  REVALIDATE_LOCALES as CMS_REVALIDATE_LOCALES,
} from './tags'

export { buildCollectionTags, buildGlobalTags, CMS_REVALIDATE_LOCALES }

/**
 * Small, known collections permitted to use `pagination: false` through the dedicated
 * named helper `cmsFindAllSmallCollection` (`R-23`).
 */
export const SMALL_UNPAGINATED_COLLECTION_SLUGS = [
  'brands',
  'stats',
  'materials',
  'services',
  'team',
] as const

export type SmallUnpaginatedCollectionSlug = (typeof SMALL_UNPAGINATED_COLLECTION_SLUGS)[number]

/**
 * Explicit property whitelist for `cmsFind`, `cmsFindByID`, and `cmsFindGlobal` (`R-11`, `R-23`).
 * - Any property outside this list (such as `user`, `req`, `showHiddenFields`, `overrideAccess`,
 *   `draft`, or `pagination` smuggled via a non-literal options object) is never copied.
 * - `pagination` is intentionally excluded from `SAFE_CMS_QUERY_WHITELIST_KEYS` (`R-23`);
 *   `pagination: false` is only available via `cmsFindAllSmallCollection`.
 */
export const SAFE_CMS_QUERY_WHITELIST_KEYS = [
  'collection',
  'slug',
  'id',
  'locale',
  'fallbackLocale',
  'where',
  'limit',
  'page',
  'sort',
  'depth',
  'select',
] as const

/**
 * Explicit property whitelist for `cmsFindAllSmallCollection` (`R-11`, `R-23`).
 */
export const SAFE_CMS_SMALL_COLLECTION_WHITELIST_KEYS = [
  'collection',
  'locale',
  'fallbackLocale',
  'where',
  'sort',
  'depth',
  'select',
] as const

/**
 * Explicit property whitelist for `cmsCount` (`R-11`).
 */
export const SAFE_CMS_COUNT_WHITELIST_KEYS = ['collection', 'locale', 'where'] as const

/**
 * Options accepted by `cmsFind`.
 *
 * `Z6`, `R-6`, `R-11`, & `R-23`:
 * - `overrideAccess`, `draft`, `user`, `req`, `showHiddenFields`, and `pagination` are omitted
 *   and typed as `never`, and `buildSafeCmsQueryArgs` copies only `SAFE_CMS_QUERY_WHITELIST_KEYS`.
 * - `limit` is capped at `MAX_CMS_QUERY_LIMIT` (`<= 100`).
 * - `cmsFind` unconditionally sets `overrideAccess: false` and resolves `draft` from `draftMode()`.
 */
export interface CmsFindOptions<TSlug extends CmsCollectionSlug> {
  collection: TSlug
  locale?: SupportedCmsLocale
  fallbackLocale?: SupportedCmsLocale | false
  where?: Where
  limit?: number
  page?: number
  sort?: string | string[]
  depth?: number
  select?: Record<string, boolean>
  pagination?: never
  overrideAccess?: never
  draft?: never
  user?: never
  req?: never
  showHiddenFields?: never
}

/**
 * Options accepted by `cmsFindAllSmallCollection` (`R-23`).
 */
export interface CmsFindAllSmallCollectionOptions<TSlug extends SmallUnpaginatedCollectionSlug> {
  collection: TSlug
  locale?: SupportedCmsLocale
  fallbackLocale?: SupportedCmsLocale | false
  where?: Where
  sort?: string | string[]
  depth?: number
  select?: Record<string, boolean>
  limit?: never
  page?: never
  pagination?: never
  overrideAccess?: never
  draft?: never
  user?: never
  req?: never
  showHiddenFields?: never
}

export interface CmsFindByIDOptions<TSlug extends CmsCollectionSlug> {
  collection: TSlug
  id: number | string
  locale?: SupportedCmsLocale
  fallbackLocale?: SupportedCmsLocale | false
  depth?: number
  select?: Record<string, boolean>
  overrideAccess?: never
  draft?: never
  user?: never
  req?: never
  showHiddenFields?: never
}

export interface CmsFindGlobalOptions<TSlug extends CmsGlobalSlug> {
  slug: TSlug
  locale?: SupportedCmsLocale
  fallbackLocale?: SupportedCmsLocale | false
  depth?: number
  select?: Record<string, boolean>
  overrideAccess?: never
  draft?: never
  user?: never
  req?: never
  showHiddenFields?: never
}

export interface CmsCountOptions<TSlug extends CmsCollectionSlug> {
  collection: TSlug
  locale?: SupportedCmsLocale
  where?: Where
  overrideAccess?: never
  user?: never
  req?: never
  showHiddenFields?: never
}

export interface CmsPaginatedDocs<TDoc> {
  docs: TDoc[]
  totalDocs: number
  limit: number
  totalPages: number
  page?: number
  pagingCounter: number
  hasPrevPage: boolean
  hasNextPage: boolean
  prevPage?: number | null
  nextPage?: number | null
}

/**
 * Returns `'en'` as fallback for `'ar'`, and `false` (no fallback) for `'en'` (`R-7`).
 * `en` never falls back to `ar`, so empty `en` fields with filled `ar` fields never leak
 * Arabic onto `/en`.
 */
export function getFallbackLocale(locale: SupportedCmsLocale): SupportedCmsLocale | false {
  return locale === 'ar' ? 'en' : false
}

/** The options `withCmsCache` passes to the cache: the bounded lifetime and the revalidate tags. */
export interface CmsCacheOptions {
  revalidate: number
  tags: string[]
}

/** A data cache with the call shape of Next's `unstable_cache`. */
export type CmsCacheImplementation = (
  fn: () => Promise<unknown>,
  keyParts: string[],
  options: CmsCacheOptions,
) => () => Promise<unknown>

const nextDataCache: CmsCacheImplementation = (fn, keyParts, options) =>
  unstable_cache(fn, keyParts, options)

let activeCmsCache: CmsCacheImplementation = nextDataCache

/**
 * Audit C-08: the only way to read the CMS without Next's data cache is to inject a cache here.
 * Runtimes outside a Next server (Vitest unit and integration tests) inject a pass-through; the
 * application never calls this. `null` restores Next's `unstable_cache`.
 */
export function setCmsCacheImplementation(implementation: CmsCacheImplementation | null): void {
  activeCmsCache = implementation ?? nextDataCache
}

/**
 * Wraps an async CMS fetcher in Next.js `unstable_cache` with the provided cache key and tags.
 * Every error from the cache is re-thrown (audit C-08): a misuse such as reading `headers()` inside
 * the cached function must fail loudly, never turn into an uncached database read.
 */
export function withCmsCache<TResult>(
  fn: () => Promise<TResult>,
  keyParts: string[],
  tags: string[],
): () => Promise<TResult> {
  // P10-2: scoped to the database it reads from, with a bounded lifetime (see ./cacheScope.ts).
  // R-3 / V-R3-1: the key also carries the epochs of its tags, so a save gives every later read a
  // key no earlier read can have written (see ./cacheEpochs.ts).
  return activeCmsCache(fn, [cmsCacheScope(env.DATABASE_URL), cmsCacheEpochKey(tags), ...keyParts], {
    revalidate: CMS_CACHE_MAX_AGE_SECONDS,
    tags,
  }) as () => Promise<TResult>
}

/**
 * Returns the singleton Payload Local API instance for server-side queries.
 */
async function getInternalPayload(): Promise<Payload> {
  if (typeof window !== 'undefined') {
    throw new Error(
      `CMS Local API client must never execute in the browser (${CMS_CLIENT_SERVER_ONLY_SENTINEL}).`,
    )
  }
  return getPayload({ config: configPromise })
}

export interface AuthenticatedStaffPreviewUser {
  id: number | string
  role: 'admin' | 'editor'
  email?: string
  collection: 'users'
}

/**
 * Resolves the authenticated Payload `users` session (`admin` or `editor`) from
 * request headers when verifying `draftMode()`.
 *
 * Audit C-07: wrapped in React `cache()`, so inside one server render the session is looked up
 * once per headers object (Next returns the same object for every `headers()` call of a request).
 * Outside a render (route handlers, scripts) `cache()` does not memoise.
 */
export const resolveAuthenticatedStaffUser = cache(async function resolveAuthenticatedStaffUser(
  reqHeaders: Headers,
): Promise<AuthenticatedStaffPreviewUser | null> {
  try {
    const payload = await getInternalPayload()
    const authResult = await payload.auth({ headers: reqHeaders })
    const user = authResult.user as
      | { id?: number | string; role?: string; email?: string; collection?: string }
      | null
      | undefined
    if (user && user.id !== undefined && (user.role === 'admin' || user.role === 'editor')) {
      return {
        id: user.id,
        role: user.role,
        email: typeof user.email === 'string' ? user.email : undefined,
        collection: 'users',
      }
    }
    return null
  } catch {
    return null
  }
})

/** Whether a public query reads drafts, and as which verified staff user. */
export interface PublicDraftContext {
  draft: boolean
  staffUser?: AuthenticatedStaffPreviewUser
}

/** The context of every public (published-only) read. */
export const PUBLISHED_DRAFT_CONTEXT: PublicDraftContext = Object.freeze({ draft: false })

/**
 * Draft contexts made by `resolvePublicDraftContext` itself. `cmsFind*` accept a draft context
 * from a caller only when it is one of these, so a caller can pass the context it already
 * resolved but can never invent `{ draft: true }` (Z6).
 */
const verifiedDraftContexts = new WeakSet<PublicDraftContext>()

/**
 * Resolves whether Next.js `draftMode()` is active AND backed by an authenticated
 * `admin` or `editor` session (`Z2`, `Z6`, `R-6`), returning both the `draft` flag
 * and the verified staff user for `publishedOrLoggedIn` under `overrideAccess: false`.
 *
 * Audit C-07: wrapped in React `cache()`, so one server render resolves it once.
 */
export const resolvePublicDraftContext = cache(
  async function resolvePublicDraftContext(): Promise<PublicDraftContext> {
    try {
      const dm = await draftMode()
      if (!dm.isEnabled) {
        return PUBLISHED_DRAFT_CONTEXT
      }
      const reqHeaders = await headers()
      const staffUser = await resolveAuthenticatedStaffUser(reqHeaders)
      if (!staffUser) {
        return PUBLISHED_DRAFT_CONTEXT
      }
      const context: PublicDraftContext = { draft: true, staffUser }
      verifiedDraftContexts.add(context)
      return context
    } catch {
      return PUBLISHED_DRAFT_CONTEXT
    }
  },
)

/**
 * The draft context of one `cmsFind*` call: the caller's context when it is the published one or a
 * verified draft context, otherwise the request's own (`resolvePublicDraftContext`).
 */
async function resolveQueryDraftContext(
  given: PublicDraftContext | undefined,
): Promise<PublicDraftContext> {
  if (given !== undefined) {
    if (!given.draft) {
      return PUBLISHED_DRAFT_CONTEXT
    }
    if (verifiedDraftContexts.has(given)) {
      return given
    }
  }
  return resolvePublicDraftContext()
}

/**
 * Resolves whether Next.js `draftMode()` is active AND backed by an authenticated
 * `admin` or `editor` session (`Z2`, `Z6`, `R-6`).
 */
export async function resolvePublicDraftFlag(): Promise<boolean> {
  const ctx = await resolvePublicDraftContext()
  return ctx.draft
}

export function resolveExpectedRequestOrigin(): string {
  const configuredUrl =
    process.env.SERVER_URL || process.env.NEXT_PUBLIC_SERVER_URL || 'http://localhost:3000'
  try {
    return new URL(configuredUrl).origin
  } catch {
    return 'http://localhost:3000'
  }
}

export function isSameOriginAdminReferer(
  referer: string,
  _reqHeaders?: { get(name: string): string | null | undefined },
): boolean {
  if (!referer) {
    return false
  }
  try {
    const refUrl = new URL(referer)
    const expectedOrigin = resolveExpectedRequestOrigin()
    return (
      refUrl.origin === expectedOrigin &&
      (refUrl.pathname === '/admin' || refUrl.pathname.startsWith('/admin/'))
    )
  } catch {
    return false
  }
}

/**
 * Returns `true` when the incoming request is an authenticated `admin` or `editor`
 * previewing Arabic via Next.js `draftMode()` (`/api/preview`) or Payload Live Preview
 * (`<iframe>` / `?livePreview=true` / `?preview=true`) (`handoff/tasks/P3-T12.md` §3, `R-6`).
 */
export async function isAuthorizedArabicPreviewRequest(
  reqHeaders: { get(name: string): string | null | undefined },
  isDraftModeEnabled: boolean,
  search = '',
): Promise<boolean> {
  const cookieHeader = reqHeaders.get('cookie') ?? ''
  const hasAuthCookieOrHeader =
    Boolean(reqHeaders.get('authorization')) || cookieHeader.includes('payload-token=')
  if (!hasAuthCookieOrHeader && !isDraftModeEnabled) {
    return false
  }
  const secFetchDest = reqHeaders.get('sec-fetch-dest')
  const referer = reqHeaders.get('referer') ?? ''
  const searchParams = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  const hasPreviewParam =
    searchParams.get('preview') === 'true' || searchParams.get('livePreview') === 'true'
  const isLivePreviewContext =
    secFetchDest === 'iframe' || isSameOriginAdminReferer(referer, reqHeaders) || hasPreviewParam
  if (!isDraftModeEnabled && !isLivePreviewContext) {
    return false
  }
  const staffUser = await resolveAuthenticatedStaffUser(reqHeaders as Headers)
  return Boolean(staffUser)
}

/**
 * Clamps a requested `limit` to `[1, MAX_CMS_QUERY_LIMIT]` (`1..100`) (`R-23`).
 */
export function clampCmsQueryLimit(
  rawLimit: unknown,
  defaultLimit: number = DEFAULT_CMS_QUERY_LIMIT,
): number {
  if (typeof rawLimit === 'number' && Number.isFinite(rawLimit)) {
    const truncated = Math.trunc(rawLimit)
    if (truncated < 1) {
      return 1
    }
    if (truncated > MAX_CMS_QUERY_LIMIT) {
      return MAX_CMS_QUERY_LIMIT
    }
    return truncated
  }
  return defaultLimit
}

/**
 * Builds Payload query arguments strictly from `SAFE_CMS_QUERY_WHITELIST_KEYS` (`R-11`, `R-23`),
 * clamps `limit` to `<= MAX_CMS_QUERY_LIMIT` (`100`), strips `pagination`, and attaches
 * `draft: draftFromDraftMode` and `overrideAccess: false`.
 */
export function buildSafeCmsQueryArgs(
  rawOptions: Record<string, unknown>,
  draftFromDraftMode: boolean,
): Record<string, unknown> & { draft: boolean; overrideAccess: false } {
  const whitelisted: Record<string, unknown> = {}
  for (const key of SAFE_CMS_QUERY_WHITELIST_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawOptions, key) && rawOptions[key] !== undefined) {
      whitelisted[key] = rawOptions[key]
    }
  }
  const isCollectionFind =
    Object.prototype.hasOwnProperty.call(whitelisted, 'collection') &&
    !Object.prototype.hasOwnProperty.call(whitelisted, 'id')
  if (isCollectionFind || Object.prototype.hasOwnProperty.call(rawOptions, 'limit')) {
    whitelisted.limit = clampCmsQueryLimit(rawOptions.limit, DEFAULT_CMS_QUERY_LIMIT)
  }
  return {
    ...whitelisted,
    draft: draftFromDraftMode,
    overrideAccess: false,
  }
}

/**
 * Validates and builds unpaginated query arguments (`pagination: false`, `limit: MAX_CMS_QUERY_LIMIT`)
 * strictly for `SMALL_UNPAGINATED_COLLECTION_SLUGS` (`R-23`).
 */
export function buildSafeCmsSmallCollectionArgs(
  rawOptions: Record<string, unknown>,
  draftFromDraftMode: boolean,
): Record<string, unknown> & {
  pagination: false
  limit: number
  draft: boolean
  overrideAccess: false
} {
  const collection = rawOptions.collection
  if (
    typeof collection !== 'string' ||
    !(SMALL_UNPAGINATED_COLLECTION_SLUGS as readonly string[]).includes(collection)
  ) {
    throw new Error(
      `Collection "${String(collection)}" is not an allowed small unpaginated collection (${SMALL_UNPAGINATED_COLLECTION_SLUGS.join(', ')}) (R-23).`,
    )
  }
  const whitelisted: Record<string, unknown> = {}
  for (const key of SAFE_CMS_SMALL_COLLECTION_WHITELIST_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawOptions, key) && rawOptions[key] !== undefined) {
      whitelisted[key] = rawOptions[key]
    }
  }
  return {
    ...whitelisted,
    limit: SMALL_COLLECTION_FETCH_LIMIT,
    pagination: false,
    draft: draftFromDraftMode,
    overrideAccess: false,
  }
}

/**
 * Builds Payload `count` arguments strictly from `SAFE_CMS_COUNT_WHITELIST_KEYS` (`R-11`)
 * and attaches `overrideAccess: false`.
 */
export function buildSafeCmsCountArgs(
  rawOptions: Record<string, unknown>,
): Record<string, unknown> & { overrideAccess: false } {
  const whitelisted: Record<string, unknown> = {}
  for (const key of SAFE_CMS_COUNT_WHITELIST_KEYS) {
    if (Object.prototype.hasOwnProperty.call(rawOptions, key) && rawOptions[key] !== undefined) {
      whitelisted[key] = rawOptions[key]
    }
  }
  return {
    ...whitelisted,
    overrideAccess: false,
  }
}

/**
 * Single typed `Z6` wrapper around `payload.find` (`R-6`, `R-11`, `R-23`).
 * Copies only `SAFE_CMS_QUERY_WHITELIST_KEYS`, clamps `limit <= 100`, never allows
 * `pagination: false`, sets `overrideAccess: false` unconditionally, and resolves `draft`
 * only from `draftMode()`.
 *
 * Audit C-07: a getter may pass the draft context it already resolved (`draftContext`), so one
 * request does not resolve it again per query. Only the published context, or a context made by
 * `resolvePublicDraftContext` itself, is accepted; anything else is resolved from `draftMode()`.
 * The same applies to `cmsFindAllSmallCollection`, `cmsFindByID` and `cmsFindGlobal`.
 */
export async function cmsFind<TSlug extends CmsCollectionSlug>(
  options: CmsFindOptions<TSlug>,
  draftContext?: PublicDraftContext,
): Promise<CmsPaginatedDocs<Config['collections'][TSlug]>> {
  const [payload, { draft, staffUser }] = await Promise.all([
    getInternalPayload(),
    resolveQueryDraftContext(draftContext),
  ])
  const safeArgs = buildSafeCmsQueryArgs(options as unknown as Record<string, unknown>, draft)
  const result = await payload.find({
    ...(safeArgs as unknown as Parameters<Payload['find']>[0]),
    ...(draft && staffUser ? { user: staffUser } : {}),
    draft,
    overrideAccess: false,
  })
  return result as unknown as CmsPaginatedDocs<Config['collections'][TSlug]>
}

/**
 * Checks whether a `cmsFindAllSmallCollection` result exceeded `MAX_CMS_QUERY_LIMIT` (`100`)
 * (`R-10`, `R-15`, `R-23`). When more than `100` documents are returned (`SMALL_COLLECTION_FETCH_LIMIT = 101`),
 * logs a warning and returns `true` without throwing so public renders never crash (`R-15`).
 */
export function assertSmallCollectionNotTruncated(
  collection: string,
  docCount: number,
  warnLogger?: (msg: string) => void,
): boolean {
  if (docCount > MAX_CMS_QUERY_LIMIT) {
    const message = `[cmsFindAllSmallCollection] Collection "${collection}" has at least ${String(docCount)} documents, exceeding MAX_CMS_QUERY_LIMIT (${String(MAX_CMS_QUERY_LIMIT)}). Rendering the first ${String(MAX_CMS_QUERY_LIMIT)} documents (R-10, R-15, R-23).`
    if (warnLogger) {
      warnLogger(message)
    } else {
      console.warn(message)
    }
    return true
  }
  return false
}

/**
 * Dedicated named helper for unpaginated (`pagination: false`) fetches of small, known
 * collections (`brands`, `stats`, `materials`, `services`, `team`) (`R-23`, `R-10`, `R-15`).
 * Queries `limit: SMALL_COLLECTION_FETCH_LIMIT` (`101`); when more than `100` docs exist,
 * logs a warning and returns the first `100` docs without throwing (`R-15`).
 */
export async function cmsFindAllSmallCollection<TSlug extends SmallUnpaginatedCollectionSlug>(
  options: CmsFindAllSmallCollectionOptions<TSlug>,
  draftContext?: PublicDraftContext,
): Promise<CmsPaginatedDocs<Config['collections'][TSlug]>> {
  const [payload, { draft, staffUser }] = await Promise.all([
    getInternalPayload(),
    resolveQueryDraftContext(draftContext),
  ])
  const safeArgs = buildSafeCmsSmallCollectionArgs(
    options as unknown as Record<string, unknown>,
    draft,
  )
  const result = await payload.find({
    ...(safeArgs as unknown as Parameters<Payload['find']>[0]),
    ...(draft && staffUser ? { user: staffUser } : {}),
    pagination: false,
    limit: SMALL_COLLECTION_FETCH_LIMIT,
    draft,
    overrideAccess: false,
  })
  const observedCount = Math.max(result.docs.length, result.totalDocs)
  const wasCapped = assertSmallCollectionNotTruncated(options.collection, observedCount, (msg) => {
    payload.logger.warn(msg)
    console.warn(msg)
  })
  if (wasCapped || result.docs.length > MAX_CMS_QUERY_LIMIT) {
    const cappedDocs = result.docs.slice(0, MAX_CMS_QUERY_LIMIT)
    return {
      ...result,
      docs: cappedDocs,
      totalDocs: cappedDocs.length,
    } as unknown as CmsPaginatedDocs<Config['collections'][TSlug]>
  }
  return result as unknown as CmsPaginatedDocs<Config['collections'][TSlug]>
}

/**
 * Single typed `Z6` wrapper around `payload.findByID` (`R-6`, `R-11`).
 * Copies only `SAFE_CMS_QUERY_WHITELIST_KEYS`, sets `overrideAccess: false` unconditionally,
 * and resolves `draft` only from `draftMode()`.
 */
export async function cmsFindByID<TSlug extends CmsCollectionSlug>(
  options: CmsFindByIDOptions<TSlug>,
  draftContext?: PublicDraftContext,
): Promise<Config['collections'][TSlug] | null> {
  const [payload, { draft, staffUser }] = await Promise.all([
    getInternalPayload(),
    resolveQueryDraftContext(draftContext),
  ])
  const safeArgs = buildSafeCmsQueryArgs(options as unknown as Record<string, unknown>, draft)
  try {
    const doc = await payload.findByID({
      ...(safeArgs as unknown as Parameters<Payload['findByID']>[0]),
      ...(draft && staffUser ? { user: staffUser } : {}),
      draft,
      overrideAccess: false,
    })
    return doc as unknown as Config['collections'][TSlug]
  } catch {
    return null
  }
}

/**
 * Single typed `Z6` wrapper around `payload.findGlobal` (`R-6`, `R-11`).
 * Copies only `SAFE_CMS_QUERY_WHITELIST_KEYS`, sets `overrideAccess: false` unconditionally,
 * and resolves `draft` only from `draftMode()`.
 */
export async function cmsFindGlobal<TSlug extends CmsGlobalSlug>(
  options: CmsFindGlobalOptions<TSlug>,
  draftContext?: PublicDraftContext,
): Promise<Config['globals'][TSlug]> {
  const [payload, { draft, staffUser }] = await Promise.all([
    getInternalPayload(),
    resolveQueryDraftContext(draftContext),
  ])
  const safeArgs = buildSafeCmsQueryArgs(options as unknown as Record<string, unknown>, draft)
  const doc = await payload.findGlobal({
    ...(safeArgs as unknown as Parameters<Payload['findGlobal']>[0]),
    ...(draft && staffUser ? { user: staffUser } : {}),
    draft,
    overrideAccess: false,
  })
  return doc as unknown as Config['globals'][TSlug]
}

/**
 * Single typed `Z6` wrapper around `payload.count` (`R-6`, `R-11`).
 * Copies only `SAFE_CMS_COUNT_WHITELIST_KEYS` and sets `overrideAccess: false` unconditionally.
 */
export async function cmsCount<TSlug extends CmsCollectionSlug>(
  options: CmsCountOptions<TSlug>,
): Promise<{ totalDocs: number }> {
  const payload = await getInternalPayload()
  const safeArgs = buildSafeCmsCountArgs(options as unknown as Record<string, unknown>)
  return payload.count({
    ...(safeArgs as unknown as Parameters<Payload['count']>[0]),
    overrideAccess: false,
  })
}

// ============================================================================
// P5-T1 — the public quote form's only writes (Z4, I6, D2)
// ============================================================================

/** Hits older than this are pruned; the longest window counted is one day. */
export const QUOTE_RATE_LIMIT_RETENTION_MS = 2 * 24 * 60 * 60 * 1000

export interface QuoteAttemptCounts {
  lastMinute: number
  lastDay: number
}

/**
 * Records one quote-form submission attempt for a salted IP hash and returns how many attempts
 * that hash made in the last minute and the last day, this one included. The row is written
 * before counting, so concurrent requests from one IP see each other (no in-memory store).
 */
export async function recordQuoteSubmissionAttempt(
  ipHash: string,
  nowMs: number,
): Promise<QuoteAttemptCounts> {
  const payload = await getInternalPayload()
  await payload.create({
    collection: 'quote-rate-limits',
    data: { ipHash },
    // z6-allow-override-access: the collection denies every API write; only this server-side handler records rate-limit hits (I6).
    overrideAccess: true,
  })
  const since = (ms: number): string => new Date(nowMs - ms).toISOString()
  const [lastMinute, lastDay] = await Promise.all([
    payload.count({
      collection: 'quote-rate-limits',
      where: {
        and: [{ ipHash: { equals: ipHash } }, { createdAt: { greater_than: since(60_000) } }],
      },
      // z6-allow-override-access: the collection denies every API read; counting hits is the handler's own check (I6).
      overrideAccess: true,
    }),
    payload.count({
      collection: 'quote-rate-limits',
      where: {
        and: [{ ipHash: { equals: ipHash } }, { createdAt: { greater_than: since(86_400_000) } }],
      },
      // z6-allow-override-access: the collection denies every API read; counting hits is the handler's own check (I6).
      overrideAccess: true,
    }),
  ])
  await payload.delete({
    collection: 'quote-rate-limits',
    where: { createdAt: { less_than: since(QUOTE_RATE_LIMIT_RETENTION_MS) } },
    // z6-allow-override-access: pruning expired rate-limit hits; the collection denies every API delete.
    overrideAccess: true,
  })
  return { lastMinute: lastMinute.totalDocs, lastDay: lastDay.totalDocs }
}

export type PublicQuoteRequestData = Pick<
  Config['collections']['quote-requests'],
  | 'name'
  | 'company'
  | 'email'
  | 'phone'
  | 'serviceTitle'
  | 'projectType'
  | 'projectStage'
  | 'servicesNeeded'
  | 'projectLocation'
  | 'preferredContact'
  | 'message'
  | 'locale'
  | 'sourcePage'
  | 'consent'
  | 'ipHash'
  | 'userAgent'
>

/** The answers of a saved request that the duplicate check compares (P5-T5 item 2). */
export type RecentQuoteRequestFields = Pick<
  Config['collections']['quote-requests'],
  | 'name'
  | 'company'
  | 'email'
  | 'phone'
  | 'projectType'
  | 'projectStage'
  | 'servicesNeeded'
  | 'projectLocation'
  | 'preferredContact'
  | 'message'
  | 'locale'
>

/** At most this many recent requests are compared; a real visitor sends one or two. */
const RECENT_QUOTE_REQUESTS_LIMIT = 20

/**
 * P5-T5 item 2. This returns the answers of the requests saved since `sinceMs` from one salted IP
 * hash with one email address. The handler uses them to answer a repeated send with success
 * without saving it twice. It returns only the compared fields, never `ipHash` or staff fields.
 */
export async function findRecentQuoteRequests(
  ipHash: string,
  email: string,
  sinceMs: number,
): Promise<RecentQuoteRequestFields[]> {
  const payload = await getInternalPayload()
  const found = await payload.find({
    collection: 'quote-requests',
    where: {
      and: [
        { ipHash: { equals: ipHash } },
        { email: { equals: email } },
        { createdAt: { greater_than: new Date(sinceMs).toISOString() } },
      ],
    },
    sort: '-createdAt',
    limit: RECENT_QUOTE_REQUESTS_LIMIT,
    pagination: false,
    depth: 0,
    // z6-allow-override-access: the quote form's own duplicate check (P5-T5); the collection is staff-read only and nothing read here reaches the visitor.
    overrideAccess: true,
  })
  return found.docs.map((doc) => ({
    name: doc.name,
    company: doc.company ?? null,
    email: doc.email,
    phone: doc.phone,
    projectType: doc.projectType ?? null,
    projectStage: doc.projectStage ?? null,
    servicesNeeded: doc.servicesNeeded ?? null,
    projectLocation: doc.projectLocation ?? null,
    preferredContact: doc.preferredContact ?? null,
    message: doc.message ?? null,
    locale: doc.locale,
  }))
}

/**
 * P5-T4 — one file the quote handler has already checked: its content is `mimeType` (magic
 * bytes, extension agreeing, within the size limit) and `originalName` is the sanitised display
 * name. The stored name is made here, never taken from the visitor.
 */
export interface PublicQuoteAttachmentData {
  originalName: string
  mimeType: QuoteAttachmentMimeType
  data: Buffer
}

/** Removes stored attachment files by their server-made names; a missing file is not an error. */
async function removeQuoteAttachmentFiles(storedNames: readonly string[]): Promise<void> {
  await Promise.all(
    storedNames
      .filter((name) => QUOTE_ATTACHMENT_STORED_NAME_PATTERN.test(name))
      .map((name) =>
        fs.rm(path.join(env.QUOTE_ATTACHMENTS_DIR, name), { force: true }).catch(() => undefined),
      ),
  )
}

/**
 * Saves a validated quote request with its attachments, then queues its notification job.
 *
 * P5-T4 item 3, all or nothing: the attachments and the request are written in one database
 * transaction. If any step fails the transaction is rolled back and every file already written to
 * disk is removed, so there is never a request without its files, nor a file without its request.
 *
 * The visitor's success depends only on the save (P5-T1 §2): a failed enqueue is logged by ID and
 * never thrown, and the record keeps `emailStatus: 'pending'` so staff can see it was not
 * announced.
 */
export async function createPublicQuoteRequest(
  data: PublicQuoteRequestData,
  attachments: readonly PublicQuoteAttachmentData[] = [],
): Promise<{ id: number }> {
  const payload = await getInternalPayload()
  const req = await createLocalReq({}, payload)
  if (!(await initTransaction(req))) {
    throw new Error('quote request: the database transaction could not be opened')
  }
  const storedNames: string[] = []
  let doc: { id: number }
  let savingAttachments = true
  try {
    const attachmentIds: number[] = []
    for (const attachment of attachments) {
      const storedName = generateQuoteAttachmentStoredName(attachment.mimeType)
      storedNames.push(storedName)
      const stored = await payload.create({
        collection: 'quote-attachments',
        data: { originalName: attachment.originalName },
        file: {
          data: attachment.data,
          mimetype: attachment.mimeType,
          name: storedName,
          size: attachment.data.length,
        },
        depth: 0,
        // z6-allow-override-access: P5-T4 — the collection denies every API create; the quote handler stores a file only after its own anti-abuse and content checks, and the collection's hook checks it again.
        overrideAccess: true,
        req,
      })
      if (typeof stored.filename === 'string' && stored.filename !== storedName) {
        storedNames.push(stored.filename)
      }
      attachmentIds.push(stored.id)
    }
    savingAttachments = false
    doc = await payload.create({
      collection: 'quote-requests',
      data: {
        ...data,
        attachments: attachmentIds,
        status: 'new',
        emailStatus: 'pending',
        emailAttempts: 0,
      },
      depth: 0,
      // z6-allow-override-access: Z4 — the collection denies every API create; this handler writes it after its own zod validation and anti-abuse checks.
      overrideAccess: true,
      req,
    })
    await commitTransaction(req)
  } catch (error) {
    await killTransaction(req)
    await removeQuoteAttachmentFiles(storedNames)
    // V-P5T4-2: the upload refused one of the files (Payload's own checks, such as its PDF
    // check). The handler shows the attachments message for this, not "try again later".
    if (savingAttachments && error instanceof ValidationError) {
      throw new QuoteAttachmentRejectedError({ cause: error })
    }
    throw error
  }
  try {
    await payload.jobs.queue({
      task: 'notifyQuoteRequest',
      input: { quoteRequestId: doc.id },
      queue: 'default',
      overrideAccess: true,
    })
  } catch {
    payload.logger.error(
      { quoteRequestId: doc.id },
      'quote notification job could not be queued; the request is saved',
    )
  }
  return { id: doc.id }
}
