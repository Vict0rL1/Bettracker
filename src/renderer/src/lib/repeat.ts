import type { Expense, ExpenseCard } from '../../../shared/types'
import { daysInMonth, toDateStr } from './dates'
import { formatAmountText, paidInAnother, type ExpenseDraft } from './expenseForm'

/**
 * Expenses that repeat every month (migration 010): a subscription, the rent.
 * The first expense of a series is its template (`repeats`, no `repeatOf`);
 * each later one is an occurrence (`repeatOf` = the template's id). Nothing
 * is added by itself: a template that is due this month is offered on the
 * Expenses view ("Repeats this month"), and an occurrence is saved only when
 * the user adds it. Only the current month is ever offered: a month the app
 * wasn't opened in is not filled in afterwards.
 */

/** The first expense of a series that repeats (an occurrence is never one). */
export const isTemplate = (e: Pick<Expense, 'repeats' | 'repeatOf'>): boolean => e.repeats && e.repeatOf === null

/** "YYYY-MM-DD" → [year, month 0–11, day]. */
const parts = (date: string): [number, number, number] => {
  const [y, m, d] = date.split('-').map(Number)
  return [y, m - 1, d]
}

/**
 * The day a template comes back in the month of `today`: its own day of the month, or that month's last day when the
 * month is shorter (the 31st is the 30th in November, the 28th or 29th in February).
 */
export function repeatDate(templateDate: string, today: string): string {
  const [, , day] = parts(templateDate)
  const [year, month] = parts(today)
  return toDateStr(year, month, Math.min(day, daysInMonth({ year, month })))
}

/** A template of the series that is due this month, and the day it is due. */
export interface DueRepeat {
  template: Expense
  date: string
}

/**
 * The templates due in the month of `today` (a local "YYYY-MM-DD"), by due date, then merchant. A template is due
 * when:
 *  - it repeats (it is a template: `repeats` and no `repeatOf`);
 *  - its own month is before this month (one dated this month, or later, has nothing to come back to yet);
 *  - no expense of its series (itself, or one whose `repeatOf` is its id) is dated this month;
 *  - today is its day of the month, or later (repeatDate: the day, or this month's last).
 * Only this month: a month gone by without it is not offered afterwards. A deleted occurrence is gone from the list,
 * so the template is due again (the card's "Not now" hides it for the month).
 */
export function dueRepeats(expenses: readonly Expense[], today: string): DueRepeat[] {
  const month = today.slice(0, 7)
  // The series with an expense dated this month: the template itself, or one of its occurrences.
  const done = new Set<string>()
  for (const e of expenses) if (e.date.slice(0, 7) === month) done.add(e.repeatOf ?? e.id)
  const due: DueRepeat[] = []
  for (const t of expenses) {
    if (!isTemplate(t) || t.date.slice(0, 7) >= month || done.has(t.id)) continue
    const date = repeatDate(t.date, today)
    if (today >= date) due.push({ template: t, date })
  }
  return due.sort((a, b) => (a.date !== b.date ? (a.date < b.date ? -1 : 1) : a.template.merchant.localeCompare(b.template.merchant)))
}

/** The ids of the templates that still repeat: their occurrences show the repeat mark too. */
export const repeatingIds = (expenses: readonly Expense[]): ReadonlySet<string> => new Set(expenses.filter(isTemplate).map((e) => e.id))

/** Whether a row shows the repeat mark: a template that repeats, or an occurrence of one. */
export const showsRepeat = (e: Pick<Expense, 'repeats' | 'repeatOf'>, repeating: ReadonlySet<string>): boolean =>
  isTemplate(e) || (e.repeatOf !== null && repeating.has(e.repeatOf))

/**
 * The expense sheet's boxes for this month's occurrence of a template: its amount, card (while still active),
 * merchant, category and note, on `date`. One paid in another currency keeps that currency and what was paid, and the
 * rate is left to the sheet, which fetches that day's (`fx` null).
 */
export function repeatDraft(template: Expense, date: string, main: string, cards: readonly ExpenseCard[]): ExpenseDraft {
  const foreign = paidInAnother(template, main)
  const cardId = template.cardId !== null && cards.some((c) => c.id === template.cardId && !c.archived) ? template.cardId : null
  return {
    amount: foreign ? formatAmountText(Math.abs(template.originalAmount), template.originalCurrency) : formatAmountText(Math.abs(template.amount), main),
    currency: foreign ? template.originalCurrency : main,
    fx: null,
    refund: template.amount < 0,
    date,
    cardId,
    category: template.category,
    merchant: template.merchant,
    note: template.note
  }
}
