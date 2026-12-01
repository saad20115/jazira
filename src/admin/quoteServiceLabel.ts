/**
 * P2-T10 §5 — what the "Requested Service" column shows. The website form has no service-document
 * picker, so `service` (the relation) stays empty for web submissions and the chosen service is
 * stored as text in `serviceTitle`. When a relation is set, `serviceTitle` holds that service's
 * title as it was when the request was sent, so it is shown first in both cases.
 *
 * A pure module: the list cell imports it.
 */
function nonEmptyText(value: unknown): string | null {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : null
}

export function requestedServiceLabel(cellData: unknown, rowData: unknown): string {
  const row =
    typeof rowData === 'object' && rowData !== null ? (rowData as Record<string, unknown>) : {}
  const submitted = nonEmptyText(row.serviceTitle)
  if (submitted) {
    return submitted
  }
  if (typeof cellData === 'object' && cellData !== null) {
    return nonEmptyText((cellData as Record<string, unknown>).title) ?? ''
  }
  return ''
}
