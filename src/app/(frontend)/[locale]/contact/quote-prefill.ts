import type { QuoteServiceNeeded } from '@/lib/quote/schema'

/**
 * P5-T5 item 8 — `?service=<slug>` and `?project=<slug>` on the contact page pre-fill the quote
 * form. The service and project pages link there with those parameters.
 *
 * A service slug pre-selects a "services needed" answer only where the service clearly is that
 * answer. The other seeded services (general contracting, MEP works, testing & commissioning,
 * maintenance & upgrades) cover several answers or none, so they pre-select nothing. Both slugs
 * are kept in `sourcePage`, so staff still see where the request came from.
 */
const SERVICE_SLUG_TO_SERVICES_NEEDED: ReadonlyMap<string, readonly QuoteServiceNeeded[]> = new Map<
  string,
  readonly QuoteServiceNeeded[]
>([
  ['hvac-ventilation-refrigeration', ['hvac']],
  ['firefighting-systems', ['fire-fighting']],
  ['plumbing-water-drainage', ['plumbing']],
  ['electrical-power-distribution', ['electrical']],
  ['smart-systems', ['smart-systems']],
  ['mep-equipment-supply', ['supply-only']],
])

/**
 * A loose pre-filter before the CMS lookup: lower-case letters, digits and hyphens only, and
 * short. The page then keeps a slug only when it names a published document, so what reaches the
 * form is always a real slug. With two values of at most 100 characters, `sourcePage` stays
 * under the schema's 240-character cap (`/ar/contact?service=` + `&project=` is 29 characters).
 */
const PREFILL_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/
const PREFILL_SLUG_MAX_LENGTH = 100

/**
 * The first value of a search parameter when it looks like a slug, otherwise null. Anything else
 * (missing, empty, too long, upper case, a path, a script) is ignored.
 */
export function readQuotePrefillSlug(raw: string | string[] | undefined): string | null {
  const value = Array.isArray(raw) ? raw[0] : raw
  if (typeof value !== 'string') return null
  const slug = value.trim()
  if (slug.length === 0 || slug.length > PREFILL_SLUG_MAX_LENGTH) return null
  return PREFILL_SLUG_PATTERN.test(slug) ? slug : null
}

/** The "services needed" answers a service slug clearly stands for; empty when there is none. */
export function servicesNeededForServiceSlug(slug: string | null): QuoteServiceNeeded[] {
  if (slug === null) return []
  return [...(SERVICE_SLUG_TO_SERVICES_NEEDED.get(slug) ?? [])]
}

/**
 * The `sourcePage` stored with the request: the contact page path, plus the service and project
 * the visitor came from when the page confirmed them as published slugs.
 */
export function buildQuoteSourcePage(
  locale: string,
  context: { serviceSlug: string | null; projectSlug: string | null },
): string {
  const params = new URLSearchParams()
  if (context.serviceSlug) params.set('service', context.serviceSlug)
  if (context.projectSlug) params.set('project', context.projectSlug)
  const query = params.toString()
  return query ? `/${locale}/contact?${query}` : `/${locale}/contact`
}
