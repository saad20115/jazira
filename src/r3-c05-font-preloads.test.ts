import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

vi.mock('server-only', () => ({}))

import { createLocaleFontPreloader } from '@/styles/font-preload'
import {
  FONT_PRELOAD_MANIFEST_FILE,
  readFontPreloadManifest,
  writeFontPreloadManifest,
} from '@/styles/font-preload-manifest'

/**
 * R-3 / audit C-05: the per-locale font preload list is produced once at build time from the built
 * CSS and written next to the build output; the render path only reads that list (once per
 * process) and never scans `.next/static` per request. An empty list fails the build.
 */
const BUILT_CSS = `
@font-face{font-family:Noto Kufi Arabic;font-style:normal;font-weight:400;font-display:swap;src:url(../media/kufi-ar.s.woff2) format("woff2");unicode-range:U+6??,U+750-77F,U+200C-200E}
@font-face{font-family:Poppins;font-style:normal;font-weight:500;font-display:swap;src:url(../media/poppins-500.s.woff2) format("woff2");unicode-range:U+??,U+131}
@font-face{font-family:Noto Kufi Arabic;font-style:normal;font-weight:400;font-display:swap;src:url(../media/kufi-latin.woff2) format("woff2");unicode-range:U+0000-00FF}
@font-face{font-family:Poppins;font-style:normal;font-weight:400;font-display:swap;src:url(../media/poppins-400.s.woff2) format("woff2");unicode-range:U+0000-00FF,U+0131}
@font-face{font-family:Poppins;font-style:normal;font-weight:700;font-display:swap;src:url(../media/poppins-700.s.woff2) format("woff2");unicode-range:U+0000-00FF,U+0131}
@font-face{font-family:Poppins;font-style:italic;font-weight:400;font-display:swap;src:url(../media/poppins-italic.woff2) format("woff2");unicode-range:U+0000-00FF}
`

const tempDirs: string[] = []

function makeDistDir(cssFiles: Record<string, string>): string {
  const distDir = fs.mkdtempSync(path.join(os.tmpdir(), 'r3-c05-'))
  tempDirs.push(distDir)
  const chunksDir = path.join(distDir, 'static', 'chunks')
  fs.mkdirSync(chunksDir, { recursive: true })
  for (const [name, content] of Object.entries(cssFiles)) {
    fs.writeFileSync(path.join(chunksDir, name), content)
  }
  return distDir
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

describe('R-3 C-05 — font preloads come from a build-time list', () => {
  it('the build step writes the per-locale list from the built CSS into the build output', () => {
    const distDir = makeDistDir({
      'a.css': BUILT_CSS,
      'b.css': '.x{color:red}',
      'c.js': BUILT_CSS,
    })
    const written = writeFontPreloadManifest(distDir)
    expect(written).toEqual({
      ar: ['/_next/static/media/kufi-ar.s.woff2'],
      en: ['/_next/static/media/poppins-400.s.woff2', '/_next/static/media/poppins-700.s.woff2'],
    })
    // Inside `static/`, which every standalone deploy copies next to `server.js`.
    expect(fs.existsSync(path.join(distDir, 'static', FONT_PRELOAD_MANIFEST_FILE))).toBe(true)
    expect(fs.existsSync(path.join(distDir, FONT_PRELOAD_MANIFEST_FILE))).toBe(false)
    expect(readFontPreloadManifest(distDir)).toEqual(written)
  })

  it('the build step fails when either locale list would be empty', () => {
    expect(() => writeFontPreloadManifest(makeDistDir({ 'a.css': '.x{color:red}' }))).toThrow()
    const onlyLatin = BUILT_CSS.split('\n')
      .filter((line) => !line.includes('kufi-ar'))
      .join('\n')
    expect(() => writeFontPreloadManifest(makeDistDir({ 'a.css': onlyLatin }))).toThrow()
  })

  it('the render path reads the build list once per process, also when it is missing', () => {
    const load = vi.fn(() => ({ ar: ['/_next/static/media/a.woff2'], en: ['/b.woff2'] }))
    const preload = createLocaleFontPreloader(load)
    for (let i = 0; i < 5; i += 1) {
      expect(preload('ar')).toEqual(['/_next/static/media/a.woff2'])
      expect(preload('en')).toEqual(['/b.woff2'])
    }
    expect(load).toHaveBeenCalledTimes(1)

    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    const failingLoad = vi.fn(() => {
      throw new Error('no build list')
    })
    const preloadMissing = createLocaleFontPreloader(failingLoad)
    for (let i = 0; i < 5; i += 1) {
      expect(preloadMissing('ar')).toEqual([])
    }
    expect(failingLoad).toHaveBeenCalledTimes(1)
    expect(errors).toHaveBeenCalledTimes(1)
    errors.mockRestore()
  })

  it('the request-time module no longer scans the build directory', () => {
    const source = fs.readFileSync(
      path.resolve(process.cwd(), 'src', 'styles', 'font-preload.ts'),
      'utf8',
    )
    expect(source).not.toMatch(/readdirSync|static\/chunks/)
  })

  it('next.config runs the build step after the production compile', async () => {
    const { default: nextConfig } = await import('../next.config')
    const afterCompile = nextConfig.compiler?.runAfterProductionCompile
    if (typeof afterCompile !== 'function') {
      throw new Error('next.config has no compiler.runAfterProductionCompile')
    }
    // V-R3-2: the hook itself must write the list into the build output it is given.
    const distDir = makeDistDir({ 'a.css': BUILT_CSS })
    await afterCompile({ distDir, projectDir: process.cwd() })
    expect(readFontPreloadManifest(distDir)).toEqual({
      ar: ['/_next/static/media/kufi-ar.s.woff2'],
      en: ['/_next/static/media/poppins-400.s.woff2', '/_next/static/media/poppins-700.s.woff2'],
    })
    // and it fails the build when the CSS yields no list.
    await expect(
      Promise.resolve().then(() =>
        afterCompile({
          distDir: makeDistDir({ 'a.css': '.x{color:red}' }),
          projectDir: process.cwd(),
        }),
      ),
    ).rejects.toThrow()
  })
})
