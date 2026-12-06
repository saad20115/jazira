import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import type {
  PublicQuoteAttachmentData,
  PublicQuoteRequestData,
  QuoteAttemptCounts,
  RecentQuoteRequestFields,
} from '@/lib/cms/client'
import { QuoteAttachmentRejectedError } from '@/lib/quote/schema'

import {
  acceptQuoteAttachments,
  handleQuoteSubmission,
  isSameQuoteRequest,
  issueQuoteStartToken,
  QUOTE_DUPLICATE_WINDOW_MS,
  QUOTE_MIN_FILL_TIME_MS,
  QUOTE_START_TOKEN_MAX_AGE_MS,
  type QuoteAttachmentUpload,
  type QuoteHandlerDeps,
  readQuoteStartToken,
} from './quote-handler'

const KEY = 'unit-test-signing-key-that-is-long-enough-for-hmac-0123456789'
const NOW = 1_800_000_000_000
const IP_HASH = 'a'.repeat(64)

function validInput(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectType: 'hotel-tower',
    projectStage: 'design',
    servicesNeeded: ['hvac', 'fire-fighting'],
    projectLocation: 'makkah',
    name: 'Test Visitor',
    company: 'Test Company',
    phone: '+966 57 353 4185',
    email: 'visitor@example.test',
    preferredContact: 'whatsapp',
    message: 'Please send a proposal.',
    consent: true,
    locale: 'en',
    sourcePage: '/en/contact',
    honeypot: '',
    startedAtMs: NOW - 10_000,
    startToken: issueQuoteStartToken(NOW - 10_000, KEY),
    ...overrides,
  }
}

/** An in-memory stand-in for the quote-requests table: each saved request with its save time. */
interface FakeQuoteStore {
  rows: Array<{ data: PublicQuoteRequestData; savedAtMs: number }>
}

function makeDeps(
  overrides: Partial<QuoteHandlerDeps> = {},
  store: FakeQuoteStore = { rows: [] },
): QuoteHandlerDeps & {
  saved: PublicQuoteRequestData[]
  attempts: () => number
} {
  const saved: PublicQuoteRequestData[] = []
  const state = { attempts: 0 }
  const nowMs = overrides.nowMs ?? NOW
  const deps = {
    saved,
    attempts: () => state.attempts,
    nowMs,
    ipHash: IP_HASH,
    userAgent: 'unit-test-agent',
    signingKey: KEY,
    turnstileEnabled: false,
    recordAttempt: (_hash: string, _now: number): Promise<QuoteAttemptCounts> => {
      state.attempts += 1
      return Promise.resolve({ lastMinute: 1, lastDay: 1 })
    },
    saveRequest: (data: PublicQuoteRequestData) => {
      saved.push(data)
      store.rows.push({ data, savedAtMs: nowMs })
      return Promise.resolve({ id: store.rows.length })
    },
    verifyTurnstile: () => Promise.resolve(false),
    findRecentRequests: (
      ipHash: string,
      email: string,
      sinceMs: number,
    ): Promise<RecentQuoteRequestFields[]> =>
      Promise.resolve(
        store.rows
          .filter(
            (row) =>
              row.data.ipHash === ipHash && row.data.email === email && row.savedAtMs > sinceMs,
          )
          .map((row) => row.data),
      ),
    ...overrides,
  }
  return deps
}

