'use client'

import { useFormModified } from '@payloadcms/ui'
import React from 'react'

import { reportFormModified } from './unsavedChanges'

/**
 * P2-T10 §6 — rendered inside every edit form (before the document controls, see
 * `payload.config.ts`). It renders nothing; it tells the language switch whether this form holds
 * unsaved changes.
 */
export const UnsavedChangesReporter: React.FC = () => {
  const modified = useFormModified()
  const formKey = React.useId()
  React.useEffect(() => {
    reportFormModified(formKey, modified)
    return () => {
      reportFormModified(formKey, false)
    }
  }, [formKey, modified])
  return null
}
