import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

import { writeFontPreloadManifest } from './src/styles/font-preload-manifest'

const __filename = fileURLToPath(import.meta.url)
const dirname = path.dirname(__filename)

interface WebpackConfigWithResolve {
  resolve: {
    extensionAlias?: Record<string, string[]>
  }
  watchOptions?: {
    ignored?: string[] | RegExp
  }
}

const baseSecurityHeaders = [
  {
    key: 'X-Content-Type-Options',
    value: 'nosniff',
  },
  {
    key: 'Referrer-Policy',
    value: 'strict-origin-when-cross-origin',
  },
  {
    key: 'X-Frame-Options',
    value: 'SAMEORIGIN',
  },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(), geolocation=(), payment=()',
  },
  {
    key: 'Cross-Origin-Opener-Policy',
    value: 'same-origin',
  },
]

const nextConfig: NextConfig = {
  output: 'standalone',
  poweredByHeader: false,
  experimental: {
    globalNotFound: true,
    // R-3 / V-R3-1: the data cache stays in memory (an LRU bounded by `cacheMaxMemorySize`). The CMS
    // cache keys carry per-tag epochs (src/lib/cms/tags.ts), so each save leaves the earlier
    // keys unused; on disk those files would pile up until restart, in memory the LRU drops them.
    isrFlushToDisk: false,
  },
  outputFileTracingExcludes: {
    '*': ['./media/**', './videos/**', './quote-attachments/**', './storage/**'],
  },
  // Audit C-05: the per-locale font preload list is written once per build, after the CSS is
  // emitted, into `.next/static/` (copied with the static files in a standalone deploy) and read by
  // the layout at run time (`src/styles/font-preload.ts`).
  compiler: {
    runAfterProductionCompile: ({ distDir }) => {
      writeFontPreloadManifest(distDir)
      return Promise.resolve()
    },
  },
  images: {
    remotePatterns: [],
    localPatterns: [
      {
        pathname: '/api/media/file/**',
      },
      {
        pathname: '/images/**',
      },
      {
        pathname: '/brand/**',
      },
    ],
  },
  headers() {
    return Promise.resolve([
      {
        source: '/:path*',
        headers: baseSecurityHeaders,
      },
      {
        // Security H3b (P3-T5): the KTX2 transcoding worker, and only it, gets its own CSP. The
        // proxy skips /systems/, so this is the only CSP on that response.
        source: '/systems/:release/basis/ktx2-worker.js',
        headers: [
          {
            key: 'Content-Security-Policy',
            value:
              "default-src 'none'; script-src 'self' 'unsafe-eval' 'wasm-unsafe-eval'; connect-src 'self'",
          },
          {
            key: 'Cross-Origin-Resource-Policy',
            value: 'same-origin',
          },
        ],
      },
      {
        source: '/admin',
        headers: [
          {
            key: 'X-Robots-Tag',
            value: 'noindex',
          },
        ],
      },
      {
        source: '/admin/:path*',
        headers: [
          {
            key: 'X-Robots-Tag',
            value: 'noindex',
          },
        ],
      },
      {
        source: '/api/:collection(media|videos)/file/:path*',
        headers: [
          {
            key: 'Content-Security-Policy',
            value: "default-src 'none'; sandbox",
          },
          {
            key: 'X-Content-Type-Options',
            value: 'nosniff',
          },
        ],
      },
    ])
  },
  webpack: (webpackConfig: WebpackConfigWithResolve) => {
    webpackConfig.resolve.extensionAlias = {
      '.cjs': ['.cts', '.cjs'],
      '.js': ['.ts', '.tsx', '.js', '.jsx'],
      '.mjs': ['.mts', '.mjs'],
    }
    webpackConfig.watchOptions = {
      ...webpackConfig.watchOptions,
      ignored: [
        '**/node_modules/**',
        '**/media/**',
        '**/videos/**',
        '**/quote-attachments/**',
        '**/storage/**',
      ],
    }

    return webpackConfig
  },
  turbopack: {
    root: path.resolve(dirname),
  },
}

export default withPayload(nextConfig, { devBundleServerPackages: false })
