import { beforeEach, describe, expect, it } from 'vitest'
import type { Expense, ExpenseInput } from '../../../shared/types'
import { BUDGETS_SPEC, CARDS_SPEC, EXPENSES_SPEC, ROW_SPECS } from './expenseSpecs'
import { clearUserData, markSignedIn, rowKeys, type PendingOp } from './offline'
import {
  applyRowOutbox,
  loadRowCache,
  loadRowOutbox,
  loadRowRefused,
  readRowOutbox,
  reconcileRow,
  saveRowCache,
  saveRowOutbox,
  saveRowRefused,
  sortRows,
  type RowBase,
  type RowStorageSpec
} from './rowStorage'

/** A spec with what the cases need of it: a row, an input, and cached shapes it must refuse. */
interface Fixture {
  spec: RowStorageSpec<RowBase, unknown>
  row: (id: string, createdAt: string, n?: number) => RowBase
  input: (n: number) => unknown
  poison: unknown[]
}

const at = (n: number): string => `2026-11-0${n}T10:00:00.000Z`

const FIXTURES: Fixture[] = [
  {
    spec: EXPENSES_SPEC as unknown as RowStorageSpec<RowBase, unknown>,
    row: (id, createdAt, n = 1) => ({ id, date: '2026-11-05', amount: n, originalAmount: null, originalCurrency: null, fxRate: null, cardId: null, merchant: '', category: 'coffee', note: '', source: 'manual', repeats: false, repeatOf: null, createdAt, updatedAt: createdAt }),
    input: (n) => ({ date: '2026-11-10', amount: n, originalAmount: null, originalCurrency: null, fxRate: null, cardId: null, merchant: 'Shop', category: 'food', note: '', source: 'manual' }),
    poison: [null, 'x', { date: '2026-11-05', amount: 1 }, { id: 'p', date: '2026-02-30', amount: 1 }, { id: 'p', date: '2026-11-05', amount: 0 }, { id: 'p', date: '2026-11-05', amount: 'x' }]
  },
  {
    spec: CARDS_SPEC as unknown as RowStorageSpec<RowBase, unknown>,
    row: (id, createdAt, n = 1) => ({ id, name: `Card ${n}`, last4: '', kind: 'credit', archived: false, createdAt, updatedAt: createdAt }),
    input: (n) => ({ name: `Visa ${n}`, last4: '1234', kind: 'debit', archived: false }),
    poison: [null, 3, { name: 'No id' }, { id: 'p', name: '   ' }, { id: 'p' }]
  },
  {
    spec: BUDGETS_SPEC as unknown as RowStorageSpec<RowBase, unknown>,
    row: (id, createdAt, n = 1) => ({ id, scope: 'category', target: 'coffee', monthlyLimit: n, createdAt, updatedAt: createdAt }),
    input: (n) => ({ scope: 'total', target: '', monthlyLimit: n }),
    poison: [null, [], { scope: 'total', monthlyLimit: 5 }, { id: 'p', scope: 'week', monthlyLimit: 5 }, { id: 'p', scope: 'total', monthlyLimit: 0 }, { id: 'p', scope: 'total', monthlyLimit: -1 }]
  }
]

/** Every key in storage (the test storage keeps its keys to itself: Object.keys sees none). */
const storedKeys = (): string[] => Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i) ?? '')

beforeEach(() => {
  localStorage.clear()
  // A test that signs a user out leaves them so for the module (see clearUserData).
  for (const uid of ['u1', 'u2', 'u3']) markSignedIn(uid)
})

it('takes the specs with their own row and input types (strictFunctionTypes)', () => {
  // A compile-time check as much as a run-time one: these calls must type-check without a cast.
  const rows: Expense[] | null = loadRowCache('u1', EXPENSES_SPEC)
  const ops: PendingOp<ExpenseInput>[] = loadRowOutbox<ExpenseInput>('u1', 'expenses')
  saveRowCache('u1', EXPENSES_SPEC, [])
  expect(rows).toBeNull()
  expect(ops).toEqual([])
  expect(ROW_SPECS.map((s) => s.name)).toEqual(['expenses', 'expense-cards', 'expense-budgets'])
})

