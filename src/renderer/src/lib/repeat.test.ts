import { describe, expect, it } from 'vitest'
import type { Expense, ExpenseCard } from '../../../shared/types'
import { dueRepeats, isTemplate, repeatDate, repeatDraft, repeatingIds, showsRepeat } from './repeat'

let seq = 0
const exp = (over: Partial<Expense> & { date: string }): Expense => {
  seq++
  const t = `${over.date}T10:00:00.000Z`
  return {
    id: `e${seq}`,
    amount: 15.99,
    originalAmount: null,
    originalCurrency: null,
    fxRate: null,
    cardId: null,
    merchant: `M${seq}`,
    category: 'subscriptions',
    note: '',
    source: 'manual',
    repeats: false,
    repeatOf: null,
    createdAt: t,
    updatedAt: t,
    ...over
  }
}
const template = (date: string, over: Partial<Expense> = {}): Expense => exp({ date, repeats: true, ...over })
const ids = (list: { template: Expense; date: string }[]): [string, string][] => list.map((d) => [d.template.id, d.date])

describe('repeatDate', () => {
  it('is the template’s day in the month of today', () => {
    expect(repeatDate('2026-10-15', '2026-11-20')).toBe('2026-11-15')
    expect(repeatDate('2025-01-03', '2026-11-01')).toBe('2026-11-03')
  })

  it('is the month’s last day when the month is shorter: 31 → 30, and 28 or 29 in February', () => {
    expect(repeatDate('2026-10-31', '2026-11-30')).toBe('2026-11-30')
    expect(repeatDate('2027-01-31', '2027-02-10')).toBe('2027-02-28')
    expect(repeatDate('2028-01-30', '2028-02-10')).toBe('2028-02-29')
    expect(repeatDate('2026-11-30', '2026-12-30')).toBe('2026-12-30')
  })
})

describe('dueRepeats', () => {
  it('a template from an earlier month is due from its day on, at that day', () => {
    const t = template('2026-10-15')
    expect(ids(dueRepeats([t], '2026-11-15'))).toEqual([[t.id, '2026-11-15']])
    expect(ids(dueRepeats([t], '2026-11-30'))).toEqual([[t.id, '2026-11-15']])
    // Months back: still only this month's.
    expect(ids(dueRepeats([template('2026-03-15', { id: 'old' })], '2026-11-20'))).toEqual([['old', '2026-11-15']])
  })

  it('before its day it is not due', () => {
    expect(dueRepeats([template('2026-10-15')], '2026-11-14')).toEqual([])
  })

  it('the 31st is due on the 30th of a 30-day month, and on the 28th of a February', () => {
    const t = template('2026-10-31')
    expect(dueRepeats([t], '2026-11-29')).toEqual([])
    expect(ids(dueRepeats([t], '2026-11-30'))).toEqual([[t.id, '2026-11-30']])
    const jan = template('2027-01-31')
    expect(dueRepeats([jan], '2027-02-27')).toEqual([])
    expect(ids(dueRepeats([jan], '2027-02-28'))).toEqual([[jan.id, '2027-02-28']])
  })

  it('a template dated this month (or later) is not due: it is this month’s', () => {
    expect(dueRepeats([template('2026-11-02')], '2026-11-20')).toEqual([])
    expect(dueRepeats([template('2026-12-02')], '2026-11-20')).toEqual([])
  })

  it('an occurrence dated this month means it is not due, whatever its day', () => {
    const t = template('2026-10-15')
    expect(dueRepeats([t, exp({ date: '2026-11-03', repeatOf: t.id })], '2026-11-20')).toEqual([])
    // An occurrence of an earlier month says nothing about this one.
    expect(ids(dueRepeats([t, exp({ date: '2026-10-15', repeatOf: t.id })], '2026-11-20'))).toEqual([[t.id, '2026-11-15']])
    // Another series' occurrence this month neither.
    expect(ids(dueRepeats([t, exp({ date: '2026-11-03', repeatOf: 'someone-else' })], '2026-11-20'))).toEqual([[t.id, '2026-11-15']])
  })

  it('a stopped series is not due; neither is a plain expense, nor an occurrence', () => {
    expect(dueRepeats([exp({ date: '2026-10-15', repeats: false })], '2026-11-20')).toEqual([])
    expect(dueRepeats([exp({ date: '2026-10-15', repeatOf: 'x' })], '2026-11-20')).toEqual([])
  })

  it('a deleted occurrence (gone from the list) makes it due again', () => {
    const t = template('2026-10-15')
    const occ = exp({ date: '2026-11-15', repeatOf: t.id })
    expect(dueRepeats([t, occ], '2026-11-20')).toEqual([])
    expect(ids(dueRepeats([t], '2026-11-20'))).toEqual([[t.id, '2026-11-15']])
  })

  it('lists them by due date, then by merchant', () => {
    const a = template('2026-10-20', { merchant: 'Spotify' })
    const b = template('2026-09-05', { merchant: 'Rent' })
    const c = template('2026-10-20', { merchant: 'Netflix' })
    expect(dueRepeats([a, b, c], '2026-11-25').map((d) => d.template.merchant)).toEqual(['Rent', 'Netflix', 'Spotify'])
  })
})

describe('the repeat mark', () => {
  it('is on a template that repeats and on the occurrences of one, nowhere else', () => {
    const t = template('2026-10-15')
    const stopped = exp({ date: '2026-10-01' })
    const rows = [t, stopped, exp({ date: '2026-11-15', repeatOf: t.id }), exp({ date: '2026-11-01', repeatOf: stopped.id }), exp({ date: '2026-11-02' })]
    const repeating = repeatingIds(rows)
    expect([...repeating]).toEqual([t.id])
    expect(rows.map((r) => showsRepeat(r, repeating))).toEqual([true, false, true, false, false])
    expect(isTemplate(t)).toBe(true)
    expect(isTemplate({ repeats: true, repeatOf: t.id })).toBe(false)
  })
})

describe('repeatDraft', () => {
  const card = (id: string, archived = false): ExpenseCard => ({ id, name: id, last4: '', kind: 'credit', archived, createdAt: '', updatedAt: '' })

  it('fills the sheet from the template on the day it is due', () => {
    const t = template('2026-10-15', { amount: 15.99, cardId: 'visa', merchant: 'Netflix', category: 'subscriptions', note: 'family plan' })
    expect(repeatDraft(t, '2026-11-15', 'CAD', [card('visa')])).toEqual({
      amount: '15.99',
      currency: 'CAD',
      fx: null,
      refund: false,
      date: '2026-11-15',
      cardId: 'visa',
      category: 'subscriptions',
      merchant: 'Netflix',
      note: 'family plan'
    })
  })

  it('one paid in another currency keeps that currency and what was paid; the rate is left for the sheet to fetch', () => {
    const t = template('2026-10-03', { amount: 16.84, originalAmount: 12, originalCurrency: 'USD', fxRate: 1.4034, cardId: 'visa' })
    expect(repeatDraft(t, '2026-11-03', 'CAD', [card('visa')])).toMatchObject({ amount: '12.00', currency: 'USD', fx: null, date: '2026-11-03' })
  })

  it('a card archived since is left out; a refund stays a refund', () => {
    const t = template('2026-10-03', { amount: -5, cardId: 'old' })
    expect(repeatDraft(t, '2026-11-03', 'CAD', [card('old', true)])).toMatchObject({ amount: '5.00', refund: true, cardId: null })
  })
})
