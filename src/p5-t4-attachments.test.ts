import { describe, expect, it } from 'vitest'

import {
  checkQuoteAttachment,
  detectQuoteAttachmentType,
  isIntactQuotePdfTail,
  QUOTE_ATTACHMENT_ACCEPT,
  QUOTE_ATTACHMENT_DISPLAY_NAME_MAX_LENGTH,
  QUOTE_ATTACHMENT_MAX_BYTES,
  QUOTE_ATTACHMENT_MAX_FILES,
  QUOTE_ATTACHMENT_PDF_TAIL_BYTES,
  QUOTE_SUBMISSION_MAX_BODY_BYTES,
  quoteAttachmentExtension,
  quoteAttachmentTail,
  sanitizeQuoteAttachmentDisplayName,
} from './lib/quote/schema'

/**
 * P5-T4 items 2 and 4 — the shared attachment rules the form and the server both apply. The
 * server-side path (route, handler, collection) is covered in tests/int/p5-t4.int.test.ts.
 */
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x37])
/** The end of an intact PDF: a cross-reference table, then the end-of-file marker. */
const PDF_TAIL = new TextEncoder().encode('xref\n0 1\n0000000000 65535 f \ntrailer\n<<>>\n%%EOF\n')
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
      expect(checkQuoteAttachment({ name, size: 2048, header, tail: PDF_TAIL }), name).toEqual({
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
      expect(checkQuoteAttachment({ name, size: 2048, header, tail: PDF_TAIL }), name).toEqual({
        ok: false,
        problem: 'type',
      })
    }
  })

  it('refuses an empty file and a file over 10 MB, at the exact byte', () => {
    expect(checkQuoteAttachment({ name: 'a.pdf', size: 0, header: PDF, tail: PDF_TAIL })).toEqual({
      ok: false,
      problem: 'empty',
    })
    expect(
      checkQuoteAttachment({
        name: 'a.pdf',
        size: QUOTE_ATTACHMENT_MAX_BYTES,
        header: PDF,
        tail: PDF_TAIL,
      }).ok,
    ).toBe(true)
    expect(
      checkQuoteAttachment({
        name: 'a.pdf',
        size: QUOTE_ATTACHMENT_MAX_BYTES + 1,
        header: PDF,
        tail: PDF_TAIL,
      }),
    ).toEqual({ ok: false, problem: 'tooLarge' })
    expect(
      checkQuoteAttachment({ name: 'a.pdf', size: 11 * 1024 * 1024, header: PDF, tail: PDF_TAIL }),
    ).toEqual({
      ok: false,
      problem: 'tooLarge',
    })
  })

  it('V-P5T4-2: a PDF must pass the same check as Payload validatePDF: xref and %%EOF in its last 1 KB', () => {
    const encode = (text: string) => new TextEncoder().encode(text)
    const check = (tail: Uint8Array) =>
      checkQuoteAttachment({ name: 'plan.pdf', size: 4096, header: PDF, tail })
    expect(check(PDF_TAIL)).toEqual({ ok: true, mimeType: 'application/pdf' })
    const damaged: Array<[string, Uint8Array]> = [
      ['no %%EOF', encode('xref\n0 1\ntrailer\n')],
      ['no xref', encode('trailer\n<<>>\n%%EOF\n')],
      ['neither', encode('%PDF-1.7\nnothing else')],
      ['empty tail', new Uint8Array(0)],
    ]
    for (const [label, tail] of damaged) {
      expect(check(tail), label).toEqual({ ok: false, problem: 'damaged' })
    }

    // Only the last 1024 bytes count, as in Payload: markers further from the end are not enough.
    const farFromEnd = new Uint8Array(QUOTE_ATTACHMENT_PDF_TAIL_BYTES + 64)
    farFromEnd.set(PDF_TAIL, 0)
    expect(isIntactQuotePdfTail(farFromEnd)).toBe(false)
    const nearEnd = new Uint8Array(QUOTE_ATTACHMENT_PDF_TAIL_BYTES + 64)
    nearEnd.set(PDF_TAIL, nearEnd.length - PDF_TAIL.length)
    expect(isIntactQuotePdfTail(nearEnd)).toBe(true)

    // quoteAttachmentTail hands the check the last 1024 bytes of a whole file.
    const whole = new Uint8Array(5000)
    whole.set(PDF, 0)
    whole.set(PDF_TAIL, whole.length - PDF_TAIL.length)
    expect(quoteAttachmentTail(whole)).toHaveLength(QUOTE_ATTACHMENT_PDF_TAIL_BYTES)
    expect(
      checkQuoteAttachment({
        name: 'plan.pdf',
        size: whole.length,
        header: whole.subarray(0, 8),
        tail: quoteAttachmentTail(whole),
      }).ok,
    ).toBe(true)
    // Images are not held to the PDF check.
    expect(
      checkQuoteAttachment({ name: 'a.png', size: 2048, header: PNG, tail: new Uint8Array(0) }),
    ).toEqual({ ok: true, mimeType: 'image/png' })
  })

  it('V-P5T4-2: agrees with Payload 3.91 validatePDF on the same bytes', async () => {
    const { validatePDF } = await import('../node_modules/payload/dist/utilities/validatePDF.js')
    const samples = [
      `%PDF-1.4\n1 0 obj\n<<>>\nendobj\nxref\n0 1\n0000000000 65535 f \ntrailer\n<<>>\n%%EOF\n`,
      `%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n`,
      `%PDF-1.4\nxref\n`,
      `%PDF-1.7\n${'x'.repeat(2000)}`,
      `%PDF-1.7\nxref\n%%EOF\n${'x'.repeat(2000)}`,
      `%PDF-1.7\n${'x'.repeat(2000)}xref\n%%EOF\n`,
    ]
    for (const sample of samples) {
      const bytes = new TextEncoder().encode(sample)
      expect(isIntactQuotePdfTail(quoteAttachmentTail(bytes)), sample.slice(0, 40)).toBe(
        validatePDF(Buffer.from(bytes)),
      )
    }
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
