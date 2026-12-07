import path from 'path'
import type { Access, Field, UploadField } from 'payload'
import { describe, expect, it } from 'vitest'

import { env } from '../env'
import { generateQuoteAttachmentStoredName, isQuoteAttachmentStoredName } from '../lib/quote/schema'
import { applyQuoteAttachmentDownloadHeaders } from '../security/quoteAttachments'
import { QuoteAttachments } from './QuoteAttachments'
import { quoteAttachmentIdsOf, QuoteRequests, readOnlyFieldAccess } from './QuoteRequests'

/**
 * P5-T4 items 1, 4, 5 and 6 — the configuration side. The behaviour against a real database
 * (REST access, file URL, deletion with the request) is in tests/int/p5-t4.int.test.ts.
 */
const admin = { req: { user: { id: 1, role: 'admin' } } } as never
const editor = { req: { user: { id: 2, role: 'editor' } } } as never
const anon = { req: { user: null } } as never

function call(access: Access | undefined, args: never): unknown {
  if (!access) throw new Error('access function missing')
  return access(args)
}

describe('P5-T4 item 1 — quote-attachments access and storage', () => {
  it('create nobody, read admin and editor, update nobody, delete admin only', () => {
    const access = QuoteAttachments.access
    for (const who of [admin, editor, anon]) {
      expect(call(access?.create, who)).toBe(false)
      expect(call(access?.update, who)).toBe(false)
    }
    expect(call(access?.read, admin)).toBe(true)
    expect(call(access?.read, editor)).toBe(true)
    expect(call(access?.read, anon)).toBe(false)
    expect(call(access?.delete, admin)).toBe(true)
    expect(call(access?.delete, editor)).toBe(false)
    expect(call(access?.delete, anon)).toBe(false)
  })

  it('stores files in QUOTE_ATTACHMENTS_DIR, outside public/, as PDF, JPEG or PNG only', () => {
    const upload = QuoteAttachments.upload
    expect(typeof upload).toBe('object')
    if (typeof upload !== 'object') return
    expect(upload.staticDir).toBe(env.QUOTE_ATTACHMENTS_DIR)
    const fromPublic = path.relative(
      path.resolve(process.cwd(), 'public'),
      env.QUOTE_ATTACHMENTS_DIR,
    )
    expect(fromPublic.startsWith('..') || path.isAbsolute(fromPublic)).toBe(true)
    expect(upload.mimeTypes).toEqual(['application/pdf', 'image/jpeg', 'image/png'])
    expect(upload.pasteURL).toBe(false)
    expect(upload.handlers).toHaveLength(1)
  })

  it('links from quote-requests as a read-only upload relation of at most 3', () => {
    const field = QuoteRequests.fields.find(
      (candidate: Field): candidate is UploadField =>
        'name' in candidate && candidate.name === 'attachments',
    )
    expect(field?.type).toBe('upload')
    expect(field?.relationTo).toBe('quote-attachments')
    expect(field?.hasMany).toBe(true)
    expect(field && 'maxRows' in field ? field.maxRows : undefined).toBe(3)
    expect(field?.admin?.readOnly).toBe(true)
    expect(field?.access).toBe(readOnlyFieldAccess)
    expect(QuoteRequests.hooks?.afterDelete).toHaveLength(1)
  })
})

describe('P5-T4 item 4 — stored names are server-made', () => {
  it('quote-<32 hex>.<canonical extension>, never derived from the visitor name', () => {
    const pdf = generateQuoteAttachmentStoredName('application/pdf')
    const jpeg = generateQuoteAttachmentStoredName('image/jpeg')
    const png = generateQuoteAttachmentStoredName('image/png')
    expect(pdf).toMatch(/^quote-[0-9a-f]{32}\.pdf$/)
    expect(jpeg).toMatch(/^quote-[0-9a-f]{32}\.jpg$/)
    expect(png).toMatch(/^quote-[0-9a-f]{32}\.png$/)
    expect(generateQuoteAttachmentStoredName('application/pdf')).not.toBe(pdf)

    expect(isQuoteAttachmentStoredName(pdf, 'application/pdf')).toBe(true)
    expect(isQuoteAttachmentStoredName(pdf, 'image/png')).toBe(false)
    for (const bad of ['plan.pdf', '../quote-00.pdf', `x${pdf}`, `${pdf}.html`, 42]) {
      expect(isQuoteAttachmentStoredName(bad, 'application/pdf')).toBe(false)
    }
  })
})

describe('P5-T4 item 5 — download headers', () => {
  it('attachment disposition, nosniff and a sandboxed file CSP on every file response', () => {
    const headers = applyQuoteAttachmentDownloadHeaders({
      headers: new Headers({ 'Content-Type': 'application/pdf' }),
    })
    expect(headers.get('Content-Disposition')).toBe('attachment')
    expect(headers.get('X-Content-Type-Options')).toBe('nosniff')
    expect(headers.get('Content-Security-Policy')).toBe("default-src 'none'; sandbox")
    expect(headers.get('Cache-Control')).toBe('private, no-store')
    expect(headers.get('Content-Type')).toBe('application/pdf')
  })
})

describe('P5-T4 item 6 — the attachment IDs a deleted request takes with it', () => {
  it('reads IDs and populated documents alike, once each', () => {
    expect(quoteAttachmentIdsOf([3, { id: 4 }, '5', 3, null, { id: 'x' }])).toEqual([3, 4, 5])
    expect(quoteAttachmentIdsOf(undefined)).toEqual([])
    expect(quoteAttachmentIdsOf('3')).toEqual([])
  })
})
