import fs from 'node:fs'
import path from 'node:path'

import type { CollectionConfig, Field, GlobalConfig } from 'payload'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { QuoteRequests } from '../collections/QuoteRequests'
import { quoteRequestsToCsv } from '../collections/quoteRequestsCsv'
import { SiteSettings } from '../globals/SiteSettings'
import payloadConfig, { UNSAVED_CHANGES_REPORTER } from '../payload.config'
import {
  DRAFT_WHERE,
  FAILED_EMAIL_WHERE,
  quoteStatusWhere,
  quoteWindowStart,
  SCHEDULED_PUBLISH_WHERE,
  unsentEmailCutoff,
  unsentEmailWhere,
  whereToQueryString,
} from './dashboardData'
import { formatMakkahDateTime, MAKKAH_TIME_ZONE, makkahSortableDateTime } from './makkahTime'
import { QUOTE_EMAIL_STATUS_LABELS, QUOTE_STATUS_LABELS } from './quoteLabels'
import { isPastUnqueuedGrace, resendOffer, UNQUEUED_PENDING_GRACE_MS } from './quoteResend'
import { requestedServiceLabel } from './quoteServiceLabel'
import { retentionConfirmMessage, retentionSummary } from './retentionCopy'

const SRC = path.resolve(import.meta.dirname, '..')
const readSource = (relative: string): string => fs.readFileSync(path.join(SRC, relative), 'utf8')
/** The code of a source file without its comments (a comment may name what the code avoids). */
const readCode = (relative: string): string =>
  readSource(relative)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/[^\n]*/g, '$1')

/** Parses a list-view query string back into the nested object Payload's `qs` parser builds. */
function parseWhereQuery(query: string): unknown {
  const root: Record<string, unknown> = {}
  for (const [key, value] of new URLSearchParams(query)) {
    const parts = key.replace(/\]/g, '').split('[')
    let node: Record<string, unknown> = root
    parts.forEach((part, index) => {
      if (index === parts.length - 1) {
        node[part] = value
      } else {
        if (node[part] === undefined) {
          node[part] = {}
        }
        node = node[part] as Record<string, unknown>
      }
    })
  }
  return root.where
}

function fieldNamed(fields: readonly Field[], name: string): Field | undefined {
  return fields.find((field) => 'name' in field && field.name === name)
}

describe('P2-T10 §1 scheduled publishes', () => {
  it('counts only scheduled publishes still waiting (not done, not failed)', () => {
    expect(SCHEDULED_PUBLISH_WHERE).toEqual({
      and: [
        { taskSlug: { equals: 'schedulePublish' } },
        { completedAt: { exists: false } },
        { hasError: { not_equals: true } },
      ],
    })
  })

  it('the job queue stays closed to every API read', async () => {
    const config = await payloadConfig
    const jobs = config.collections.find((collection) => collection.slug === 'payload-jobs')
    expect(jobs).toBeDefined()
    const read = jobs?.access.read
    expect(typeof read).toBe('function')
    // An admin and an editor are both refused: the dashboard count does not open the collection.
    for (const role of ['admin', 'editor']) {
      const args = { req: { user: { id: 1, role } } } as unknown as Parameters<
        NonNullable<typeof read>
      >[0]
      expect(await read?.(args)).toBe(false)
    }
  })
})

describe('P2-T10 §2 drafts include published documents with newer unpublished edits', () => {
  it('reads latest versions (draft: true) instead of counting the published table', () => {
    const source = readSource('admin/dashboardData.ts')
    const readDrafts = source.slice(source.indexOf('async function readDrafts'))
    const collectionsPart = readDrafts.slice(0, readDrafts.indexOf('const globalStates'))
    expect(collectionsPart).toContain('req.payload.find(')
    expect(collectionsPart).toContain('draft: true')
    expect(collectionsPart).not.toContain('req.payload.count(')
    expect(DRAFT_WHERE).toEqual({ _status: { equals: 'draft' } })
  })
})

