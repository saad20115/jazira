'use client'

import { useTranslation } from '@payloadcms/ui'
import React from 'react'

import { mayLeaveUnsaved } from './unsavedChanges'

/**
 * P2-T7 §1 (owner 2026-11-11: the Arabic dashboard "does not work") — the dashboard language
 * switch, always visible in the header. Payload's own switch is on the Account page only, where
 * the owner did not find it. The button names the language it switches to, in that language.
 *
 * P2-T10 §6: switching reloads the page, which drops unsaved edits in an open form, so the switch
 * asks first when a form holds unsaved changes (see `unsavedChanges.ts`).
 */
export const AdminLanguageToggle: React.FC = () => {
  const { i18n, switchLanguage } = useTranslation()
  const target = i18n.language === 'ar' ? 'en' : 'ar'
  if (!switchLanguage) {
    return null
  }
  return (
    <button
      type="button"
      className="admin-language-toggle"
      data-testid="admin-language-toggle"
      lang={target}
      onClick={() => {
        const current = i18n.language === 'ar' ? 'ar' : 'en'
        if (!mayLeaveUnsaved(current, (message) => window.confirm(message))) {
          return
        }
        void switchLanguage(target)
      }}
    >
      {target === 'ar' ? 'العربية' : 'English'}
    </button>
  )
}
