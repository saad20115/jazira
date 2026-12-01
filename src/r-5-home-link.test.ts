import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

// Mark client navigation in the markup, so the test can tell next/link from a plain anchor.
vi.mock('next/link', async () => {
  const react = await import('react')
  return {
    default: ({
      children,
      href,
      prefetch: _prefetch,
      ...rest
    }: { children?: React.ReactNode; href: string; prefetch?: boolean } & Record<
      string,
      unknown
    >) => react.createElement('a', { ...rest, href, 'data-next-link': '' }, children),
  }
})

import { CmsLink } from '@/components/CmsLink'
import { PageHeader } from '@/components/PageHeader'
import { linkNeedsFullDocumentLoad } from '@/lib/link-safety'
import { isHomePagePath } from '@/security/csp'

describe('R-5 §1: every link to Home is a full document load, so Home gets its own CSP', () => {
  it('knows the Home targets, and only those', () => {
    for (const href of ['/', '/en', '/ar', '/en/', '/en?x=1', '/ar#top']) {
      expect(linkNeedsFullDocumentLoad(href), href).toBe(true)
    }
    for (const href of [
      '/en/services',
      '/ar/projects/x',
      '//evil.example',
      'https://a.b/en',
      '/eng',
    ]) {
      expect(linkNeedsFullDocumentLoad(href), href).toBe(false)
    }
    // The link rule and the CSP rule name the same Home paths.
    for (const path of ['/en', '/ar', '/en/', '/ar/', '/en/services', '/eng']) {
      expect(linkNeedsFullDocumentLoad(path), path).toBe(isHomePagePath(path))
    }
  })

  it('CmsLink renders a plain anchor for Home and keeps client navigation elsewhere', () => {
    const home = renderToStaticMarkup(
      React.createElement(CmsLink, { href: '/en', locale: 'en' }, 'Home'),
    )
    const services = renderToStaticMarkup(
      React.createElement(CmsLink, { href: '/en/services', locale: 'en' }, 'Services'),
    )
    expect(home).toContain('href="/en"')
    expect(home).not.toContain('data-next-link')
    expect(services).toContain('data-next-link')
  })

  it('the Home breadcrumb is a plain anchor', () => {
    const html = renderToStaticMarkup(
      React.createElement(PageHeader, {
        title: 'Services',
        breadcrumbAriaLabel: 'Breadcrumb',
        breadcrumbs: [
          { label: 'Home', href: '/en' },
          { label: 'Services', href: '/en/services' },
          { label: 'Now' },
        ],
      }),
    )
    const homeAnchor = /<a[^>]*href="\/en"[^>]*>/.exec(html)?.[0] ?? ''
    const servicesAnchor = /<a[^>]*href="\/en\/services"[^>]*>/.exec(html)?.[0] ?? ''
    expect(homeAnchor).not.toBe('')
    expect(homeAnchor).not.toContain('data-next-link')
    expect(servicesAnchor).toContain('data-next-link')
  })
})