describe('P5-T1 — quote handler (I1, I6, Z4, D2)', () => {
  it('saves a valid request with server-side values and reports success', async () => {
    const deps = makeDeps()
    const result = await handleQuoteSubmission(validInput(), deps)
    expect(result).toEqual({ ok: true })
    expect(deps.saved).toHaveLength(1)
    expect(deps.saved[0]).toMatchObject({
      name: 'Test Visitor',
      phone: '+966573534185',
      serviceTitle: 'HVAC, Fire Fighting',
      projectType: 'hotel-tower',
      servicesNeeded: ['hvac', 'fire-fighting'],
      locale: 'en',
      consent: true,
      ipHash: IP_HASH,
      userAgent: 'unit-test-agent',
    })
  })

  it('computes serviceTitle in the request locale', async () => {
    const deps = makeDeps()
    await handleQuoteSubmission(validInput({ locale: 'ar', sourcePage: '/ar/contact' }), deps)
    expect(deps.saved[0]?.serviceTitle).not.toContain('HVAC, Fire Fighting')
    expect(deps.saved[0]?.locale).toBe('ar')
  })

  it('strips unknown keys: a client cannot set status, email state, ipHash or serviceTitle', async () => {
    const deps = makeDeps()
    await handleQuoteSubmission(
      validInput({
        status: 'closed',
        emailStatus: 'sent',
        ipHash: 'f'.repeat(64),
        serviceTitle: 'forged',
        assignedTo: 1,
      }),
      deps,
    )
    const saved = deps.saved[0] as unknown as Record<string, unknown>
    expect(saved).not.toHaveProperty('status')
    expect(saved).not.toHaveProperty('emailStatus')
    expect(saved).not.toHaveProperty('assignedTo')
    expect(saved.ipHash).toBe(IP_HASH)
    expect(saved.serviceTitle).toBe('HVAC, Fire Fighting')
  })

  it('a filled honeypot gets a generic success and nothing is saved', async () => {
    const deps = makeDeps()
    const result = await handleQuoteSubmission(
      validInput({ honeypot: 'http://spam.example' }),
      deps,
    )
    expect(result).toEqual({ ok: true })
    expect(deps.saved).toHaveLength(0)
  })

  it('rejects a form submitted in under 3 seconds', async () => {
    const deps = makeDeps()
    const issued = NOW - (QUOTE_MIN_FILL_TIME_MS - 1)
    const result = await handleQuoteSubmission(
      validInput({ startToken: issueQuoteStartToken(issued, KEY), startedAtMs: NOW - 60_000 }),
      deps,
    )
    expect(result).toEqual({ ok: false, formError: 'invalid' })
    expect(deps.saved).toHaveLength(0)
  })

  it('never trusts the browser clock: a missing, forged, future or stale start token is rejected', async () => {
    const forged = `${String(NOW - 10_000)}.${'0'.repeat(64)}`
    const otherKey = issueQuoteStartToken(NOW - 10_000, `${KEY}-other`)
    const future = issueQuoteStartToken(NOW + 60_000, KEY)
    const stale = issueQuoteStartToken(NOW - QUOTE_START_TOKEN_MAX_AGE_MS - 1, KEY)
    for (const startToken of ['', forged, otherKey, future, stale]) {
      const deps = makeDeps()
      const result = await handleQuoteSubmission(validInput({ startToken }), deps)
      expect(result, startToken).toEqual({ ok: false, formError: 'invalid' })
      expect(deps.saved).toHaveLength(0)
    }
  })

  it('reads back only tokens it signed', () => {
    const token = issueQuoteStartToken(NOW, KEY)
    expect(readQuoteStartToken(token, KEY)).toBe(NOW)
    expect(readQuoteStartToken(token, `${KEY}x`)).toBeNull()
    expect(readQuoteStartToken(`${token}0`, KEY)).toBeNull()
    expect(readQuoteStartToken('not-a-token', KEY)).toBeNull()
  })

  it('rate-limits the 4th attempt within a minute and the 21st within a day, before saving', async () => {
    for (const counts of [
      { lastMinute: 4, lastDay: 4 },
      { lastMinute: 1, lastDay: 21 },
    ]) {
      const deps = makeDeps({ recordAttempt: () => Promise.resolve(counts) })
      const result = await handleQuoteSubmission(validInput(), deps)
      expect(result).toEqual({ ok: false, formError: 'rateLimited' })
      expect(deps.saved).toHaveLength(0)
    }
    const atLimit = makeDeps({
      recordAttempt: () => Promise.resolve({ lastMinute: 3, lastDay: 20 }),
    })
    expect(await handleQuoteSubmission(validInput(), atLimit)).toEqual({ ok: true })
  })

  it('counts every attempt, including invalid ones', async () => {
    const deps = makeDeps()
    await handleQuoteSubmission({ nonsense: true }, deps)
    await handleQuoteSubmission(validInput({ honeypot: 'bot' }), deps)
    expect(deps.attempts()).toBe(2)
  })

  it('rejects over-long fields with localized field errors and saves nothing', async () => {
    const deps = makeDeps()
    const result = await handleQuoteSubmission(
      validInput({ name: 'x'.repeat(121), message: 'y'.repeat(3001) }),
      deps,
    )
    expect(result.ok).toBe(false)
    expect('fieldErrors' in result ? Object.keys(result.fieldErrors).sort() : []).toEqual([
      'message',
      'name',
    ])
    expect(deps.saved).toHaveLength(0)
  })

  it('rejects consent false and an empty service list, localized in en and ar (moved from the P3-T9 stub test)', async () => {
    const invalid = {
      servicesNeeded: [],
      name: '',
      phone: 'bad',
      email: 'bad',
      consent: false,
    }
    const en = await handleQuoteSubmission(validInput({ ...invalid, locale: 'en' }), makeDeps())
    expect(en.ok).toBe(false)
    const enErrors = 'fieldErrors' in en ? en.fieldErrors : {}
    expect(enErrors.servicesNeeded).toContain('service')
    expect(enErrors.name).toContain('full name')
    expect(enErrors.consent).toContain('privacy policy')

    const ar = await handleQuoteSubmission(validInput({ ...invalid, locale: 'ar' }), makeDeps())
    const arErrors = 'fieldErrors' in ar ? ar.fieldErrors : {}
    expect(arErrors.name).toContain('الاسم')
    expect(arErrors.consent).toContain('سياسة الخصوصية')
  })

  it('answers "check the form" for a payload that is not a form at all', async () => {
    const deps = makeDeps()
    expect(await handleQuoteSubmission('garbage', deps)).toEqual({
      ok: false,
      formError: 'invalid',
    })
    expect(await handleQuoteSubmission(validInput({ locale: 'fr' }), deps)).toEqual({
      ok: false,
      formError: 'invalid',
    })
    expect(deps.saved).toHaveLength(0)
  })

  it('checks Turnstile only when it is switched on', async () => {
    const verify = vi.fn(() => Promise.resolve(false))
    const off = makeDeps({ verifyTurnstile: verify })
    expect(await handleQuoteSubmission(validInput(), off)).toEqual({ ok: true })
    expect(verify).not.toHaveBeenCalled()

    const onFail = makeDeps({ turnstileEnabled: true, verifyTurnstile: verify })
    expect(await handleQuoteSubmission(validInput({ turnstileToken: 't' }), onFail)).toEqual({
      ok: false,
      formError: 'invalid',
    })
    expect(onFail.saved).toHaveLength(0)

    const onPass = makeDeps({
      turnstileEnabled: true,
      verifyTurnstile: () => Promise.resolve(true),
    })
    expect(await handleQuoteSubmission(validInput({ turnstileToken: 't' }), onPass)).toEqual({
      ok: true,
    })
  })

  it('a failed save shows a generic error with no internal details', async () => {
    const deps = makeDeps({
      saveRequest: () => Promise.reject(new Error('relation "quote_requests" does not exist')),
    })
    const result = await handleQuoteSubmission(validInput(), deps)
    expect(result).toEqual({ ok: false, formError: 'unavailable' })
    expect(JSON.stringify(result)).not.toContain('relation')
  })
})

