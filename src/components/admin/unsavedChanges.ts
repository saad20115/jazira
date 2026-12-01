/**
 * P2-T10 §6 — which open edit forms hold unsaved changes. The header's language switch lives
 * outside every edit form, so it cannot read Payload's `useFormModified()` itself; each edit view
 * renders `UnsavedChangesReporter` inside its form, which reports here.
 *
 * Switching the language calls `router.refresh()`; Payload's form then replaces its whole state
 * with the server's, so unsaved edits would be lost without a word. The switch asks first.
 *
 * A module-level store: one per browser tab (client bundles share module instances).
 */
const modifiedForms = new Set<string>()

export function reportFormModified(formKey: string, modified: boolean): void {
  if (modified) {
    modifiedForms.add(formKey)
  } else {
    modifiedForms.delete(formKey)
  }
}

export function hasUnsavedChanges(): boolean {
  return modifiedForms.size > 0
}

export const UNSAVED_LANGUAGE_SWITCH_COPY = {
  ar: 'لديك تعديلات لم تُحفظ. تغيير اللغة يعيد تحميل الصفحة وتضيع هذه التعديلات. هل تريد تغيير اللغة على أي حال؟',
  en: 'You have unsaved changes. Changing the language reloads the page and the changes are lost. Change the language anyway?',
} as const

/**
 * Whether the language switch may go ahead: always when nothing is unsaved, otherwise only when
 * the person confirms.
 */
export function mayLeaveUnsaved(
  language: 'ar' | 'en',
  confirm: (message: string) => boolean,
): boolean {
  return !hasUnsavedChanges() || confirm(UNSAVED_LANGUAGE_SWITCH_COPY[language])
}
