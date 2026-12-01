'use client'

import { useTranslation } from '@payloadcms/ui'
import React from 'react'

import { formatMakkahDateTime } from '../../admin/makkahTime'

/**
 * P2-T10 §4 — a date column in Makkah time, whatever zone the viewer's computer is set to.
 */
export const MakkahDateCell: React.FC<{ cellData?: unknown }> = ({ cellData }) => {
  const { i18n } = useTranslation()
  const language = i18n.language === 'ar' ? 'ar' : 'en'
  const text =
    typeof cellData === 'string' || cellData instanceof Date
      ? formatMakkahDateTime(cellData, language)
      : ''
  return <span data-testid="makkah-date-cell">{text}</span>
}
