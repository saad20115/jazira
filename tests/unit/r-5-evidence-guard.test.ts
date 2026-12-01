import { describe, expect, it } from 'vitest'

import {
  assertDisposableLocalDatabase,
  assertLoopbackBaseUrl,
  DELETE_CONFIRMATION_FLAG,
  requireDeleteConfirmation,
  requireEvidencePassword,
} from '../../scripts/evidence/_target-guard.mjs'

describe('R-5 §3: the evidence scripts write only to a local, disposable target', () => {
  it('accepts a local database whose name marks it disposable', () => {
    for (const url of [
      'postgresql://app:x@127.0.0.1:5470/aljazira_dev',
      'postgresql://app:x@localhost:5470/aljazira_verify_test',
      'postgres://app:x@[::1]:5470/aljazira_p2t7_e2e',
      'postgresql://app:x@127.0.0.1:5470/aljazira_run_42',
    ]) {
      expect(() => assertDisposableLocalDatabase(url), url).not.toThrow()
    }
  })

  it('refuses a remote host, a production-like name, or no URL at all', () => {
    for (const url of [
      'postgresql://app:x@10.0.0.5:5432/aljazira_dev',
      'postgresql://app:x@db.example.com:5432/aljazira_test',
      'postgresql://app:x@127.0.0.1:5432/aljazira',
      'postgresql://app:x@127.0.0.1:5432/aljazira_prod',
      'postgresql://app:x@127.0.0.1:5432/aljazira_verify',
      undefined,
      'not a url',
    ]) {
      expect(() => assertDisposableLocalDatabase(url), String(url)).toThrow(/Evidence safety guard/)
    }
  })

  it('runs first-register only against a local site', () => {
    expect(assertLoopbackBaseUrl('http://localhost:3346/en')).toBe('http://localhost:3346')
    expect(() => assertLoopbackBaseUrl('https://aljazira.example')).toThrow(/non-loopback/)
    expect(() => assertLoopbackBaseUrl('http://192.168.1.20:3000')).toThrow(/non-loopback/)
  })

  it('takes the password only from the environment', () => {
    expect(
      requireEvidencePassword('EVIDENCE_ADMIN_PASSWORD', { EVIDENCE_ADMIN_PASSWORD: 'p' }),
    ).toBe('p')
    expect(() => requireEvidencePassword('EVIDENCE_ADMIN_PASSWORD', {})).toThrow(
      /no default is kept/,
    )
  })

  it('needs an explicit confirmation before deleting content', () => {
    expect(() => {
      requireDeleteConfirmation(['node', 'p4-t1-evidence.mjs'])
    }).toThrow(DELETE_CONFIRMATION_FLAG)
    expect(() => {
      requireDeleteConfirmation(['node', 'p4-t1-evidence.mjs', DELETE_CONFIRMATION_FLAG])
    }).not.toThrow()
  })
})
