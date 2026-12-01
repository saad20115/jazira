import type { Field } from 'payload'

import { SiteSettings } from '../globals/SiteSettings'

/**
 * P2-T10 §14 — the seed fills site settings and navigation only while they are still empty. Once
 * an admin (or an earlier seed run) has written anything there, the seed leaves them alone, in a
 * first run and in `--reseed` alike: the seed is a starting point, never an overwrite of what the
 * company typed in the dashboard.
 *
 * "Content" is text, a number (an image or a link target) or a non-empty list. A value equal to
 * the field's own default does not count (Payload writes the defaults the first time the global is
 * saved, for example when the Arabic switch is turned on), and neither do on/off switches.
 */

/** Keys that never count as content: row ids, timestamps, link kinds and default routes. */
const IGNORED_KEYS = new Set([
  'id',
  'createdAt',
  'updatedAt',
  'globalType',
  'type',
  'linkType',
  'internalRoute',
  'newTab',
])

export function hasAdminContent(value: unknown): boolean {
  if (typeof value === 'string') {
    return value.trim().length > 0
  }
  if (typeof value === 'number') {
    return Number.isFinite(value)
  }
  if (Array.isArray(value)) {
    return value.length > 0
  }
  if (typeof value === 'object' && value !== null) {
    return Object.entries(value).some(
      ([key, child]) => !IGNORED_KEYS.has(key) && hasAdminContent(child),
    )
  }
  return false
}

/** Switches the seed sets but that are not "content" (an admin decides them on their own). */
const SITE_SETTINGS_SWITCHES = new Set(['arabicEnabled', 'quoteRetentionDeleteEnabled'])

function topLevelDefaults(fields: readonly Field[]): Map<string, unknown> {
  const defaults = new Map<string, unknown>()
  for (const field of fields) {
    if ('name' in field && 'defaultValue' in field && typeof field.defaultValue !== 'function') {
      defaults.set(field.name, field.defaultValue)
    }
  }
  return defaults
}

const SITE_SETTINGS_DEFAULTS = topLevelDefaults(SiteSettings.fields)

export function isSiteSettingsFilled(doc: unknown): boolean {
  if (typeof doc !== 'object' || doc === null) {
    return false
  }
  return Object.entries(doc).some(([key, value]) => {
    if (IGNORED_KEYS.has(key) || SITE_SETTINGS_SWITCHES.has(key)) {
      return false
    }
    if (SITE_SETTINGS_DEFAULTS.has(key) && SITE_SETTINGS_DEFAULTS.get(key) === value) {
      return false
    }
    return hasAdminContent(value)
  })
}

export function isNavigationFilled(doc: unknown): boolean {
  return hasAdminContent(doc)
}
