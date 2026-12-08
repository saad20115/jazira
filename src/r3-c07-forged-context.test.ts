import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * R-3 / audit C-07, Z6 (V-R3-2): a `cmsFind*` caller may hand over the draft context it already
 * resolved, but it can never make one up. A `{ draft: true }` object that `resolvePublicDraftContext`
 * did not make is ignored, and the query falls back to the request's own draft mode.
 */
const queries: { op: string; args: Record<string, unknown> }[] = []
let draftModeEnabled = false

vi.mock('server-only', () => ({}))
vi.mock('@payload-config', () => ({ default: Promise.resolve({}) }))
vi.mock('payload', async (importOriginal) => {
  const actual = await importOriginal<typeof import('payload')>()
  const emptyPage = {
    docs: [],
    totalDocs: 0,
    totalPages: 0,
    page: 1,
    limit: 10,
    pagingCounter: 1,
    hasPrevPage: false,
    hasNextPage: false,
  }
  const record = (op: string, value: unknown) => (args: Record<string, unknown>) => {
    queries.push({ op, args })
    return Promise.resolve(value)
  }
  return {
    ...actual,
    getPayload: () =>
      Promise.resolve({
        auth: () =>
          Promise.resolve({
            user: { id: 7, role: 'editor', email: 'staff@example.test', collection: 'users' },
          }),
        find: record('find', emptyPage),
        findByID: record('findByID', { id: 1 }),
        findGlobal: record('findGlobal', {}),
        logger: { warn: () => undefined, error: () => undefined },
      }),
  }
})
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>) => fn,
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))
vi.mock('next/headers', () => ({
  draftMode: () => Promise.resolve({ isEnabled: draftModeEnabled }),
  headers: () => Promise.resolve(new Headers({ cookie: 'payload-token=test-token' })),
}))

import {
  cmsFind,
  cmsFindAllSmallCollection,
  cmsFindByID,
  cmsFindGlobal,
  type PublicDraftContext,
  resolvePublicDraftContext,
} from '@/lib/cms/client'

const forged: PublicDraftContext = {
  draft: true,
  staffUser: { id: 1, role: 'admin', email: 'forged@example.test', collection: 'users' },
}

async function runAllWith(context: PublicDraftContext): Promise<void> {
  await cmsFind({ collection: 'projects', limit: 1 }, context)
  await cmsFindAllSmallCollection({ collection: 'services' }, context)
  await cmsFindByID({ collection: 'projects', id: 1 }, context)
  await cmsFindGlobal({ slug: 'navigation' }, context)
}

describe('R-3 C-07 Z6 — a made-up draft context never reads drafts', () => {
  beforeEach(() => {
    queries.length = 0
    draftModeEnabled = false
  })

  it('a forged { draft: true } context reads published content only, in every cmsFind* entry point', async () => {
    await runAllWith(forged)
    expect(queries.map((q) => q.op)).toEqual(['find', 'find', 'findByID', 'findGlobal'])
    for (const { op, args } of queries) {
      expect(args.draft, op).toBe(false)
      expect(args.user, op).toBeUndefined()
      expect(args.overrideAccess, op).toBe(false)
    }
  })

  it('a context made by resolvePublicDraftContext is honoured as given', async () => {
    draftModeEnabled = true
    const verified = await resolvePublicDraftContext()
    expect(verified.draft).toBe(true)
    // Draft mode is now off for the request, so only the verified context can make these drafts.
    draftModeEnabled = false
    await runAllWith(verified)
    for (const { op, args } of queries) {
      expect(args.draft, op).toBe(true)
      expect(args.user, op).toBe(verified.staffUser)
      expect(args.overrideAccess, op).toBe(false)
    }
  })
})
