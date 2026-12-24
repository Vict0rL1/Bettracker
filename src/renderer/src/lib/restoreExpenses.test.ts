import { describe, expect, it } from 'vitest'
import { DEFAULT_SETTINGS, type Expense, type ExpenseBudget, type ExpenseCard } from '../../../shared/types'
import { makeBackup, planRestore, readBackup, type Backup } from './backup'
import { planExpenses, restoredExpenses, undoExpenses, type ExpensesHere } from './restoreExpenses'
import { budgetId } from './stableId'

const ME = '11111111-2222-4333-8444-555555555555'
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const AT = '2026-11-02T10:00:00.000Z'
const card = (n: number, over: Partial<ExpenseCard> = {}): ExpenseCard => ({ id: id(n), name: `Card ${n}`, last4: '1234', kind: 'credit', archived: false, createdAt: AT, updatedAt: AT, ...over })
const spent = (n: number, over: Partial<Expense> = {}): Expense => ({
  id: id(n),
  date: '2026-11-02',
  amount: n,
  originalAmount: null,
  originalCurrency: null,
  fxRate: null,
  cardId: null,
  merchant: `Shop ${n}`,
  category: 'food',
  note: '',
  source: 'manual',
  repeats: false,
  repeatOf: null,
  createdAt: AT,
  updatedAt: AT,
  ...over
})
const budget = (scope: ExpenseBudget['scope'], target: string, over: Partial<ExpenseBudget> = {}): ExpenseBudget => ({
  id: budgetId(ME, scope, target),
  scope,
  target,
  monthlyLimit: 100,
  createdAt: AT,
  updatedAt: AT,
  ...over
})
const file = (x: { expenses?: Expense[]; cards?: ExpenseCard[]; budgets?: ExpenseBudget[] }, account = ME): Backup => {
  const made = makeBackup([], [], { ...DEFAULT_SETTINGS, updatedAt: AT }, { id: account, email: null }, new Date(AT), {
    expenses: x.expenses ?? [],
    expenseCards: x.cards ?? [],
    expenseBudgets: x.budgets ?? []
  })
  // As the app reads it: through the file.
  const read = readBackup(JSON.stringify(made))
  if (!read.ok || read.bad.length > 0) throw new Error('not a good backup')
  return read.backup
}
const none: ExpensesHere = { expenses: [], cards: [], budgets: [], repeats: true }
let n = 900
const newId = (): string => id(n++)

describe('planExpenses — this account’s backup', () => {
  const cards = [card(1), card(2)]
  const expenses = [
    spent(10, { cardId: id(1), repeats: true }),
    spent(11, { cardId: id(2), repeatOf: id(10), originalAmount: 5, originalCurrency: 'EUR', fxRate: 2.2 }),
    spent(12, { amount: -12 })
  ]
  const budgets = [budget('total', ''), budget('card', id(1)), budget('category', 'food')]
  const backup = file({ cards, expenses, budgets })

  it('brings back everything that is not here, as it was, with its own id', () => {
    const plan = planExpenses(backup, none, ME, newId)
    expect(plan.cards).toEqual(cards)
    expect(new Set(plan.expenses)).toEqual(new Set(expenses))
    expect(new Set(plan.budgets)).toEqual(new Set(budgets))
    expect(plan.same).toBe(0)
  })

  it('adds nothing a second time, and leaves what changed here since as it is', () => {
    const here = { ...none, cards, expenses: [{ ...expenses[0], amount: 99 }, ...expenses.slice(1)], budgets: [{ ...budgets[0], monthlyLimit: 5 }, ...budgets.slice(1)] }
    expect(planExpenses(backup, here, ME, newId)).toEqual({ expenses: [], cards: [], budgets: [], same: 8, sources: [] })
  })

  it('one missing row comes back alone', () => {
    const plan = planExpenses(backup, { ...none, cards, budgets, expenses: expenses.slice(1) }, ME, newId)
    expect(plan.expenses).toEqual([expenses[0]])
    expect([plan.cards, plan.budgets, plan.same]).toEqual([[], [], 7])
  })

  it('a budget here under another id for the same thing is that budget: never two, never overwritten', () => {
    const plan = planExpenses(backup, { ...none, budgets: [budget('total', '', { id: id(77), monthlyLimit: 300 })] }, ME, newId)
    expect(plan.budgets.map((b) => b.scope)).toEqual(expect.arrayContaining(['card', 'category']))
    expect(plan.budgets).toHaveLength(2)
  })

  it('a budget of a card that is nowhere is left out; an expense keeps the card it names, as the ones here do', () => {
    const plan = planExpenses(file({ expenses: [spent(20, { cardId: id(5) })], budgets: [budget('card', id(5))] }), none, ME, newId)
    expect(plan.budgets).toEqual([])
    expect(plan.expenses[0].cardId).toBe(id(5))
  })

})

