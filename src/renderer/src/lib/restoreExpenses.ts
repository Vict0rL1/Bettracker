import type { Expense, ExpenseBudget, ExpenseCard } from '../../../shared/types'
import { sameStamp } from '../data/offline'
import type { Backup } from './backup'
import { budgetId } from './stableId'

/** The expenses, cards and budgets as they are on this device, all three loaded. */
export interface ExpensesHere {
  expenses: readonly Expense[]
  cards: readonly ExpenseCard[]
  budgets: readonly ExpenseBudget[]
  /** The database has migration 010: without it a series can't be written (see needsRepeats). */
  repeats: boolean
}

/**
 * What restoring a backup's expenses, cards and budgets would add. Like the
 * bets' (planRestore), it only adds: what is here already stays as it is.
 *  - This account's backup: a row whose id is not here comes back with its
 *    id, so a second restore of the same file adds nothing.
 *  - Another account's: new ids, with each expense's card and series, and
 *    each card's budget, pointing at the new ones. A card with the same name,
 *    digits and kind as one here is that one; an expense like one here (day,
 *    amount, shop, category, card) is taken for it.
 *  - A budget goes in only where this account has none for the same thing,
 *    and only if its card is here or comes back too.
 */
export interface ExpensesPlan {
  expenses: Expense[]
  cards: ExpenseCard[]
  budgets: ExpenseBudget[]
  /** In the file and here already (the same, or changed since): left as they are. */
  same: number
  /** The ids in the file of what it adds, for the plan's signature (another account's copies get new ids each time). */
  sources: string[]
}

/**
 * The backup has expenses that repeat and this database can't hold them yet (migration 010): none of its expenses are
 * restored until it can. Put back without their series, a second restore would find them here and never mend it.
 */
export const needsRepeats = (backup: Backup, here: ExpensesHere): boolean => !here.repeats && (backup.expenses ?? []).some((e) => e.repeats || e.repeatOf !== null)

const cardKey = (c: ExpenseCard): string => `${c.name.trim().toLowerCase()}|${c.last4}|${c.kind}`

export function planExpenses(backup: Backup, here: ExpensesHere, userId: string, newId: () => string): ExpensesPlan {
  const other = backup.account.id !== userId
  const plan: ExpensesPlan = { expenses: [], cards: [], budgets: [], same: 0, sources: [] }
  const add = <T extends { id: string }>(list: T[], row: T, source: string): void => {
    list.push(row)
    plan.sources.push(source)
  }

  // Cards first: each one's id here, by its id in the file.
  const cardIds = new Map(here.cards.map((c) => [c.id, c.id]))
  const alike = new Map(here.cards.map((c) => [cardKey(c), c.id]))
  for (const c of backup.expenseCards ?? []) {
    const found = other ? alike.get(cardKey(c)) : cardIds.get(c.id)
    if (found) plan.same++
    else add(plan.cards, other ? { ...c, id: newId() } : c, c.id)
    cardIds.set(c.id, found ?? plan.cards[plan.cards.length - 1].id)
  }

  // This account's expense keeps a card deleted since, as the ones here do.
  const cardOf = (id: string | null): string | null => (id === null ? null : other ? (cardIds.get(id) ?? null) : id)
  const key = (e: Expense, cardId: string | null): string => [e.date, e.amount, e.merchant.trim().toLowerCase(), e.category, cardId ?? ''].join('|')
  const ids = new Set(here.expenses.map((e) => e.id))
  const byContent = new Map<string, string[]>()
  if (other) for (const e of here.expenses) byContent.set(key(e, e.cardId), [...(byContent.get(key(e, e.cardId)) ?? []), e.id])
  const expenseIds = new Map<string, string>()
  const fresh: Expense[] = []
  for (const e of backup.expenses ?? []) {
    const found = other ? byContent.get(key(e, cardOf(e.cardId)))?.shift() : ids.has(e.id) ? e.id : undefined
    expenseIds.set(e.id, found ?? (other ? newId() : e.id))
    if (found) plan.same++
    else fresh.push(e)
  }
  for (const e of fresh) {
    const repeatOf = e.repeatOf === null ? null : other ? (expenseIds.get(e.repeatOf) ?? null) : e.repeatOf
    add(plan.expenses, { ...e, id: expenseIds.get(e.id) as string, cardId: cardOf(e.cardId), repeatOf }, e.id)
  }

  // One per thing it limits: by that, never by id (a budget here may have come from an older id).
  const limited = new Set(here.budgets.map((b) => `${b.scope}|${b.target}`))
  for (const b of backup.expenseBudgets ?? []) {
    const target = b.scope === 'card' ? cardIds.get(b.target) : b.target
    if (target === undefined) continue
    if (limited.has(`${b.scope}|${target}`)) {
      plan.same++
      continue
    }
    limited.add(`${b.scope}|${target}`)
    add(plan.budgets, { ...b, id: budgetId(userId, b.scope, target), target }, b.id)
  }
  return plan
}

type Here = { rows: readonly { id: string }[]; queuedIds: ReadonlySet<string> }

/** Of the rows a restore added (see RestoreLog.expenses), those here now, and how many of them still wait to be sent. */
export function restoredExpenses(
  added: { expenses: readonly string[]; cards: readonly string[]; budgets: readonly string[] },
  here: { expenses: Here; cards: Here; budgets: Here }
): { expenses: number; cards: number; budgets: number; waiting: number } {
  let waiting = 0
  const count = (ids: readonly string[], { rows, queuedIds }: Here): number => {
    const mine = new Set(ids)
    const found = rows.filter((r) => mine.has(r.id))
    waiting += found.filter((r) => queuedIds.has(r.id)).length
    return found.length
  }
  return { expenses: count(added.expenses, here.expenses), cards: count(added.cards, here.cards), budgets: count(added.budgets, here.budgets), waiting }
}

/**
 * What a restore's Undo takes back: the rows it added that still carry its stamp. One changed since stays, and so does
 * a card an expense that stays was paid with (`changed` counts both).
 */
export function undoExpenses(
  added: { stamp: string; expenses: readonly string[]; cards: readonly string[]; budgets: readonly string[] } | undefined,
  here: ExpensesHere | null
): { gone: Pick<ExpensesPlan, 'expenses' | 'cards' | 'budgets'>; changed: number } {
  let changed = 0
  const mine = <T extends { id: string; updatedAt: string }>(rows: readonly T[] | undefined, ids: readonly string[] | undefined): T[] => {
    const own = new Set(ids)
    const found = (rows ?? []).filter((r) => own.has(r.id))
    const same = found.filter((r) => sameStamp(r.updatedAt, added?.stamp))
    changed += found.length - same.length
    return same
  }
  const expenses = mine(here?.expenses, added?.expenses)
  const going = new Set(expenses.map((e) => e.id))
  const used = new Set((here?.expenses ?? []).filter((e) => !going.has(e.id)).map((e) => e.cardId))
  const cards = mine(here?.cards, added?.cards)
  const unused = cards.filter((c) => !used.has(c.id))
  changed += cards.length - unused.length
  return { gone: { expenses, cards: unused, budgets: mine(here?.budgets, added?.budgets) }, changed }
}
