import { afterEach, describe, expect, it, vi } from 'vitest'

/**
 * R-3 / audit C-08: `withCmsCache` must not turn a cache error into a silent, uncached database
 * read. Every error from the cache is re-thrown. The only uncached runtime is one that injected a
 * pass-through cache explicitly (unit and integration tests outside Next).
 */
let cacheBehaviour: 'misuse' | 'missing-incremental-cache' | 'ok' = 'ok'

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({
  unstable_cache:
    (fn: () => Promise<unknown>): (() => Promise<unknown>) =>
    () => {
      if (cacheBehaviour === 'misuse') {
        return Promise.reject(
          new Error(
            'Route /en used `headers()` inside a function cached with `unstable_cache()`. Accessing Dynamic data sources inside a cache scope is not supported.',
          ),
        )
      }
      if (cacheBehaviour === 'missing-incremental-cache') {
        return Promise.reject(
          new Error('Invariant: incrementalCache missing in unstable_cache () => fetch()'),
        )
      }
      return fn()
    },
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))

import { setCmsCacheImplementation, withCmsCache } from '@/lib/cms/client'

afterEach(() => {
  cacheBehaviour = 'ok'
  setCmsCacheImplementation(null)
})

describe('R-3 C-08 — withCmsCache never silently drops the cache', () => {
  it('re-throws a cache misuse error that mentions unstable_cache and does not read uncached', async () => {
    cacheBehaviour = 'misuse'
    const read = vi.fn(() => Promise.resolve('uncached'))
    await expect(withCmsCache(read, ['cms-test', 'misuse'], ['collection:test'])()).rejects.toThrow(
      /unstable_cache/,
    )
    expect(read).not.toHaveBeenCalled()
  })

  it('re-throws "incrementalCache missing" unless a pass-through cache was injected', async () => {
    cacheBehaviour = 'missing-incremental-cache'
    const read = vi.fn(() => Promise.resolve('uncached'))
    await expect(
      withCmsCache(read, ['cms-test', 'missing'], ['collection:test'])(),
    ).rejects.toThrow(/incrementalCache missing/)
    expect(read).not.toHaveBeenCalled()
  })

  it('an injected pass-through cache (test runtimes) reads directly; resetting restores unstable_cache', async () => {
    const passThrough = vi.fn(
      <T>(fn: () => Promise<T>): (() => Promise<T>) =>
        () =>
          fn(),
    )
    setCmsCacheImplementation(passThrough)
    cacheBehaviour = 'misuse'
    await expect(
      withCmsCache(
        () => Promise.resolve('direct'),
        ['cms-test', 'injected'],
        ['collection:test'],
      )(),
    ).resolves.toBe('direct')
    expect(passThrough).toHaveBeenCalledTimes(1)

    setCmsCacheImplementation(null)
    await expect(
      withCmsCache(() => Promise.resolve('direct'), ['cms-test', 'reset'], ['collection:test'])(),
    ).rejects.toThrow(/unstable_cache/)
  })

  it('other errors from the read itself still propagate unchanged', async () => {
    const failure = new Error('database is down')
    await expect(
      withCmsCache(() => Promise.reject(failure), ['cms-test', 'db'], ['collection:test'])(),
    ).rejects.toBe(failure)
  })
})
