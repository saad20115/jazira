'use client'

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactElement,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react'

import { Button } from '@/components/Button'
import { CmsLink } from '@/components/CmsLink'
import {
  formatAttachmentCount,
  formatAttachmentRemoveLabel,
  formatStepCounter,
  getDictionary,
  type SupportedLocale,
} from '@/i18n'
import {
  checkQuoteAttachment,
  formatPhoneForDisplay,
  QUOTE_ATTACHMENT_ACCEPT,
  QUOTE_ATTACHMENT_MAX_FILES,
  QUOTE_ATTACHMENT_PDF_TAIL_BYTES,
  QUOTE_ATTACHMENT_SIGNATURE_BYTES,
  QUOTE_FIELD_MAX_LENGTH,
  QUOTE_MIN_FILL_TIME_MS,
  QUOTE_PREFERRED_CONTACT_VALUES,
  QUOTE_PROJECT_LOCATION_VALUES,
  QUOTE_PROJECT_STAGE_VALUES,
  QUOTE_PROJECT_TYPE_VALUES,
  QUOTE_SERVICE_NEEDED_VALUES,
  QUOTE_START_TOKEN_MAX_AGE_MS,
  type QuoteAttachmentProblem,
  type QuoteFieldErrorKey,
  type QuotePreferredContact,
  type QuoteProjectLocation,
  type QuoteProjectStage,
  type QuoteProjectType,
  type QuoteServiceNeeded,
  type QuoteSubmissionPayload,
  quoteStep1Schema,
  quoteStep2Schema,
  quoteStep3Schema,
  toAsciiDigits,
} from '@/lib/quote/schema'

import styles from './QuoteForm.module.css'

/** Generic, form-level failure codes from the server (P5-T1 §3: no internal details). */
export type QuoteFormErrorCode = 'invalid' | 'rateLimited' | 'unavailable' | 'attachments'

export interface QuoteFormSubmitResult {
  ok: boolean
  fieldErrors?: Partial<Record<QuoteFieldErrorKey, string>>
  formError?: QuoteFormErrorCode
}

const STEP_1_FIELD_KEYS = new Set<string>([
  'projectType',
  'projectStage',
  'servicesNeeded',
  'projectLocation',
])
const STEP_2_FIELD_KEYS = new Set<string>(['name', 'company', 'phone', 'email', 'preferredContact'])

export interface QuoteFormProps {
  locale: SupportedLocale
  sourcePage?: string
  initialStep?: 1 | 2 | 3
  initialSuccessOpen?: boolean
  /**
   * P5-T5 item 8: answers filled in from the page URL (`?service=`). Nothing else is pre-selected
   * (item 5). The same answers come back when the form resets after a successful send.
   */
  initialAnswers?: QuoteFormInitialAnswers
  /** Replaces the network send (tests). Gets the answers and the chosen files. */
  onSubmitAction?: (
    payload: QuoteSubmissionPayload,
    attachments: readonly File[],
  ) => Promise<QuoteFormSubmitResult>
  /**
   * P5-T4: where the form posts the answers and the files (`multipart/form-data`). The page
   * passes `/api/quote-form`; without it and without `onSubmitAction` nothing is sent (previews).
   */
  submitEndpoint?: string
  /** P5-T1: fetches the server-signed "form opened at" token when the form mounts. */
  onStartAction?: () => Promise<string>
}

/** P5-T4 item 8: one file the visitor chose, already checked against the owner limits. */
interface ChosenAttachment {
  key: string
  file: File
}

/** A refusal in the browser: one of the content/size problems, or one file too many. */
type AttachmentRefusal = QuoteAttachmentProblem | 'tooMany'

const FORM_ERROR_CODES: readonly QuoteFormErrorCode[] = [
  'invalid',
  'rateLimited',
  'unavailable',
  'attachments',
]

/** Reads the route's JSON reply; anything unexpected is the generic "unavailable". */
function toSubmitResult(reply: unknown): QuoteFormSubmitResult {
  if (typeof reply !== 'object' || reply === null) return { ok: false, formError: 'unavailable' }
  const record = reply as Record<string, unknown>
  if (record.ok === true) return { ok: true }
  if (typeof record.fieldErrors === 'object' && record.fieldErrors !== null) {
    const fieldErrors: Partial<Record<QuoteFieldErrorKey, string>> = {}
    for (const [key, value] of Object.entries(record.fieldErrors)) {
      if (isQuoteFieldErrorKey(key) && typeof value === 'string') fieldErrors[key] = value
    }
    return { ok: false, fieldErrors }
  }
  const code = FORM_ERROR_CODES.find((candidate) => candidate === record.formError)
  return { ok: false, formError: code ?? 'unavailable' }
}

/**
 * P5-T4: sends the answers (JSON part `payload`) and the files (`attachments` parts) to the quote
 * route. A 413 from the route or from the reverse proxy is the generic attachments refusal.
 */
async function postQuoteForm(
  endpoint: string,
  payload: QuoteSubmissionPayload,
  attachments: readonly File[],
): Promise<QuoteFormSubmitResult> {
  const body = new FormData()
  body.append('payload', JSON.stringify(payload))
  for (const file of attachments) {
    body.append('attachments', file, file.name)
  }
  const response = await fetch(endpoint, {
    method: 'POST',
    body,
    credentials: 'same-origin',
    headers: { Accept: 'application/json' },
  })
  if (response.status === 413) return { ok: false, formError: 'attachments' }
  try {
    return toSubmitResult(await response.json())
  } catch {
    return { ok: false, formError: 'unavailable' }
  }
}

/** "350 KB" / "2.4 MB" in the visitor's language. */
function formatAttachmentSize(
  bytes: number,
  units: { uploadSizeKb: string; uploadSizeMb: string },
): string {
  if (bytes < 1024 * 1024) {
    return `${String(Math.max(1, Math.round(bytes / 1024)))} ${units.uploadSizeKb}`
  }
  return `${(bytes / (1024 * 1024)).toFixed(1)} ${units.uploadSizeMb}`
}

/** Checks one chosen file in the browser, the same way the server will (content, size, name). */
async function checkChosenFile(file: File): Promise<AttachmentRefusal | null> {
  const header = new Uint8Array(await file.slice(0, QUOTE_ATTACHMENT_SIGNATURE_BYTES).arrayBuffer())
  // V-P5T4-2: a PDF's last bytes, for the same integrity check Payload runs at upload.
  const tail = new Uint8Array(
    await file.slice(Math.max(0, file.size - QUOTE_ATTACHMENT_PDF_TAIL_BYTES)).arrayBuffer(),
  )
  const checked = checkQuoteAttachment({ name: file.name, size: file.size, header, tail })
  return checked.ok ? null : checked.problem
}

export interface QuoteFormInitialAnswers {
  projectType?: QuoteProjectType
  projectStage?: QuoteProjectStage
  servicesNeeded?: readonly QuoteServiceNeeded[]
  projectLocation?: QuoteProjectLocation
}

/** The order in which invalid controls are looked at; the first one gets focus. */
const FIELD_FOCUS_ORDER: readonly QuoteFieldErrorKey[] = [
  'projectType',
  'projectStage',
  'servicesNeeded',
  'projectLocation',
  'name',
  'company',
  'phone',
  'email',
  'preferredContact',
  'message',
  'consent',
]