describe.each(FIXTURES.map((f) => [f.spec.name, f] as const))('row storage: %s', (name, f) => {
  const { spec } = f
  const keys = rowKeys('u1', spec.name)
  const add = (id: string, n: number, queuedAt = at(2)): PendingOp<unknown> => ({ opId: `add-${id}`, kind: 'add', id, input: f.input(n), queuedAt })

  it('tells a list never loaded (null) from an empty one', () => {
    expect(loadRowCache('u1', spec)).toBeNull()
    saveRowCache('u1', spec, [])
    expect(loadRowCache('u1', spec)).toEqual([])
    localStorage.setItem(keys.cache, '{"not":"a list"}')
    expect(loadRowCache('u1', spec)).toBeNull()
  })

  it('keeps each user apart, under its own keys', () => {
    const a = f.row('a', at(1))
    saveRowCache('u1', spec, [a])
    expect(loadRowCache('u1', spec)).toEqual([a])
    expect(loadRowCache('u2', spec)).toBeNull()
    expect(keys).toEqual({ cache: `bettracker:${name}:u1`, outbox: `bettracker:${name}-outbox:u1`, refused: `bettracker:${name}-refused:u1` })
    expect(JSON.parse(localStorage.getItem(`bettracker:${name}:u1`) ?? 'null')).toEqual([a])
  })

  it('drops cached rows it could not use, keeping the rest', () => {
    const good = f.row('good', at(1))
    localStorage.setItem(keys.cache, JSON.stringify([...f.poison, good]))
    expect(loadRowCache('u1', spec)).toEqual([good])
  })

  it('stores the queue as it is, and loads it with its head marked as maybe sent', () => {
    const ops = [add('a', 1), add('b', 2)]
    saveRowOutbox('u1', spec.name, ops)
    expect(readRowOutbox('u1', spec.name)).toEqual(ops)
    const loaded = loadRowOutbox('u1', spec.name)
    expect(loaded[0]).toMatchObject({ opId: 'add-a', sent: true })
    expect(loaded[1]).toEqual(ops[1])
    localStorage.setItem(keys.outbox, '"junk"')
    expect(readRowOutbox('u1', spec.name)).toEqual([])
  })

  it('keeps the refused list, and removes the key when it empties', () => {
    const list = [{ ops: [add('a', 1)], reason: 'no', at: at(3) }]
    saveRowRefused('u1', spec.name, list)
    expect(loadRowRefused('u1', spec.name)).toEqual(list)
    saveRowRefused('u1', spec.name, [])
    expect(localStorage.getItem(keys.refused)).toBeNull()
    expect(loadRowRefused('u1', spec.name)).toEqual([])
  })

  it('is wiped on sign-out, and nothing more is stored until the user signs in again', () => {
    saveRowCache('u3', spec, [f.row('a', at(1))])
    saveRowOutbox('u3', spec.name, [add('b', 1)])
    saveRowRefused('u3', spec.name, [{ ops: [add('c', 1)], reason: 'no', at: at(3) }])
    expect(storedKeys().filter((k) => k.endsWith(':u3'))).toHaveLength(3)
    clearUserData('u3')
    expect(loadRowCache('u3', spec)).toBeNull()
    expect(readRowOutbox('u3', spec.name)).toEqual([])
    expect(loadRowRefused('u3', spec.name)).toEqual([])
    saveRowCache('u3', spec, [f.row('a', at(1))])
    saveRowOutbox('u3', spec.name, [add('b', 1)])
    saveRowRefused('u3', spec.name, [{ ops: [add('c', 1)], reason: 'no', at: at(3) }])
    expect(storedKeys().filter((k) => k.endsWith(':u3'))).toEqual([])
    markSignedIn('u3')
    saveRowCache('u3', spec, [])
    expect(loadRowCache('u3', spec)).toEqual([])
  })

  it('shows queued changes over the server rows: an add, an edit, a delete; an edit of a missing row and an import are skipped', () => {
    const a = f.row('a', at(1), 1)
    const b = f.row('b', at(1), 2)
    const added = add('c', 3, at(4))
    const edit: PendingOp<unknown> = { opId: 'e', kind: 'update', id: 'a', input: f.input(7), editedAt: at(5) }
    const gone: PendingOp<unknown> = { opId: 'd', kind: 'delete', id: 'b' }
    const ghost: PendingOp<unknown> = { opId: 'g', kind: 'update', id: 'zz', input: f.input(9), editedAt: at(5) }
    const bulk: PendingOp<unknown> = { opId: 'k', kind: 'bulk-add', entries: [{ id: 'imp', input: f.input(8) }], queuedAt: at(5) }
    const shown = applyRowOutbox(spec, [a, b], [added, edit, gone, ghost, bulk])
    expect(shown.map((r) => r.id).sort()).toEqual(['a', 'c'])
    const c = shown.find((r) => r.id === 'c')
    expect(c).toEqual(spec.fromInput('c', f.input(3), at(4), at(4)))
    expect(c).toMatchObject({ createdAt: at(4), updatedAt: at(4) })
    const editedA = shown.find((r) => r.id === 'a')
    expect(editedA).toEqual(spec.withInput(a, f.input(7), at(5)))
    expect(editedA).toMatchObject({ createdAt: at(1), updatedAt: at(5) })
    // An add with an edit folded in carries the edit's time.
    const folded = applyRowOutbox(spec, [], [{ ...(add('f', 1, at(2)) as Extract<PendingOp<unknown>, { kind: 'add' }>), input: f.input(6), editedAt: at(6) }])
    expect(folded[0]).toMatchObject({ id: 'f', createdAt: at(2), updatedAt: at(6) })
    // An Undo's delete with a stamp takes only the row that still carries it.
    expect(applyRowOutbox(spec, [a], [{ opId: 'u', kind: 'delete', id: 'a', ifStamp: at(9) }]).map((r) => r.id)).toEqual(['a'])
  })

  it('folds what the server answered into its copy', () => {
    const a = f.row('a', at(1), 1)
    const b = f.row('b', at(2), 2)
    const back = f.row('c', at(3), 3)
    // An add: the row the server returned.
    expect(reconcileRow(spec, [a, b], add('c', 3), back)).toEqual([a, b, back])
    // An edit: replaced by id; none returned (a newer edit won, or the row is gone): left as the server had it.
    const edited = { ...a, updatedAt: at(7) }
    expect(reconcileRow(spec, [a, b], { opId: 'e', kind: 'update', id: 'a', input: f.input(1), editedAt: at(7) }, edited)).toEqual([edited, b])
    const same = reconcileRow(spec, [a, b], { opId: 'e', kind: 'update', id: 'a', input: f.input(1), editedAt: at(7) }, null)
    expect(same).toEqual([a, b])
    // A delete: gone, unless the server answered with a row (an Undo's that left it there).
    expect(reconcileRow(spec, [a, b], { opId: 'd', kind: 'delete', id: 'a' }, null)).toEqual([b])
    expect(reconcileRow(spec, [a, b], { opId: 'd', kind: 'delete', id: 'a', ifStamp: at(9) }, a)).toEqual([a, b])
  })

  it('orders by when each was made, then id', () => {
    const rows = [f.row('c', at(2)), f.row('b', at(1)), f.row('a', at(2))]
    expect(sortRows(spec, rows).map((r) => r.id)).toEqual(['b', 'a', 'c'])
  })
})