describe('P5-T5 — quote handler fixes', () => {
  it('item 2: a repeated identical send within the duplicate window succeeds without a second save', async () => {
    const store: FakeQuoteStore = { rows: [] }
    const first = makeDeps({}, store)
    expect(await handleQuoteSubmission(validInput(), first)).toEqual({ ok: true })
    const again = makeDeps({ nowMs: NOW + 5_000 }, store)
    expect(
      await handleQuoteSubmission(
        validInput({ startToken: issueQuoteStartToken(NOW - 5_000, KEY) }),
        again,
      ),
    ).toEqual({ ok: true })
    expect(store.rows).toHaveLength(1)
    expect(again.saved).toHaveLength(0)
  })

  it('item 2: a different request, another IP hash or a send after the window is saved', async () => {
    const store: FakeQuoteStore = { rows: [] }
    await handleQuoteSubmission(validInput(), makeDeps({}, store))
    await handleQuoteSubmission(
      validInput({ message: 'A second, different project.' }),
      makeDeps({}, store),
    )
    await handleQuoteSubmission(validInput(), makeDeps({ ipHash: 'b'.repeat(64) }, store))
    const later = NOW + QUOTE_DUPLICATE_WINDOW_MS + 1
    await handleQuoteSubmission(
      validInput({ startToken: issueQuoteStartToken(later - 10_000, KEY) }),
      makeDeps({ nowMs: later }, store),
    )
    expect(store.rows).toHaveLength(4)
  })

  it('item 2: answers in another order are the same request; any changed answer is not', () => {
    const base: RecentQuoteRequestFields = {
      name: 'A',
      company: '',
      email: 'a@example.test',
      phone: '+966573534185',
      projectType: 'hotel-tower',
      projectStage: 'design',
      servicesNeeded: ['hvac', 'plumbing'],
      projectLocation: 'riyadh',
      preferredContact: 'email',
      message: '',
      locale: 'en',
    }
    expect(isSameQuoteRequest(base, { ...base, servicesNeeded: ['plumbing', 'hvac'] })).toBe(true)
    expect(isSameQuoteRequest({ ...base, company: null, message: null }, base)).toBe(true)
    for (const change of [
      { name: 'B' },
      { phone: '+966573534186' },
      { projectType: 'other' as const },
      { projectStage: 'tender' as const },
      { servicesNeeded: ['hvac' as const] },
      { projectLocation: 'jeddah' as const },
      { preferredContact: 'phone' as const },
      { message: 'x' },
      { locale: 'ar' as const },
    ]) {
      expect(isSameQuoteRequest(base, { ...base, ...change }), JSON.stringify(change)).toBe(false)
    }
  })

  it('item 2: a failed duplicate lookup shows the generic error and saves nothing', async () => {
    const deps = makeDeps({
      findRecentRequests: () => Promise.reject(new Error('connection refused')),
    })
    const result = await handleQuoteSubmission(validInput(), deps)
    expect(result).toEqual({ ok: false, formError: 'unavailable' })
    expect(deps.saved).toHaveLength(0)
  })

  it('item 6: Arabic-Indic and Eastern Arabic digits in the phone are stored as ASCII E.164', async () => {
    for (const phone of ['+٩٦٦ ٥٧ ٣٥٣ ٤١٨٥', '۰۵۷۳۵۳۴۱۸۵', '٠٠٩٦٦٥٧٣٥٣٤١٨٥']) {
      const deps = makeDeps()
      expect(await handleQuoteSubmission(validInput({ phone }), deps), phone).toEqual({ ok: true })
      expect(deps.saved[0]?.phone).toBe('+966573534185')
    }
  })

  it('item 5: an empty project type, stage or location is refused with a localized field error', async () => {
    const empty = { projectType: '', projectStage: '', projectLocation: '', servicesNeeded: [] }
    const en = await handleQuoteSubmission(validInput({ ...empty, locale: 'en' }), makeDeps())
    const enErrors = 'fieldErrors' in en ? en.fieldErrors : {}
    expect(enErrors).toMatchObject({
      projectType: 'Please select a project type.',
      projectStage: 'Please select a project stage.',
      projectLocation: 'Please select a project location.',
      servicesNeeded: 'Please select at least one service.',
    })
    const ar = await handleQuoteSubmission(validInput({ ...empty, locale: 'ar' }), makeDeps())
    const arErrors = 'fieldErrors' in ar ? ar.fieldErrors : {}
    expect(Object.keys(arErrors).sort()).toEqual([
      'projectLocation',
      'projectStage',
      'projectType',
      'servicesNeeded',
    ])
    expect(arErrors.projectType).toMatch(/[؀-ۿ]/)
  })
})

