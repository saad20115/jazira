import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import type { PublicQuoteAttachmentData, QuoteAttemptCounts } from '@/lib/cms/client'
import { QUOTE_SUBMISSION_MAX_BODY_BYTES } from '@/lib/quote/schema'

import {
  clientIpFromHeaders,
  handleQuoteFormRequest,
  isSameOriginQuoteRequest,
  type QuoteFormRequestDeps,
  readBodyWithinLimit,
} from './quote-form-request'
import { issueQuoteStartToken } from './quote-handler'

/**
 * P5-T4 items 3 and 9 — the multipart route's own checks, without a database: origin, content
 * type, rate limit before the body is read, the body cap, and the part layout. The real route
 * against Postgres and the disk is in tests/int/p5-t4.int.test.ts.
 */
const KEY = 'unit-test-signing-key-that-is-long-enough-for-hmac-0123456789'
const NOW = 1_800_000_000_000
const ORIGIN = 'http://localhost:3000'
const URL_ = `${ORIGIN}/api/quote-form`
const PDF_BYTES = new TextEncoder().encode('%PDF-1.7\nxref\n%%EOF\n')
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13])

function answers(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    projectType: 'hotel-tower',
    projectStage: 'design',
    servicesNeeded: ['hvac'],
    projectLocation: 'makkah',
    name: 'Route Visitor',
    company: '',
    phone: '+966 57 353 4185',
    email: 'route@example.test',
    preferredContact: 'email',
    message: '',
    consent: true,
    locale: 'en',
    sourcePage: '/en/contact',
    honeypot: '',
    startedAtMs: NOW - 10_000,
    startToken: issueQuoteStartToken(NOW - 10_000, KEY),
    ...overrides,
  }
}

function makeDeps(counts: QuoteAttemptCounts = { lastMinute: 1, lastDay: 1 }) {
  const saved: PublicQuoteAttachmentData[][] = []
  const state = { attempts: 0 }
  const deps: QuoteFormRequestDeps = {
    expectedOrigin: ORIGIN,
    hashIp: () => 'c'.repeat(64),
    nowMs: NOW,
    signingKey: KEY,
    turnstileEnabled: false,
    recordAttempt: () => {
      state.attempts += 1
      return Promise.resolve(counts)
    },
    saveRequest: (_data, attachments) => {
      saved.push([...attachments])
      return Promise.resolve({ id: saved.length })
    },
    verifyTurnstile: () => Promise.resolve(false),
    findRecentRequests: () => Promise.resolve([]),
  }
  return { deps, saved, state }
}

function form(
  files: Array<[string, Uint8Array]> = [],
  payload: unknown = answers(),
  extra?: (formData: FormData) => void,
): FormData {
  const formData = new FormData()
  formData.append('payload', JSON.stringify(payload))
  for (const [name, bytes] of files) {
    formData.append('attachments', new Blob([new Uint8Array(bytes)]), name)
  }
  extra?.(formData)
  return formData
}

function post(body: BodyInit, headers: Record<string, string> = {}): Request {
  return new Request(URL_, {
    method: 'POST',
    body,
    headers: { Origin: ORIGIN, 'Sec-Fetch-Site': 'same-origin', ...headers },
  })
}

/**
 * A body stream that counts how many chunks were pulled from it. `highWaterMark: 0` means it
 * produces nothing until a reader asks, so the count is the number of chunks really read.
 */
function countingStream(totalBytes: number, chunkBytes = 64 * 1024) {
  const counter = { pulled: 0 }
  let sent = 0
  const stream = new ReadableStream<Uint8Array>(
    {
      pull(controller) {
        if (sent >= totalBytes) {
          controller.close()
          return
        }
        const size = Math.min(chunkBytes, totalBytes - sent)
        sent += size
        counter.pulled += 1
        controller.enqueue(new Uint8Array(size))
      },
    },
    { highWaterMark: 0 },
  )
  return { stream, counter }
}