describe('P2-T10 §3 card numbers and their links use the same filter', () => {
  const now = new Date('2026-11-20T09:00:00.000Z')
  const since = quoteWindowStart(now)

  it('a status link opens the list with the status and the same seven-day window', () => {
    for (const status of ['new', 'contacted', 'quoted'] as const) {
      const where = quoteStatusWhere(status, since)
      expect(where).toEqual({
        status: { equals: status },
        createdAt: { greater_than_equal: '2026-11-13T09:00:00.000Z' },
      })
      expect(parseWhereQuery(whereToQueryString(where))).toEqual(where)
    }
  })

  it('the failed, not-sent and drafts links carry exactly their counted filter', () => {
    const before = unsentEmailCutoff(now)
    expect(before).toBe(new Date(now.getTime() - UNQUEUED_PENDING_GRACE_MS).toISOString())
    for (const where of [FAILED_EMAIL_WHERE, unsentEmailWhere(before), DRAFT_WHERE]) {
      expect(parseWhereQuery(whereToQueryString(where))).toEqual(where)
    }
  })

  it('the dashboard builds every quote and draft link from those filters', () => {
    const source = readSource('admin/AdminDashboard.tsx')
    expect(source).toContain('quoteListWhere(quoteStatusWhere(status, quoteSince))')
    expect(source).toContain('quoteListWhere(FAILED_EMAIL_WHERE)')
    expect(source).toContain('whereToQueryString(DRAFT_WHERE)')
    expect(source).not.toMatch(/\?where\[status\]\[equals\]=\$\{status\}/)
  })
})

describe('P2-T10 §4 Makkah time', () => {
  // The machine running the tests may itself be set to Makkah time; run as a UTC server would.
  let savedTz: string | undefined
  beforeAll(() => {
    savedTz = process.env.TZ
    process.env.TZ = 'UTC'
  })
  afterAll(() => {
    if (savedTz === undefined) {
      delete process.env.TZ
    } else {
      process.env.TZ = savedTz
    }
  })

  it('the test runs in a zone other than Makkah', () => {
    expect(new Date('2026-11-12T22:30:00.000Z').getHours()).toBe(22)
  })

  it('shows a late-evening UTC time on the next Makkah day, whatever the server zone', () => {
    expect(MAKKAH_TIME_ZONE).toBe('Asia/Riyadh')
    const lateUtc = '2026-11-12T22:30:00.000Z' // 01:30 on 13 November in Makkah (UTC+3)
    expect(formatMakkahDateTime(lateUtc, 'en')).toBe('13 Nov 2026, 01:30')
    expect(makkahSortableDateTime(lateUtc)).toBe('2026-11-13 01:30')
    expect(formatMakkahDateTime(lateUtc, 'ar')).toContain('١٣')
    expect(formatMakkahDateTime(lateUtc, 'ar')).toContain('١:٣٠')
  })

  it('the dashboard, the CSV and the list column use Makkah time', () => {
    expect(readSource('admin/AdminDashboard.tsx')).toContain('formatMakkahDateTime(iso, language)')
    const csv = quoteRequestsToCsv(
      [
        {
          id: 1,
          createdAt: '2026-11-12T22:30:00.000Z',
          name: 'A',
          email: 'a@example.test',
          phone: '+966573534185',
        },
      ],
      'en',
    )
    expect(csv).toContain('"2026-11-13 01:30 +03:00"')
    const createdAt = fieldNamed(QuoteRequests.fields, 'createdAt')
    expect(createdAt && 'admin' in createdAt ? createdAt.admin?.components : undefined).toEqual({
      Cell: '/components/admin/MakkahDateCell#MakkahDateCell',
    })
  })
})

describe('P2-T10 §5 "Requested Service" shows the submitted service', () => {
  it('shows serviceTitle when no service document is linked', () => {
    expect(requestedServiceLabel(null, { serviceTitle: 'HVAC, Fire fighting' })).toBe(
      'HVAC, Fire fighting',
    )
    expect(requestedServiceLabel(undefined, { serviceTitle: '  ' })).toBe('')
    expect(requestedServiceLabel({ id: 3, title: 'MEP Works' }, {})).toBe('MEP Works')
  })

  it('the service column uses that cell', () => {
    const service = fieldNamed(QuoteRequests.fields, 'service')
    expect(service && 'admin' in service ? service.admin?.components : undefined).toEqual({
      Cell: '/components/admin/QuoteServiceCell#QuoteServiceCell',
    })
    expect(QuoteRequests.admin?.defaultColumns).toContain('service')
  })
})

