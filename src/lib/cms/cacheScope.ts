/**
 * P10-2: the Next data cache behind `withCmsCache` could be read from disk (`.next/cache/fetch-cache`)
 * across restarts and rebuilds. Since R-3 (V-R3-1) new entries stay in memory (`isrFlushToDisk: false`)
 * and every key carries a per-process id (`./cacheEpochs.ts`), but older files may still be on disk.
 * Two rules keep an entry from outliving the data it was read from:
 *
 * 1. The key carries the database it was read from (host, port and name; never the credentials), so
 *    a server started against another database never serves the first database's entries.
 * 2. Every entry also expires after `CMS_CACHE_MAX_AGE_SECONDS`. Publishing still refreshes a page at
 *    once through the revalidate tags; the lifetime only bounds the cases the tags cannot reach, such
 *    as a seed or a test run that writes through the Local API outside the Next server.
 */
export const CMS_CACHE_MAX_AGE_SECONDS = 600

export function cmsCacheScope(databaseUrl: string): string {
  try {
    const parsed = new URL(databaseUrl)
    const name = parsed.pathname.replace(/^\/+/, '')
    return `db:${parsed.hostname}:${parsed.port || 'default'}/${name}`
  } catch {
    return 'db:unparsed'
  }
}
