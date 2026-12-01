import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import {
  buildQuoteSourcePage,
  readQuotePrefillSlug,
  servicesNeededForServiceSlug,
} from './app/(frontend)/[locale]/contact/quote-prefill'
import { QuoteForm, resolvePhoneCandidate } from './components/QuoteForm'
import {
  isValidKsaOrInternationalPhone,
  normalizeQuotePhone,
  QUOTE_FIELD_MAX_LENGTH,
  quotePhoneSchema,
  quoteStep1Schema,
  quoteStep2Schema,
  quoteStep3Schema,
  toAsciiDigits,
} from './lib/quote/schema'

/** The opening tag of the element with this id, or '' when there is none. */
function tagById(html: string, id: string): string {
  return new RegExp(`<[a-z]+ [^>]*id="${id}"[^>]*>`, 'i').exec(html)?.[0] ?? ''
}

/** The value of one attribute in an opening tag (React keeps some names camel-cased). */
function attr(tag: string, name: string): string | null {
  return new RegExp(`\\s${name}="([^"]*)"`, 'i').exec(tag)?.[1] ?? null
}

/** The text of the <label for=id> element, tags stripped. */
function labelHtml(html: string, id: string): string {
  return new RegExp(`<label[^>]*for="${id}"[^>]*>([\\s\\S]*?)</label>`, 'i').exec(html)?.[1] ?? ''
}

function render(props: Parameters<typeof QuoteForm>[0]): string {
  return renderToStaticMarkup(React.createElement(QuoteForm, props))
}

describe('P5-T5 item 6 — Arabic-Indic and Eastern Arabic digits in the phone', () => {
  it('turns both digit sets into ASCII and leaves everything else alone', () => {
    expect(toAsciiDigits('٠١٢٣٤٥٦٧٨٩')).toBe('0123456789')
    expect(toAsciiDigits('۰۱۲۳۴۵۶۷۸۹')).toBe('0123456789')
    expect(toAsciiDigits('+٩٦٦ (٥٧) ٣٥٣-٤١٨٥')).toBe('+966 (57) 353-4185')
    expect(toAsciiDigits('abc 123 أبج')).toBe('abc 123 أبج')
  })

  it('validates and normalises a phone typed in either digit set, on the shared schema', () => {
    for (const typed of [
      '+٩٦٦ ٥٧ ٣٥٣ ٤١٨٥',
      '٠٥٧٣٥٣٤١٨٥',
      '۰۵۷۳۵۳۴۱۸۵',
      '٠٠٩٦٦ ٥٧ ٣٥٣ ٤١٨٥',
      '+۹۶۶ ۵۷ ۳۵۳ ۴۱۸۵',
    ]) {
      expect(isValidKsaOrInternationalPhone(typed), typed).toBe(true)
      expect(normalizeQuotePhone(typed), typed).toBe('+966573534185')
      const parsed = quotePhoneSchema.safeParse(typed)
      expect(parsed.success, typed).toBe(true)
      expect(parsed.data, typed).toBe('+966573534185')
    }
  })

  it('the browser form resolves the national number typed in Arabic digits like ASCII digits', () => {
    expect(resolvePhoneCandidate('٥٧ ٣٥٣ ٤١٨٥')).toBe('+96657 353 4185')
    expect(resolvePhoneCandidate('٠٥٧٣٥٣٤١٨٥')).toBe('0573534185')
    const step2 = quoteStep2Schema.safeParse({
      name: 'Visitor',
      company: '',
      phone: resolvePhoneCandidate('۵۷ ۳۵۳ ۴۱۸۵'),
      email: 'visitor@example.test',
      preferredContact: 'whatsapp',
    })
    expect(step2.success).toBe(true)
    expect(step2.data?.phone).toBe('+966573534185')
  })
})

