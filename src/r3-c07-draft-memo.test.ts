import { beforeEach, describe, expect, it, vi } from 'vitest'

/**
 * R-3 / audit C-07: one Live Preview (draft) render of `/en` must resolve the staff session once,
 * not once or twice per CMS getter, and must read each global once.
 *
 * React's `cache()` memoises only inside a server render (its request scope comes from the React
 * server renderer). Vitest has no such renderer, so `react`'s `cache` is replaced here with the same
 * contract: one memo store per request, keyed by function and argument identity. One "request" is
 * the layout metadata, the layout, the page metadata and the page, exactly as Next renders `/en`.
 */
type AnyFn = (...args: unknown[]) => unknown
let requestStore = new Map<AnyFn, Map<unknown, unknown>>()

function requestScopedCache<T extends AnyFn>(fn: T): T {
  const memoised = (...args: unknown[]): unknown => {
    let store = requestStore.get(fn)
    if (!store) {
      store = new Map<unknown, unknown>()
      requestStore.set(fn, store)
    }
    let node: Map<unknown, unknown> = store
    for (const arg of args) {
      let next = node.get(arg) as Map<unknown, unknown> | undefined
      if (!next) {
        next = new Map<unknown, unknown>()
        node.set(arg, next)
      }
      node = next
    }
    const RESULT = 'result'
    if (!node.has(RESULT)) {
      node.set(RESULT, fn(...args))
    }
    return node.get(RESULT)
  }
  return memoised as T
}

vi.mock('react', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react')>()
  return { ...actual, default: actual, cache: requestScopedCache }
})

const authCalls = vi.fn()
const findGlobalCalls = vi.fn<(slug: string) => void>()
let requestHeaders = new Headers()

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
  return {
    ...actual,
    getPayload: () =>
      Promise.resolve({
        auth: () => {
          authCalls()
          return Promise.resolve({
            user: { id: 1, role: 'admin', email: 'staff@example.test', collection: 'users' },
          })
        },
        find: () => Promise.resolve(emptyPage),
        findGlobal: ({ slug }: { slug: string }) => {
          findGlobalCalls(slug)
          return Promise.resolve({})
        },
        count: () => Promise.resolve({ totalDocs: 0 }),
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
  draftMode: () => Promise.resolve({ isEnabled: true }),
  headers: () => Promise.resolve(requestHeaders),
}))
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND')
  },
  redirect: (url: string) => {
    throw new Error(`NEXT_REDIRECT:${url}`)
  },
  usePathname: () => '/en',
}))
vi.mock('@/styles/font-preload', () => ({
  preloadLocaleFonts: () => ['/_next/static/media/poppins.woff2'],
}))
vi.mock('@/styles/fonts', () => ({
  fontVariablesClassName: 'font-poppins font-noto-kufi',
  getLocaleFontClassName: () => 'font-poppins',
}))

import LocaleRootLayout, {
  generateMetadata as generateLayoutMetadata,
} from '@/app/(frontend)/[locale]/layout'
import LocaleHomePage, {
  generateMetadata as generateHomeMetadata,
} from '@/app/(frontend)/[locale]/page'
import { resolvePublicDraftContext } from '@/lib/cms/client'

async function renderOneDraftRequest(): Promise<void> {
  requestStore = new Map()
  requestHeaders = new Headers({
    cookie: 'payload-token=test-token',
    'x-aljazira-pathname': '/en',
    'x-nonce': 'test-nonce',
  })
  const params = Promise.resolve({ locale: 'en' })
  await generateLayoutMetadata({ params })
  await LocaleRootLayout({ children: null, params })
  await generateHomeMetadata({ params })
  await LocaleHomePage({ params })
}

describe('R-3 C-07 — per-request memoisation in draft preview', () => {
  beforeEach(() => {
    authCalls.mockClear()
    findGlobalCalls.mockClear()
  })

  it('one draft render of /en resolves the staff session once', async () => {
    await renderOneDraftRequest()
    expect(authCalls).toHaveBeenCalledTimes(1)
  })

  it('one draft render of /en reads each global once', async () => {
    await renderOneDraftRequest()
    const perSlug = new Map<string, number>()
    for (const [slug] of findGlobalCalls.mock.calls) {
      perSlug.set(slug, (perSlug.get(slug) ?? 0) + 1)
    }
    expect(perSlug.size).toBeGreaterThan(0)
    for (const [slug, count] of perSlug) {
      expect(count, slug).toBe(1)
    }
  })

  it('the draft context itself is resolved once per request (V-R3-2), not only the session', async () => {
    requestStore = new Map()
    requestHeaders = new Headers({ cookie: 'payload-token=test-token' })
    const first = await resolvePublicDraftContext()
    const second = await resolvePublicDraftContext()
    expect(first.draft).toBe(true)
    expect(second).toBe(first)

    requestStore = new Map()
    const nextRequest = await resolvePublicDraftContext()
    expect(nextRequest.draft).toBe(true)
    expect(nextRequest).not.toBe(first)
  })

  it('a second request resolves the session again (the memo is per request, never shared)', async () => {
    await renderOneDraftRequest()
    await renderOneDraftRequest()
    expect(authCalls).toHaveBeenCalledTimes(2)
  })
})
