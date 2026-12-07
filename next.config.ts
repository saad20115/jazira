import { withPayload } from '@payloadcms/next/withPayload'
import type { NextConfig } from 'next'
import path from 'path'
import { fileURLToPath } from 'url'

import {
  FONT_PRELOAD_MANIFEST_FILE,
  writeFontPreloadManifest,
} from './src/styles/font-preload-manifest'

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
  },
  outputFileTracingExcludes: {
    '*': ['./media/**', './videos/**', './quote-attachments/**', './storage/**'],
  },
  // Audit C-05: the per-locale font preload list is written once per build, after the CSS is
  // emitted, and read by the layout at run time (`src/styles/font-preload.ts`). The standalone
  // output carries the file next to the other build files.
  outputFileTracingIncludes: {
    '*': [`./.next/${FONT_PRELOAD_MANIFEST_FILE}`],
  },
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