describe('P5-T4 — attachments in the quote handler (items 2, 3, 4, 9)', () => {
  const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\nxref\n%%EOF\n')
  const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])
  const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46])
  const HTML_BYTES = new TextEncoder().encode('<!doctype html><script>alert(1)</script>')

  function upload(name: string, data: Uint8Array, size = data.byteLength): QuoteAttachmentUpload {
    return { name, size, data }
  }

  function depsCapturingFiles(overrides: Partial<QuoteHandlerDeps> = {}) {
    const files: PublicQuoteAttachmentData[][] = []
    const deps = makeDeps({
      saveRequest: (_data, attachments) => {
        files.push([...attachments])
        return Promise.resolve({ id: files.length })
      },
      ...overrides,
    })
    return { deps, files }
  }

  it('stores one PDF and two images with their detected types and sanitised display names', async () => {
    const { deps, files } = depsCapturingFiles()
    const result = await handleQuoteSubmission(validInput(), deps, [
      upload('C:\\fakepath\\..\\Floor plan.PDF', PDF_BYTES),
      upload('site\u202Egpj.png', PNG_BYTES),
      upload('photo.jpeg', JPEG_BYTES),
    ])
    expect(result).toEqual({ ok: true })
    expect(files).toHaveLength(1)
    expect(files[0]?.map((file) => [file.originalName, file.mimeType])).toEqual([
      ['Floor plan.pdf', 'application/pdf'],
      ['sitegpj.png', 'image/png'],
      ['photo.jpeg', 'image/jpeg'],
    ])
    expect(Buffer.isBuffer(files[0]?.[0]?.data)).toBe(true)
    expect(files[0]?.[0]?.data.length).toBe(PDF_BYTES.byteLength)
  })

  it('a request with no files is saved with an empty attachment list', async () => {
    const { deps, files } = depsCapturingFiles()
    expect(await handleQuoteSubmission(validInput(), deps)).toEqual({ ok: true })
    expect(files).toEqual([[]])
  })

  it('refuses a 4th file, an 11 MB file, an empty file, a renamed HTML file and a file with no extension; nothing is saved', async () => {
    const refusedSets: Array<[string, QuoteAttachmentUpload[]]> = [
      [
        '4 files',
        [
          upload('a.pdf', PDF_BYTES),
          upload('b.pdf', PDF_BYTES),
          upload('c.png', PNG_BYTES),
          upload('d.jpg', JPEG_BYTES),
        ],
      ],
      ['11 MB', [upload('big.pdf', PDF_BYTES, 11 * 1024 * 1024)]],
      ['empty', [upload('empty.pdf', new Uint8Array(0))]],
      ['html as pdf', [upload('drawing.pdf', HTML_BYTES)]],
      ['html as jpg', [upload('photo.jpg', HTML_BYTES)]],
      ['no extension', [upload('drawing', PDF_BYTES)]],
      ['one bad among good', [upload('a.pdf', PDF_BYTES), upload('b.png', HTML_BYTES)]],
    ]
    for (const [label, uploads] of refusedSets) {
      const { deps, files } = depsCapturingFiles()
      expect(await handleQuoteSubmission(validInput(), deps, uploads), label).toEqual({
        ok: false,
        formError: 'attachments',
      })
      expect(files, label).toHaveLength(0)
    }
  })

  it('the anti-abuse checks run first: a rate-limited, honeypot, too-fast or forged submission stores no file', async () => {
    const files = [upload('a.pdf', PDF_BYTES)]

    const limited = depsCapturingFiles({
      recordAttempt: () => Promise.resolve({ lastMinute: 4, lastDay: 4 }),
    })
    expect(await handleQuoteSubmission(validInput(), limited.deps, files)).toEqual({
      ok: false,
      formError: 'rateLimited',
    })
    expect(limited.files).toHaveLength(0)

    const honeypot = depsCapturingFiles()
    expect(
      await handleQuoteSubmission(validInput({ honeypot: 'bot text' }), honeypot.deps, files),
    ).toEqual({ ok: true })
    expect(honeypot.files).toHaveLength(0)

    const tooFast = depsCapturingFiles()
    expect(
      await handleQuoteSubmission(
        validInput({ startToken: issueQuoteStartToken(NOW - 1_000, KEY) }),
        tooFast.deps,
        files,
      ),
    ).toEqual({ ok: false, formError: 'invalid' })
    expect(tooFast.files).toHaveLength(0)

    const forged = depsCapturingFiles()
    expect(
      await handleQuoteSubmission(
        validInput({ startToken: issueQuoteStartToken(NOW - 10_000, 'another-key') }),
        forged.deps,
        files,
      ),
    ).toEqual({ ok: false, formError: 'invalid' })
    expect(forged.files).toHaveLength(0)
  })

  it('a failed save (the files or the request) shows the generic error', async () => {
    const { deps } = depsCapturingFiles({
      saveRequest: () => Promise.reject(new Error('EACCES: /var/lib/aljazira/quote-attachments')),
    })
    const result = await handleQuoteSubmission(validInput(), deps, [upload('a.pdf', PDF_BYTES)])
    expect(result).toEqual({ ok: false, formError: 'unavailable' })
    expect(JSON.stringify(result)).not.toContain('EACCES')
  })

  it('V-P5T4-2: a file the upload refuses during the save gets the attachments message, not "try again"', async () => {
    const { deps } = depsCapturingFiles({
      saveRequest: () => Promise.reject(new QuoteAttachmentRejectedError()),
    })
    const result = await handleQuoteSubmission(validInput(), deps, [upload('a.pdf', PDF_BYTES)])
    expect(result).toEqual({ ok: false, formError: 'attachments' })
  })

  it('V-P5T4-2: a PDF without xref and %%EOF at its end is refused before anything is saved', async () => {
    const { deps, files } = depsCapturingFiles()
    const damaged = new TextEncoder().encode('%PDF-1.7\n1 0 obj\n<<>>\nendobj\n')
    const result = await handleQuoteSubmission(validInput(), deps, [upload('a.pdf', damaged)])
    expect(result).toEqual({ ok: false, formError: 'attachments' })
    expect(files).toHaveLength(0)
    expect(acceptQuoteAttachments([upload('a.pdf', damaged)])).toBeNull()
  })

  it('acceptQuoteAttachments mirrors the browser check and caps the count at 3', () => {
    expect(acceptQuoteAttachments([])).toEqual([])
    expect(
      acceptQuoteAttachments(Array.from({ length: 3 }, () => upload('a.png', PNG_BYTES))),
    ).toHaveLength(3)
    expect(
      acceptQuoteAttachments(Array.from({ length: 4 }, () => upload('a.png', PNG_BYTES))),
    ).toBeNull()
    // A declared size under the limit does not hide a longer buffer.
    expect(acceptQuoteAttachments([upload('a.pdf', PDF_BYTES, 1)])?.[0]?.data.length).toBe(
      PDF_BYTES.byteLength,
    )
  })
})