/**
 * P5-T5 item 3. A start token this close to its server-side max age is replaced before the form
 * sends, so a tab left open for a day does not get "Please check the form".
 */
const START_TOKEN_REFRESH_MARGIN_MS = 5 * 60 * 1000
/** Added to the minimum fill time when the form waits out a token it has just fetched. */
const START_TOKEN_SETTLE_MS = 250

interface StartTokenState {
  token: string
  receivedAtMs: number
  /** True when fetched again after the first fetch failed or the token went stale. */
  refreshed: boolean
}

type FocusTarget = 'heading' | QuoteFieldErrorKey

function stepOfField(key: QuoteFieldErrorKey): 1 | 2 | 3 {
  if (STEP_1_FIELD_KEYS.has(key)) return 1
  if (STEP_2_FIELD_KEYS.has(key)) return 2
  return 3
}

function firstInvalidField(
  errors: Partial<Record<QuoteFieldErrorKey, string>>,
): QuoteFieldErrorKey | null {
  return FIELD_FOCUS_ORDER.find((key) => Boolean(errors[key])) ?? null
}

function isQuoteFieldErrorKey(value: unknown): value is QuoteFieldErrorKey {
  return typeof value === 'string' && (FIELD_FOCUS_ORDER as readonly string[]).includes(value)
}

export function resolvePhoneCandidate(rawPhone: string): string {
  const trimmed = toAsciiDigits(rawPhone).trim()
  if (!trimmed) return ''
  if (
    trimmed.startsWith('+') ||
    trimmed.startsWith('00') ||
    trimmed.startsWith('05') ||
    trimmed.startsWith('01')
  ) {
    return trimmed
  }
  if (/^[15]/.test(trimmed)) {
    return `+966${trimmed}`
  }
  return trimmed
}

