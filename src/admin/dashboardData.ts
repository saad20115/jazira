import 'server-only'

import type { CollectionSlug, GlobalSlug, PayloadRequest, Where } from 'payload'

import { UNQUEUED_PENDING_GRACE_MS } from './quoteResend'

/**
 * P2-T7 §4 — the numbers and lists of the dashboard home. Every read goes through the Local API
 * with `overrideAccess: false` and the viewer as `user`, so a member of staff only ever sees what
 * their role may read. A read the viewer may not make yields `null` (the card is not shown).
 *
 * The one exception is the count of scheduled publishes (P2-T10 §1): Payload's job queue
 * (`payload-jobs`) is closed to every API read (`read: () => false`, Z1), so that count is made
 * on the server with access overridden, only for a logged-in admin or editor, and only the number
 * is shown. The queue stays closed to the REST API.
 *
 * P2-T10 §3: each number on a card is counted with exactly the filter its link opens
 * (the `*Where` values below), so the number and the list it opens always agree.
 */

export const QUOTE_WINDOW_DAYS = 7
export const RECENT_ITEMS_LIMIT = 5

const DRAFT_COLLECTIONS = ['projects', 'services'] as const satisfies readonly CollectionSlug[]

const PAGE_GLOBALS = [
  'home-page',
  'services-page',
  'about-page',
  'projects-page',
  'contact-page',
  'privacy-page',
] as const satisfies readonly GlobalSlug[]

/** Collections listed under "last edited", with the field that names a document. */
const RECENT_COLLECTIONS = [
  { slug: 'projects', titleField: 'title' },
  { slug: 'services', titleField: 'title' },
  { slug: 'team', titleField: 'name' },
  { slug: 'brands', titleField: 'name' },
  { slug: 'materials', titleField: 'description' },
  { slug: 'stats', titleField: 'label' },
  { slug: 'videos', titleField: 'title' },
] as const satisfies readonly { slug: CollectionSlug; titleField: string }[]

export interface QuoteSummary {
  /** The start of the window the status counts and their links use (ISO). */
  since: string
  new: number
  contacted: number
  quoted: number
  failedEmail: number
  /** Requests whose notification may never have been queued (P2-T10 §9). */
  unsentEmail: number
  /** The cut-off of `unsentEmail` (ISO): `pending` and created before this. */
  unsentBefore: string
}

export type QuoteCardStatus = 'new' | 'contacted' | 'quoted'

/** The filter behind one status number of the quote card, and behind its link. */
export function quoteStatusWhere(status: QuoteCardStatus, since: string): Where {
  return { status: { equals: status }, createdAt: { greater_than_equal: since } }
}

export const FAILED_EMAIL_WHERE: Where = { emailStatus: { equals: 'failed' } }

/** `pending` for longer than the grace margin: the job may never have been queued. */
export function unsentEmailWhere(before: string): Where {
  return { emailStatus: { equals: 'pending' }, createdAt: { less_than: before } }
}

/** A draft, or a published document with newer unpublished edits (its latest version is a draft). */
export const DRAFT_WHERE: Where = { _status: { equals: 'draft' } }

/** Scheduled publishes still waiting to run. */
export const SCHEDULED_PUBLISH_WHERE: Where = {
  and: [
    { taskSlug: { equals: 'schedulePublish' } },
    { completedAt: { exists: false } },
    { hasError: { not_equals: true } },
  ],
}

function appendQuery(pairs: string[], prefix: string, value: unknown): void {
  if (Array.isArray(value)) {
    value.forEach((item: unknown, index) => {
      appendQuery(pairs, `${prefix}[${String(index)}]`, item)
    })
  } else if (typeof value === 'object' && value !== null) {
    for (const [key, child] of Object.entries(value)) {
      appendQuery(pairs, `${prefix}[${encodeURIComponent(key)}]`, child)
    }
  } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    pairs.push(`${prefix}=${encodeURIComponent(String(value))}`)
  }
}

/** The list-view query string of a `Where` (`where[status][equals]=new&…`), as Payload reads it. */
export function whereToQueryString(where: Where): string {
  const pairs: string[] = []
  appendQuery(pairs, 'where', where)
  return pairs.join('&')
}

export interface DraftSummary {
  collections: { slug: (typeof DRAFT_COLLECTIONS)[number]; count: number }[]
  globals: (typeof PAGE_GLOBALS)[number][]
}

export interface RecentItem {
  collection: (typeof RECENT_COLLECTIONS)[number]['slug']
  id: number | string
  title: string
  updatedAt: string
}

export interface DashboardData {
  quotes: QuoteSummary | null
  drafts: DraftSummary | null
  scheduledPublishes: number | null
  recent: RecentItem[]
}

/** A denied or failed read hides its card; it never breaks the dashboard. */
async function orNull<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read()
  } catch {
    return null
  }
}

