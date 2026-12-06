import { readFileSync } from 'node:fs'
import path from 'node:path'

import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { QuoteRequests } from '../QuoteRequests'
import {
  attachmentIdsOf,
  QuoteAttachmentNamesField,
  type QuoteAttachmentNamesFieldProps,
} from './QuoteAttachmentNamesField'

/**
 * V-P5T4-3 — the quote request edit view lists its attachments by their sanitised original names,
 * in the attachments' order, each linked to the attachment, read with the user's own access.
 */
interface FindArgs {
  collection: string
  where: { id: { in: number[] } }
  overrideAccess: boolean
  req: unknown
}

function props(
  attachments: unknown,
  language: 'ar' | 'en',
  docs: Array<{ id: number; originalName: string; url: string | null }>,
) {
  const find = vi.fn((args: FindArgs) =>
    Promise.resolve({ docs: docs.filter((doc) => args.where.id.in.includes(doc.id)) }),
  )
  const req = { payload: { find, config: { routes: { admin: '/admin' } } } }
  return {
    find,
    req,
    value: {
      data: { attachments },
      i18n: { language },
      req,
    } as unknown as QuoteAttachmentNamesFieldProps,
  }
}

const DOCS = [
  { id: 7, originalName: 'Floor plan.pdf', url: '/api/quote-attachments/file/quote-a.pdf' },
  { id: 3, originalName: 'مخطط الموقع.png', url: '/api/quote-attachments/file/quote-b.png' },
  { id: 9, originalName: 'riser <detail>.jpg', url: '/api/quote-attachments/file/quote-c.jpg' },
]

describe('V-P5T4-3 — attachment names in the quote request edit view', () => {
  it('lists the original names in the order of the attachments field, linked to each attachment', async () => {
    const { value, find, req } = props([3, 9, 7], 'en', DOCS)
    const html = renderToStaticMarkup(await QuoteAttachmentNamesField(value))
    expect(html).toContain('Attached file names')
    const order = ['مخطط الموقع.png', 'riser &lt;detail&gt;.jpg', 'Floor plan.pdf'].map((name) =>
      html.indexOf(name),
    )
    expect(order.every((position) => position >= 0)).toBe(true)
    expect([...order].sort((a, b) => a - b)).toEqual(order)
    expect(html).toContain('href="/admin/collections/quote-attachments/3"')
    expect(html).toContain('href="/api/quote-attachments/file/quote-a.pdf"')
    expect(html).not.toContain('riser <detail>')
    // Read with the signed-in user's access, inside the same request.
    expect(find).toHaveBeenCalledTimes(1)
    expect(find.mock.calls[0]?.[0]).toMatchObject({
      collection: 'quote-attachments',
      where: { id: { in: [3, 9, 7] } },
      overrideAccess: false,
      disableErrors: true,
    })
    expect(find.mock.calls[0]?.[0].req).toBe(req)
  })

  it('has Arabic copy, accepts populated attachments, and says so when there are none', async () => {
    const ar = props([{ id: 7 }, { id: 3 }], 'ar', DOCS)
    const arHtml = renderToStaticMarkup(await QuoteAttachmentNamesField(ar.value))
    expect(arHtml).toContain('أسماء الملفات المرفقة')
    expect(arHtml).toContain('تنزيل')
    expect(arHtml).toContain('Floor plan.pdf')
    expect(arHtml.indexOf('Floor plan.pdf')).toBeLessThan(arHtml.indexOf('مخطط الموقع.png'))

    const none = props([], 'en', DOCS)
    const noneHtml = renderToStaticMarkup(await QuoteAttachmentNamesField(none.value))
    expect(noneHtml).toContain('No files attached.')
    expect(none.find).not.toHaveBeenCalled()

    // A user who cannot read the attachments gets an empty list, not the stored names.
    const denied = props([7], 'en', [])
    const deniedHtml = renderToStaticMarkup(await QuoteAttachmentNamesField(denied.value))
    expect(deniedHtml).toContain('No files attached.')
    expect(deniedHtml).not.toContain('<li')
  })

  it('attachmentIdsOf keeps the order and ignores anything that is not an ID', () => {
    expect(attachmentIdsOf([3, { id: 9 }, 'x', null, { id: '4' }, 7])).toEqual([3, 9, 7])
    expect(attachmentIdsOf(undefined)).toEqual([])
  })

  it('is a read-only UI field right after the attachments, with Arabic and English labels, in the import map', () => {
    const names = QuoteRequests.fields.map((field) => ('name' in field ? field.name : ''))
    expect(names.indexOf('attachmentNames')).toBe(names.indexOf('attachments') + 1)
    const field = QuoteRequests.fields.find(
      (candidate) => 'name' in candidate && candidate.name === 'attachmentNames',
    )
    expect(field?.type).toBe('ui')
    const uiField = field?.type === 'ui' ? field : undefined
    expect(uiField?.label).toEqual({ ar: 'أسماء الملفات المرفقة', en: 'Attached file names' })
    const componentPath = uiField?.admin.components?.Field
    expect(componentPath).toBe(
      '/collections/admin/QuoteAttachmentNamesField#QuoteAttachmentNamesField',
    )
    const importMap = readFileSync(
      path.resolve(import.meta.dirname, '../../app/(payload)/admin/importMap.js'),
      'utf8',
    )
    expect(importMap).toContain(
      '"/collections/admin/QuoteAttachmentNamesField#QuoteAttachmentNamesField"',
    )
  })
})
