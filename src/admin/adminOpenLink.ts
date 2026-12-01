/**
 * P2-T10 §10 (CTO decision: option A) — the "Open in dashboard" link of the sales e-mail.
 *
 * The admin session cookie is `SameSite=Strict` (A3). A click in webmail is a cross-site
 * navigation, so the browser leaves the cookie out and the dashboard showed its login page every
 * time. The e-mail therefore links to a small same-site page, `/admin-open/quote-requests/<id>`,
 * which sends the browser on to the request's edit view with a meta refresh. That second
 * navigation starts on our own site, so the Strict cookie is sent. An HTTP redirect would not do:
 * it stays part of the cross-site navigation.
 *
 * The page holds no request data and never reads the database (it does not reveal whether a
 * request exists). Only a positive whole number of up to ten digits is accepted as the ID, and the
 * target is always built here, so the page cannot send anyone elsewhere (no open redirect).
 *
 * A pure module: the route, the proxy's CSP and the e-mail template share it.
 */
export const ADMIN_OPEN_QUOTE_PREFIX = '/admin-open/quote-requests/'

const ID_PATTERN = /^[1-9]\d{0,9}$/

/** The request ID from the URL segment, or `null` for anything but a positive integer (≤ 10 digits). */
export function parseAdminOpenId(raw: string): number | null {
  if (!ID_PATTERN.test(raw)) {
    return null
  }
  const id = Number(raw)
  return Number.isSafeInteger(id) && id > 0 ? id : null
}

/** Whether `pathname` is a bounce-page URL (one segment after the prefix, valid or not). */
export function isAdminOpenPath(pathname: string): boolean {
  if (!pathname.startsWith(ADMIN_OPEN_QUOTE_PREFIX)) {
    return false
  }
  const rest = pathname.slice(ADMIN_OPEN_QUOTE_PREFIX.length)
  return rest.length > 0 && !rest.includes('/')
}

/** The edit view the bounce page sends the browser to (same origin, path only). */
export function quoteEditPath(id: number): string {
  return `/admin/collections/quote-requests/${String(id)}`
}

/** The absolute bounce-page URL for the sales e-mail. */
export function adminOpenQuoteUrl(baseUrl: string, id: number): string {
  return `${baseUrl.replace(/\/+$/, '')}${ADMIN_OPEN_QUOTE_PREFIX}${String(id)}`
}

/**
 * The bounce page's own Content-Security-Policy. The page has no script, no style, no image and
 * no form, so everything is denied; a meta refresh and a plain link are not governed by CSP.
 */
export const ADMIN_OPEN_CSP =
  "default-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'"

/** The bounce page: a meta refresh and a plain link, in Arabic and English. No request data. */
export function adminOpenHtml(id: number): string {
  const target = quoteEditPath(id)
  return [
    '<!doctype html>',
    '<html lang="en">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="robots" content="noindex">',
    '<meta name="referrer" content="no-referrer">',
    `<meta http-equiv="refresh" content="0;url=${target}">`,
    '<title>Al Jazira dashboard</title>',
    '</head>',
    '<body>',
    `<p lang="ar" dir="rtl">جارٍ فتح الطلب في لوحة التحكم… إذا لم يُفتح تلقائياً، <a href="${target}">اضغط هنا</a>.</p>`,
    `<p>Opening the request in the dashboard… If it does not open, <a href="${target}">click here</a>.</p>`,
    '</body>',
    '</html>',
    '',
  ].join('\n')
}

/** Headers of every bounce-page response, 404 included. */
export function adminOpenHeaders(contentType: string): Record<string, string> {
  return {
    'Content-Type': contentType,
    'Cache-Control': 'no-store',
    'X-Robots-Tag': 'noindex',
    'Content-Security-Policy': ADMIN_OPEN_CSP,
  }
}
