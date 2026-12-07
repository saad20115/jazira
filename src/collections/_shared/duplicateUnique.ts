import type { CollectionSlug, FieldHook, PayloadRequest } from 'payload'

/**
 * P2-T10 §8 — "Duplicate" for a collection with a unique field. Payload's default copy rule gives a
 * unique text field the same `"<value> - Copy"` every time and keeps a unique number as it is, so
 * the second copy of one item (and for a number, even the first) broke the unique index and the
 * duplicate failed with a database error. These hooks pick a value no other document uses.
 */

const COPY_SUFFIX = ' - Copy'

/** `"Name - Copy"`, then `"Name - Copy 2"`, `"Name - Copy 3"`, … — the first one not taken. */
export function nextCopyLabel(value: string, taken: Iterable<string>, maxLength?: number): string {
  const used = new Set(taken)
  const build = (suffix: string): string => {
    const room = maxLength === undefined ? value.length : maxLength - suffix.length
    return `${value.slice(0, Math.max(room, 0)).trimEnd()}${suffix}`
  }
  let candidate = build(COPY_SUFFIX)
  for (let n = 2; used.has(candidate); n += 1) {
    candidate = build(`${COPY_SUFFIX} ${String(n)}`)
  }
  return candidate
}

async function readFieldValues(
  req: PayloadRequest,
  collection: CollectionSlug,
  fieldName: string,
  containing: string,
): Promise<unknown[]> {
  const found = await req.payload.find({
    collection,
    depth: 0,
    limit: 0,
    pagination: false,
    // z6-allow-override-access: a uniqueness check across every document; only the values of the
    // one unique field are read, nothing is returned to the client.
    overrideAccess: true,
    req,
    where: { [fieldName]: { like: containing } },
  })
  return found.docs.map((doc) => (doc as unknown as Record<string, unknown>)[fieldName])
}

/** A unique text field: the next free `"<value> - Copy n"`. */
export function uniqueTextBeforeDuplicate(
  collection: CollectionSlug,
  fieldName: string,
  maxLength?: number,
): FieldHook {
  return async ({ req, value }) => {
    if (typeof value !== 'string' || value.trim() === '') {
      return undefined
    }
    const values = await readFieldValues(req, collection, fieldName, `${value}${COPY_SUFFIX}`)
    const taken = values.filter((entry): entry is string => typeof entry === 'string')
    return nextCopyLabel(value, taken, maxLength)
  }
}

/** A unique whole-number field: one more than the highest value in use. */
export function nextNumberBeforeDuplicate(
  collection: CollectionSlug,
  fieldName: string,
): FieldHook {
  return async ({ req }) => {
    const top = await req.payload.find({
      collection,
      depth: 0,
      limit: 1,
      // z6-allow-override-access: reads the highest value of one unique field across every
      // document; nothing is returned to the client.
      overrideAccess: true,
      req,
      sort: `-${fieldName}`,
    })
    const highest = (top.docs[0] as unknown as Record<string, unknown> | undefined)?.[fieldName]
    return typeof highest === 'number' && Number.isFinite(highest) ? Math.floor(highest) + 1 : 1
  }
}