export function quoteWindowStart(now: Date): string {
  return new Date(now.getTime() - QUOTE_WINDOW_DAYS * 24 * 60 * 60 * 1000).toISOString()
}

/** Newest first, capped. Exported for the unit test. */
export function pickMostRecent(items: readonly RecentItem[], limit: number): RecentItem[] {
  return [...items].sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)).slice(0, limit)
}

function readTitle(doc: unknown, field: string): string {
  if (typeof doc !== 'object' || doc === null) {
    return ''
  }
  const value = (doc as Record<string, unknown>)[field]
  return typeof value === 'string' ? value : ''
}

export function unsentEmailCutoff(now: Date): string {
  return new Date(now.getTime() - UNQUEUED_PENDING_GRACE_MS).toISOString()
}

async function readQuotes(req: PayloadRequest, now: Date): Promise<QuoteSummary> {
  const since = quoteWindowStart(now)
  const unsentBefore = unsentEmailCutoff(now)
  const countWhere = async (where: Where): Promise<number> => {
    const { totalDocs } = await req.payload.count({
      collection: 'quote-requests',
      overrideAccess: false,
      req,
      user: req.user,
      where,
    })
    return totalDocs
  }
  const [fresh, contacted, quoted, failedEmail, unsentEmail] = await Promise.all([
    countWhere(quoteStatusWhere('new', since)),
    countWhere(quoteStatusWhere('contacted', since)),
    countWhere(quoteStatusWhere('quoted', since)),
    countWhere(FAILED_EMAIL_WHERE),
    countWhere(unsentEmailWhere(unsentBefore)),
  ])
  return { since, new: fresh, contacted, quoted, failedEmail, unsentEmail, unsentBefore }
}

async function readDrafts(req: PayloadRequest): Promise<DraftSummary> {
  const collections = await Promise.all(
    DRAFT_COLLECTIONS.map(async (slug) => {
      // P2-T10 §2: `draft: true` reads each document's latest version, as the list view does,
      // so a published document with newer unpublished edits counts as a draft too (`count`
      // reads the published table only).
      const { totalDocs } = await req.payload.find({
        collection: slug,
        depth: 0,
        draft: true,
        limit: 1,
        overrideAccess: false,
        req,
        user: req.user,
        where: DRAFT_WHERE,
      })
      return { slug, count: totalDocs }
    }),
  )
  const globalStates = await Promise.all(
    PAGE_GLOBALS.map(async (slug) => {
      const doc = await req.payload.findGlobal({
        slug,
        depth: 0,
        draft: true,
        overrideAccess: false,
        req,
        user: req.user,
      })
      return { slug, draft: (doc as { _status?: string | null })._status === 'draft' }
    }),
  )
  return {
    collections,
    globals: globalStates.filter((state) => state.draft).map((state) => state.slug),
  }
}

function isStaff(req: PayloadRequest): boolean {
  const role = (req.user as { role?: unknown } | null | undefined)?.role
  return role === 'admin' || role === 'editor'
}

async function readScheduledPublishes(req: PayloadRequest): Promise<number | null> {
  if (!isStaff(req)) {
    return null
  }
  const { totalDocs } = await req.payload.count({
    collection: 'payload-jobs',
    // z6-allow-override-access: the job queue is closed to every API read (Z1); staff (checked
    // above) see only this count of waiting scheduled publishes, never a job.
    overrideAccess: true,
    req,
    where: SCHEDULED_PUBLISH_WHERE,
  })
  return totalDocs
}

async function readRecent(req: PayloadRequest): Promise<RecentItem[]> {
  const perCollection = await Promise.all(
    RECENT_COLLECTIONS.map(async ({ slug, titleField }) => {
      const result = await orNull(() =>
        req.payload.find({
          collection: slug,
          depth: 0,
          draft: true,
          limit: RECENT_ITEMS_LIMIT,
          overrideAccess: false,
          pagination: false,
          req,
          sort: '-updatedAt',
          user: req.user,
        }),
      )
      return (result?.docs ?? []).map((doc): RecentItem => ({
        collection: slug,
        id: doc.id,
        title: readTitle(doc, titleField),
        updatedAt: doc.updatedAt,
      }))
    }),
  )
  return pickMostRecent(perCollection.flat(), RECENT_ITEMS_LIMIT)
}

export async function loadDashboardData(
  req: PayloadRequest,
  now: Date = new Date(),
): Promise<DashboardData> {
  const [quotes, drafts, scheduledPublishes, recent] = await Promise.all([
    orNull(() => readQuotes(req, now)),
    orNull(() => readDrafts(req)),
    orNull(() => readScheduledPublishes(req)),
    readRecent(req),
  ])
  return { quotes, drafts, scheduledPublishes, recent }
}
