import { NextRequest } from 'next/server'
import { describe, expect, it } from 'vitest'

import { GET } from '../app/admin-open/quote-requests/[id]/route'
import { buildQuoteNotificationEmail } from '../email/quoteNotification'
import { proxy } from '../proxy'
import { buildAdminCspHeader, buildPublicCspHeader } from '../security/csp'
import {
  ADMIN_OPEN_CSP,
  adminOpenHtml,
  adminOpenQuoteUrl,
  isAdminOpenPath,
  parseAdminOpenId,
} from './adminOpenLink'

async function callRoute(rawId: string): Promise<Response> {
  return GET(new Request(`http://localhost:3000/admin-open/quote-requests/${rawId}`), {
    params: Promise.resolve({ id: rawId }),
  })
}

describe('P2-T10 §10 the e-mail link opens the request through a same-site bounce page', () => {
  it('accepts only a positive whole number of up to ten digits as the ID', () => {
    expect(parseAdminOpenId('42')).toBe(42)
    expect(parseAdminOpenId('9999999999')).toBe(9999999999)
    for (const bad of [
      '',
      '0',
      '042',
      '-1',
      '1.5',
      '1e3',
      '12345678901',
      'abc',
      '42abc',
      ' 42',
      '%2F%2Fevil.example',
      '//evil.example',
      'https:',
    ]) {
      expect(parseAdminOpenId(bad), bad).toBeNull()
    }
  })

  it('a non-numeric ID gets 404, with no-store and noindex', async () => {
    for (const bad of ['abc', '0', '12345678901', 'evil.example']) {
      const response = await callRoute(bad)
      expect(response.status, bad).toBe(404)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(response.headers.get('x-robots-tag')).toBe('noindex')
      expect(await response.text()).not.toContain('http-equiv')
    }
  })

  it('a numeric ID gets the HTML page: meta refresh to the edit view, plain links, no-store', async () => {
    const response = await callRoute('42')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/html; charset=utf-8')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('x-robots-tag')).toBe('noindex')
    expect(response.headers.get('content-security-policy')).toBe(ADMIN_OPEN_CSP)
    const html = await response.text()
    expect(html).toBe(adminOpenHtml(42))
    expect(html).toContain(
      '<meta http-equiv="refresh" content="0;url=/admin/collections/quote-requests/42">',
    )
    expect(html.match(/href="\/admin\/collections\/quote-requests\/42"/g)).toHaveLength(2)
    expect(html).toContain('lang="ar"')
    expect(html).toContain('click here')
    // No script, no style, and no other target.
    expect(html).not.toMatch(/<script|<style|style=|http:\/\/|https:\/\//)
  })

  it('the sales e-mail links to the bounce page on the same absolute base', () => {
    expect(adminOpenQuoteUrl('http://localhost:3000/', 42)).toBe(
      'http://localhost:3000/admin-open/quote-requests/42',
    )
    const email = buildQuoteNotificationEmail(
      { id: 42, name: 'A', email: 'a@example.test', phone: '+966573534185', locale: 'en' },
      'https://aljazira.example/',
    )
    expect(email.html).toContain('href="https://aljazira.example/admin-open/quote-requests/42"')
    expect(email.text).toContain('https://aljazira.example/admin-open/quote-requests/42')
    expect(email.html).not.toContain('/admin/collections/quote-requests/42')
  })

  it('the proxy gives the bounce page its own deny-all CSP and leaves other policies as they were', () => {
    expect(isAdminOpenPath('/admin-open/quote-requests/42')).toBe(true)
    expect(isAdminOpenPath('/admin-open/quote-requests/abc')).toBe(true)
    expect(isAdminOpenPath('/admin-open/quote-requests/42/x')).toBe(false)
    expect(isAdminOpenPath('/admin-open/quote-requests/')).toBe(false)
    expect(isAdminOpenPath('/en/admin-open/quote-requests/42')).toBe(false)

    const bounce = proxy(new NextRequest('http://localhost:3000/admin-open/quote-requests/42'))
    expect(bounce.headers.get('content-security-policy')).toBe(ADMIN_OPEN_CSP)
    // Not rewritten to the 404 page: the route handler answers.
    expect(bounce.headers.get('x-middleware-rewrite')).toBeNull()

    const admin = proxy(
      new NextRequest('http://localhost:3000/admin/collections/quote-requests/42'),
    )
    expect(admin.headers.get('content-security-policy')).toBe(buildAdminCspHeader())

    const page = proxy(new NextRequest('http://localhost:3000/en/contact'))
    const publicCsp = page.headers.get('content-security-policy') ?? ''
    const nonce = /'nonce-([^']+)'/.exec(publicCsp)?.[1] ?? ''
    expect(publicCsp).toBe(buildPublicCspHeader({ nonce, pathname: '/en/contact' }))

    const other = proxy(new NextRequest('http://localhost:3000/admin-open/other/42'))
    expect(other.headers.get('content-security-policy')).not.toBe(ADMIN_OPEN_CSP)
  })
})
