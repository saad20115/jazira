import type { Where } from 'payload'
import { describe, expect, it } from 'vitest'

import { nextCopyLabel } from './_shared/duplicateUnique'
import { expandPhoneSearch, phoneSearchVariants } from './quotePhoneSearch'
import { csvCell, QUOTE_CSV_MAX_ROWS, quoteRequestsToCsv } from './quoteRequestsCsv'

describe('P2-T10 §11 a local phone number finds the E.164 record', () => {
  it('adds the E.164 spelling of a number typed the Saudi way', () => {
    expect(phoneSearchVariants('0573534185')).toEqual(['+966573534185'])
    expect(phoneSearchVariants('057 353 4185')).toEqual(['0573534185', '+966573534185'])
    expect(phoneSearchVariants('00966573534185')).toEqual(['+966573534185'])
    expect(phoneSearchVariants('0573')).toEqual(['+966573'])
  })

  it('leaves names, e-mails and E.164 input alone', () => {
    expect(phoneSearchVariants('Ahmed')).toEqual([])
    expect(phoneSearchVariants('a@example.test')).toEqual([])
    expect(phoneSearchVariants('+966573534185')).toEqual([])
  })

  it('widens a phone condition inside the list search, keeping the other conditions', () => {
    const listSearch: Where = {
      and: [
        { status: { equals: 'new' } },
        {
          or: [{ name: { like: '0573534185' } }, { phone: { like: '0573534185' } }],
        },
      ],
    }
    expect(expandPhoneSearch(listSearch)).toEqual({
      and: [
        { status: { equals: 'new' } },
        {
          or: [
            { name: { like: '0573534185' } },
            {
              or: [{ phone: { like: '0573534185' } }, { phone: { like: '+966573534185' } }],
            },
          ],
        },
      ],
    })
    expect(expandPhoneSearch({ phone: { equals: '+966573534185' } })).toEqual({
      phone: { equals: '+966573534185' },
    })
  })
})

describe('P2-T10 §12 CSV export cap and formula-safe phone column', () => {
  it('caps one export', () => {
    expect(QUOTE_CSV_MAX_ROWS).toBe(5000)
  })

  it('every phone cell is neutralised, whatever its first character', () => {
    const phones = ['+966573534185', '=1+1', '-1', '@SUM(A1)', '\t0573534185', '\r0573534185']
    const csv = quoteRequestsToCsv(
      phones.map((phone, index) => ({
        id: index + 1,
        createdAt: '2026-11-10T10:00:00.000Z',
        name: 'A',
        email: 'a@example.test',
        phone,
      })),
      'en',
    )
    const rows = csv.slice(1).split('\r\n').filter(Boolean).slice(1)
    expect(rows).toHaveLength(phones.length)
    phones.forEach((phone, index) => {
      expect(rows[index]).toContain(`,${csvCell(phone)},`)
      expect(csvCell(phone).startsWith(`"'`)).toBe(true)
    })
  })
})

describe('P2-T10 §8 duplicating an item twice', () => {
  it('gives each copy of a unique name the next free label', () => {
    expect(nextCopyLabel('Daikin', [])).toBe('Daikin - Copy')
    expect(nextCopyLabel('Daikin', ['Daikin - Copy'])).toBe('Daikin - Copy 2')
    expect(nextCopyLabel('Daikin', ['Daikin - Copy', 'Daikin - Copy 2'])).toBe('Daikin - Copy 3')
    expect(nextCopyLabel('x'.repeat(160), [], 160)).toHaveLength(160)
  })
})
