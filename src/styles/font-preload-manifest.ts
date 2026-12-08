import fs from 'node:fs'
import path from 'node:path'

/**
 * Build-time font preload list (audit C-05, `R-11`, P3-T1 `R-3`).
 *
 * `next.config.ts` runs `writeFontPreloadManifest()` from `compiler.runAfterProductionCompile`, once
 * per `next build`, after the CSS is emitted. It reads the built `@font-face` rules and writes the
 * per-locale `.woff2` list to `<distDir>/static/aljazira-font-preloads.json`. The render path only reads
 * that file (`src/styles/font-preload.ts`), once per process. An empty list for either locale fails the
 * build, because a silent empty list would bring back the Arabic layout shift (P3-T1 `R-3`).
 *
 * This module has no `server-only` import because `next.config.ts` loads it outside React.
 */
export interface LocaleFontPreloadMap {
  ar: string[]
  en: string[]
}

export const FONT_PRELOAD_MANIFEST_FILE = 'aljazira-font-preloads.json'

/**
 * Where the list lives: `<distDir>/static/`. `output: 'standalone'` does not trace files written after
 * compile (Turbopack ignores `outputFileTracingIncludes`), but every standalone deploy must copy
 * `.next/static` next to `server.js` anyway (Next docs, "output"), so the list travels with it. The
 * file is public under `/_next/static/`; it only names font files the public CSS already names.
 */
export function fontPreloadManifestPath(distDir: string): string {
  return path.join(distDir, 'static', FONT_PRELOAD_MANIFEST_FILE)
}

const FONT_HREF_PATTERN = /^\/_next\/static\/media\/[^/?#]+\.woff2$/

/**
 * Extracts locale-specific `.woff2` font preload URLs from built `@font-face` CSS rules (`R-11`):
 * - `ar`: `Noto Kufi Arabic` normal style, every weight, in the Arabic unicode range (`U+6??` / `U+0600`)
 * - `en`: `Poppins` normal style, weights `400` and `700` only, in the Latin unicode range (`U+??` / `U+0000`)
 */
export function extractLocaleFontPreloadsFromCss(cssContent: string): LocaleFontPreloadMap {
  const arSet = new Set<string>()
  const enSet = new Set<string>()

  const fontFaceBlocks = cssContent.match(/@font-face\s*\{[^}]+\}/g) ?? []
  for (const block of fontFaceBlocks) {
    if (!/font-style\s*:\s*normal/i.test(block)) {
      continue
    }
    const urlMatch = block.match(
      /url\((?:['"]?)(?:\.\.\/media\/|\/_next\/static\/media\/)([^)'"]+\.woff2)(?:['"]?)\)/i,
    )
    if (!urlMatch || !urlMatch[1]) {
      continue
    }
    const href = `/_next/static/media/${urlMatch[1]}`

    if (/font-family\s*:\s*['"]?Noto Kufi Arabic['"]?(?:[;}]|$)/i.test(block)) {
      if (/unicode-range\s*:[^;]*(?:U\+6\?\?|U\+0600)/i.test(block)) {
        arSet.add(href)
      }
    } else if (/font-family\s*:\s*['"]?Poppins['"]?(?:[;}]|$)/i.test(block)) {
      if (
        /unicode-range\s*:[^;]*(?:U\+\?\?|U\+0000)/i.test(block) &&
        (!/font-weight\s*:/i.test(block) || /font-weight\s*:\s*(?:400|700)\b/i.test(block))
      ) {
        enSet.add(href)
      }
    }
  }

  return {
    ar: [...arSet],
    en: [...enSet],
  }
}

/** Reads every built CSS file in `chunksDir` (not recursive) and merges the per-locale lists. */
export function collectLocaleFontPreloads(chunksDir: string): LocaleFontPreloadMap {
  const arSet = new Set<string>()
  const enSet = new Set<string>()
  for (const entry of fs.readdirSync(chunksDir)) {
    if (!entry.endsWith('.css')) {
      continue
    }
    const extracted = extractLocaleFontPreloadsFromCss(
      fs.readFileSync(path.join(chunksDir, entry), 'utf8'),
    )
    for (const href of extracted.ar) {
      arSet.add(href)
    }
    for (const href of extracted.en) {
      enSet.add(href)
    }
  }
  return { ar: [...arSet], en: [...enSet] }
}

/**
 * Build step: writes `<distDir>/static/aljazira-font-preloads.json` from `<distDir>/static/chunks/*.css`.
 * Throws (and so fails `next build`) when either locale would have no font to preload.
 */
export function writeFontPreloadManifest(distDir: string): LocaleFontPreloadMap {
  const chunksDir = path.join(distDir, 'static', 'chunks')
  const map = collectLocaleFontPreloads(chunksDir)
  const emptyLocales = (['ar', 'en'] as const).filter((locale) => map[locale].length === 0)
  if (emptyLocales.length > 0) {
    throw new Error(
      `font preloads (audit C-05): the built CSS in ${chunksDir} gives no font to preload for ${emptyLocales.join(' and ')}; refusing to build without the font preloads (P3-T1 R-3).`,
    )
  }
  fs.writeFileSync(fontPreloadManifestPath(distDir), `${JSON.stringify(map, null, 2)}\n`)
  return map
}

function isFontHrefList(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.every((href) => typeof href === 'string' && FONT_HREF_PATTERN.test(href))
  )
}

/** Reads and checks the list written by `writeFontPreloadManifest`. Throws when it is missing or malformed. */
export function readFontPreloadManifest(distDir: string): LocaleFontPreloadMap {
  const parsed: unknown = JSON.parse(fs.readFileSync(fontPreloadManifestPath(distDir), 'utf8'))
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error(`font preloads: ${FONT_PRELOAD_MANIFEST_FILE} is not an object`)
  }
  const { ar, en } = parsed as { ar?: unknown; en?: unknown }
  if (!isFontHrefList(ar) || !isFontHrefList(en)) {
    throw new Error(`font preloads: ${FONT_PRELOAD_MANIFEST_FILE} has an unexpected shape`)
  }
  return { ar, en }
}
