import fs from 'node:fs'
import path from 'node:path'

import type { Field } from 'payload'
import { describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import payloadConfig from '../payload.config'

/**
 * P2-T7 §1 — "No English-only label left in the Arabic admin". Walks every collection and global
 * the staff can open and lists each label, group, option or description that has no Arabic text.
 */
type Labelled =
  Record<string, unknown> | string | undefined | false | null | ((...a: never[]) => unknown)

function missingArabic(value: Labelled): boolean {
  if (typeof value === 'function') {
    return false
  }
  // `label: false` shows no label at all (a group inside a labelled collapsible).
  if (value === false) {
    return false
  }
  if (value === undefined || value === null) {
    return true
  }
  if (typeof value === 'string') {
    return true
  }
  return typeof value.ar !== 'string' || value.ar.trim().length === 0
}

function walk(fields: readonly Field[], path: string, out: string[]): void {
  for (const field of fields) {
    const name = 'name' in field ? field.name : field.type
    const here = `${path}.${name}`
    // Not shown to staff: hidden fields, and Payload's own internals (`admin.disabled`, e.g. sessions).
    const admin =
      'admin' in field
        ? (field.admin as { disabled?: boolean; hidden?: boolean } | undefined)
        : undefined
    const hidden = admin?.hidden === true || admin?.disabled === true
    if (field.type === 'ui' || ('hidden' in field && field.hidden) || hidden) {
      continue
    }
    if ('name' in field && missingArabic(field.label)) {
      out.push(`${here} (label)`)
    }
    if ((field.type === 'select' || field.type === 'radio') && Array.isArray(field.options)) {
      for (const option of field.options) {
        if (typeof option === 'string' || missingArabic(option.label as Labelled)) {
          out.push(`${here} option ${typeof option === 'string' ? option : option.value}`)
        }
      }
    }
    if (field.type === 'tabs') {
      for (const tab of field.tabs) {
        if (missingArabic(tab.label)) {
          out.push(`${here} tab ${'name' in tab && tab.name ? tab.name : '?'}`)
        }
        walk(tab.fields, here, out)
      }
    } else if (field.type === 'blocks') {
      for (const block of field.blocks) {
        walk(block.fields, `${here}.${block.slug}`, out)
      }
    } else if ('fields' in field) {
      if ((field.type === 'collapsible' || field.type === 'group') && missingArabic(field.label)) {
        out.push(`${here} (${field.type} label)`)
      }
      walk(field.fields, here, out)
    }
  }
}

describe('P2-T7 §1 Arabic labels', () => {
  it('every collection, global, field and option the staff see has an Arabic label', async () => {
    const config = await payloadConfig
    const offenders: string[] = []
    const internal = new Set([
      'payload-jobs',
      'payload-locked-documents',
      'payload-preferences',
      'payload-migrations',
      'payload-kv',
      'payload-jobs-stats',
    ])
    for (const collection of config.collections) {
      if (internal.has(collection.slug) || collection.admin.hidden === true) {
        continue
      }
      if (missingArabic(collection.labels.plural) || missingArabic(collection.labels.singular)) {
        offenders.push(`${collection.slug} (collection label)`)
      }
      if (missingArabic(collection.admin.group)) {
        offenders.push(`${collection.slug} (group)`)
      }
      walk(collection.fields, collection.slug, offenders)
    }
    for (const global of config.globals) {
      if (internal.has(global.slug)) {
        continue
      }
      if (missingArabic(global.label)) {
        offenders.push(`${global.slug} (global label)`)
      }
      if (missingArabic(global.admin.group)) {
        offenders.push(`${global.slug} (group)`)
      }
      walk(global.fields, global.slug, offenders)
    }
    expect(offenders).toEqual([])
  })

  // P27-2: a field hidden in the edit form can still be a list column ("MIME Type").
  it('every list column of every collection has an Arabic label', async () => {
    const config = await payloadConfig
    const offenders: string[] = []
    for (const collection of config.collections) {
      if (collection.admin.hidden === true) {
        continue
      }
      for (const column of collection.admin.defaultColumns ?? []) {
        const field = collection.fields.find((f) => 'name' in f && f.name === column)
        if (field && 'name' in field && missingArabic(field.label)) {
          offenders.push(`${collection.slug}.${column} (list column)`)
        }
      }
    }
    expect(offenders).toEqual([])
  })

  // P27-2: Payload's own control texts ("Toggle block") are not field labels, so the walk above
  // cannot see them. Check the Arabic admin strings Payload will actually use, with our overrides.
  it("every Arabic admin string Payload shows is Arabic, Payload's own texts included", async () => {
    const config = await payloadConfig
    const { ar } = await import('@payloadcms/translations/languages/ar')
    const overrides = (config.i18n.translations as Record<string, unknown> | undefined)?.ar as
      Record<string, Record<string, unknown>> | undefined
    const offenders: string[] = []
    for (const [namespace, strings] of Object.entries(ar.translations)) {
      for (const [key, value] of Object.entries(strings as Record<string, unknown>)) {
        const effective = overrides?.[namespace]?.[key] ?? value
        if (
          typeof effective === 'string' &&
          !/[؀-ۿ]/.test(effective) &&
          /[A-Za-z]{3,}/.test(effective)
        ) {
          offenders.push(`${namespace}.${key} = ${effective}`)
        }
      }
    }
    expect(offenders).toEqual([])
  })
})

/**
 * P2-T10 §15 — no English inside an Arabic label. Every Arabic label, description and option the
 * staff see is checked for Latin letters (an English word in brackets, "Slug", "SEO", "URL",
 * "SHA", a file format…). Brand or product names with no Arabic form may stay, but only when
 * listed here, each with the reason. None is needed today.
 */
const LATIN_ALLOWED_IN_ARABIC: readonly { text: string; reason: string }[] = []

type Bilingual = { ar?: unknown }

function arabicText(value: unknown): string | null {
  if (typeof value !== 'object' || value === null) {
    return null
  }
  const ar = (value as Bilingual).ar
  return typeof ar === 'string' ? ar : null
}

function latinOutsideAllowList(text: string): boolean {
  let rest = text
  for (const allowed of LATIN_ALLOWED_IN_ARABIC) {
    rest = rest.split(allowed.text).join('')
  }
  return /[A-Za-z]/.test(rest)
}

function collectArabicTexts(fields: readonly Field[], path: string, out: [string, string][]): void {
  const add = (where: string, value: unknown): void => {
    const text = arabicText(value)
    if (text !== null) {
      out.push([where, text])
    }
  }
  for (const field of fields) {
    const name = 'name' in field ? field.name : field.type
    const here = `${path}.${name}`
    if ('label' in field) {
      add(`${here} (label)`, field.label)
    }
    if ('admin' in field && field.admin && 'description' in field.admin) {
      add(`${here} (description)`, (field.admin as { description?: unknown }).description)
    }
    if ((field.type === 'select' || field.type === 'radio') && Array.isArray(field.options)) {
      for (const option of field.options) {
        if (typeof option !== 'string') {
          add(`${here} option ${option.value}`, option.label)
        }
      }
    }
    if (field.type === 'tabs') {
      for (const tab of field.tabs) {
        add(`${here} tab`, tab.label)
        add(`${here} tab (description)`, tab.admin?.description)
        collectArabicTexts(tab.fields, here, out)
      }
    } else if (field.type === 'blocks') {
      for (const block of field.blocks) {
        add(`${here}.${block.slug} (block label)`, block.labels?.singular)
        add(`${here}.${block.slug} (block labels)`, block.labels?.plural)
        collectArabicTexts(block.fields, `${here}.${block.slug}`, out)
      }
    } else if ('fields' in field) {
      collectArabicTexts(field.fields, here, out)
    }
  }
}

describe('P2-T10 §15 no English inside Arabic labels; one wording per publishing state', () => {
  it('no Arabic label, description or option of any collection or global holds Latin letters', async () => {
    const config = await payloadConfig
    const texts: [string, string][] = []
    for (const collection of config.collections) {
      const prefix = collection.slug
      for (const [where, value] of [
        ['(plural)', collection.labels.plural],
        ['(singular)', collection.labels.singular],
        ['(group)', collection.admin.group],
        ['(description)', collection.admin.description],
      ] as const) {
        const text = arabicText(value)
        if (text !== null) {
          texts.push([`${prefix} ${where}`, text])
        }
      }
      collectArabicTexts(collection.fields, prefix, texts)
    }
    for (const global of config.globals) {
      for (const [where, value] of [
        ['(label)', global.label],
        ['(group)', global.admin.group],
        ['(description)', global.admin.description],
      ] as const) {
        const text = arabicText(value)
        if (text !== null) {
          texts.push([`${global.slug} ${where}`, text])
        }
      }
      collectArabicTexts(global.fields, global.slug, texts)
    }
    // The walk does reach the labels (a guard against an empty, always-passing scan).
    expect(texts.length).toBeGreaterThan(100)
    const offenders = texts
      .filter(([, text]) => latinOutsideAllowList(text))
      .map(([where, text]) => `${where}: ${text}`)
    expect(offenders).toEqual([])
  })

  it("Payload's Arabic publishing-state words match the dashboard's", async () => {
    const config = await payloadConfig
    const { ar } = await import('@payloadcms/translations/languages/ar')
    const overrides = (
      (config.i18n.translations as Record<string, unknown> | undefined)?.ar as
        Record<string, Record<string, unknown>> | undefined
    )?.version
    const effective = (key: string): string => {
      const own = overrides?.[key]
      const payloadOwn = (ar.translations.version as Record<string, unknown>)[key]
      return typeof own === 'string' ? own : typeof payloadOwn === 'string' ? payloadOwn : ''
    }
    expect(effective('draft')).toBe('مسودة')
    expect(effective('published')).toBe('منشور')
    expect(effective('unpublished')).toBe('غير منشور')
    // Published with newer unpublished edits: the list (draftHasPublishedVersion) and the edit view
    // (changed) show the same state, so they must use the same words.
    expect(effective('draftHasPublishedVersion')).toBe(effective('changed'))
    expect(effective('changed')).toBe('منشور، وفيه تعديلات لم تُنشر بعد')
    // One spelling of "draft" and one word for "published" in every publishing-state string.
    for (const key of [
      'draft',
      'published',
      'changed',
      'unpublished',
      'currentDraft',
      'currentlyPublished',
      'currentPublishedVersion',
      'draftHasPublishedVersion',
      'previouslyDraft',
      'previouslyPublished',
      'saveDraft',
    ]) {
      expect(effective(key), key).not.toMatch(/مسودّة|تمّ النّشر|نشر حاليا|نشر سابقا/)
    }
    const dashboard = fs.readFileSync(path.join(import.meta.dirname, 'AdminDashboard.tsx'), 'utf8')
    expect(dashboard).toContain("drafts: 'مسودات تنتظر النشر'")
    expect(dashboard).not.toContain('مسودّة')
  })
})