function SelectChevronSvg(): ReactElement {
  return (
    <svg
      width="16"
      height="16"
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className={styles.selectChevron}
    >
      <path
        d="M4 6L8 10L12 6"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ChipCheckSvg(): ReactElement {
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" fill="none" aria-hidden="true">
      <path
        d="M11.6667 3.5L5.25 9.91667L2.33333 7"
        stroke="currentColor"
        strokeWidth="1.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function ReplyNoteCheckSvg(): ReactElement {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true">
      <path
        d="M15 4.5L6.75 12.75L3 9"
        stroke="currentColor"
        strokeWidth="1.5"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function UploadSvg(): ReactElement {
  return (
    <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
      <path
        d="M10 13V3M10 3L6 7M10 3L14 7M3 14V16C3 16.5523 3.44772 17 4 17H16C16.5523 17 17 16.5523 17 16V14"
        stroke="currentColor"
        strokeWidth="1.6"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function SuccessCheckEmblemSvg(): ReactElement {
  return (
    <svg width="76" height="76" viewBox="0 0 76 76" fill="none" aria-hidden="true">
      <circle cx="38" cy="38" r="38" fill="var(--gold-50)" />
      <circle cx="38" cy="38" r="26" fill="var(--gold-500)" />
      <path
        d="M27 38.5L34.5 46L50 30.5"
        stroke="var(--navy-950)"
        strokeWidth="4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  )
}

/**
 * Figma component `103:422` (`Quote Form` — Step 1 `103:372`, Step 2 `103:391`, Step 3 `103:406`)
 * and overlay `28:1686` (`Message Sent` dialog).
 *
 * Implements all `P3-T9` Scope 2 & Scope 3 requirements:
 * - Shared `zod` validation (`src/lib/quote/schema.ts`) on client and server action
 * - Step progress bar (`1..3`), Back/Next controls, localized error messages (`aria-describedby`)
 * - Keyboard focus automatically moves to the first invalid field on validation error
 * - Consent checkbox linking to `/[locale]/privacy` (`D4`)
 * - Visually hidden honeypot with a neutral name that autofill and password managers skip
 *   (`tabIndex={-1}`, `autoComplete="off"`, `data-1p-ignore` etc., P5-T5 item 10) and the
 *   `startedAtMs` timestamp (`I6`)
 * - Accessible focus-trapped "Message Sent" modal (`role="dialog"`, `aria-modal="true"`, `Escape` closes)
 */
function isStartTokenUsable(current: StartTokenState | null, nowMs: number): boolean {
  if (!current) return false
  const ageMs = nowMs - current.receivedAtMs
  return ageMs >= 0 && ageMs < QUOTE_START_TOKEN_MAX_AGE_MS - START_TOKEN_REFRESH_MARGIN_MS
}

interface QuoteStartTokenControls {
  /** Fetches a token in the background when the first fetch failed or the token went stale. */
  refreshIfNeeded: () => void
  /**
   * P5-T5 item 3: the token to send. A missing or stale token is fetched again first. A token
   * fetched again is held until the server's minimum fill time has passed since it was issued,
   * so the server never refuses it as too fast. Null when no token can be fetched.
   */
  ensure: () => Promise<string | null>
  /**
   * Drops the token and fetches a new one, as when the form opens (after a successful send).
   * Returns the new "opened at" time for the form's `startedAtMs`.
   */
  restart: () => number
}

/** P5-T1: the server-signed "form opened at" token, fetched when the form mounts. */
function useQuoteStartToken(onStartAction?: () => Promise<string>): QuoteStartTokenControls {
  const tokenRef = useRef<StartTokenState | null>(null)
  const requestRef = useRef<Promise<boolean> | null>(null)

  const request = useCallback(
    (refreshed: boolean): Promise<boolean> => {
      if (!onStartAction) return Promise.resolve(false)
      if (requestRef.current) return requestRef.current
      const pending = onStartAction()
        .then((token) => {
          if (!token) return false
          tokenRef.current = { token, receivedAtMs: Date.now(), refreshed }
          return true
        })
        .catch(() => false)
        .finally(() => {
          requestRef.current = null
        })
      requestRef.current = pending
      return pending
    },
    [onStartAction],
  )

  useEffect(() => {
    void request(false)
  }, [request])

  const refreshIfNeeded = useCallback((): void => {
    if (onStartAction && !isStartTokenUsable(tokenRef.current, Date.now())) {
      tokenRef.current = null
      void request(true)
    }
  }, [onStartAction, request])

  const ensure = useCallback(async (): Promise<string | null> => {
    if (!onStartAction) return ''
    if (!isStartTokenUsable(tokenRef.current, Date.now())) {
      tokenRef.current = null
      const fetched = await request(true)
      if (!fetched) return null
    }
    const current = tokenRef.current
    if (!current) return null
    if (current.refreshed) {
      const waitMs =
        QUOTE_MIN_FILL_TIME_MS + START_TOKEN_SETTLE_MS - (Date.now() - current.receivedAtMs)
      if (waitMs > 0) {
        await new Promise<void>((resolve) => {
          setTimeout(resolve, waitMs)
        })
      }
    }
    return current.token
  }, [onStartAction, request])

  const restart = useCallback((): number => {
    tokenRef.current = null
    void request(false)
    return Date.now()
  }, [request])

  return useMemo(() => ({ refreshIfNeeded, ensure, restart }), [refreshIfNeeded, ensure, restart])
}

export function QuoteForm({
  locale,
  sourcePage,
  initialStep = 1,
  initialSuccessOpen = false,
  initialAnswers,
  onSubmitAction,
  submitEndpoint,
  onStartAction,
}: QuoteFormProps): ReactElement {
  const dict = getDictionary(locale)
  const resolvedSourcePage = sourcePage ?? `/${locale}/contact`

  const [step, setStep] = useState<1 | 2 | 3>(initialStep)
  // P5-T5 item 5: nothing is pre-selected unless the page URL asked for it (item 8).
  const [projectType, setProjectType] = useState<QuoteProjectType | ''>(
    initialAnswers?.projectType ?? '',
  )
  const [projectStage, setProjectStage] = useState<QuoteProjectStage | ''>(
    initialAnswers?.projectStage ?? '',
  )
  const [servicesNeeded, setServicesNeeded] = useState<QuoteServiceNeeded[]>(() => [
    ...(initialAnswers?.servicesNeeded ?? []),
  ])
  const [projectLocation, setProjectLocation] = useState<QuoteProjectLocation | ''>(
    initialAnswers?.projectLocation ?? '',
  )
  // P5-T4 item 8: the files themselves (up to 3), each already checked in the browser.
  const [attachments, setAttachments] = useState<ChosenAttachment[]>([])
  const [attachmentRefusal, setAttachmentRefusal] = useState<AttachmentRefusal | null>(null)
  const attachmentKeySeqRef = useRef<number>(0)
  /** After a file is removed: the index of the remove button to focus, or -1 for the picker. */
  const pendingAttachmentFocusRef = useRef<number | null>(null)

  const [name, setName] = useState<string>('')
  const [company, setCompany] = useState<string>('')
  const [phone, setPhone] = useState<string>('')
  const [email, setEmail] = useState<string>('')
  const [preferredContact, setPreferredContact] = useState<QuotePreferredContact>('whatsapp')

  const [message, setMessage] = useState<string>('')
  const [consent, setConsent] = useState<boolean>(false)
  const [honeypot, setHoneypot] = useState<string>('')
  const [startedAtMs, setStartedAtMs] = useState<number>(() => Date.now())

  const [errors, setErrors] = useState<Partial<Record<QuoteFieldErrorKey, string>>>({})
  const [isSubmitting, setIsSubmitting] = useState<boolean>(false)
  const [isSuccessOpen, setIsSuccessOpen] = useState<boolean>(initialSuccessOpen)
  const [formError, setFormError] = useState<QuoteFormErrorCode | null>(null)
  const [focusRequest, setFocusRequest] = useState<{ target: FocusTarget; seq: number } | null>(
    null,
  )

  // P5-T1 / P5-T5 item 3: the signed start token.
  const startToken = useQuoteStartToken(onStartAction)
  // P5-T5 item 2: a second press while a send is in flight does nothing.
  const submitInFlightRef = useRef<boolean>(false)

  // Refs for moving focus (`P3-T9` acceptance criterion #4, P5-T5 items 4 and 5)
  const stepHeadingRef = useRef<HTMLHeadingElement | null>(null)
  const firstServiceChipRef = useRef<HTMLButtonElement | null>(null)
  const fileInputRef = useRef<HTMLInputElement | null>(null)
  const nameInputRef = useRef<HTMLInputElement | null>(null)
  const companyInputRef = useRef<HTMLInputElement | null>(null)
  const phoneInputRef = useRef<HTMLInputElement | null>(null)
  const emailInputRef = useRef<HTMLInputElement | null>(null)
  const messageInputRef = useRef<HTMLTextAreaElement | null>(null)
  const consentInputRef = useRef<HTMLInputElement | null>(null)
  const formContainerRef = useRef<HTMLDivElement | null>(null)
  const modalCloseBtnRef = useRef<HTMLButtonElement | null>(null)

  const requestFocus = (target: FocusTarget): void => {
    setFocusRequest((prev) => ({ target, seq: (prev?.seq ?? 0) + 1 }))
  }

  // P5-T5 items 4 and 5: focus moves once the new step has rendered.
  useEffect(() => {
    if (!focusRequest) return
    const { target } = focusRequest
    if (target === 'heading') {
      stepHeadingRef.current?.focus()
      return
    }
    if (target === 'servicesNeeded') {
      firstServiceChipRef.current?.focus()
      return
    }
    if (target === 'preferredContact') {
      formContainerRef.current?.querySelector<HTMLElement>('[data-preferred-chip]')?.focus()
      return
    }
    formContainerRef.current?.querySelector<HTMLElement>(`[data-field="${target}"]`)?.focus()
  }, [focusRequest])

  const goToStep = (next: 1 | 2 | 3): void => {
    setErrors({})
    setStep(next)
    requestFocus('heading')
  }

  const collectFieldErrors = (
    issues: ReadonlyArray<{ path: ReadonlyArray<PropertyKey> }>,
  ): Partial<Record<QuoteFieldErrorKey, string>> => {
    const nextErrors: Partial<Record<QuoteFieldErrorKey, string>> = {}
    for (const issue of issues) {
      const key = issue.path[0]
      if (isQuoteFieldErrorKey(key) && !nextErrors[key]) {
        nextErrors[key] = dict.quoteForm.errors[key]
      }
    }
    return nextErrors
  }

  /** Shows the errors on the step of the first invalid control and focuses that control. */
  const showFieldErrors = (nextErrors: Partial<Record<QuoteFieldErrorKey, string>>): void => {
    setErrors(nextErrors)
    const first = firstInvalidField(nextErrors)
    if (!first) return
    setStep(stepOfField(first))
    requestFocus(first)
  }

  const resetForm = (): void => {
    setStep(1)
    setProjectType(initialAnswers?.projectType ?? '')
    setProjectStage(initialAnswers?.projectStage ?? '')
    setServicesNeeded([...(initialAnswers?.servicesNeeded ?? [])])
    setProjectLocation(initialAnswers?.projectLocation ?? '')
    setAttachments([])
    setAttachmentRefusal(null)
    setName('')
    setCompany('')
    setPhone('')
    setEmail('')
    setPreferredContact('whatsapp')
    setMessage('')
    setConsent(false)
    setHoneypot('')
    setErrors({})
    // A new request is a newly opened form, so it gets its own start token.
    setStartedAtMs(startToken.restart())
  }

  const isDialogOpen = isSuccessOpen || formError !== null

  /** After a dialog closes: the send button when it is on screen, otherwise the step heading. */
  const focusAfterDialog = (): void => {
    requestAnimationFrame(() => {
      const submit =
        formContainerRef.current?.querySelector<HTMLButtonElement>('[data-quote-submit]')
      if (submit) {
        submit.focus()
      } else {
        stepHeadingRef.current?.focus()
      }
    })
  }

  useEffect(() => {
    if (!isDialogOpen) return
    modalCloseBtnRef.current?.focus()

    const handleGlobalKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        setIsSuccessOpen(false)
        setFormError(null)
        focusAfterDialog()
      }
    }

    window.addEventListener('keydown', handleGlobalKeyDown)
    return () => {
      window.removeEventListener('keydown', handleGlobalKeyDown)
    }
  }, [isDialogOpen])

  const toggleService = (service: QuoteServiceNeeded): void => {
    setServicesNeeded((prev) => {
      const next = prev.includes(service)
        ? prev.filter((item) => item !== service)
        : [...prev, service]
      if (next.length > 0 && errors.servicesNeeded) {
        setErrors((curr) => ({ ...curr, servicesNeeded: undefined }))
      }
      return next
    })
  }

  /**
   * P5-T4 item 8. Files chosen in the picker are checked here first (the same content, size and
   * extension check as the server). A choice that would go past 3 files, or holds any refused
   * file, adds nothing and says why; the files already in the list stay.
   */
  const handleFilesChosen = async (input: HTMLInputElement): Promise<void> => {
    const chosen = Array.from(input.files ?? [])
    // Cleared so the same file can be chosen again after a removal.
    input.value = ''
    if (chosen.length === 0) return
    if (attachments.length + chosen.length > QUOTE_ATTACHMENT_MAX_FILES) {
      setAttachmentRefusal('tooMany')
      return
    }
    for (const file of chosen) {
      const refusal = await checkChosenFile(file)
      if (refusal) {
        setAttachmentRefusal(refusal)
        return
      }
    }
    setAttachmentRefusal(null)
    setAttachments((current) => {
      if (current.length + chosen.length > QUOTE_ATTACHMENT_MAX_FILES) return current
      return [
        ...current,
        ...chosen.map((file) => {
          attachmentKeySeqRef.current += 1
          return { key: `attachment-${String(attachmentKeySeqRef.current)}`, file }
        }),
      ]
    })
  }

  const removeAttachment = (index: number): void => {
    setAttachmentRefusal(null)
    setAttachments((current) => current.filter((_, position) => position !== index))
    // Focus stays in the list: the next file's remove button, else the previous one, else the
    // picker.
    pendingAttachmentFocusRef.current =
      attachments.length > 1 ? Math.min(index, attachments.length - 2) : -1
  }

  useEffect(() => {
    const focusIndex = pendingAttachmentFocusRef.current
    if (focusIndex === null) return
    pendingAttachmentFocusRef.current = null
    if (focusIndex < 0) {
      fileInputRef.current?.focus()
    } else {
      formContainerRef.current
        ?.querySelectorAll<HTMLButtonElement>('[data-quote-attachment-remove]')
        [focusIndex]?.focus()
    }
  }, [attachments])

  const attachmentRefusalText =
    attachmentRefusal === 'tooMany'
      ? dict.quoteForm.uploadErrorTooMany
      : attachmentRefusal === 'tooLarge'
        ? dict.quoteForm.uploadErrorTooLarge
        : attachmentRefusal === 'empty'
          ? dict.quoteForm.uploadErrorEmpty
          : attachmentRefusal === 'damaged'
            ? dict.quoteForm.uploadErrorDamaged
            : attachmentRefusal === 'type'
              ? dict.quoteForm.uploadErrorType
              : null

  const handleNextFromStep1 = (): void => {
    const parsed = quoteStep1Schema.safeParse({
      projectType,
      projectStage,
      servicesNeeded,
      projectLocation,
    })

    if (!parsed.success) {
      showFieldErrors(collectFieldErrors(parsed.error.issues))
      return
    }

    startToken.refreshIfNeeded()
    goToStep(2)
  }

  const handleNextFromStep2 = (): void => {
    const candidatePhone = resolvePhoneCandidate(phone)
    const parsed = quoteStep2Schema.safeParse({
      name,
      company,
      phone: candidatePhone,
      email,
      preferredContact,
    })

    if (!parsed.success) {
      showFieldErrors(collectFieldErrors(parsed.error.issues))
      return
    }

    startToken.refreshIfNeeded()
    goToStep(3)
  }

  const handleSubmitStep3 = async (event: SyntheticEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault()
    if (submitInFlightRef.current) return

    const step3Parsed = quoteStep3Schema.safeParse({
      message,
      consent,
    })
    if (!step3Parsed.success) {
      showFieldErrors(collectFieldErrors(step3Parsed.error.issues))
      return
    }

    const step1Parsed = quoteStep1Schema.safeParse({
      projectType,
      projectStage,
      servicesNeeded,
      projectLocation,
    })
    if (!step1Parsed.success) {
      showFieldErrors(collectFieldErrors(step1Parsed.error.issues))
      return
    }

    const candidatePhone = resolvePhoneCandidate(phone)
    const step2Parsed = quoteStep2Schema.safeParse({
      name,
      company,
      phone: candidatePhone,
      email,
      preferredContact,
    })
    if (!step2Parsed.success) {
      showFieldErrors(collectFieldErrors(step2Parsed.error.issues))
      return
    }

    submitInFlightRef.current = true
    setErrors({})
    setFormError(null)
    setIsSubmitting(true)
    try {
      const token = await startToken.ensure()
      if (token === null) {
        setFormError('unavailable')
        return
      }
      const payload: QuoteSubmissionPayload = {
        ...step1Parsed.data,
        name: step2Parsed.data.name,
        company: step2Parsed.data.company,
        phone: step2Parsed.data.phone,
        email: step2Parsed.data.email,
        preferredContact: step2Parsed.data.preferredContact,
        message: step3Parsed.data.message,
        consent: true,
        locale,
        sourcePage: resolvedSourcePage,
        honeypot,
        startedAtMs,
        startToken: token,
        turnstileToken: '',
      }
      const files = attachments.map((attachment) => attachment.file)
      const result = onSubmitAction
        ? await onSubmitAction(payload, files)
        : submitEndpoint
          ? await postQuoteForm(submitEndpoint, payload, files)
          : null
      if (result) {
        if (!result.ok) {
          if (result.fieldErrors && Object.keys(result.fieldErrors).length > 0) {
            showFieldErrors(result.fieldErrors)
            return
          }
          setFormError(result.formError ?? 'unavailable')
          return
        }
      }
      // P5-T5 item 2: the sent request leaves the form, and a second request starts empty.
      resetForm()
      setIsSuccessOpen(true)
    } catch {
      setFormError('unavailable')
    } finally {
      submitInFlightRef.current = false
      setIsSubmitting(false)
    }
  }

  const handleCloseSuccessModal = (): void => {
    setIsSuccessOpen(false)
    setFormError(null)
    focusAfterDialog()
  }

  const handleModalKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Tab') {
      event.preventDefault()
      modalCloseBtnRef.current?.focus()
    }
  }

  const stepCounterText = formatStepCounter(dict.quoteForm.stepHeaderTemplate, step, 3)

  const notSelected = dict.quoteForm.summaryNotSelected
  const summaryProjectTypeText = projectType
    ? dict.quoteForm.projectTypes[projectType]
    : notSelected
  const summaryProjectStageText = projectStage
    ? dict.quoteForm.projectStages[projectStage]
    : notSelected
  const summaryServicesText =
    servicesNeeded.length > 0
      ? servicesNeeded.map((svc) => dict.quoteForm.services[svc]).join(', ')
      : notSelected
  const summaryLocationText = projectLocation
    ? dict.quoteForm.locations[projectLocation]
    : notSelected
  const displayPhone = phone.trim()
    ? formatPhoneForDisplay(resolvePhoneCandidate(phone))
    : `${dict.quoteForm.mobilePrefix} ${dict.quoteForm.mobilePlaceholder}`
  const displayContactSummary = `${name.trim() || dict.quoteForm.fullNameLabel} · ${displayPhone}`
  // P5-T4 item 8: the real number of chosen files.
  const displayFilesSummary = [
    dict.quoteForm.summaryNoFiles,
    dict.quoteForm.summaryOneFileAttached,
    dict.quoteForm.summaryTwoFilesAttached,
    dict.quoteForm.summaryThreeFilesAttached,
  ][attachments.length]

  // P5-T5 item 7: the visible marker is hidden from screen readers; the control itself carries
  // `required` (or, for the services buttons, a screen-reader text in the legend).
  const requiredMark = (
    <span className={styles.requiredMark} aria-hidden="true">
      {dict.quoteForm.requiredMarker}
    </span>
  )

  return (
    <>
      <div
        ref={formContainerRef}
        id="quote"
        className={styles.card}
        data-component="quote-form"
        data-step={step}
      >
        {/* 3-Step Progress Indicator (`103:373`) */}
        <div className={styles.progressBar} aria-hidden="true">
          <div
            className={`${styles.progressSegment} ${step >= 1 ? styles.progressSegmentActive : ''}`}
          />
          <div
            className={`${styles.progressSegment} ${step >= 2 ? styles.progressSegmentActive : ''}`}
          />
          <div
            className={`${styles.progressSegment} ${step >= 3 ? styles.progressSegmentActive : ''}`}
          />
        </div>

        {/* Step Header */}
        <div className={styles.stepHeader}>
          <p className={`${styles.stepCounter} t-label-caps`} aria-live="polite" data-step-counter>
            {stepCounterText}
          </p>
          <h3
            ref={stepHeadingRef}
            tabIndex={-1}
            className={`${styles.stepTitle} t-h4`}
            data-step-heading
          >
            {step === 1
              ? dict.quoteForm.step1Title
              : step === 2
                ? dict.quoteForm.step2Title
                : dict.quoteForm.step3Title}
          </h3>
          {step === 2 ? (
            <p className={`${styles.stepSubtitle} t-body-s`}>{dict.quoteForm.step2Subtitle}</p>
          ) : step === 3 ? (
            <p className={`${styles.stepSubtitle} t-body-s`}>{dict.quoteForm.step3Subtitle}</p>
          ) : null}
          <p className={`${styles.requiredNote} t-caption-s`} data-required-note>
            {dict.quoteForm.requiredFieldsNote}
          </p>
        </div>

        <form
          className={styles.form}
          noValidate
          onSubmit={(event) => {
            void handleSubmitStep3(event)
          }}
        >
          {/* Visually hidden Honeypot + timestamp (`I6`) */}
          <div className={styles.honeypotWrap} aria-hidden="true">
            <label htmlFor="quote-hp-extra">{dict.quoteForm.honeypotLabel}</label>
            <input
              id="quote-hp-extra"
              name="qf_extra_note"
              type="text"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              data-1p-ignore=""
              data-lpignore="true"
              data-bwignore="true"
              data-form-type="other"
              data-honeypot
              value={honeypot}
              onChange={(event) => {
                setHoneypot(event.target.value)
              }}
            />
            <input type="hidden" name="startedAtMs" value={String(startedAtMs)} />
          </div>

          {/* ================================================================
              STEP 1: Your project (`103:372`)
              ================================================================ */}
          {step === 1 ? (
            <div className={styles.stepBody} data-quote-step="1">
              <div className={styles.twoColRow}>
                <div className={styles.fieldGroup}>
                  <label
                    htmlFor="quote-project-type"
                    className={`${styles.fieldLabel} t-label-caps`}
                  >
                    {dict.quoteForm.projectTypeLabel}
                    {requiredMark}
                  </label>
                  <div className={styles.selectWrap}>
                    <select
                      id="quote-project-type"
                      name="projectType"
                      required
                      value={projectType}
                      aria-invalid={Boolean(errors.projectType)}
                      aria-describedby={errors.projectType ? 'quote-project-type-error' : undefined}
                      onChange={(event) => {
                        setProjectType(event.target.value as QuoteProjectType)
                        if (errors.projectType) {
                          setErrors((curr) => ({ ...curr, projectType: undefined }))
                        }
                      }}
                      className={`${styles.selectControl} ${errors.projectType ? styles.inputError : ''} t-body-s`}
                      data-field="projectType"
                    >
                      <option value="" disabled>
                        {dict.quoteForm.selectPlaceholder}
                      </option>
                      {QUOTE_PROJECT_TYPE_VALUES.map((val) => (
                        <option key={val} value={val}>
                          {dict.quoteForm.projectTypes[val]}
                        </option>
                      ))}
                    </select>
                    <SelectChevronSvg />
                  </div>
                  {errors.projectType ? (
                    <p
                      id="quote-project-type-error"
                      role="alert"
                      className={`${styles.errorText} t-caption`}
                      data-error-for="projectType"
                    >
                      {errors.projectType}
                    </p>
                  ) : null}
                </div>

                <div className={styles.fieldGroup}>
                  <label
                    htmlFor="quote-project-stage"
                    className={`${styles.fieldLabel} t-label-caps`}
                  >
                    {dict.quoteForm.projectStageLabel}
                    {requiredMark}
                  </label>
                  <div className={styles.selectWrap}>
                    <select
                      id="quote-project-stage"
                      name="projectStage"
                      required
                      value={projectStage}
                      aria-invalid={Boolean(errors.projectStage)}
                      aria-describedby={
                        errors.projectStage ? 'quote-project-stage-error' : undefined
                      }
                      onChange={(event) => {
                        setProjectStage(event.target.value as QuoteProjectStage)
                        if (errors.projectStage) {
                          setErrors((curr) => ({ ...curr, projectStage: undefined }))
                        }
                      }}
                      className={`${styles.selectControl} ${errors.projectStage ? styles.inputError : ''} t-body-s`}
                      data-field="projectStage"
                    >
                      <option value="" disabled>
                        {dict.quoteForm.selectPlaceholder}
                      </option>
                      {QUOTE_PROJECT_STAGE_VALUES.map((val) => (
                        <option key={val} value={val}>
                          {dict.quoteForm.projectStages[val]}
                        </option>
                      ))}
                    </select>
                    <SelectChevronSvg />
                  </div>
                  {errors.projectStage ? (
                    <p
                      id="quote-project-stage-error"
                      role="alert"
                      className={`${styles.errorText} t-caption`}
                      data-error-for="projectStage"
                    >
                      {errors.projectStage}
                    </p>
                  ) : null}
                </div>
              </div>

              {/* Services Needed Chips (`103:378`) */}
              <fieldset
                className={styles.fieldset}
                aria-describedby={errors.servicesNeeded ? 'quote-services-error' : undefined}
              >
                <legend className={`${styles.fieldLabel} t-label-caps`}>
                  {dict.quoteForm.servicesNeededLabel}
                  {requiredMark}
                  <span className="sr-only"> {dict.quoteForm.requiredScreenReaderText}</span>
                </legend>
                <div className={styles.chipsRow}>
                  {QUOTE_SERVICE_NEEDED_VALUES.map((service, idx) => {
                    const isSelected = servicesNeeded.includes(service)
                    return (
                      <button
                        key={service}
                        ref={idx === 0 ? firstServiceChipRef : undefined}
                        type="button"
                        aria-pressed={isSelected}
                        data-service-chip={service}
                        onClick={() => {
                          toggleService(service)
                        }}
                        className={`${styles.chipBtn} ${isSelected ? styles.chipBtnSelected : ''} t-body-s`}
                      >
                        {isSelected ? (
                          <span className={styles.chipCheckIcon}>
                            <ChipCheckSvg />
                          </span>
                        ) : null}
                        <span>{dict.quoteForm.services[service]}</span>
                      </button>
                    )
                  })}
                </div>
                {errors.servicesNeeded ? (
                  <p
                    id="quote-services-error"
                    role="alert"
                    className={`${styles.errorText} t-caption`}
                    data-error-for="servicesNeeded"
                  >
                    {errors.servicesNeeded}
                  </p>
                ) : null}
              </fieldset>

              {/* Project Location (`103:386`) */}
              <div className={styles.fieldGroup}>
                <label
                  htmlFor="quote-project-location"
                  className={`${styles.fieldLabel} t-label-caps`}
                >
                  {dict.quoteForm.projectLocationLabel}
                  {requiredMark}
                </label>
                <div className={styles.selectWrap}>
                  <select
                    id="quote-project-location"
                    name="projectLocation"
                    required
                    value={projectLocation}
                    aria-invalid={Boolean(errors.projectLocation)}
                    aria-describedby={
                      errors.projectLocation ? 'quote-project-location-error' : undefined
                    }
                    onChange={(event) => {
                      setProjectLocation(event.target.value as QuoteProjectLocation)
                      if (errors.projectLocation) {
                        setErrors((curr) => ({ ...curr, projectLocation: undefined }))
                      }
                    }}
                    className={`${styles.selectControl} ${errors.projectLocation ? styles.inputError : ''} t-body-s`}
                    data-field="projectLocation"
                  >
                    <option value="" disabled>
                      {dict.quoteForm.selectPlaceholder}
                    </option>
                    {QUOTE_PROJECT_LOCATION_VALUES.map((val) => (
                      <option key={val} value={val}>
                        {dict.quoteForm.locations[val]}
                      </option>
                    ))}
                  </select>
                  <SelectChevronSvg />
                </div>
                {errors.projectLocation ? (
                  <p
                    id="quote-project-location-error"
                    role="alert"
                    className={`${styles.errorText} t-caption`}
                    data-error-for="projectLocation"
                  >
                    {errors.projectLocation}
                  </p>
                ) : null}
              </div>

              {/* Upload Drawings or BOQ (`103:387`); P5-T4 item 8: up to 3 checked files. */}
              <div className={styles.uploadGroup} data-quote-attachments="">
                <div className={styles.uploadBox}>
                  <input
                    ref={fileInputRef}
                    id="quote-attachment"
                    type="file"
                    multiple
                    accept={QUOTE_ATTACHMENT_ACCEPT}
                    className={styles.hiddenFileInput}
                    aria-describedby={
                      attachmentRefusalText
                        ? 'quote-attachment-limits quote-attachment-error'
                        : 'quote-attachment-limits'
                    }
                    aria-invalid={attachmentRefusalText ? true : undefined}
                    data-quote-attachment-input=""
                    onChange={(event) => {
                      void handleFilesChosen(event.currentTarget)
                    }}
                  />
                  <label htmlFor="quote-attachment" className={styles.uploadLabel}>
                    <span className={styles.uploadIcon}>
                      <UploadSvg />
                    </span>
                    <span className={styles.uploadTextCol}>
                      <span className={`${styles.uploadTitle} t-body-s`}>
                        {dict.quoteForm.uploadTitle}
                      </span>
                      <span
                        id="quote-attachment-limits"
                        className={`${styles.uploadSubtitle} t-caption-s`}
                        data-quote-attachment-limits=""
                      >
                        {dict.quoteForm.uploadSubtitle}
                      </span>
                    </span>
                  </label>
                </div>
                {attachmentRefusalText ? (
                  <p
                    id="quote-attachment-error"
                    role="alert"
                    className={`${styles.errorText} t-caption`}
                    data-quote-attachment-error=""
                  >
                    {attachmentRefusalText}
                  </p>
                ) : null}
                {attachments.length > 0 ? (
                  <ul className={styles.attachmentList} aria-label={dict.quoteForm.uploadListLabel}>
                    {attachments.map((attachment, index) => (
                      <li
                        key={attachment.key}
                        className={styles.attachmentItem}
                        data-quote-attachment=""
                      >
                        <span className={`${styles.attachmentName} t-body-s`} dir="auto">
                          {attachment.file.name}
                        </span>
                        <span className={`${styles.attachmentSize} t-caption-s`}>
                          {formatAttachmentSize(attachment.file.size, dict.quoteForm)}
                        </span>
                        <button
                          type="button"
                          className={styles.attachmentRemove}
                          aria-label={formatAttachmentRemoveLabel(
                            dict.quoteForm.uploadRemoveLabel,
                            attachment.file.name,
                          )}
                          data-quote-attachment-remove=""
                          onClick={() => {
                            removeAttachment(index)
                          }}
                        >
                          <span aria-hidden="true">×</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                ) : null}
                <p className="sr-only" aria-live="polite" data-quote-attachment-count="">
                  {formatAttachmentCount(
                    dict.quoteForm.uploadCountTemplate,
                    attachments.length,
                    QUOTE_ATTACHMENT_MAX_FILES,
                  )}
                </p>
              </div>

              <Button
                type="button"
                variant="Dark"
                size="md"
                showArrow
                fullWidth
                onClick={handleNextFromStep1}
                data-quote-next="step-1"
              >
                {dict.quoteForm.continueToContact}
              </Button>
            </div>
          ) : null}

          {/* ================================================================
              STEP 2: Contact details (`103:391`)
              ================================================================ */}
          {step === 2 ? (
            <div className={styles.stepBody} data-quote-step="2">
              <div className={styles.twoColRow}>
                <div className={styles.fieldGroup}>
                  <label htmlFor="quote-name" className={`${styles.fieldLabel} t-label-caps`}>
                    {dict.quoteForm.fullNameLabel}
                    {requiredMark}
                  </label>
                  <input
                    ref={nameInputRef}
                    id="quote-name"
                    name="name"
                    type="text"
                    required
                    autoComplete="name"
                    maxLength={QUOTE_FIELD_MAX_LENGTH.name}
                    value={name}
                    placeholder={dict.quoteForm.fullNamePlaceholder}
                    aria-invalid={Boolean(errors.name)}
                    aria-describedby={errors.name ? 'quote-name-error' : undefined}
                    onChange={(event) => {
                      setName(event.target.value)
                      if (errors.name) {
                        setErrors((curr) => ({ ...curr, name: undefined }))
                      }
                    }}
                    className={`${styles.inputControl} ${errors.name ? styles.inputError : ''} t-body-s`}
                    data-field="name"
                  />
                  {errors.name ? (
                    <p
                      id="quote-name-error"
                      role="alert"
                      className={`${styles.errorText} t-caption`}
                      data-error-for="name"
                    >
                      {errors.name}
                    </p>
                  ) : null}
                </div>

                <div className={styles.fieldGroup}>
                  <label htmlFor="quote-company" className={`${styles.fieldLabel} t-label-caps`}>
                    {dict.quoteForm.companyLabel}
                  </label>
                  <input
                    ref={companyInputRef}
                    id="quote-company"
                    name="company"
                    type="text"
                    autoComplete="organization"
                    maxLength={QUOTE_FIELD_MAX_LENGTH.company}
                    value={company}
                    placeholder={dict.quoteForm.companyPlaceholder}
                    aria-invalid={Boolean(errors.company)}
                    aria-describedby={errors.company ? 'quote-company-error' : undefined}
                    onChange={(event) => {
                      setCompany(event.target.value)
                      if (errors.company) {
                        setErrors((curr) => ({ ...curr, company: undefined }))
                      }
                    }}
                    className={`${styles.inputControl} ${errors.company ? styles.inputError : ''} t-body-s`}
                    data-field="company"
                  />
                  {errors.company ? (
                    <p
                      id="quote-company-error"
                      role="alert"
                      className={`${styles.errorText} t-caption`}
                      data-error-for="company"
                    >
                      {errors.company}
                    </p>
                  ) : null}
                </div>
              </div>

              <div className={styles.twoColRow}>
                <div className={styles.fieldGroup}>
                  <label htmlFor="quote-phone" className={`${styles.fieldLabel} t-label-caps`}>
                    {dict.quoteForm.mobileWhatsappLabel}
                    {requiredMark}
                  </label>
                  <div
                    className={`${styles.phoneInputWrap} ${errors.phone ? styles.inputError : ''}`}
                    dir="ltr"
                  >
                    <span className={`${styles.phonePrefix} t-body-s`}>
                      {dict.quoteForm.mobilePrefix}
                    </span>
                    <input
                      ref={phoneInputRef}
                      id="quote-phone"
                      name="phone"
                      type="tel"
                      dir="ltr"
                      required
                      autoComplete="tel"
                      inputMode="tel"
                      maxLength={QUOTE_FIELD_MAX_LENGTH.phone}
                      value={phone}
                      placeholder={dict.quoteForm.mobilePlaceholder}
                      aria-invalid={Boolean(errors.phone)}
                      aria-describedby={errors.phone ? 'quote-phone-error' : undefined}
                      onChange={(event) => {
                        setPhone(event.target.value)
                        if (errors.phone) {
                          setErrors((curr) => ({ ...curr, phone: undefined }))
                        }
                      }}
                      className={`${styles.phoneBareInput} t-body-s`}
                      data-field="phone"
                    />
                  </div>
                  {errors.phone ? (
                    <p
                      id="quote-phone-error"
                      role="alert"
                      className={`${styles.errorText} t-caption`}
                      data-error-for="phone"
                    >
                      {errors.phone}
                    </p>
                  ) : null}
                </div>

                <div className={styles.fieldGroup}>
                  <label htmlFor="quote-email" className={`${styles.fieldLabel} t-label-caps`}>
                    {dict.quoteForm.emailLabel}
                    {requiredMark}
                  </label>
                  <input
                    ref={emailInputRef}
                    id="quote-email"
                    name="email"
                    type="email"
                    dir="ltr"
                    required
                    autoComplete="email"
                    maxLength={QUOTE_FIELD_MAX_LENGTH.email}
                    value={email}
                    placeholder={dict.quoteForm.emailPlaceholder}
                    aria-invalid={Boolean(errors.email)}
                    aria-describedby={errors.email ? 'quote-email-error' : undefined}
                    onChange={(event) => {
                      setEmail(event.target.value)
                      if (errors.email) {
                        setErrors((curr) => ({ ...curr, email: undefined }))
                      }
                    }}
                    className={`${styles.inputControl} ${errors.email ? styles.inputError : ''} t-body-s`}
                    data-field="email"
                  />
                  {errors.email ? (
                    <p
                      id="quote-email-error"
                      role="alert"
                      className={`${styles.errorText} t-caption`}
                      data-error-for="email"
                    >
                      {errors.email}
                    </p>
                  ) : null}
                </div>
              </div>

              {/* Preferred way to reach you (`103:399`) */}
              <fieldset className={styles.fieldset}>
                <legend className={`${styles.fieldLabel} t-label-caps`}>
                  {dict.quoteForm.preferredContactLabel}
                </legend>
                <div className={styles.chipsRow}>
                  {QUOTE_PREFERRED_CONTACT_VALUES.map((channel) => {
                    const isSelected = preferredContact === channel
                    return (
                      <button
                        key={channel}
                        type="button"
                        aria-pressed={isSelected}
                        data-preferred-chip={channel}
                        onClick={() => {
                          setPreferredContact(channel)
                        }}
                        className={`${styles.chipBtn} ${isSelected ? styles.chipBtnSelected : ''} t-body-s`}
                      >
                        {isSelected ? (
                          <span className={styles.chipCheckIcon}>
                            <ChipCheckSvg />
                          </span>
                        ) : null}
                        <span>{dict.quoteForm.preferredChannels[channel]}</span>
                      </button>
                    )
                  })}
                </div>
              </fieldset>

              <div className={styles.actionsRow}>
                <button
                  type="button"
                  onClick={() => {
                    goToStep(1)
                  }}
                  className={`${styles.backBtn} t-label-button`}
                  data-quote-back="step-2"
                >
                  {dict.quoteForm.backButton}
                </button>
                <Button
                  type="button"
                  variant="Dark"
                  size="md"
                  showArrow
                  onClick={handleNextFromStep2}
                  className={styles.flexSubmitBtn}
                  data-quote-next="step-2"
                >
                  {dict.quoteForm.continueToReview}
                </Button>
              </div>
            </div>
          ) : null}

          {/* ================================================================
              STEP 3: Review & send (`103:406`)
              ================================================================ */}
          {step === 3 ? (
            <div className={styles.stepBody} data-quote-step="3">
              {/* Review Summary Box (`103:411`) */}
              <div className={styles.summaryBox} data-quote-summary>
                <div className={styles.summaryRow}>
                  <span className={`${styles.summaryLabel} t-body-s`}>
                    {dict.quoteForm.summaryProjectLabel}
                  </span>
                  <span className={`${styles.summaryValue} t-body-s`}>
                    {`${summaryProjectTypeText} · ${summaryProjectStageText}`}
                  </span>
                </div>
                <div className={styles.summaryRow}>
                  <span className={`${styles.summaryLabel} t-body-s`}>
                    {dict.quoteForm.summaryServicesLabel}
                  </span>
                  <span className={`${styles.summaryValue} t-body-s`}>{summaryServicesText}</span>
                </div>
                <div className={styles.summaryRow}>
                  <span className={`${styles.summaryLabel} t-body-s`}>
                    {dict.quoteForm.summaryLocationLabel}
                  </span>
                  <span className={`${styles.summaryValue} t-body-s`}>{summaryLocationText}</span>
                </div>
                <div className={styles.summaryRow}>
                  <span className={`${styles.summaryLabel} t-body-s`}>
                    {dict.quoteForm.summaryFilesLabel}
                  </span>
                  <span className={`${styles.summaryValue} t-body-s`} data-quote-summary-files="">
                    {displayFilesSummary}
                  </span>
                </div>
                <div className={styles.summaryRow}>
                  <span className={`${styles.summaryLabel} t-body-s`}>
                    {dict.quoteForm.summaryContactLabel}
                  </span>
                  <span className={`${styles.summaryValue} t-body-s`}>{displayContactSummary}</span>
                </div>
              </div>

              {/* Optional Message (`103:417`) */}
              <div className={styles.fieldGroup}>
                <label htmlFor="quote-message" className={`${styles.fieldLabel} t-label-caps`}>
                  {dict.quoteForm.messageOptionalLabel}
                </label>
                <textarea
                  ref={messageInputRef}
                  id="quote-message"
                  name="message"
                  rows={3}
                  maxLength={QUOTE_FIELD_MAX_LENGTH.message}
                  value={message}
                  placeholder={dict.quoteForm.messagePlaceholder}
                  aria-invalid={Boolean(errors.message)}
                  aria-describedby={errors.message ? 'quote-message-error' : undefined}
                  onChange={(event) => {
                    setMessage(event.target.value)
                    if (errors.message) {
                      setErrors((curr) => ({ ...curr, message: undefined }))
                    }
                  }}
                  className={`${styles.textareaControl} ${errors.message ? styles.inputError : ''} t-body-s`}
                  data-field="message"
                />
                {errors.message ? (
                  <p
                    id="quote-message-error"
                    role="alert"
                    className={`${styles.errorText} t-caption`}
                    data-error-for="message"
                  >
                    {errors.message}
                  </p>
                ) : null}
              </div>

              {/* Reply note (`103:418`) */}
              <div className={styles.replyNoteRow}>
                <span className={styles.replyNoteCheck}>
                  <ReplyNoteCheckSvg />
                </span>
                <span className={`${styles.replyNoteText} t-body-s`}>
                  {dict.quoteForm.replyNote}
                </span>
              </div>

              {/* Consent Checkbox (`D4`) */}
              <div className={styles.consentBlock}>
                <label htmlFor="quote-consent" className={styles.consentLabel}>
                  <input
                    ref={consentInputRef}
                    id="quote-consent"
                    name="consent"
                    type="checkbox"
                    required
                    checked={consent}
                    aria-invalid={Boolean(errors.consent)}
                    aria-describedby={errors.consent ? 'quote-consent-error' : undefined}
                    onChange={(event) => {
                      setConsent(event.target.checked)
                      if (errors.consent) {
                        setErrors((curr) => ({ ...curr, consent: undefined }))
                      }
                    }}
                    className={styles.consentCheckbox}
                    data-field="consent"
                  />
                  <span className={`${styles.consentText} t-caption-s`}>
                    <span>{dict.quoteForm.consentPrefix}</span>{' '}
                    <CmsLink
                      href={`/${locale}/privacy`}
                      newTab
                      className={styles.privacyLink}
                      data-privacy-link
                    >
                      {dict.quoteForm.consentPrivacyLinkLabel}
                      <span className="sr-only"> {dict.quoteForm.opensInNewTab}</span>
                    </CmsLink>
                    {requiredMark}
                  </span>
                </label>
                {errors.consent ? (
                  <p
                    id="quote-consent-error"
                    role="alert"
                    className={`${styles.errorText} t-caption`}
                    data-error-for="consent"
                  >
                    {errors.consent}
                  </p>
                ) : null}
              </div>

              <div className={styles.actionsRow}>
                <button
                  type="button"
                  onClick={() => {
                    goToStep(2)
                  }}
                  className={`${styles.backBtn} t-label-button`}
                  data-quote-back="step-3"
                >
                  {dict.quoteForm.backButton}
                </button>
                <Button
                  type="submit"
                  variant="Gold"
                  size="md"
                  showArrow
                  disabled={isSubmitting}
                  aria-busy={isSubmitting}
                  className={styles.flexSubmitBtn}
                  data-quote-submit
                >
                  {isSubmitting ? dict.quoteForm.sendingButton : dict.quoteForm.sendRequestButton}
                </Button>
              </div>
            </div>
          ) : null}
        </form>
      </div>

      {/* ====================================================================
          Overlay: Message Sent Successfully (`28:1686`)
          ==================================================================== */}
      {isSuccessOpen ? (
        <div
          className={styles.modalBackdrop}
          role="dialog"
          aria-modal="true"
          aria-labelledby="quote-message-sent-title"
          data-component="message-sent-dialog"
          onKeyDown={handleModalKeyDown}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              handleCloseSuccessModal()
            }
          }}
        >
          <div className={styles.modalCard}>
            <div className={styles.modalEmblemOuter} aria-hidden="true">
              <SuccessCheckEmblemSvg />
            </div>

            <h3 id="quote-message-sent-title" className={`${styles.modalTitle} t-h3`}>
              {dict.overlays.messageSentTitle}
            </h3>

            <p className={`${styles.modalBody} t-body-m`}>{dict.overlays.messageSentBody}</p>

            <button
              ref={modalCloseBtnRef}
              type="button"
              onClick={handleCloseSuccessModal}
              className={`${styles.modalCloseBtn} t-label-button`}
              data-modal-close
            >
              {dict.overlays.backToWebsite}
            </button>
          </div>
        </div>
      ) : null}

      {/* ====================================================================
          Overlay: Message Failed (docs/05-design.md decision 10: the "Message sent" dialog
          with the danger icon and a retry button). Generic text only (P5-T1 §3).
          ==================================================================== */}
      {formError !== null ? (
        <div
          className={styles.modalBackdrop}
          role="alertdialog"
          aria-modal="true"
          aria-labelledby="quote-message-failed-title"
          aria-describedby="quote-message-failed-body"
          data-component="message-failed-dialog"
          data-form-error={formError}
          onKeyDown={handleModalKeyDown}
          onClick={(event) => {
            if (event.target === event.currentTarget) {
              handleCloseSuccessModal()
            }
          }}
        >
          <div className={styles.modalCard}>
            <div
              className={`${styles.modalEmblemOuter} ${styles.modalEmblemDanger}`}
              aria-hidden="true"
            >
              <FailedEmblemSvg />
            </div>

            <h3 id="quote-message-failed-title" className={`${styles.modalTitle} t-h3`}>
              {dict.overlays.messageFailedTitle}
            </h3>

            <p id="quote-message-failed-body" className={`${styles.modalBody} t-body-m`}>
              {formError === 'rateLimited'
                ? dict.overlays.messageFailedRateLimited
                : formError === 'invalid'
                  ? dict.overlays.messageFailedInvalid
                  : formError === 'attachments'
                    ? dict.overlays.messageFailedAttachments
                    : dict.overlays.messageFailedUnavailable}
            </p>

            <button
              ref={modalCloseBtnRef}
              type="button"
              onClick={handleCloseSuccessModal}
              className={`${styles.modalCloseBtn} t-label-button`}
              data-modal-close
            >
              {dict.actions.tryAgain}
            </button>
          </div>
        </div>
      ) : null}
    </>
  )
}

function FailedEmblemSvg(): ReactElement {
  return (
    <svg
      width="40"
      height="40"
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <circle cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="2" />
      <path d="M12 7v6" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
      <circle cx="12" cy="16.5" r="1.2" fill="currentColor" />
    </svg>
  )
}
