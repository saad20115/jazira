'use client'

import React from 'react'

import { requestedServiceLabel } from '../../admin/quoteServiceLabel'

/**
 * P2-T10 §5 — the "Requested Service" list cell of a quote request: the service the visitor chose
 * (`serviceTitle`), also when no service document is linked (every web submission).
 */
export const QuoteServiceCell: React.FC<{ cellData?: unknown; rowData?: unknown }> = ({
  cellData,
  rowData,
}) => {
  const label = requestedServiceLabel(cellData, rowData)
  return <span data-testid="quote-service-cell">{label === '' ? '—' : label}</span>
}
