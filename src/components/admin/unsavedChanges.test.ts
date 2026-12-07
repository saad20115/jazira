import { describe, expect, it } from 'vitest'

import {
  hasUnsavedChanges,
  mayLeaveUnsaved,
  reportFormModified,
  UNSAVED_LANGUAGE_SWITCH_COPY,
} from './unsavedChanges'

describe('P2-T10 §6 the language switch warns before unsaved edits are lost', () => {
  it('switches without asking when no form holds unsaved changes', () => {
    const asked: string[] = []
    expect(hasUnsavedChanges()).toBe(false)
    expect(
      mayLeaveUnsaved('en', (message) => {
        asked.push(message)
        return false
      }),
    ).toBe(true)
    expect(asked).toEqual([])
  })

  it('asks, in the dashboard language, while a form holds unsaved changes', () => {
    reportFormModified('form-a', true)
    reportFormModified('form-b', false)
    const asked: string[] = []
    expect(
      mayLeaveUnsaved('ar', (message) => {
        asked.push(message)
        return false
      }),
    ).toBe(false)
    expect(asked).toEqual([UNSAVED_LANGUAGE_SWITCH_COPY.ar])
    expect(mayLeaveUnsaved('en', () => true)).toBe(true)

    // Saved (or the form closed): no more question.
    reportFormModified('form-a', false)
    expect(hasUnsavedChanges()).toBe(false)
  })
})
