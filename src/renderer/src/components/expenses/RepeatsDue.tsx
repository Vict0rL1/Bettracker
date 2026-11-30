import { useId } from 'react'
import type { Expense } from '../../../../shared/types'
import { categoryKey } from '../../lib/categories'
import { codeAmount } from '../../lib/currency'
import { shortDate } from '../../lib/dates'
import { paidInAnother } from '../../lib/expenseForm'
import { useLang } from '../../lib/i18n'
import { useMoney } from '../../lib/money'
import type { DueRepeat } from '../../lib/repeat'
import { RepeatIcon } from '../icons'

interface Props {
  /** The templates due this month (lib/repeat.ts dueRepeats), less the ones put off. Never empty: the view leaves the card out then. */
  due: readonly DueRepeat[]
  /** The main currency: one paid in another shows what was paid, with its code. */
  currency: string
  onAdd: (d: DueRepeat) => void
  onLater: (template: Expense) => void
  onStop: (template: Expense) => void
}

/**
 * "Repeats this month": the expenses that come back every month and are due
 * now, one quiet line each ("Netflix · $15.99 · Nov 15"), above the month's
 * figures. Add opens the expense sheet filled in from the template on its
 * day; Not now hides the line until next month on this device; Stop ends the
 * series (with an Undo). Neutral inks: nothing here is money yet.
 */
export default function RepeatsDue({ due, currency, onAdd, onLater, onStop }: Props) {
  const { t } = useLang()
  const money = useMoney()
  const titleId = useId()
  // The line goes once put off or stopped: the focus moves on to the next line's Add (the one before, for the last),
  // or to the view itself when it was the only one, never to nothing.
  const thenFocusNext = (row: HTMLElement | null, act: () => void): void => {
    const next = (row?.nextElementSibling ?? row?.previousElementSibling)?.querySelector<HTMLElement>('.repeat-add') ?? row?.closest<HTMLElement>('.view-panel') ?? null
    act()
    setTimeout(() => next?.focus({ preventScroll: true }), 0)
  }

  return (
    <section className="card repeat-due" aria-labelledby={titleId}>
      <h2 className="repeat-due-title" id={titleId}>
        <RepeatIcon />
        {t('repeat.title')}
      </h2>
      <ul className="repeat-due-list">
        {due.map((d) => {
          const e = d.template
          const name = e.merchant.trim() === '' ? t(categoryKey(e.category)) : e.merchant
          const amount = paidInAnother(e, currency) ? codeAmount(Math.abs(e.originalAmount), e.originalCurrency) : money.plain(Math.abs(e.amount))
          const date = shortDate(d.date)
          return (
            <li key={e.id} className="repeat-due-row" data-id={e.id}>
              <span className="repeat-due-what">
                <span className="repeat-due-name">{name}</span>
                <span className="repeat-due-amount">{amount}</span>
                <span className="repeat-due-date">{date}</span>
              </span>
              <span className="repeat-due-actions">
                <button type="button" className="repeat-due-btn repeat-add" aria-label={t('repeat.addLabel', { name, date })} onClick={() => onAdd(d)}>
                  {t('repeat.add')}
                </button>
                <button type="button" className="repeat-due-btn repeat-later" aria-label={t('repeat.laterLabel', { name })} onClick={(ev) => thenFocusNext(ev.currentTarget.closest('li'), () => onLater(e))}>
                  {t('repeat.later')}
                </button>
                <button type="button" className="repeat-due-btn repeat-stop" aria-label={t('repeat.stopLabel', { name })} onClick={(ev) => thenFocusNext(ev.currentTarget.closest('li'), () => onStop(e))}>
                  {t('repeat.stop')}
                </button>
              </span>
            </li>
          )
        })}
      </ul>
    </section>
  )
}
