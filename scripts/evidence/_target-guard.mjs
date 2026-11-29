/**
 * R-5 §3 (external review 2026-11-19): the evidence scripts write to whatever server or database the
 * environment names. Before any write they now prove the target is local and disposable, and they never
 * carry a password of their own.
 *
 * - `assertDisposableLocalDatabase(url)`: loopback host and a database name ending in `_dev`, `_test`,
 *   `_e2e` or `_run_<id>` (the same allowlist as the seed's D-14 guard).
 * - `assertLoopbackBaseUrl(url)`: the site under test runs on localhost, 127.0.0.1 or ::1.
 * - `requireEvidencePassword(name)`: the password comes only from that environment variable.
 * - `requireDeleteConfirmation(argv)`: scripts that delete content need
 *   `--i-understand-this-deletes-content`, as the seed does.
 */
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]'])
const DISPOSABLE_DB_NAME = /_(dev|test|e2e|run_[a-z0-9_]+)$/i
export const DELETE_CONFIRMATION_FLAG = '--i-understand-this-deletes-content'

/** @param {string | undefined} databaseUrl */
export function assertDisposableLocalDatabase(databaseUrl) {
  let parsed
  try {
    parsed = new URL(String(databaseUrl ?? ''))
  } catch {
    throw new Error('Evidence safety guard: DATABASE_URL is missing or not a valid URI.')
  }
  const host = parsed.hostname.trim().toLowerCase()
  const name = decodeURIComponent(parsed.pathname.replace(/^\/+/, '')).trim()
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Evidence safety guard: refusing a non-loopback database host "${host}".`)
  }
  if (!DISPOSABLE_DB_NAME.test(name)) {
    throw new Error(
      `Evidence safety guard: refusing database "${name}"; the name must end in _dev, _test, _e2e or _run_<id>.`,
    )
  }
  return name
}

/** @param {string | undefined} baseUrl */
export function assertLoopbackBaseUrl(baseUrl) {
  let parsed
  try {
    parsed = new URL(String(baseUrl ?? ''))
  } catch {
    throw new Error(`Evidence safety guard: invalid base URL "${String(baseUrl)}".`)
  }
  const host = parsed.hostname.trim().toLowerCase()
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error(`Evidence safety guard: refusing a non-loopback site "${host}".`)
  }
  return parsed.origin
}

/**
 * @param {string} name
 * @param {Record<string, string | undefined>} [env]
 */
export function requireEvidencePassword(name, env = process.env) {
  const value = env[name]?.trim()
  if (!value) {
    throw new Error(
      `Evidence safety guard: set ${name} (a throwaway password for this local run); no default is kept in the repository.`,
    )
  }
  return value
}

/** @param {readonly string[]} argv */
export function requireDeleteConfirmation(argv = process.argv) {
  if (!argv.includes(DELETE_CONFIRMATION_FLAG)) {
    throw new Error(
      `Evidence safety guard: this script deletes content; pass ${DELETE_CONFIRMATION_FLAG} to confirm.`,
    )
  }
}
