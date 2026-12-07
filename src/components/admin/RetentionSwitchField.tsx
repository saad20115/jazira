'use client'

import { FieldDescription, FieldLabel, useConfig, useField, useTranslation } from '@payloadcms/ui'
import type { CheckboxFieldClientComponent } from 'payload'
import React from 'react'

import { retentionConfirmMessage, retentionSummary } from '../../admin/retentionCopy'

/**
 * P2-T10 §13 — the quote-retention switch in site settings. It shows how many quote requests the
 * next daily run would delete (from the admin-only `GET /api/quote-requests/retention-preview`)
 * and asks for confirmation before it is turned on. Turning it off needs no confirmation.
 */
type Preview = { state: 'loading' } | { state: 'ready'; count: number } | { state: 'unavailable' }

function readCount(body: unknown): number | null {
  if (typeof body !== 'object' || body === null) {
    return null
  }
  const count = (body as { olderThanCutoff?: unknown }).olderThanCutoff
  return typeof count === 'number' && Number.isInteger(count) && count >= 0 ? count : null
}

export const RetentionSwitchField: CheckboxFieldClientComponent = ({ field, path, readOnly }) => {
  // The stored value can be missing (never saved), so it is read as possibly empty.
  const { setValue, value } = useField<boolean | null | undefined>({ path })
  const { i18n } = useTranslation()
  const language = i18n.language === 'ar' ? 'ar' : 'en'
  const { config } = useConfig()
  const previewUrl = `${config.serverURL}${config.routes.api}/quote-requests/retention-preview`
  const [preview, setPreview] = React.useState<Preview>({ state: 'loading' })

  React.useEffect(() => {
    let cancelled = false
    void fetch(previewUrl, { credentials: 'include' })
      .then(async (response) => (response.ok ? readCount(await response.json()) : null))
      .catch(() => null)
      .then((count) => {
        if (!cancelled) {
          setPreview(count === null ? { state: 'unavailable' } : { state: 'ready', count })
        }
      })
    return () => {
      cancelled = true
    }
  }, [previewUrl])

  const count = preview.state === 'ready' ? preview.count : null
  const inputId = `field-${path.replace(/\./g, '__')}`

  return (
    <div className="field-type checkbox" data-testid="retention-switch">
      <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
        <input
          id={inputId}
          type="checkbox"
          checked={value === true}
          disabled={Boolean(readOnly)}
          onChange={(event) => {
            const turnOn = event.target.checked
            if (turnOn && !window.confirm(retentionConfirmMessage(count, language))) {
              return
            }
            setValue(turnOn)
          }}
        />
        <FieldLabel htmlFor={inputId} label={field.label} path={path} />
      </div>
      {preview.state === 'loading' ? null : (
        <p
          data-testid="retention-switch-count"
          style={{ margin: '0.5rem 0 0', fontSize: '0.85rem' }}
        >
          {retentionSummary(count, language)}
        </p>
      )}
      <FieldDescription description={field.admin?.description} path={path} />
    </div>
  )
}