describe('expenses order', () => {
  it('goes by date first, then by when each was made, then id', () => {
    const e = (id: string, date: string, createdAt: string): Expense => ({ id, date, amount: 1, originalAmount: null, originalCurrency: null, fxRate: null, cardId: null, merchant: '', category: 'other', note: '', source: 'manual', repeats: false, repeatOf: null, createdAt, updatedAt: createdAt })
    const rows = [e('a', '2026-11-03', at(1)), e('b', '2026-11-01', at(5)), e('c', '2026-11-01', at(2)), e('d', '2026-11-01', at(2))]
    expect(sortRows(EXPENSES_SPEC, rows).map((r) => r.id)).toEqual(['c', 'd', 'b', 'a'])
  })
})

describe('expenses cache: paid in another currency (migration 009)', () => {
  const cached = (over: Record<string, unknown>) => ({ id: 'e1', date: '2026-11-13', amount: 16.84, cardId: null, merchant: 'Apple.com', category: 'subscriptions', note: '', source: 'manual', createdAt: at(1), updatedAt: at(1), ...over })
  const load = (rows: unknown[]): Expense[] | null => {
    localStorage.setItem(rowKeys('u1', 'expenses').cache, JSON.stringify(rows))
    return loadRowCache('u1', EXPENSES_SPEC)
  }

  it('keeps what was paid, its currency and the rate', () => {
    expect(load([cached({ originalAmount: 12, originalCurrency: 'USD', fxRate: 1.4034 })])).toEqual([expect.objectContaining({ amount: 16.84, originalAmount: 12, originalCurrency: 'USD', fxRate: 1.4034 })])
  })

  it('reads a row cached before the app knew of them as an expense in the user’s own currency', () => {
    expect(load([cached({})])).toEqual([expect.objectContaining({ amount: 16.84, originalAmount: null, originalCurrency: null, fxRate: null })])
  })

  it('never keeps half an original, and never drops the expense for it', () => {
    const rows = load([
      cached({ id: 'a', originalAmount: 12, originalCurrency: 'USD' }),
      cached({ id: 'b', originalAmount: 12, originalCurrency: 'usd', fxRate: 1.4 }),
      cached({ id: 'c', originalAmount: 0, originalCurrency: 'USD', fxRate: 1.4 }),
      cached({ id: 'd', originalAmount: 12, originalCurrency: 'USD', fxRate: -1 }),
      cached({ id: 'e', originalAmount: 'twelve', originalCurrency: 'USD', fxRate: 1.4 })
    ])
    expect(rows?.map((r) => r.id)).toEqual(['a', 'b', 'c', 'd', 'e'])
    for (const r of rows ?? []) expect(r).toMatchObject({ amount: 16.84, originalAmount: null, originalCurrency: null, fxRate: null })
  })

  it('a queued add shows with its original before it syncs, and an edit back to the user’s currency clears it', () => {
    const add: PendingOp<ExpenseInput> = { opId: 'o1', kind: 'add', id: 'e1', input: { date: '2026-11-13', amount: 16.84, originalAmount: 12, originalCurrency: 'USD', fxRate: 1.4034 }, queuedAt: at(2) }
    const shown = applyRowOutbox(EXPENSES_SPEC, [], [add])
    expect(shown).toEqual([expect.objectContaining({ id: 'e1', amount: 16.84, originalAmount: 12, originalCurrency: 'USD', fxRate: 1.4034 })])
    const edit: PendingOp<ExpenseInput> = { opId: 'o2', kind: 'update', id: 'e1', input: { date: '2026-11-13', amount: 16.84 }, editedAt: at(3) }
    expect(applyRowOutbox(EXPENSES_SPEC, [], [add, edit])).toEqual([expect.objectContaining({ id: 'e1', originalAmount: null, originalCurrency: null, fxRate: null })])
  })
})

