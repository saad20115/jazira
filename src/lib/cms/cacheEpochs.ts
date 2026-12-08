import { AsyncLocalStorage } from 'node:async_hooks'
import { randomUUID } from 'node:crypto'

/**
 * R-3 / V-R3-1: CMS cache keys that change when the content behind them changes.
 *
 * Next's data cache decides whether an entry is still valid by comparing time stamps: an entry
 * stays valid when it was written after its tag was revalidated. Two cases defeat that check:
 *
 * 1. A read that queried the database before a save committed, but whose cache write lands after
 *    the tag was revalidated, is stored with the newer time stamp. It is then served as valid until
 *    `CMS_CACHE_MAX_AGE_SECONDS`.
 * 2. The tag's expiry is stamped with `Date.now()`, but it is checked against
 *    `performance.timeOrigin + performance.now()`. When that clock runs behind the wall clock, a read
 *    straight after a save sees the tag as only "stale". It is then served the old entry while the
 *    entry is refreshed in the background.
 *
 * The fix keeps an epoch per tag and puts the epochs of a read's tags into its cache key. A save
 * moves those epochs on, so every read made after it uses a key that no earlier read can have
 * written. Each tag's epoch moves on twice:
 * - when the Payload hook revalidates the tag (`src/hooks/revalidate.ts`);
 * - again after the request that saved has finished, so after its database transaction has
 *   committed (`withCmsCacheEpochsAfterCommit`, wrapped around the Payload REST handlers).
 *
 * A read that starts between the hook and the commit still sees the old row. It writes under the
 * middle epoch, which no read uses once the request has finished.
 *
 * The state lives on `globalThis`, so every server bundle in the process (the API route that saves
 * and the pages that read) shares one copy. It is per process, as Next's own tag list is. `bootId`
 * keeps a restarted server from using entries written under the epochs of an earlier process.
 */
interface CmsCacheEpochState {
  readonly bootId: string
  readonly epochs: Map<string, number>
  readonly tagsChangedInRequest: AsyncLocalStorage<Set<string>>
}

const STATE_KEY = Symbol.for('aljazira.cms-cache-epochs.v1')

type GlobalWithEpochState = typeof globalThis & { [STATE_KEY]?: CmsCacheEpochState }

function epochState(): CmsCacheEpochState {
  const holder = globalThis as GlobalWithEpochState
  let state = holder[STATE_KEY]
  if (!state) {
    state = {
      bootId: randomUUID(),
      epochs: new Map<string, number>(),
      tagsChangedInRequest: new AsyncLocalStorage<Set<string>>(),
    }
    holder[STATE_KEY] = state
  }
  return state
}

function advance(state: CmsCacheEpochState, tag: string): void {
  state.epochs.set(tag, (state.epochs.get(tag) ?? 0) + 1)
}

/**
 * Moves a tag's epoch on. Inside a request wrapped by `withCmsCacheEpochsAfterCommit`, the tag
 * moves on again when that request has finished.
 */
export function advanceCmsCacheEpoch(tag: string): void {
  const state = epochState()
  advance(state, tag)
  state.tagsChangedInRequest.getStore()?.add(tag)
}

/** The cache-key part for a read with these tags: the process and each tag's current epoch. */
export function cmsCacheEpochKey(tags: readonly string[]): string {
  const state = epochState()
  return `epochs:${state.bootId}:${tags.map((tag) => String(state.epochs.get(tag) ?? 0)).join('.')}`
}

/**
 * Wraps a request handler that may save CMS content. Every tag revalidated while it runs moves on
 * once more after it has finished, whether it succeeded or failed. By then the operation's
 * transaction has committed or rolled back, and the response has not been sent yet.
 */
export function withCmsCacheEpochsAfterCommit<TArgs extends unknown[], TResult>(
  handler: (...args: TArgs) => Promise<TResult>,
): (...args: TArgs) => Promise<TResult> {
  return (...args: TArgs): Promise<TResult> => {
    const state = epochState()
    const changed = new Set<string>()
    return state.tagsChangedInRequest.run(changed, async () => {
      try {
        return await handler(...args)
      } finally {
        for (const tag of changed) {
          advance(state, tag)
        }
      }
    })
  }
}