describe('P5-T4 — POST /api/quote-form request checks', () => {
  it('accepts a same-origin multipart send with one PDF and two images', async () => {
    const { deps, saved } = makeDeps()
    const response = await handleQuoteFormRequest(
      post(
        form([
          ['plan.pdf', PDF_BYTES],
          ['a.png', PNG_BYTES],
          ['b.png', PNG_BYTES],
        ]),
      ),
      deps,
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ ok: true })
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(saved[0]?.map((file) => file.mimeType)).toEqual([
      'application/pdf',
      'image/png',
      'image/png',
    ])
  })

  it('refuses another origin, a missing origin and a cross-site fetch before counting or reading', async () => {
    const cases: Array<Record<string, string>> = [
      { Origin: 'https://evil.example' },
      { Origin: '' },
      { 'Sec-Fetch-Site': 'cross-site' },
      { 'Sec-Fetch-Site': 'same-site' },
    ]
    for (const headers of cases) {
      const { deps, state, saved } = makeDeps()
      const response = await handleQuoteFormRequest(post(form(), headers), deps)
      expect(response.status, JSON.stringify(headers)).toBe(403)
      expect(state.attempts).toBe(0)
      expect(saved).toHaveLength(0)
    }
    expect(isSameOriginQuoteRequest(new Headers({ Origin: ORIGIN }), ORIGIN)).toBe(true)
    expect(
      isSameOriginQuoteRequest(new Headers({ Origin: `${ORIGIN}.evil.example` }), ORIGIN),
    ).toBe(false)
  })

  it('refuses a body that is not multipart', async () => {
    const { deps, state } = makeDeps()
    const response = await handleQuoteFormRequest(
      post(JSON.stringify(answers()), { 'Content-Type': 'application/json' }),
      deps,
    )
    expect(response.status).toBe(415)
    expect(state.attempts).toBe(0)
  })

  it('counts the attempt and refuses a rate-limited sender before reading the body', async () => {
    const { deps, saved } = makeDeps({ lastMinute: 4, lastDay: 4 })
    const { stream, counter } = countingStream(2 * 1024 * 1024)
    const response = await handleQuoteFormRequest(
      new Request(URL_, {
        method: 'POST',
        body: stream,
        duplex: 'half',
        headers: { Origin: ORIGIN, 'Content-Type': 'multipart/form-data; boundary=x' },
      } as RequestInit),
      deps,
    )
    expect(response.status).toBe(429)
    expect(await response.json()).toEqual({ ok: false, formError: 'rateLimited' })
    expect(counter.pulled).toBe(0)
    expect(saved).toHaveLength(0)
  })

  it('refuses a declared body over the cap without reading it, and a streamed one as soon as it passes the cap', async () => {
    const declared = countingStream(1024)
    const { deps: declaredDeps } = makeDeps()
    const declaredResponse = await handleQuoteFormRequest(
      new Request(URL_, {
        method: 'POST',
        body: declared.stream,
        duplex: 'half',
        headers: {
          Origin: ORIGIN,
          'Content-Type': 'multipart/form-data; boundary=x',
          'Content-Length': String(QUOTE_SUBMISSION_MAX_BODY_BYTES + 1),
        },
      } as RequestInit),
      declaredDeps,
    )
    expect(declaredResponse.status).toBe(413)
    expect(await declaredResponse.json()).toEqual({ ok: false, formError: 'attachments' })
    expect(declared.counter.pulled).toBe(0)

    const chunk = 1024 * 1024
    const streamed = countingStream(QUOTE_SUBMISSION_MAX_BODY_BYTES + 5 * chunk, chunk)
    const { deps: streamedDeps, saved } = makeDeps()
    const streamedResponse = await handleQuoteFormRequest(
      new Request(URL_, {
        method: 'POST',
        body: streamed.stream,
        duplex: 'half',
        headers: { Origin: ORIGIN, 'Content-Type': 'multipart/form-data; boundary=x' },
      } as RequestInit),
      streamedDeps,
    )
    expect(streamedResponse.status).toBe(413)
    expect(saved).toHaveLength(0)
    // It stopped right after the cap instead of reading the whole body.
    expect(streamed.counter.pulled).toBeLessThanOrEqual(
      Math.ceil(QUOTE_SUBMISSION_MAX_BODY_BYTES / chunk) + 2,
    )
  })

  it('refuses a 4th file with the attachments message and an unknown or misplaced part as invalid', async () => {
    const four = makeDeps()
    const fourResponse = await handleQuoteFormRequest(
      post(
        form([
          ['a.pdf', PDF_BYTES],
          ['b.pdf', PDF_BYTES],
          ['c.png', PNG_BYTES],
          ['d.png', PNG_BYTES],
        ]),
      ),
      four.deps,
    )
    expect(fourResponse.status).toBe(400)
    expect(await fourResponse.json()).toEqual({ ok: false, formError: 'attachments' })
    expect(four.saved).toHaveLength(0)

    const layouts: Array<[string, FormData]> = [
      [
        'extra file part',
        form([], answers(), (fd) => {
          fd.append('file', new Blob([PDF_BYTES]), 'a.pdf')
        }),
      ],
      [
        'text attachments part',
        form([], answers(), (fd) => {
          fd.append('attachments', 'a.pdf')
        }),
      ],
      [
        'two payload parts',
        form([], answers(), (fd) => {
          fd.append('payload', '{}')
        }),
      ],
      [
        'payload not JSON',
        (() => {
          const fd = new FormData()
          fd.append('payload', '{not json')
          return fd
        })(),
      ],
    ]
    for (const [label, formData] of layouts) {
      const { deps, saved } = makeDeps()
      const response = await handleQuoteFormRequest(post(formData), deps)
      expect(response.status, label).toBe(400)
      expect(await response.json(), label).toEqual({ ok: false, formError: 'invalid' })
      expect(saved, label).toHaveLength(0)
    }
  })

  it('a renamed HTML file is refused by the server with the generic attachments message', async () => {
    const { deps, saved } = makeDeps()
    const response = await handleQuoteFormRequest(
      post(form([['drawing.pdf', new TextEncoder().encode('<html><script>x</script></html>')]])),
      deps,
    )
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({ ok: false, formError: 'attachments' })
    expect(saved).toHaveLength(0)
  })

  it('reads the client IP from X-Real-IP, then X-Forwarded-For, else one shared bucket', () => {
    expect(clientIpFromHeaders(new Headers({ 'x-real-ip': '203.0.113.9' }))).toBe('203.0.113.9')
    expect(clientIpFromHeaders(new Headers({ 'x-forwarded-for': '198.51.100.1, 10.0.0.1' }))).toBe(
      '198.51.100.1',
    )
    expect(clientIpFromHeaders(new Headers())).toBe('unknown')
  })

  it('readBodyWithinLimit returns the exact bytes under the cap', async () => {
    const read = await readBodyWithinLimit(
      new Request(URL_, { method: 'POST', body: new Uint8Array([1, 2, 3]) }),
      3,
    )
    expect(read).toEqual({ ok: true, bytes: new Uint8Array([1, 2, 3]) })
    expect(
      await readBodyWithinLimit(
        new Request(URL_, { method: 'POST', body: new Uint8Array([1, 2, 3, 4]) }),
        3,
      ),
    ).toEqual({ ok: false })
  })
})