describe('planExpenses — another account’s backup', () => {
  const OTHER = '99999999-2222-4333-8444-555555555555'
  const backup = file(
    {
      cards: [card(1, { name: 'Visa' }), card(2, { name: 'Amex' })],
      expenses: [spent(10, { cardId: id(1), repeats: true }), spent(11, { cardId: id(2), repeatOf: id(10) }), spent(12, { repeatOf: id(404), cardId: id(405) })],
      budgets: [budget('total', ''), budget('card', id(2))]
    },
    OTHER
  )

  it('gives every row a new id, and points cards, series and card budgets at the new ones', () => {
    const plan = planExpenses(backup, none, ME, newId)
    const [visa, amex] = plan.cards
    const by = Object.fromEntries(plan.expenses.map((e) => [e.merchant, e]))
    expect(new Set([...plan.cards, ...plan.expenses].map((r) => r.id)).size).toBe(5)
    for (const r of [...plan.cards, ...plan.expenses]) expect(backup.expenses?.some((e) => e.id === r.id) || backup.expenseCards?.some((c) => c.id === r.id)).toBe(false)
    expect(by['Shop 10'].cardId).toBe(visa.id)
    expect(by['Shop 11']).toMatchObject({ cardId: amex.id, repeatOf: by['Shop 10'].id })
    // Nothing to point at: neither a card nor a series.
    expect(by['Shop 12']).toMatchObject({ cardId: null, repeatOf: null })
    // This account's ids for its budgets, so its other devices meet on them.
    expect(plan.budgets.map((b) => [b.id, b.target])).toEqual(expect.arrayContaining([[budgetId(ME, 'total', ''), ''], [budgetId(ME, 'card', amex.id), amex.id]]))
  })

  it('takes a card and an expense like one here for that one: a second restore adds nothing', () => {
    const first = planExpenses(backup, none, ME, newId)
    const again = planExpenses(backup, { ...none, ...first }, ME, newId)
    expect([again.cards, again.expenses, again.budgets]).toEqual([[], [], []])
    expect(again.same).toBe(7)
  })

  it('two equal expenses in the file are two: one here stands for one of them only', () => {
    const twice = file({ expenses: [spent(30, { merchant: 'Bus', amount: 3 }), spent(31, { merchant: 'Bus', amount: 3 })] }, OTHER)
    const plan = planExpenses(twice, { ...none, expenses: [spent(40, { merchant: 'bus', amount: 3 })] }, ME, newId)
    expect([plan.expenses.length, plan.same]).toEqual([1, 1])
  })
})

describe('planRestore with expenses', () => {
  const here = { userId: ME, bets: [], moves: [], settings: { ...DEFAULT_SETTINGS, updatedAt: AT } }
  const backup = file({ expenses: [spent(10)] })

  it('plans them only once what is here is known', () => {
    expect(planRestore(backup, here, newId).expenses).toBeNull()
    expect(planRestore(backup, { ...here, expenses: null }, newId).expenses).toBeNull()
    expect(planRestore(backup, { ...here, expenses: none }, newId).expenses?.expenses).toHaveLength(1)
    // A file with none of them has no plan for them.
    expect(planRestore(file({}), { ...here, expenses: none }, newId).expenses).toBeNull()
  })

  it('holds them all when some repeat and migration 010 has not run: never put back without their series', () => {
    const plain = { ...none, repeats: false }
    expect(planRestore(file({ expenses: [spent(10), spent(11, { repeats: true })] }), { ...here, expenses: plain }, newId).expenses).toBeNull()
    expect(planRestore(backup, { ...here, expenses: plain }, newId).expenses?.expenses).toHaveLength(1)
  })

  it('its signature follows them: a change here during the review is a new plan', () => {
    const before = planRestore(backup, { ...here, expenses: none }, newId).signature
    expect(planRestore(backup, { ...here, expenses: none }, newId).signature).toBe(before)
    expect(planRestore(backup, { ...here, expenses: { ...none, expenses: [spent(10)] } }, newId).signature).not.toBe(before)
  })
})

describe('what a restore added, later', () => {
  const stamp = '2026-12-01T09:00:00.000Z'
  const added = { stamp, expenses: [id(10), id(11), id(12)], cards: [id(1)], budgets: [] }

  it('is counted from the rows here now, with how many still wait to be sent', () => {
    const rows = (list: string[], queued: string[] = []) => ({ rows: list.map((i) => ({ id: i })), queuedIds: new Set(queued) })
    expect(restoredExpenses(added, { expenses: rows([id(10), id(11), id(99)], [id(11), id(99)]), cards: rows([id(1)], [id(1)]), budgets: rows([]) })).toEqual({
      expenses: 2,
      cards: 1,
      budgets: 0,
      waiting: 2
    })
  })

  it('is undone only where it still carries the restore’s stamp', () => {
    const here = {
      ...none,
      expenses: [spent(10, { updatedAt: stamp }), spent(11, { updatedAt: '2026-12-01T09:00:00+00:00' }), spent(12, { updatedAt: '2026-12-02T09:00:00.000Z' }), spent(13, { updatedAt: stamp })],
      cards: [card(1, { updatedAt: stamp })]
    }
    const { gone, changed } = undoExpenses(added, here)
    expect(gone.expenses.map((e) => e.id)).toEqual([id(10), id(11)])
    expect(gone.cards.map((c) => c.id)).toEqual([id(1)])
    expect(changed).toBe(1)
    // An expense added since was paid with the card it brought back: the card stays.
    const used = undoExpenses(added, { ...here, expenses: [...here.expenses, spent(50, { cardId: id(1) })] })
    expect([used.gone.cards, used.changed]).toEqual([[], 2])
    // One of its own, going too, doesn't hold it.
    expect(undoExpenses(added, { ...here, expenses: [spent(10, { cardId: id(1), updatedAt: stamp })] }).gone.cards).toHaveLength(1)
    expect(undoExpenses(undefined, here)).toEqual({ gone: { expenses: [], cards: [], budgets: [] }, changed: 0 })
  })
})
