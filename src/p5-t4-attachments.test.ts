import { describe, expect, it } from 'vitest'

import {
  checkQuoteAttachment,
  detectQuoteAttachmentType,
  QUOTE_ATTACHMENT_ACCEPT,
  QUOTE_ATTACHMENT_DISPLAY_NAME_MAX_LENGTH,
  QUOTE_ATTACHMENT_MAX_BYTES,
  QUOTE_ATTACHMENT_MAX_FILES,
  QUOTE_SUBMISSION_MAX_BODY_BYTES,
  quoteAttachmentExtension,
  sanitizeQuoteAttachmentDisplayName,
} from './lib/quote/schema'

/**
 * P5-T4 items 2 and 4 — the shared attachment rules the form and the server both apply. The
 * server-side path (route, handler, collection) is covered in tests/int/p5-t4.int.test.ts.
 */
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46])
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
const HTML = new TextEncoder().encode('<!doctype html><script>alert(1)</script>')
const SVG = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"></svg>')
const XML_SVG = new TextEncoder().encode('<?xml version="1.0"?><svg></svg>')

describe('P5-T4 — attachment limits are the owner limits', () => {
  it('3 files, 10 MB each, PDF/JPEG/PNG only; the body cap is three full files plus framing', () => {
    expect(QUOTE_ATTACHMENT_MAX_FILES).toBe(3)
    expect(QUOTE_ATTACHMENT_MAX_BYTES).toBe(10 * 1024 * 1024)
    expect(QUOTE_ATTACHMENT_ACCEPT.split(',').sort()).toEqual(
      ['.jpeg', '.jpg', '.pdf', '.png', 'application/pdf', 'image/jpeg', 'image/png'].sort(),
    )
    expect(QUOTE_ATTACHMENT_ACCEPT).not.toMatch(/svg|html|\*/i)
    expect(QUOTE_SUBMISSION_MAX_BODY_BYTES).toBeGreaterThan(3 * QUOTE_ATTACHMENT_MAX_BYTES)
    expect(QUOTE_SUBMISSION_MAX_BODY_BYTES).toBeLessThan(4 * QUOTE_ATTACHMENT_MAX_BYTES)
  })
})

describe('P5-T4 item 2 — the type comes from the content, and the extension must agree', () => {
  it('detects PDF, JPEG and PNG from their first bytes and nothing else', () => {
    expect(detectQuoteAttachmentType(PDF)).toBe('application/pdf')
    expect(detectQuoteAttachmentType(JPEG)).toBe('image/jpeg')
    expect(detectQuoteAttachmentType(PNG)).toBe('image/png')
    for (const other of [HTML, SVG, XML_SVG, new Uint8Array(0), PNG.subarray(0, 7)]) {
      expect(detectQuoteAttachmentType(other)).toBeNull()
    }
  })

  it('accepts each type under each of its extensions, in any letter case', () => {
    const cases: Array<[string, Uint8Array, string]> = [
      ['plan.pdf', PDF, 'application/pdf'],
      ['PLAN.PDF', PDF, 'application/pdf'],
      ['site.jpg', JPEG, 'image/jpeg'],
      ['site.JPEG', JPEG, 'image/jpeg'],
      ['boq.png', PNG, 'image/png'],
    ]
    for (const [name, header, mimeType] of cases) {
      expect(checkQuoteAttachment({ name, size: 2048, header }), name).toEqual({
        ok: true,
        mimeType,
      })
    }
  })

  it('refuses an HTML file renamed .pdf or .jpg, an SVG renamed .png, a file with no extension, and a mismatched pair', () => {
    const refused: Array<[string, Uint8Array]> = [
      ['drawing.pdf', HTML],
      ['photo.jpg', HTML],
      ['logo.png', SVG],
      ['logo.png', XML_SVG],
      ['drawing', PDF],
      ['drawing.', PDF],
      ['.pdf', PDF],
      ['photo.pdf', PNG],
      ['scan.png', JPEG],
      ['report.html', PDF],
      ['vector.svg', PNG],
    ]
    for (const [name, header] of refused) {
      expect(checkQuoteAttachment({ name, size: 2048, header }), name).toEqual({
        ok: false,
        problem: 'type',
      })
    }
  })

  it('refuses an empty file and a file over 10 MB, at the exact byte', () => {
    expect(checkQuoteAttachment({ name: 'a.pdf', size: 0, header: PDF })).toEqual({
      ok: false,
      problem: 'empty',
    })
    expect(
      checkQuoteAttachment({ name: 'a.pdf', size: QUOTE_ATTACHMENT_MAX_BYTES, header: PDF }).ok,
    ).toBe(true)
    expect(
      checkQuoteAttachment({ name: 'a.pdf', size: QUOTE_ATTACHMENT_MAX_BYTES + 1, header: PDF }),
    ).toEqual({ ok: false, problem: 'tooLarge' })
    expect(checkQuoteAttachment({ name: 'a.pdf', size: 11 * 1024 * 1024, header: PDF })).toEqual({
      ok: false,
      problem: 'tooLarge',
    })
  })

  it('reads the extension of the last path segment only', () => {
    expect(quoteAttachmentExtension('C:\\Users\\x.pdf\\scan.PNG')).toBe('png')
    expect(quoteAttachmentExtension('../../etc/passwd')).toBe('')
    expect(quoteAttachmentExtension('archive.tar.gz')).toBe('gz')
  })
})