describe('P2-T10 §6 unsaved edits are not lost silently', () => {
  it('the resend button never reloads the page (a reload replaces the form state)', () => {
    const source = readCode('components/admin/ResendNotificationButton.tsx')
    expect(source).not.toContain('router.refresh')
    expect(source).not.toContain('useRouter')
    expect(source).toContain("setEmailStatus('pending', true)")
  })

  it('the language switch asks first when a form holds unsaved changes', () => {
    const source = readSource('components/admin/AdminLanguageToggle.tsx')
    const guard = source.indexOf('mayLeaveUnsaved(')
    const switchCall = source.indexOf('switchLanguage(target)')
    expect(guard).toBeGreaterThan(-1)
    expect(switchCall).toBeGreaterThan(guard)
  })

  it('every collection and global edit form renders the unsaved-changes reporter', async () => {
    const config = await payloadConfig
    const internal = new Set([
      'payload-jobs',
      'payload-locked-documents',
      'payload-preferences',
      'payload-migrations',
      'payload-kv',
      'payload-jobs-stats',
    ])
    const missing: string[] = []
    for (const collection of config.collections as CollectionConfig[]) {
      if (internal.has(collection.slug)) {
        continue
      }
      const list = collection.admin?.components?.edit?.beforeDocumentControls ?? []
      if (!list.includes(UNSAVED_CHANGES_REPORTER)) {
        missing.push(collection.slug)
      }
    }
    for (const global of config.globals as GlobalConfig[]) {
      if (internal.has(global.slug)) {
        continue
      }
      const list = global.admin?.components?.elements?.beforeDocumentControls ?? []
      if (!list.includes(UNSAVED_CHANGES_REPORTER)) {
        missing.push(global.slug)
      }
    }
    expect(missing).toEqual([])
  })
})

describe('P2-T10 §9 resend offer', () => {
  const now = new Date('2026-11-20T09:00:00.000Z')
  const minutesAgo = (minutes: number): string =>
    new Date(now.getTime() - minutes * 60_000).toISOString()

  it('offers a resend for a failed e-mail, and for one pending past the grace margin', () => {
    expect(resendOffer('failed', minutesAgo(1), now)).toBe('failed')
    expect(resendOffer('pending', minutesAgo(30), now)).toBe('never-queued')
    expect(resendOffer('pending', minutesAgo(1), now)).toBeNull()
    expect(resendOffer('sent', minutesAgo(30), now)).toBeNull()
    expect(isPastUnqueuedGrace(undefined, now)).toBe(false)
  })
})

describe('P2-T10 §13 retention switch', () => {
  it('says how many requests would be deleted and asks before turning on', () => {
    expect(retentionSummary(12, 'en')).toContain('12 requests are older than 24 months')
    expect(retentionSummary(12, 'ar')).toContain('12')
    expect(retentionSummary(0, 'en')).toContain('deletes nothing')
    expect(retentionConfirmMessage(1234, 'en')).toContain('1,234 quote requests')
    expect(retentionConfirmMessage(1234, 'en')).toContain('cannot be brought back')
    expect(retentionConfirmMessage(null, 'ar')).toContain('تعذّر حساب عددها')
  })

  it('the site-settings switch uses the confirming field', () => {
    const field = fieldNamed(SiteSettings.fields, 'quoteRetentionDeleteEnabled')
    expect(field && 'admin' in field ? field.admin?.components : undefined).toEqual({
      Field: '/components/admin/RetentionSwitchField#RetentionSwitchField',
    })
    const component = readSource('components/admin/RetentionSwitchField.tsx')
    expect(component).toContain('window.confirm(retentionConfirmMessage(count, language))')
    expect(component).toContain('/quote-requests/retention-preview')
  })
})

