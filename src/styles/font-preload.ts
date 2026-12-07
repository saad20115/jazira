import 'server-only'

import path from 'node:path'

import type { SupportedLocale } from '@/i18n'

import {
  extractLocaleFontPreloadsFromCss,
  type LocaleFontPreloadMap,
  readFontPreloadManifest,
} from './font-preload-manifest'

export { extractLocaleFontPreloadsFromCss, type LocaleFontPreloadMap }

/**
 * Returns a per-locale lookup over the build-time list (audit C-05). `load` runs once per process,
 * on the first call; a missing or unreadable list is logged once and then renders no preloads (the
 * build itself refuses to produce an empty list). Nothing is scanned per request.
 */
export function createLocaleFontPreloader(
  load: () => LocaleFontPreloadMap,
): (locale: SupportedLocale) => string[] {
  let map: LocaleFontPreloadMap | null = null
  return (locale) => {
    if (map === null) {
      try {
        map = load()
      } catch (error) {
        map = { ar: [], en: [] }
        const reason = error instanceof Error ? error.message : String(error)
        console.error(
          `[font-preload] the build-time font preload list could not be read (${reason}); pages render without font preloads (audit C-05).`,
        )
      }
    }
    return map[locale]
  }
}

/**
 * Locale-specific `.woff2` font preload URLs for the active locale (`R-11`, `R-3`), from the list
 * `next build` wrote to `.next/static/aljazira-font-preloads.json` (`src/styles/font-preload-manifest.ts`).
 * Rendered by `LocaleRootLayout` after the `<head>` stylesheets so render-blocking CSS is fetched
 * first while the active locale font preloads in parallel.
 */
export const preloadLocaleFonts = createLocaleFontPreloader(() =>
  readFontPreloadManifest(path.join(/* turbopackIgnore: true */ process.cwd(), '.next')),
)
