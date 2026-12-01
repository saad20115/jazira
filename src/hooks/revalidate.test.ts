import type {
  CollectionAfterChangeHook,
  CollectionAfterDeleteHook,
  GlobalAfterChangeHook,
  TypeWithID,
} from 'payload'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { mockRevalidatePath, mockRevalidateTag } = vi.hoisted(() => ({
  mockRevalidatePath: vi.fn(),
  mockRevalidateTag: vi.fn(),
}))

vi.mock('server-only', () => ({}))

vi.mock('next/cache', () => ({
  revalidatePath: mockRevalidatePath,
  revalidateTag: mockRevalidateTag,
  unstable_cache: (fn: unknown) => fn,
}))

import {
  buildCollectionTags as clientBuildCollectionTags,
  buildGlobalTags as clientBuildGlobalTags,
} from '@/lib/cms/client'
import {
  buildCollectionTags as tagsBuildCollectionTags,
  buildGlobalTags as tagsBuildGlobalTags,
  REVALIDATE_LOCALES as tagsRevalidateLocales,
} from '@/lib/cms/tags'
import {
  AUTORUN_REVALIDATION_SKIPPED,
  buildCollectionTags,
  buildGlobalTags,
  captureMainPublishedDocBeforeChange,
  createRevalidateAfterChangeHook,
  createRevalidateAfterDeleteHook,
  createRevalidateGlobalAfterChangeHook,
  markJobsAutoRunActive,
  REVALIDATE_LOCALES,
} from './revalidate'

interface SampleDoc extends TypeWithID {
  _status?: 'draft' | 'published'
  id: number
  slug: string
  title?: string
}

