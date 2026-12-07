import type { CollectionBeforeOperationHook, Where, WhereField } from 'payload'

/**
 * P2-T10 §11 — a phone number is stored in E.164 (`+966573534185`), but staff type it the way it
 * is written in Saudi Arabia (`0573534185`, `057 353 4185`, `00966…`). The list search box asks
 * `phone like <text>`, which never matches the stored form. This module adds the E.164 spelling of
 * the typed text as an alternative, so either spelling finds the request.
 */

const PHONE_FIELD = 'phone'
const TEXT_OPERATORS = ['like', 'contains'] as const

/**
 * The other spellings of a phone number (or a part of one) typed into a search box. Returns
 * nothing for text that is not a phone number, so a name search is left alone.
 */
export function phoneSearchVariants(term: string): string[] {
  const trimmed = term.trim()
  const compact = trimmed.replace(/[\s().-]/g, '')
  if (!/^\+?\d{2,}$/.test(compact)) {
    return []
  }
  const variants = new Set<string>([compact])
  if (compact.startsWith('00')) {
    variants.add(`+${compact.slice(2)}`)
  } else if (compact.startsWith('0')) {
    variants.add(`+966${compact.slice(1)}`)
  }
  variants.delete(trimmed)
  return [...variants]
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** One `phone` condition, widened to its other spellings; `null` if there is nothing to add. */
function widenPhoneCondition(condition: WhereField): Where | null {
  const alternatives: Where[] = []
  for (const operator of TEXT_OPERATORS) {
    const value = condition[operator]
    if (typeof value === 'string') {
      for (const variant of phoneSearchVariants(value)) {
        alternatives.push({ [PHONE_FIELD]: { [operator]: variant } })
      }
    }
  }
  if (alternatives.length === 0) {
    return null
  }
  return { or: [{ [PHONE_FIELD]: condition }, ...alternatives] }
}

/** Returns a copy of `where` in which every `phone like …` also matches the E.164 spelling. */
export function expandPhoneSearch(where: Where): Where {
  const extra: Where[] = []
  const rest: Where = {}
  for (const [key, value] of Object.entries(where)) {
    if ((key === 'and' || key === 'or') && Array.isArray(value)) {
      rest[key] = value.map((child) => (isPlainObject(child) ? expandPhoneSearch(child) : child))
    } else if (key === PHONE_FIELD && isPlainObject(value)) {
      const widened = widenPhoneCondition(value)
      if (widened) {
        extra.push(widened)
      } else {
        rest[key] = value
      }
    } else {
      rest[key] = value
    }
  }
  if (extra.length === 0) {
    return rest
  }
  return Object.keys(rest).length === 0 && extra.length === 1
    ? (extra[0] ?? rest)
    : { and: [...(Object.keys(rest).length > 0 ? [rest] : []), ...extra] }
}

/**
 * Payload names a list or export read `read` in this hook (its v3 name for `find`) and a count
 * `count`. Writes (a bulk update or delete by filter) are never widened.
 */
const READ_OPERATIONS: ReadonlySet<string> = new Set(['read', 'find', 'count'])

/** Applies `expandPhoneSearch` to every list, search, count and export read of the collection. */
export const expandPhoneSearchBeforeOperation: CollectionBeforeOperationHook = (hookArgs) => {
  // Read as a plain string: the hook's type marks the v3 name `read` as deprecated.
  const operation: string = (hookArgs as { operation: string }).operation
  const { args } = hookArgs
  if (!READ_OPERATIONS.has(operation)) {
    return args
  }
  const withWhere = args as { where?: unknown }
  if (!isPlainObject(withWhere.where)) {
    return args
  }
  return { ...args, where: expandPhoneSearch(withWhere.where as Where) }
}