describe('P5-T5 item 7 — autocomplete, maxLength from the schema caps, required markers', () => {
  const step2 = render({ locale: 'en', initialStep: 2 })

  it('gives the contact inputs autocomplete tokens and maxLength equal to the schema caps', () => {
    const expected: Array<[string, string, number]> = [
      ['quote-name', 'name', QUOTE_FIELD_MAX_LENGTH.name],
      ['quote-company', 'organization', QUOTE_FIELD_MAX_LENGTH.company],
      ['quote-phone', 'tel', QUOTE_FIELD_MAX_LENGTH.phone],
      ['quote-email', 'email', QUOTE_FIELD_MAX_LENGTH.email],
    ]
    for (const [id, token, cap] of expected) {
      const tag = tagById(step2, id)
      expect(tag, id).not.toBe('')
      expect(attr(tag, 'autoComplete'), id).toBe(token)
      expect(attr(tag, 'maxLength'), id).toBe(String(cap))
    }
    const step3 = render({ locale: 'en', initialStep: 3 })
    expect(attr(tagById(step3, 'quote-message'), 'maxLength')).toBe(
      String(QUOTE_FIELD_MAX_LENGTH.message),
    )
  })

  it('the schema enforces exactly the caps the inputs carry', () => {
    const base = {
      name: 'Visitor',
      company: '',
      phone: '+966573534185',
      email: 'visitor@example.test',
      preferredContact: 'whatsapp' as const,
    }
    const at = (field: 'name' | 'company', length: number): boolean =>
      quoteStep2Schema.safeParse({ ...base, [field]: 'x'.repeat(length) }).success
    expect(at('name', QUOTE_FIELD_MAX_LENGTH.name)).toBe(true)
    expect(at('name', QUOTE_FIELD_MAX_LENGTH.name + 1)).toBe(false)
    expect(at('company', QUOTE_FIELD_MAX_LENGTH.company)).toBe(true)
    expect(at('company', QUOTE_FIELD_MAX_LENGTH.company + 1)).toBe(false)
    const local = 'a'.repeat(QUOTE_FIELD_MAX_LENGTH.email - '@example.test'.length)
    expect(quoteStep2Schema.safeParse({ ...base, email: `${local}@example.test` }).success).toBe(
      true,
    )
    expect(quoteStep2Schema.safeParse({ ...base, email: `${local}x@example.test` }).success).toBe(
      false,
    )
    expect(
      quoteStep3Schema.safeParse({
        message: 'y'.repeat(QUOTE_FIELD_MAX_LENGTH.message + 1),
        consent: true,
      }).success,
    ).toBe(false)
    expect(
      quotePhoneSchema.safeParse('+'.padEnd(QUOTE_FIELD_MAX_LENGTH.phone + 1, '9')).success,
    ).toBe(false)
  })

  it('marks required fields visibly, hides the star from screen readers, and keeps `required` on the control', () => {
    for (const id of ['quote-name', 'quote-phone', 'quote-email']) {
      expect(labelHtml(step2, id), id).toMatch(/<span[^>]*aria-hidden="true"[^>]*>\*<\/span>/)
      expect(attr(tagById(step2, id), 'required'), id).not.toBeNull()
    }
    // The optional company field has no marker and no `required`.
    expect(labelHtml(step2, 'quote-company')).not.toContain('*')
    expect(attr(tagById(step2, 'quote-company'), 'required')).toBeNull()
    expect(step2).toContain('Fields marked * are required.')

    const step1 = render({ locale: 'en', initialStep: 1 })
    for (const id of ['quote-project-type', 'quote-project-stage', 'quote-project-location']) {
      expect(labelHtml(step1, id), id).toMatch(/aria-hidden="true"[^>]*>\*</)
      expect(attr(tagById(step1, id), 'required'), id).not.toBeNull()
    }
    // A group of buttons cannot carry aria-required: the legend says it in screen-reader text.
    expect(step1).toMatch(
      /<legend[^>]*>Services needed<span[^>]*aria-hidden="true"[^>]*>\*<\/span><span class="sr-only"> \(required\)<\/span><\/legend>/,
    )

    const step3 = render({ locale: 'en', initialStep: 3 })
    expect(attr(tagById(step3, 'quote-consent'), 'required')).not.toBeNull()

    const step2Ar = render({ locale: 'ar', initialStep: 2 })
    expect(step2Ar).toContain('الحقول المعلَّمة بـ * مطلوبة.')
    expect(labelHtml(step2Ar, 'quote-name')).toMatch(/aria-hidden="true"[^>]*>\*</)
  })
})

describe('P5-T5 item 10 — a honeypot that password managers and autofill do not fill', () => {
  it('has a neutral name and every ignore attribute, and stays out of the tab order and a11y tree', () => {
    for (const locale of ['en', 'ar'] as const) {
      const html = render({ locale, initialStep: 1 })
      const tag = /<input [^>]*data-honeypot[^>]*>/i.exec(html)?.[0] ?? ''
      expect(tag, locale).not.toBe('')
      const name = attr(tag, 'name') ?? ''
      expect(name).toBe('qf_extra_note')
      expect(name).not.toMatch(/website|url|e-?mail|name$|^name|company|phone|tel|address/i)
      expect(attr(tag, 'autoComplete')).toBe('off')
      expect(attr(tag, 'tabindex')).toBe('-1')
      expect(attr(tag, 'aria-hidden')).toBe('true')
      expect(attr(tag, 'data-1p-ignore')).not.toBeNull()
      expect(attr(tag, 'data-lpignore')).toBe('true')
      expect(attr(tag, 'data-bwignore')).toBe('true')
      expect(attr(tag, 'data-form-type')).toBe('other')
      // The visible-to-bots label no longer says "website".
      expect(labelHtml(html, attr(tag, 'id') ?? '')).not.toMatch(/website|الموقع/i)
    }
  })
})

