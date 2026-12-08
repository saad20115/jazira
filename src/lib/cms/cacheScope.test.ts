import { beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const unstableCacheCalls: {
  keyParts: string[]
  options: { revalidate?: unknown; tags?: unknown }
}[] = []
vi.mock('next/cache', () => ({
  unstable_cache: (
    fn: () => Promise<unknown>,
    keyParts: string[],
    options: { revalidate?: unknown; tags?: unknown },
  ) => {
    unstableCacheCalls.push({ keyParts, options })
    return fn
  },
  revalidatePath: vi.fn(),
  revalidateTag: vi.fn(),
}))

import { env } from '@/env'

import { cmsCacheEpochKey } from './cacheEpochs'
import { CMS_CACHE_MAX_AGE_SECONDS, cmsCacheScope } from './cacheScope'
import { withCmsCache } from './client'

describe('P10-2: a CMS cache entry cannot outlive the data it was read from', () => {
  beforeEach(() => {
    unstableCacheCalls.length = 0
  })

  it('scopes the key to the database (host, port, name) and never to its credentials', () => {
    const a = cmsCacheScope('postgresql://app:secret-one@127.0.0.1:5476/aljazira_verify')
    const b = cmsCacheScope('postgresql://app:secret-two@127.0.0.1:5476/aljazira_verify_test')
    expect(a).toBe('db:127.0.0.1:5476/aljazira_verify')
    expect(b).not.toBe(a)
    expect(`${a}${b}`).not.toMatch(/secret|app:/)
    expect(cmsCacheScope('not a url')).toBe('db:unparsed')
  })

  it('every cached CMS read carries the database scope, its tag epochs, its tags and a bounded lifetime', async () => {
    const read = withCmsCache(
      () => Promise.resolve(null),
      ['cms-service-by-slug', 'en', 'general-contracting'],
      ['doc:services:general-contracting'],
    )
    await expect(read()).resolves.toBeNull()
    expect(unstableCacheCalls).toEqual([
      {
        keyParts: [
          cmsCacheScope(env.DATABASE_URL),
          cmsCacheEpochKey(['doc:services:general-contracting']),
          'cms-service-by-slug',
          'en',
          'general-contracting',
        ],
        options: {
          revalidate: CMS_CACHE_MAX_AGE_SECONDS,
          tags: ['doc:services:general-contracting'],
        },
      },
    ])
    expect(CMS_CACHE_MAX_AGE_SECONDS).toBeGreaterThan(0)
  })
})