describe('P5-T4 item 4 — the display name is sanitised', () => {
  it('drops path parts, control and bidi characters, and path/shell punctuation', () => {
    expect(sanitizeQuoteAttachmentDisplayName('../../etc/plan.pdf', 'application/pdf')).toBe(
      'plan.pdf',
    )
    expect(sanitizeQuoteAttachmentDisplayName('C:\\Users\\me\\site.jpg', 'image/jpeg')).toBe(
      'site.jpg',
    )
    expect(sanitizeQuoteAttachmentDisplayName('a\u0000b\u001fc\u007f\u0085.png', 'image/png')).toBe(
      'abc.png',
    )
    // U+202E (right-to-left override) would show "doc.exe.png" as "doc.gnp.exe".
    expect(sanitizeQuoteAttachmentDisplayName('doc\u202Eexe.png', 'image/png')).toBe('docexe.png')
    expect(sanitizeQuoteAttachmentDisplayName('a<b>c:"d|e?f*.pdf', 'application/pdf')).toBe(
      'a_b_c__d_e_f_.pdf',
    )
    expect(sanitizeQuoteAttachmentDisplayName('...hidden.pdf', 'application/pdf')).toBe(
      'hidden.pdf',
    )
  })

  it('keeps Arabic names and the extension, and falls back to a neutral name', () => {
    expect(sanitizeQuoteAttachmentDisplayName('مخطط الطابق الأول.pdf', 'application/pdf')).toBe(
      'مخطط الطابق الأول.pdf',
    )
    expect(sanitizeQuoteAttachmentDisplayName('\u0000\u202E.pdf', 'application/pdf')).toBe(
      'attachment.pdf',
    )
    expect(sanitizeQuoteAttachmentDisplayName('photo.JPEG', 'image/jpeg')).toBe('photo.jpeg')
  })

  it('caps the length at 120 characters and keeps the extension', () => {
    const long = `${'x'.repeat(500)}.pdf`
    const shortened = sanitizeQuoteAttachmentDisplayName(long, 'application/pdf')
    expect(shortened.length).toBe(QUOTE_ATTACHMENT_DISPLAY_NAME_MAX_LENGTH)
    expect(shortened.endsWith('.pdf')).toBe(true)

    // The cap counts UTF-16 units (as the stored field's maxLength does), and an astral
    // character is never split in half.
    const emoji = sanitizeQuoteAttachmentDisplayName(`${'😀'.repeat(200)}.png`, 'image/png')
    expect(emoji.length).toBeLessThanOrEqual(QUOTE_ATTACHMENT_DISPLAY_NAME_MAX_LENGTH)
    expect(emoji.length).toBeGreaterThanOrEqual(QUOTE_ATTACHMENT_DISPLAY_NAME_MAX_LENGTH - 1)
    expect(emoji.endsWith('.png')).toBe(true)
    expect(emoji).not.toMatch(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])/)
  })

  it('drops half of a surrogate pair', () => {
    expect(sanitizeQuoteAttachmentDisplayName('a\uD800b\uDC00c.pdf', 'application/pdf')).toBe(
      'abc.pdf',
    )
  })
})