describe('P5-T5 item 5 — nothing is pre-selected', () => {
  it('renders every select on its empty placeholder and no service chip pressed, in en and ar', () => {
    for (const locale of ['en', 'ar'] as const) {
      const step1 = render({ locale, initialStep: 1 })
      const selected = [...step1.matchAll(/<option ([^>]*)>/g)]
        .map((match) => match[1])
        .filter((attrs) => /(?:^|\s)selected=""/.test(attrs))
      expect(selected, locale).toEqual(Array(3).fill('value="" disabled="" selected=""'))
      expect(step1, locale).not.toContain('aria-pressed="true"')
    }
  })

  it('the step 1 schema refuses an empty answer for each question', () => {
    const parsed = quoteStep1Schema.safeParse({
      projectType: '',
      projectStage: '',
      servicesNeeded: [],
      projectLocation: '',
    })
    expect(parsed.success).toBe(false)
    expect(new Set(parsed.error?.issues.map((issue) => issue.path[0]))).toEqual(
      new Set(['projectType', 'projectStage', 'servicesNeeded', 'projectLocation']),
    )
  })

  it('the review summary says "not selected" instead of inventing an answer', () => {
    const step3 = render({ locale: 'en', initialStep: 3 })
    expect(step3).toContain('Not selected · Not selected')
    expect(step3).not.toContain('Hotel / Tower')
    expect(step3).not.toContain('Makkah')
  })
})

describe('P5-T5 items 1 and 4 — privacy link in a new tab, focusable step heading', () => {
  it('opens the privacy policy in a new tab with noopener noreferrer, and says so to screen readers', () => {
    for (const locale of ['en', 'ar'] as const) {
      const step3 = render({ locale, initialStep: 3 })
      const link = /<a [^>]*data-privacy-link[^>]*>/i.exec(step3)?.[0] ?? ''
      expect(attr(link, 'href'), locale).toBe(`/${locale}/privacy`)
      expect(attr(link, 'target'), locale).toBe('_blank')
      expect(attr(link, 'rel'), locale).toBe('noopener noreferrer')
    }
    expect(render({ locale: 'en', initialStep: 3 })).toContain(
      '<span class="sr-only"> (opens in a new tab)</span>',
    )
  })

  it('renders the step heading with tabIndex -1 so focus can move to it', () => {
    for (const step of [1, 2, 3] as const) {
      const html = render({ locale: 'en', initialStep: step })
      const heading = /<h3 [^>]*data-step-heading[^>]*>/i.exec(html)?.[0] ?? ''
      expect(attr(heading, 'tabindex'), String(step)).toBe('-1')
    }
  })
})

describe('P5-T5 item 8 — ?service= and ?project= pre-fill', () => {
  it('accepts only slug-shaped values and ignores everything else', () => {
    expect(readQuotePrefillSlug('hvac-ventilation-refrigeration')).toBe(
      'hvac-ventilation-refrigeration',
    )
    expect(readQuotePrefillSlug(['smart-systems', 'other'])).toBe('smart-systems')
    expect(readQuotePrefillSlug('  sofitel-makkah-hotel ')).toBe('sofitel-makkah-hotel')
    for (const bad of [
      undefined,
      '',
      'HVAC',
      '../admin',
      '<script>',
      'a b',
      '-lead',
      'trail-',
      'double--hyphen',
      'x'.repeat(101),
      [],
    ]) {
      expect(readQuotePrefillSlug(bad), JSON.stringify(bad)).toBeNull()
    }
  })

  it('maps a service slug to a services-needed answer only where the service clearly is that answer', () => {
    expect(servicesNeededForServiceSlug('hvac-ventilation-refrigeration')).toEqual(['hvac'])
    expect(servicesNeededForServiceSlug('firefighting-systems')).toEqual(['fire-fighting'])
    expect(servicesNeededForServiceSlug('plumbing-water-drainage')).toEqual(['plumbing'])
    expect(servicesNeededForServiceSlug('electrical-power-distribution')).toEqual(['electrical'])
    expect(servicesNeededForServiceSlug('smart-systems')).toEqual(['smart-systems'])
    expect(servicesNeededForServiceSlug('mep-equipment-supply')).toEqual(['supply-only'])
    for (const none of [
      'general-contracting',
      'mep-works',
      'testing-commissioning-tab',
      'maintenance-upgrades',
      'unknown-service',
      'constructor',
      '__proto__',
      null,
    ]) {
      expect(servicesNeededForServiceSlug(none), String(none)).toEqual([])
    }
  })

  it('keeps the confirmed slugs in sourcePage, within the schema cap', () => {
    expect(buildQuoteSourcePage('en', { serviceSlug: null, projectSlug: null })).toBe('/en/contact')
    expect(
      buildQuoteSourcePage('ar', { serviceSlug: null, projectSlug: 'sofitel-makkah-hotel' }),
    ).toBe('/ar/contact?project=sofitel-makkah-hotel')
    expect(buildQuoteSourcePage('en', { serviceSlug: 'smart-systems', projectSlug: 'a-b' })).toBe(
      '/en/contact?service=smart-systems&project=a-b',
    )
    const longest = buildQuoteSourcePage('ar', {
      serviceSlug: 'a'.repeat(100),
      projectSlug: 'b'.repeat(100),
    })
    expect(longest.length).toBeLessThanOrEqual(240)
  })

  it('pre-selects the mapped service chip and nothing else', () => {
    const html = render({
      locale: 'en',
      initialStep: 1,
      initialAnswers: { servicesNeeded: ['hvac'] },
    })
    expect(html).toMatch(/<button [^>]*aria-pressed="true"[^>]*data-service-chip="hvac"/)
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(1)
  })
})
