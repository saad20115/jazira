import fs from 'node:fs'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

const nextRevalidateTag = vi.fn<(tag: string, profile?: unknown) => void>()
vi.mock('next/cache', () => ({
  unstable_cache: (fn: () => Promise<unknown>) => fn,
  revalidatePath: vi.fn(),
  revalidateTag: (tag: string, profile?: unknown) => {
    nextRevalidateTag(tag, profile)
  },
}))

import { safeRevalidateTag } from '@/hooks/revalidate'

import { setCmsCacheImplementation, withCmsCache } from '@/lib/cms/client'
import {
  advanceCmsCacheEpoch,
  cmsCacheEpochKey,
  withCmsCacheEpochsAfterCommit,
} from '@/lib/cms/tags'

/**
 * R-3 / V-R3-1: a read that started before a save must never be what a read after the save gets,
 * whatever time stamps the data cache gives its entries.
 */
function deferred(): { promise: Promise<void>; release: () => void } {
  let release: () => void = () => undefined
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

/**
 * A data cache that, like Next's under the two failure modes in `src/lib/cms/tags.ts`, keeps whatever a
 * read wrote last for a key and serves it as valid. Only the key can tell an old read from a new one.
 */
function installKeyOnlyCache(): Map<string, unknown> {
  const entries = new Map<string, unknown>()
  setCmsCacheImplementation((fn, keyParts) => async () => {
    const key = keyParts.join('|')
    if (entries.has(key)) {
      return entries.get(key)
    }
    const value = await fn()
    entries.set(key, value)
    return value
  })
  return entries
}

afterEach(() => {
  setCmsCacheImplementation(null)
  nextRevalidateTag.mockClear()
})

describe('R-3 V-R3-1 — CMS cache keys follow the content behind them', () => {
  it('advancing a tag changes the key of every read that carries it, and only those', () => {
    const withTag = cmsCacheEpochKey(['doc:services:a', 'collection:media'])
    const without = cmsCacheEpochKey(['doc:services:b'])
    advanceCmsCacheEpoch('collection:media')
    expect(cmsCacheEpochKey(['doc:services:a', 'collection:media'])).not.toBe(withTag)
    expect(cmsCacheEpochKey(['doc:services:b'])).toBe(without)
  })

  it('the Payload revalidate hook advances the tag, also outside a Next server', () => {
    const before = cmsCacheEpochKey(['doc:projects:x'])
    nextRevalidateTag.mockImplementationOnce(() => {
      throw new Error('Invariant: static generation store missing in revalidateTag doc:projects:x')
    })
    safeRevalidateTag('doc:projects:x')
    expect(nextRevalidateTag).toHaveBeenCalledWith('doc:projects:x', { expire: 0 })
    expect(cmsCacheEpochKey(['doc:projects:x'])).not.toBe(before)
  })

  it('a wrapped request advances its revalidated tags again once it has finished, also on failure', async () => {
    const tag = 'doc:services:wrapped'
    let insideAfterHook = ''
    const handler = withCmsCacheEpochsAfterCommit(() => {
      safeRevalidateTag(tag)
      insideAfterHook = cmsCacheEpochKey([tag])
      return Promise.resolve('ok')
    })
    await expect(handler()).resolves.toBe('ok')
    expect(cmsCacheEpochKey([tag])).not.toBe(insideAfterHook)

    let insideFailing = ''
    const failing = withCmsCacheEpochsAfterCommit(() => {
      safeRevalidateTag(tag)
      insideFailing = cmsCacheEpochKey([tag])
      return Promise.reject(new Error('rolled back'))
    })
    await expect(failing()).rejects.toThrow('rolled back')
    expect(cmsCacheEpochKey([tag])).not.toBe(insideFailing)

    // A request that revalidates nothing leaves every key alone.
    const untouched = cmsCacheEpochKey([tag])
    await withCmsCacheEpochsAfterCommit(() => Promise.resolve(null))()
    expect(cmsCacheEpochKey([tag])).toBe(untouched)
  })

  it('reads that queried before the commit never answer a read made after the save', async () => {
    installKeyOnlyCache()
    const tags = ['doc:services:general-contracting']
    const keyParts = ['cms-service-by-slug', 'en', 'general-contracting']
    let row = 'published'

    // A read that queried before the save; its cache write lands after the save has finished.
    const early = deferred()
    const earlyRead = withCmsCache(
      async () => {
        const seen = row
        await early.promise
        return seen
      },
      keyParts,
      tags,
    )()

    // The save: the hook revalidates, a read starts before the transaction commits, then it commits.
    const between = deferred()
    let betweenRead: Promise<string> | undefined
    const save = withCmsCacheEpochsAfterCommit(async () => {
      safeRevalidateTag(tags[0] ?? '')
      betweenRead = withCmsCache(
        async () => {
          const seen = row
          await between.promise
          return seen
        },
        keyParts,
        tags,
      )()
      await Promise.resolve()
      row = 'draft'
      return 'saved'
    })
    await expect(save()).resolves.toBe('saved')

    // Both old reads finish only now and write what they saw.
    early.release()
    between.release()
    await expect(earlyRead).resolves.toBe('published')
    await expect(betweenRead).resolves.toBe('published')

    // The first read after the save's response sees the committed row.
    const after = withCmsCache(() => Promise.resolve(row), keyParts, tags)
    await expect(after()).resolves.toBe('draft')
  })

  it('every bundle of one server shares one epoch table', async () => {
    advanceCmsCacheEpoch('global:header')
    const here = cmsCacheEpochKey(['global:header'])
    vi.resetModules()
    const otherBundle = await import('@/lib/cms/tags')
    expect(otherBundle.cmsCacheEpochKey(['global:header'])).toBe(here)
  })

  it('the key names the server process, so a restarted server starts from fresh keys', () => {
    expect(cmsCacheEpochKey(['doc:services:a'])).toMatch(/^epochs:[0-9a-f-]{36}:\d+$/)
  })

  it('the Payload REST handlers that can save are wrapped', () => {
    const route = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'app', '(payload)', 'api', '[...slug]', 'route.ts'),
      'utf8',
    )
    for (const method of ['GET', 'POST', 'DELETE', 'PATCH', 'PUT']) {
      expect(route, method).toContain(
        `export const ${method} = withCmsCacheEpochsAfterCommit(REST_${method}(config))`,
      )
    }
  })

  it('the data cache keeps entries in memory only, so unused keys do not pile up on disk', async () => {
    const { default: nextConfig } = await import('../next.config')
    expect(nextConfig.experimental?.isrFlushToDisk).toBe(false)
  })
})
