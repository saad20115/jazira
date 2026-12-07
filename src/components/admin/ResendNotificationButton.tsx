'use client'

import {
  useAuth,
  useConfig,
  useDocumentInfo,
  useField,
  useFormFields,
  useTranslation,
} from '@payloadcms/ui'
import React from 'react'

import { resendOffer, type ResendOffer } from '../../admin/quoteResend'

/**
 * P5-T2 §2 — "Resend notification" in the quote-request edit view. Shown to admins only, when the
 * sales-inbox e-mail has `failed` or (P2-T10 §9) has stayed `pending` long enough that its job may
 * never have been queued. It calls the admin-only endpoint
 * `POST /api/quote-requests/:id/resend-notification`, which re-checks the role and the state on
 * the server (an editor gets 403; a request that cannot be resent gets 409, so no double send).
 *
 * P2-T10 §6: the button never reloads the page. A reload (`router.refresh()`) re-renders the edit
 * view, and Payload's form then replaces its whole state with the server's, which silently dropped
 * any unsaved status or notes. After a queued resend only the shown e-mail state is updated, and
 * without marking the form as changed.
 */
type ResendState = 'idle' | 'sending' | 'queued' | 'refused' | 'error'

const COPY = {
  ar: {
    button: 'إعادة إرسال الإشعار',
    sending: 'جارٍ الإرسال…',
    queued: 'أُضيف الإرسال إلى قائمة الانتظار. تتغير الحالة إلى «تم الإرسال» خلال دقيقة تقريباً.',
    refused: 'لا حاجة لإعادة الإرسال الآن: الإشعار أُرسل أو ما زال في قائمة الانتظار.',
    error: 'تعذّرت إعادة الإرسال. حاول مرة أخرى.',
    hintFailed: 'فشل إرسال إشعار هذا الطلب إلى بريد المبيعات.',
    hintNeverQueued: 'لم يُرسل إشعار هذا الطلب إلى بريد المبيعات بعد.',
  },
  en: {
    button: 'Resend notification',
    sending: 'Sending…',
    queued: 'The resend is queued. The status changes to "Sent" in about a minute.',
    refused: 'No resend needed now: the notification was sent or is still waiting to be sent.',
    error: 'The resend failed. Please try again.',
    hintFailed: 'The sales-inbox notification for this request failed.',
    hintNeverQueued: 'The sales inbox has not been told about this request yet.',
  },
} as const

export const ResendNotificationButton: React.FC = () => {
  const { i18n } = useTranslation()
  const copy = i18n.language === 'ar' ? COPY.ar : COPY.en
  const { user } = useAuth<{ role?: string }>()
  const { id } = useDocumentInfo()
  const { config } = useConfig()
  const { setValue: setEmailStatus, value: emailStatus } = useField<string>({
    path: 'emailStatus',
  })
  const createdAt = useFormFields(([fields]) => {
    // The field can be absent from the form state while it loads.
    return 'createdAt' in fields ? fields.createdAt.value : undefined
  })
  const [state, setState] = React.useState<ResendState>('idle')
  const [clickedOffer, setClickedOffer] = React.useState<ResendOffer>(null)
  const offer = clickedOffer ?? resendOffer(emailStatus, createdAt, new Date())

  if (user?.role !== 'admin' || id === undefined || (offer === null && state === 'idle')) {
    return null
  }

  const resend = async () => {
    setClickedOffer(offer)
    setState('sending')
    try {
      const response = await fetch(
        `${config.serverURL}${config.routes.api}/quote-requests/${String(id)}/resend-notification`,
        { method: 'POST', credentials: 'include' },
      )
      if (response.status === 202) {
        setState('queued')
        // Show the new state without touching the rest of the form (`true`: not a user change).
        setEmailStatus('pending', true)
        return
      }
      setState(response.status === 409 ? 'refused' : 'error')
    } catch {
      setState('error')
    }
  }

  return (
    <div data-testid="quote-resend-notification" style={{ marginBottom: '1.5rem' }}>
      <p style={{ margin: '0 0 0.5rem', fontSize: '0.8rem' }}>
        {offer === 'never-queued' ? copy.hintNeverQueued : copy.hintFailed}
      </p>
      <button
        type="button"
        className="btn btn--style-secondary btn--size-small"
        disabled={state === 'sending' || state === 'queued'}
        onClick={() => {
          void resend()
        }}
      >
        {state === 'sending' ? copy.sending : copy.button}
      </button>
      {state === 'queued' ? (
        <p role="status" style={{ margin: '0.5rem 0 0', fontSize: '0.8rem' }}>
          {copy.queued}
        </p>
      ) : null}
      {state === 'refused' ? (
        <p role="status" style={{ margin: '0.5rem 0 0', fontSize: '0.8rem' }}>
          {copy.refused}
        </p>
      ) : null}
      {state === 'error' ? (
        <p role="alert" style={{ margin: '0.5rem 0 0', fontSize: '0.8rem' }}>
          {copy.error}
        </p>
      ) : null}
    </div>
  )
}