describe('expenses cache: repeating every month (migration 010)', () => {
  const TEMPLATE = 'e0e0e0e0-0000-4000-8000-000000000001'
  const cached = (over: Record<string, unknown>) => ({ id: 'e1', date: '2026-11-15', amount: 15.99, cardId: null, merchant: 'Netflix', category: 'subscriptions', note: '', source: 'manual', createdAt: at(1), updatedAt: at(1), ...over })
  const load = (rows: unknown[]): Expense[] | null => {
    localStorage.setItem(rowKeys('u1', 'expenses').cache, JSON.stringify(rows))
    return loadRowCache('u1', EXPENSES_SPEC)
  }

  it('keeps a template’s flag and an occurrence’s template', () => {
    expect(load([cached({ repeats: true, repeatOf: null }), cached({ id: 'e2', repeatOf: TEMPLATE })])).toEqual([
      expect.objectContaining({ id: 'e1', repeats: true, repeatOf: null }),
      expect.objectContaining({ id: 'e2', repeats: false, repeatOf: TEMPLATE })
    ])
  })

  it('reads a row cached before the app knew of them, or with nonsense in them, as a plain expense', () => {
    expect(load([cached({}), cached({ id: 'e2', repeats: 'yes', repeatOf: 7 })])).toEqual([
      expect.objectContaining({ id: 'e1', repeats: false, repeatOf: null }),
      expect.objectContaining({ id: 'e2', repeats: false, repeatOf: null })
    ])
  })

  it('a queued edit without them leaves a series as it is; one with them sets it', () => {
    const add: PendingOp<ExpenseInput> = { opId: 'o1', kind: 'add', id: 'e1', input: { date: '2026-11-15', amount: 15.99, repeats: true, repeatOf: null }, queuedAt: at(2) }
    expect(applyRowOutbox(EXPENSES_SPEC, [], [add])).toEqual([expect.objectContaining({ id: 'e1', repeats: true, repeatOf: null })])
    const plain: PendingOp<ExpenseInput> = { opId: 'o2', kind: 'update', id: 'e1', input: { date: '2026-11-15', amount: 16.99 }, editedAt: at(3) }
    expect(applyRowOutbox(EXPENSES_SPEC, [], [add, plain])).toEqual([expect.objectContaining({ amount: 16.99, repeats: true, repeatOf: null })])
    const stop: PendingOp<ExpenseInput> = { opId: 'o3', kind: 'update', id: 'e1', input: { date: '2026-11-15', amount: 16.99, repeats: false }, editedAt: at(4) }
    expect(applyRowOutbox(EXPENSES_SPEC, [], [add, plain, stop])).toEqual([expect.objectContaining({ repeats: false, repeatOf: null })])
    // An add without them is a plain expense, as the database's defaults make it.
    const bare: PendingOp<ExpenseInput> = { opId: 'o4', kind: 'add', id: 'e2', input: { date: '2026-11-15', amount: 3 }, queuedAt: at(2) }
    expect(applyRowOutbox(EXPENSES_SPEC, [], [bare])).toEqual([expect.objectContaining({ id: 'e2', repeats: false, repeatOf: null })])
  })

  it('an Undo’s re-add names them only when they differ from the defaults', () => {
    const plain = EXPENSES_SPEC.hydrate(cached({})) as Expense
    expect('repeats' in EXPENSES_SPEC.toInput(plain) || 'repeatOf' in EXPENSES_SPEC.toInput(plain)).toBe(false)
    expect(EXPENSES_SPEC.toInput({ ...plain, repeats: true })).toMatchObject({ repeats: true })
    expect(EXPENSES_SPEC.toInput({ ...plain, repeatOf: TEMPLATE })).toMatchObject({ repeatOf: TEMPLATE })
  })
})

describe('cards cache', () => {
  it('reads a cached last 4 that is not four digits as none, keeping the card', () => {
    const card = { id: 'c', name: 'Visa', kind: 'debit', archived: false, createdAt: at(1), updatedAt: at(1) }
    const cached = [{ ...card, last4: '12a4' }, { ...card, id: 'd', last4: '12345' }, { ...card, id: 'e', last4: 1234 }, { ...card, id: 'f', last4: '0042' }]
    localStorage.setItem(rowKeys('u1', 'expense-cards').cache, JSON.stringify(cached))
    expect(loadRowCache('u1', CARDS_SPEC)?.map((c) => [c.id, c.last4])).toEqual([
      ['c', ''],
      ['d', ''],
      ['e', ''],
      ['f', '0042']
    ])
  })
})
