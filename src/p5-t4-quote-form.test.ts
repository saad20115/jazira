import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { QuoteForm } from './components/QuoteForm'
import { arDictionary } from './i18n/ar'
import { enDictionary } from './i18n/en'
import { formatAttachmentCount, formatAttachmentRemoveLabel } from './i18n'
import { QUOTE_ATTACHMENT_ACCEPT, QUOTE_ATTACHMENT_MAX_FILES } from './lib/quote/schema'

/**
 * P5-T4 item 8 — the upload box as it is first rendered, in English and Arabic. Choosing,
 * removing and sending files happens in a browser: tests/e2e/p5-t4-attachments.e2e.spec.ts.
 */
function escapeForHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
}

describe('P5-T4 item 8 — the quote form upload box', () => {
  for (const [locale, dict] of [
    ['en', enDictionary],
    ['ar', arDictionary],
  ] as const) {
    it(`${locale}: one multi-file picker for PDF, JPG and PNG, described by the limits text from the dictionary`, () => {
      const html = renderToStaticMarkup(React.createElement(QuoteForm, { locale, initialStep: 1 }))
      expect(html).toContain('type="file"')
      expect(html).toContain('multiple=""')
      expect(html).toContain(`accept="${QUOTE_ATTACHMENT_ACCEPT}"`)
      expect(html).toContain('aria-describedby="quote-attachment-limits"')
      expect(html).toContain(
        `data-quote-attachment-limits="">${escapeForHtml(dict.quoteForm.uploadSubtitle)}<`,
      )
      // The old single-file, DWG/XLSX box is gone.
      expect(html).not.toContain('.dwg')
      // An empty list renders no items, and the live count starts at zero.
      expect(html).not.toContain('data-quote-attachment=""')
      expect(html).toContain(
        escapeForHtml(
          formatAttachmentCount(dict.quoteForm.uploadCountTemplate, 0, QUOTE_ATTACHMENT_MAX_FILES),
        ),
      )
    })

    it(`${locale}: the step-3 summary shows the real count, so a form with no files says so`, () => {
      const html = renderToStaticMarkup(React.createElement(QuoteForm, { locale, initialStep: 3 }))
      expect(html).toContain(escapeForHtml(dict.quoteForm.summaryNoFiles))
      expect(html).not.toContain(escapeForHtml(dict.quoteForm.summaryOneFileAttached))
    })

    it(`${locale}: the limits, the refusals and the failed-send message name the owner limits`, () => {
      const max = String(QUOTE_ATTACHMENT_MAX_FILES)
      expect(dict.quoteForm.uploadSubtitle).toContain(max)
      expect(dict.quoteForm.uploadSubtitle).toContain('10')
      expect(dict.quoteForm.uploadErrorTooMany).toContain(max)
      expect(dict.quoteForm.uploadErrorTooLarge).toContain('10')
      expect(dict.overlays.messageFailedAttachments).toContain(max)
      expect(dict.overlays.messageFailedAttachments).toContain('10')
      for (const text of [
        dict.quoteForm.uploadSubtitle,
        dict.quoteForm.uploadErrorType,
        dict.overlays.messageFailedAttachments,
      ]) {
        expect(text).toContain('PDF')
        expect(text).toContain('JPG')
        expect(text).toContain('PNG')
      }
      // V-P5T4-2: a damaged PDF has its own message in each language.
      expect(dict.quoteForm.uploadErrorDamaged).toContain('PDF')
      expect(dict.quoteForm.uploadErrorDamaged).not.toBe(dict.quoteForm.uploadErrorType)
      expect(formatAttachmentRemoveLabel(dict.quoteForm.uploadRemoveLabel, 'plan.pdf')).toContain(
        'plan.pdf',
      )
      expect(formatAttachmentCount(dict.quoteForm.uploadCountTemplate, 2, 3)).not.toMatch(/[{}]/)
    })
  }
})