describe('revalidate hooks & tag builders', () => {
  beforeEach(() => {
    mockRevalidateTag.mockReset()
    mockRevalidatePath.mockReset()
  })

  it('builds collection tags per collection, per doc slug, and per locale (ar, en)', () => {
    const tags = buildCollectionTags('projects', ['sofitel-makkah-hotel'])
    expect(tags).toEqual([
      'collection:projects',
      'collection:projects:ar',
      'collection:projects:en',
      'doc:projects:sofitel-makkah-hotel',
      'doc:projects:sofitel-makkah-hotel:ar',
      'doc:projects:sofitel-makkah-hotel:en',
    ])
  })

  it('builds global tags per global and per locale (ar, en)', () => {
    const tags = buildGlobalTags('home-page')
    expect(tags).toEqual(['global:home-page', 'global:home-page:ar', 'global:home-page:en'])
  })

  it('de-duplicates buildCollectionTags and buildGlobalTags into src/lib/cms/tags.ts and maintains parity across all collection and global slugs (R-20)', () => {
    expect(buildCollectionTags).toBe(tagsBuildCollectionTags)
    expect(clientBuildCollectionTags).toBe(tagsBuildCollectionTags)
    expect(buildGlobalTags).toBe(tagsBuildGlobalTags)
    expect(clientBuildGlobalTags).toBe(tagsBuildGlobalTags)
    expect(REVALIDATE_LOCALES).toBe(tagsRevalidateLocales)

    const allCollectionSlugs = [
      'services',
      'projects',
      'materials',
      'brands',
      'team',
      'stats',
      'media',
      'videos',
      'users',
      'quote-requests',
    ] as const

    for (const collectionSlug of allCollectionSlugs) {
      expect(buildCollectionTags(collectionSlug)).toEqual(clientBuildCollectionTags(collectionSlug))
      expect(buildCollectionTags(collectionSlug)).toEqual([
        `collection:${collectionSlug}`,
        `collection:${collectionSlug}:ar`,
        `collection:${collectionSlug}:en`,
      ])

      const sampleDocSlugs = [
        `${collectionSlug}-item-1`,
        `${collectionSlug}-item-2`,
        `${collectionSlug}-item-1`,
        '   ',
        null,
        undefined,
      ]
      expect(buildCollectionTags(collectionSlug, sampleDocSlugs)).toEqual(
        clientBuildCollectionTags(collectionSlug, sampleDocSlugs),
      )
      expect(buildCollectionTags(collectionSlug, sampleDocSlugs)).toEqual([
        `collection:${collectionSlug}`,
        `collection:${collectionSlug}:ar`,
        `collection:${collectionSlug}:en`,
        `doc:${collectionSlug}:${collectionSlug}-item-1`,
        `doc:${collectionSlug}:${collectionSlug}-item-1:ar`,
        `doc:${collectionSlug}:${collectionSlug}-item-1:en`,
        `doc:${collectionSlug}:${collectionSlug}-item-2`,
        `doc:${collectionSlug}:${collectionSlug}-item-2:ar`,
        `doc:${collectionSlug}:${collectionSlug}-item-2:en`,
      ])
    }

    const allGlobalSlugs = ['site-settings', 'home-page', 'about-page', 'contact-page'] as const
    for (const globalSlug of allGlobalSlugs) {
      expect(buildGlobalTags(globalSlug)).toEqual(clientBuildGlobalTags(globalSlug))
      expect(buildGlobalTags(globalSlug)).toEqual([
        `global:${globalSlug}`,
        `global:${globalSlug}:ar`,
        `global:${globalSlug}:en`,
      ])
    }
  })

  it('skips revalidation on draft creation, draft-to-draft autosave, and draft/autosave on a published doc, and revalidates only on publish, unpublish, and published delete (R-3, R-4, R-5)', async () => {
    const afterChange = createRevalidateAfterChangeHook<SampleDoc>({
      routePrefix: '/projects',
      localizedPaths: ['/'],
    })
    const afterDelete = createRevalidateAfterDeleteHook<SampleDoc>({
      routePrefix: '/projects',
      localizedPaths: ['/'],
    })

    const draftDoc: SampleDoc = {
      id: 1,
      slug: 'sofitel-makkah-hotel',
      _status: 'draft',
    }

    // 1. Draft creation (undefined -> 'draft'): 0 revalidations
    await afterChange({
      collection: { slug: 'projects', versions: { drafts: true } },
      context: {},
      data: draftDoc,
      doc: draftDoc,
      operation: 'create',
      previousDoc: {} as SampleDoc,
      req: {},
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(mockRevalidateTag).not.toHaveBeenCalled()
    expect(mockRevalidatePath).not.toHaveBeenCalled()

    // 2. Draft autosave ('draft' -> 'draft'): 0 revalidations
    await afterChange({
      collection: { slug: 'projects', versions: { drafts: true } },
      context: {},
      data: draftDoc,
      doc: draftDoc,
      operation: 'update',
      previousDoc: draftDoc,
      req: {},
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(mockRevalidateTag).not.toHaveBeenCalled()
    expect(mockRevalidatePath).not.toHaveBeenCalled()

    // 3. Publish ('draft' -> 'published'): revalidates exact tags and paths
    const publishedDoc: SampleDoc = {
      id: 1,
      slug: 'sofitel-makkah-hotel',
      _status: 'published',
    }
    await afterChange({
      collection: { slug: 'projects', versions: { drafts: true } },
      context: {},
      data: publishedDoc,
      doc: publishedDoc,
      operation: 'update',
      previousDoc: draftDoc,
      req: {},
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(mockRevalidateTag.mock.calls.map((c: unknown[]) => String(c[0]))).toEqual([
      'collection:projects',
      'collection:projects:ar',
      'collection:projects:en',
      'doc:projects:sofitel-makkah-hotel',
      'doc:projects:sofitel-makkah-hotel:ar',
      'doc:projects:sofitel-makkah-hotel:en',
    ])
    expect(mockRevalidatePath.mock.calls.map((c: unknown[]) => String(c[0]))).toEqual([
      '/ar',
      '/en',
      '/ar/projects',
      '/ar/projects/sofitel-makkah-hotel',
      '/en/projects',
      '/en/projects/sofitel-makkah-hotel',
    ])

    mockRevalidateTag.mockReset()
    mockRevalidatePath.mockReset()

    // 4. Draft save or autosave on an already-published document (main table still 'published' or ?draft=true): 0 revalidations (P2-T4 R-4)
    await afterChange({
      collection: { slug: 'projects', versions: { drafts: true } },
      context: {},
      data: draftDoc,
      doc: draftDoc,
      operation: 'update',
      previousDoc: publishedDoc,
      req: {
        query: { draft: 'true', autosave: 'true' },
      },
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(mockRevalidateTag).not.toHaveBeenCalled()
    expect(mockRevalidatePath).not.toHaveBeenCalled()

    await afterChange({
      collection: { slug: 'projects', versions: { drafts: true } },
      context: { __mainDocBeforeChange: publishedDoc },
      data: draftDoc,
      doc: draftDoc,
      operation: 'update',
      previousDoc: publishedDoc,
      req: {
        payload: {
          db: {
            findOne: vi.fn().mockResolvedValue(publishedDoc),
          },
        },
      },
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(mockRevalidateTag).not.toHaveBeenCalled()
    expect(mockRevalidatePath).not.toHaveBeenCalled()

    // 5. Unpublish ('published' -> 'draft' in main table): revalidates so the unpublished item leaves the public cache
    await afterChange({
      collection: { slug: 'projects', versions: { drafts: true } },
      context: { __mainDocBeforeChange: publishedDoc },
      data: draftDoc,
      doc: draftDoc,
      operation: 'update',
      previousDoc: publishedDoc,
      req: {
        payload: {
          db: {
            findOne: vi.fn().mockResolvedValue(draftDoc),
          },
        },
      },
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(mockRevalidateTag).toHaveBeenCalledTimes(6)
    expect(mockRevalidatePath).toHaveBeenCalledTimes(6)

    mockRevalidateTag.mockReset()
    mockRevalidatePath.mockReset()

    // 6. Delete of draft-only doc: 0 revalidations; delete of published doc: revalidates
    afterDelete({
      collection: { slug: 'projects', versions: { drafts: true } },
      context: {},
      doc: draftDoc,
      id: 1,
      req: {},
    } as unknown as Parameters<CollectionAfterDeleteHook<SampleDoc>>[0])

    expect(mockRevalidateTag).not.toHaveBeenCalled()
    expect(mockRevalidatePath).not.toHaveBeenCalled()

    afterDelete({
      collection: { slug: 'projects', versions: { drafts: true } },
      context: {},
      doc: publishedDoc,
      id: 1,
      req: {},
    } as unknown as Parameters<CollectionAfterDeleteHook<SampleDoc>>[0])

    expect(mockRevalidateTag).toHaveBeenCalledTimes(6)
    expect(mockRevalidatePath).toHaveBeenCalledTimes(6)
  })

  it('skips global revalidation on draft-to-draft autosave and draft save over published global, and revalidates when published (R-3, R-4, R-5)', async () => {
    const globalAfterChange = createRevalidateGlobalAfterChangeHook({
      localizedPaths: ['/'],
    })

    // Draft autosave on global -> skipped
    await globalAfterChange({
      context: {},
      data: { _status: 'draft' },
      doc: { _status: 'draft' },
      global: { slug: 'home-page', versions: { drafts: true } },
      previousDoc: { _status: 'draft' },
      req: {},
    } as unknown as Parameters<GlobalAfterChangeHook>[0])

    expect(mockRevalidateTag).not.toHaveBeenCalled()
    expect(mockRevalidatePath).not.toHaveBeenCalled()

    // Draft save on already-published global -> skipped (P2-T4 R-4)
    await globalAfterChange({
      context: {},
      data: { _status: 'draft' },
      doc: { _status: 'draft' },
      global: { slug: 'home-page', versions: { drafts: true } },
      previousDoc: { _status: 'published' },
      req: {
        payload: {
          db: {
            findGlobal: vi.fn().mockResolvedValue({ _status: 'published' }),
          },
        },
      },
    } as unknown as Parameters<GlobalAfterChangeHook>[0])

    expect(mockRevalidateTag).not.toHaveBeenCalled()
    expect(mockRevalidatePath).not.toHaveBeenCalled()

    // Publish on global -> revalidates
    await globalAfterChange({
      context: {},
      data: { _status: 'published' },
      doc: { _status: 'published' },
      global: { slug: 'home-page', versions: { drafts: true } },
      previousDoc: { _status: 'draft' },
      req: {},
    } as unknown as Parameters<GlobalAfterChangeHook>[0])

    expect(mockRevalidateTag.mock.calls.map((c: unknown[]) => String(c[0]))).toEqual([
      'global:home-page',
      'global:home-page:ar',
      'global:home-page:en',
    ])
    expect(mockRevalidatePath.mock.calls.map((c: unknown[]) => String(c[0]))).toEqual([
      '/ar',
      '/en',
    ])
  })

  it('silently ignores "static generation store missing" outside Next runtime, but logs unexpected Invariant errors without throwing (R-4, R-5)', async () => {
    const warnSpy = vi.fn()
    const doc: SampleDoc = { id: 1, slug: 'sofitel-makkah-hotel', _status: 'published' }
    const afterChange = createRevalidateAfterChangeHook<SampleDoc>({
      routePrefix: '/projects',
    })

    // 1. Outside Next runtime ("static generation store missing") -> silent no-op
    mockRevalidateTag.mockImplementation(() => {
      throw new Error(
        'Invariant: static generation store missing in revalidateTag collection:projects',
      )
    })
    mockRevalidatePath.mockImplementation(() => {
      throw new Error('Invariant: static generation store missing in revalidatePath /ar')
    })

    const res1: unknown = await afterChange({
      collection: { slug: 'projects' },
      context: {},
      data: doc,
      doc,
      operation: 'update',
      previousDoc: doc,
      req: { payload: { logger: { warn: warnSpy } } },
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(res1).toBe(doc)
    expect(warnSpy).not.toHaveBeenCalled()

    // 2. Different Invariant error -> logged via logger.warn without throwing into editor save
    mockRevalidateTag.mockImplementation(() => {
      throw new Error('Invariant: unexpected cache backend corruption')
    })
    mockRevalidatePath.mockReset()

    const res2: unknown = await afterChange({
      collection: { slug: 'projects' },
      context: {},
      data: doc,
      doc,
      operation: 'update',
      previousDoc: doc,
      req: { payload: { logger: { warn: warnSpy } } },
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(res2).toBe(doc)
    expect(warnSpy).toHaveBeenCalled()
  })

  it('logs every revalidation skipped outside a request when this process runs jobs.autoRun (R-5 §2)', async () => {
    const warnSpy = vi.fn()
    const doc: SampleDoc = { id: 1, slug: 'sofitel-makkah-hotel', _status: 'published' }
    const afterChange = createRevalidateAfterChangeHook<SampleDoc>({ routePrefix: '/projects' })
    mockRevalidateTag.mockImplementation(() => {
      throw new Error('Invariant: static generation store missing in revalidateTag')
    })
    mockRevalidatePath.mockImplementation(() => {
      throw new Error('Invariant: static generation store missing in revalidatePath')
    })

    markJobsAutoRunActive()
    try {
      await afterChange({
        collection: { slug: 'projects' },
        context: {},
        data: doc,
        doc,
        operation: 'update',
        previousDoc: { ...doc, _status: 'draft' },
        req: { payload: { logger: { warn: warnSpy } } },
      } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])
    } finally {
      markJobsAutoRunActive(false)
    }

    expect(mockRevalidateTag).toHaveBeenCalled()
    expect(warnSpy).toHaveBeenCalledTimes(
      mockRevalidateTag.mock.calls.length + mockRevalidatePath.mock.calls.length,
    )
    for (const [, message] of warnSpy.mock.calls) {
      expect(message).toBe(AUTORUN_REVALIDATION_SKIPPED)
    }
  })

  it('skips revalidation when context.disableRevalidate is true (R-5)', async () => {
    const doc: SampleDoc = { id: 1, slug: 'general-contracting', _status: 'published' }
    const afterChange = createRevalidateAfterChangeHook<SampleDoc>()

    const result: unknown = await afterChange({
      collection: { slug: 'services' },
      context: { disableRevalidate: true },
      data: doc,
      doc,
      operation: 'create',
      previousDoc: doc,
      req: {},
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(result).toBe(doc)
    expect(mockRevalidateTag).not.toHaveBeenCalled()
    expect(mockRevalidatePath).not.toHaveBeenCalled()
  })

  it('logs a warning and falls back to invalidating (fail-safe) if reading the main row fails (P2-T4 R-10)', async () => {
    const warnSpy = vi.fn()
    const draftDoc: SampleDoc = { id: 1, slug: 'sofitel-makkah-hotel', _status: 'draft' }
    const afterChange = createRevalidateAfterChangeHook<SampleDoc>({
      routePrefix: '/projects',
    })

    const context: Record<string, unknown> = {}
    await captureMainPublishedDocBeforeChange({
      collection: { slug: 'projects', versions: { drafts: true } } as never,
      context,
      data: draftDoc,
      operation: 'update',
      originalDoc: draftDoc,
      req: {
        payload: {
          findByID: () => Promise.reject(new Error('DB connection transient error')),
          logger: { warn: warnSpy },
        },
      } as never,
    })

    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(context['__mainDocLookupFailed:projects:1']).toBe(true)

    await afterChange({
      collection: { slug: 'projects', versions: { drafts: true } },
      context,
      data: draftDoc,
      doc: draftDoc,
      operation: 'update',
      previousDoc: draftDoc,
      req: {
        payload: {
          logger: { warn: warnSpy },
        },
      },
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(mockRevalidateTag).toHaveBeenCalledTimes(6)
    expect(mockRevalidatePath).toHaveBeenCalledTimes(6)
    expect(context['__mainDocLookupFailed:projects:1']).toBeUndefined()
  })

  it('keys captured state by collection/id and global slug and clears it after afterChange so shared req.context never leaks across operations (P2-T4 R-18)', async () => {
    const sharedReqContext: Record<string, unknown> = {}
    const doc1: SampleDoc = { id: 1, slug: 'first-project', _status: 'draft' }
    const doc2: SampleDoc = { id: 2, slug: 'second-project', _status: 'draft' }
    const afterChange = createRevalidateAfterChangeHook<SampleDoc>({
      routePrefix: '/projects',
    })

    // Doc #1 is being unpublished (main row was published before change, now draft)
    await captureMainPublishedDocBeforeChange({
      collection: { slug: 'projects', versions: { drafts: true } } as never,
      context: sharedReqContext,
      data: doc1,
      operation: 'update',
      originalDoc: doc1,
      req: {
        context: sharedReqContext,
        payload: {
          findByID: () => Promise.resolve({ id: 1, slug: 'first-project', _status: 'published' }),
        },
      } as never,
    })

    expect(sharedReqContext['__mainDocBeforeChange:projects:1']).toEqual({
      id: 1,
      slug: 'first-project',
      _status: 'published',
    })
    // Doc #2 has NOT been captured as published — its key is absent even on the same sharedReqContext
    expect(sharedReqContext['__mainDocBeforeChange:projects:2']).toBeUndefined()

    await afterChange({
      collection: { slug: 'projects', versions: { drafts: true } },
      context: sharedReqContext,
      data: doc1,
      doc: doc1,
      operation: 'update',
      previousDoc: doc1,
      req: {
        context: sharedReqContext,
        payload: {
          findByID: () => Promise.resolve({ id: 1, slug: 'first-project', _status: 'draft' }),
        },
      },
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(mockRevalidateTag).toHaveBeenCalledTimes(6)
    expect(sharedReqContext['__mainDocBeforeChange:projects:1']).toBeUndefined()

    // Subsequent draft update on Doc #2 sharing the same req.context must NOT inherit Doc #1's state
    mockRevalidateTag.mockClear()
    mockRevalidatePath.mockClear()

    await afterChange({
      collection: { slug: 'projects', versions: { drafts: true } },
      context: sharedReqContext,
      data: doc2,
      doc: doc2,
      operation: 'update',
      previousDoc: doc2,
      req: {
        context: sharedReqContext,
        payload: {
          findByID: () => Promise.resolve({ id: 2, slug: 'second-project', _status: 'draft' }),
        },
      },
    } as unknown as Parameters<CollectionAfterChangeHook<SampleDoc>>[0])

    expect(mockRevalidateTag).not.toHaveBeenCalled()
    expect(mockRevalidatePath).not.toHaveBeenCalled()
  })
})