describe('P2-T10 §15 one wording per status, no technical jargon', () => {
  it('the status options, the CSV and the dashboard share one wording per status', () => {
    const status = fieldNamed(QuoteRequests.fields, 'status')
    const options = status && status.type === 'select' ? status.options : []
    for (const option of options) {
      if (typeof option === 'string') {
        throw new Error('status options must be labelled')
      }
      const key = option.value as keyof typeof QUOTE_STATUS_LABELS
      expect(option.label).toEqual(QUOTE_STATUS_LABELS[key])
      for (const language of ['ar', 'en'] as const) {
        const csv = quoteRequestsToCsv(
          [
            {
              id: 1,
              createdAt: '2026-11-12T10:00:00.000Z',
              status: key,
              name: 'A',
              email: 'a@example.test',
              phone: '+966573534185',
            },
          ],
          language,
        )
        expect(csv).toContain(`"${QUOTE_STATUS_LABELS[key][language]}"`)
      }
    }
    const emailStatus = fieldNamed(QuoteRequests.fields, 'emailStatus')
    const emailOptions = emailStatus && emailStatus.type === 'select' ? emailStatus.options : []
    for (const option of emailOptions) {
      if (typeof option === 'string') {
        throw new Error('e-mail status options must be labelled')
      }
      expect(option.label).toEqual(
        QUOTE_EMAIL_STATUS_LABELS[option.value as keyof typeof QUOTE_EMAIL_STATUS_LABELS],
      )
    }
  })

  it('no screen keeps its own Arabic status wording', () => {
    // Each status word lives in src/admin/quoteLabels.ts only; these are the wordings the screens
    // used before (one per screen), which must not come back.
    const formerVariants = ['أُرسل العرض', 'غير مرغوب (Spam)']
    for (const file of [
      'admin/AdminDashboard.tsx',
      'collections/QuoteRequests.ts',
      'collections/quoteRequestsCsv.ts',
      'components/admin/QuoteStatusPillCell.tsx',
      'components/admin/EmailStatusPillCell.tsx',
      'components/admin/QuoteRequestsFilterBar.tsx',
    ]) {
      const source = readSource(file)
      for (const variant of formerVariants) {
        expect(source, `${file} contains "${variant}"`).not.toContain(variant)
      }
    }
    for (const file of [
      'components/admin/QuoteStatusPillCell.tsx',
      'components/admin/EmailStatusPillCell.tsx',
    ]) {
      expect(readSource(file), file).not.toMatch(/[؀-ۿ]/)
    }
  })

  it('no quote-request label, description or option uses technical jargon', () => {
    const jargon =
      /SHA|hash|User-Agent|\bIP\b|Locale|\((?:ar|en)\)|PDPL|Spam\)|Snapshot|Sanitized|server-side|\bAPI\b|\(([A-Z]\d+|[A-Z]-\d+)\)|—\s*[A-Z]\d\)|\b(?:R|Q|D|Z|I)-?\d\b/
    const offenders: string[] = []
    const check = (where: string, value: unknown): void => {
      if (typeof value === 'string' && jargon.test(value)) {
        offenders.push(`${where}: ${value}`)
      } else if (typeof value === 'object' && value !== null) {
        for (const [language, text] of Object.entries(value)) {
          if (typeof text === 'string' && jargon.test(text)) {
            offenders.push(`${where} (${language}): ${text}`)
          }
        }
      }
    }
    check('quote-requests description', QuoteRequests.admin?.description)
    for (const field of QuoteRequests.fields) {
      if (!('name' in field)) {
        continue
      }
      check(`${field.name} label`, 'label' in field ? field.label : undefined)
      check(
        `${field.name} description`,
        'admin' in field
          ? (field.admin as { description?: unknown } | undefined)?.description
          : undefined,
      )
      if (field.type === 'select') {
        for (const option of field.options) {
          check(`${field.name} option`, typeof option === 'string' ? option : option.label)
        }
      }
    }
    const retention = fieldNamed(SiteSettings.fields, 'quoteRetentionDeleteEnabled')
    check('retention label', retention && 'label' in retention ? retention.label : undefined)
    check(
      'retention description',
      retention && 'admin' in retention
        ? (retention.admin as { description?: unknown } | undefined)?.description
        : undefined,
    )
    expect(offenders).toEqual([])
  })
})
