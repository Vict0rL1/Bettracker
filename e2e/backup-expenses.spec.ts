import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { boot, card, expense, menu, reload, USER, type BootOptions } from './harness'

/**
 * Restoring the expenses, cards and budgets of a backup (lib/restoreExpenses.ts):
 * it only adds, twice adds once, never writes over what the server has, and
 * its Undo takes back only what it added and nobody has changed or used.
 */

const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const VISA = id(1)
const AMEX = id(2)
const AT = '2026-10-02T10:00:00.000Z'
const NONE = { bets: [], moves: [], settings: { oddsFormat: 'american', unitSize: null, showUnits: false, startingBankroll: null, defaultStake: null, lossLimit: null, expenseCurrency: 'CAD' } }
const times = { createdAt: AT, updatedAt: AT }
const spent = (n: number, over: Record<string, unknown> = {}) => ({ id: id(n), date: '2026-10-02', amount: 10, cardId: VISA, merchant: `Shop ${n}`, category: 'food', note: '', source: 'manual', ...times, ...over })
const FILE = {
  format: 'bettracker-backup',
  version: 1,
  exportedAt: '2026-10-05T10:00:00.000Z',
  account: { id: USER.id, email: USER.email },
  ...NONE,
  expenseCards: [
    { id: VISA, name: 'Visa', last4: '1234', kind: 'credit', archived: false, ...times },
    { id: AMEX, name: 'Amex', last4: '9876', kind: 'credit', archived: false, ...times }
  ],
  expenses: [
    spent(10, { merchant: 'Netflix', repeats: true }),
    spent(11, { cardId: AMEX, amount: 16.8, originalAmount: 12, originalCurrency: 'USD', fxRate: 1.4 }),
    spent(12)
  ],
  expenseBudgets: [{ id: id(30), scope: 'total', target: '', monthlyLimit: 500, ...times }]
}
const SETTINGS = { expenseCurrency: 'CAD' }
/** What is here before: the Visa, and one of the three expenses, edited since the backup. */
const HERE: BootOptions = {
  backend: 'live',
  entries: [],
  moves: [],
  settings: SETTINGS,
  cards: [card({ id: VISA, name: 'Visa', last4: '1234' })],
  expenses: [expense({ id: id(12), date: '2026-10-02', amount: 77, cardId: VISA, merchant: 'Edited since' })],
  budgets: []
}

type Row = Record<string, unknown> & { id: string }
const server = (page: Page, table: 'expenses' | 'expense-cards' | 'expense-budgets'): Promise<Row[]> => page.evaluate((t) => JSON.parse(localStorage.getItem(`e2e:${t}`) ?? '[]') as Row[], table)
const serverIds = async (page: Page, table: 'expenses' | 'expense-cards' | 'expense-budgets'): Promise<string[]> => (await server(page, table)).map((r) => r.id).sort()
const synced = (page: Page) => expect(page.locator('.sync-badge')).toHaveText('Synced')

/** Another window holds a queue until it is closed. */
async function holdQueue(context: BrowserContext, name: string): Promise<Page> {
  const holder = await context.newPage()
  await holder.goto('/')
  await holder.waitForSelector('.history-card')
  await holder.evaluate(
    (n) =>
      new Promise<void>((acquired) => {
        void navigator.locks.request(n, () => {
          acquired()
          return new Promise<void>(() => {})
        })
      }),
    `bettracker:queue:${name}:${USER.id}`
  )
  return holder
}

async function pick(page: Page, file: Record<string, unknown> = FILE) {
  await menu(page, '.data-btn')
  await page.setInputFiles('.data-backup-input', { name: 'backup.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(file)) })
  return page.locator('.data-modal')
}

test('brings back what is missing with its card, currency and series; twice adds once; the Undo takes back only its own, and can be undone', async ({ page }) => {
  await boot(page, HERE)
  await synced(page)
  const dialog = await pick(page)
  await expect(dialog.locator('.restore-counts')).toContainText('2 expenses, 1 card, 1 budget to add')
  await expect(dialog.locator('.restore-counts')).toContainText('2 expenses, cards or budgets already here: kept as they are now')
  await expect(dialog.locator('.restore-currency')).toHaveCount(0)
  await dialog.locator('.restore-go').click()
  const result = dialog.locator('.result-expenses')
  await expect(result).toContainText('Added here: 2 expenses, 1 card, 1 budget.')
  await expect(result).toContainText('Already here, left as they are: 2.')
  await expect(dialog.locator('.result-overall')).toHaveText('Finished: everything is on the server.')

  // On the server under their own ids, as they were made; what was edited since is untouched.
  expect(await serverIds(page, 'expenses')).toEqual([id(10), id(11), id(12)])
  expect(await serverIds(page, 'expense-cards')).toEqual([VISA, AMEX])
  const rows = Object.fromEntries((await server(page, 'expenses')).map((r) => [r.id, r]))
  expect(rows[id(10)]).toMatchObject({ merchant: 'Netflix', repeats: true, card_id: VISA, created_at: AT })
  expect([rows[id(11)].card_id, rows[id(11)].original_currency, Number(rows[id(11)].original_amount), Number(rows[id(11)].amount)]).toEqual([AMEX, 'USD', 12, 16.8])
  expect(rows[id(12)]).toMatchObject({ merchant: 'Edited since' })
  expect((await server(page, 'expense-budgets')).map((b) => [b.scope, Number(b.monthly_limit)])).toEqual([['total', 500]])
  await page.keyboard.press('Escape')

  // The same file again: nothing left to add.
  const again = await pick(page)
  await expect(again.locator('.imp-nothing')).toHaveText('Nothing to restore: everything in it is already here.')
  await page.keyboard.press('Escape')

  // Since: one restored expense edited (on another device), one new expense paid with the restored card.
  await page.evaluate(
    ([edited, card, user]) => {
      const all = JSON.parse(localStorage.getItem('e2e:expenses') ?? '[]') as Record<string, unknown>[]
      const later = new Date(Date.now() + 1000).toISOString()
      const next = all.map((r) => (r.id === edited ? { ...r, note: 'edited later', updated_at: later } : r))
      localStorage.setItem('e2e:expenses', JSON.stringify([...next, { ...all[0], id: '00000000-0000-4000-8000-000000000099', user_id: user, card_id: card, merchant: 'New', repeats: false, updated_at: later }]))
    },
    [id(10), AMEX, USER.id] as const
  )
  await reload(page)
  await synced(page)
  await menu(page, '.data-btn')
  const batch = page.locator('.data-batch').first()
  await expect(batch).toContainText('2 expenses, 1 card, 1 budget')
  await batch.locator('.data-undo').click()
  await expect(page.locator('.toast')).toContainText('Undo: removed 1 expense, 1 budget this restore added · 2 left as they are (changed since)')
  await expect.poll(() => serverIds(page, 'expenses')).toEqual([id(10), id(12), id(99)])
  await expect.poll(() => serverIds(page, 'expense-budgets')).toEqual([])
  expect(await serverIds(page, 'expense-cards')).toEqual([VISA, AMEX])

  // And the Undo undone: what it took out is back.
  await page.locator('.toast-action').click()
  await expect.poll(() => serverIds(page, 'expenses')).toEqual([id(10), id(11), id(12), id(99)])
  await expect.poll(async () => (await server(page, 'expense-budgets')).length).toBe(1)
})

test('a row the server has and this device does not know of yet stays as it is there, and so does a budget under another id', async ({ page }) => {
  await boot(page, { ...HERE, expenses: [], cards: [card({ id: VISA, name: 'Visa', last4: '1234' }), card({ id: AMEX, name: 'Amex', last4: '9876' })] })
  await synced(page)
  await page.evaluate(
    ([one, user, old]) => {
      const base = { user_id: user, created_at: old, updated_at: old }
      localStorage.setItem(
        'e2e:expenses',
        JSON.stringify([{ id: one, ...base, date: '2026-10-02', amount: '77.00', card_id: null, merchant: 'Edited elsewhere', category: 'food', note: '', source: 'manual', repeats: false, repeat_of: null, original_amount: null, original_currency: null, fx_rate: null }])
      )
      localStorage.setItem('e2e:expense-budgets', JSON.stringify([{ id: '00000000-0000-4000-8000-000000000031', ...base, scope: 'total', target: '', monthly_limit: '900.00' }]))
    },
    [id(12), USER.id, AT] as const
  )
  const dialog = await pick(page)
  await dialog.locator('.restore-go').click()
  await expect.poll(() => serverIds(page, 'expenses')).toEqual([id(10), id(11), id(12)])
  await expect(dialog.locator('.result-overall')).toHaveText('Finished: everything is on the server.')
  expect((await server(page, 'expenses')).find((r) => r.id === id(12))).toMatchObject({ merchant: 'Edited elsewhere', updated_at: AT })
  expect((await server(page, 'expense-budgets')).map((b) => [b.id, Number(b.monthly_limit)])).toEqual([[id(31), 900]])
})

test('closed before they were queued: the history says they are not here, and the same file adds them', async ({ page, context }) => {
  await boot(page, HERE)
  await synced(page)
  const holder = await holdQueue(context, 'expense-cards')
  const dialog = await pick(page)
  await dialog.locator('.restore-go').click()
  await expect.poll(() => page.evaluate((u) => (JSON.parse(localStorage.getItem(`bettracker:imports:${u}`) ?? '[]') as unknown[]).length, USER.id)).toBe(1)
  await reload(page)
  await holder.close()
  await menu(page, '.data-btn')
  await page.locator('.data-batch').first().locator('.data-details').click()
  await expect(page.locator('.result-expenses')).toContainText('No longer here: 3.')
  await page.locator('.result-done').click()
  await page.keyboard.press('Escape')
  const again = await pick(page)
  await expect(again.locator('.restore-counts')).toContainText('2 expenses, 1 card, 1 budget to add')
  await again.locator('.restore-go').click()
  await expect.poll(() => serverIds(page, 'expenses')).toEqual([id(10), id(11), id(12)])
})

test('without migration 010 a backup with a series waits, and names the file; one without any is restored', async ({ page }) => {
  await boot(page, { ...HERE, backend: 'behind-010' })
  await synced(page)
  const dialog = await pick(page)
  await expect(dialog.locator('.restore-expenses')).toContainText('010_recurring_expenses.sql')
  await expect(dialog.locator('.restore-go')).toHaveCount(0)
  await page.keyboard.press('Escape')
  await pick(page, { ...FILE, expenses: [spent(11)] })
  await dialog.locator('.restore-go').click()
  await expect.poll(() => serverIds(page, 'expenses')).toEqual([id(11), id(12)])
})

test('another account’s backup comes in with new ids and its own cards; its currency is said when it is not this one’s', async ({ page }) => {
  await boot(page, { ...HERE, expenses: [], cards: [] })
  await synced(page)
  const theirs = { ...FILE, account: { id: id(777), email: 'friend@example.com' }, settings: { ...NONE.settings, expenseCurrency: 'EUR' } }
  const dialog = await pick(page, theirs)
  await expect(dialog.locator('.restore-currency')).toHaveText('The backup’s expenses are in EUR and yours are in CAD: their amounts are added as they are, not converted.')
  await dialog.locator('.restore-go').click()
  await expect.poll(async () => (await server(page, 'expenses')).length).toBe(3)
  await expect.poll(async () => (await server(page, 'expense-cards')).length).toBe(2)
  const cards = Object.fromEntries((await server(page, 'expense-cards')).map((c) => [c.name, c.id]))
  expect(cards.Visa).not.toBe(VISA)
  const rows = Object.fromEntries((await server(page, 'expenses')).map((r) => [r.merchant as string, r]))
  expect(rows.Netflix.card_id).toBe(cards.Visa)
  expect(rows['Shop 11'].card_id).toBe(cards.Amex)
  // Its Undo is there and takes all of it.
  await dialog.locator('.result-undo-go').click()
  await expect.poll(async () => (await server(page, 'expenses')).length + (await server(page, 'expense-cards')).length + (await server(page, 'expense-budgets')).length).toBe(0)
})

test('Spanish: the review and the result say it in Spanish, and fit a 320px screen', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.addInitScript(() => localStorage.setItem('bettracker:lang', 'es'))
  await boot(page, HERE)
  const dialog = await pick(page)
  await expect(dialog.locator('.restore-counts')).toContainText('2 gastos, 1 tarjeta, 1 presupuesto para añadir')
  await dialog.locator('.restore-go').click()
  await expect(dialog.locator('.result-expenses')).toContainText('Añadidos aquí: 2 gastos, 1 tarjeta, 1 presupuesto.')
  expect(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
})

test('an Undo cut before it could queue anything is still on offer, never done by half', async ({ page, context }) => {
  await boot(page, HERE)
  await synced(page)
  const dialog = await pick(page)
  await dialog.locator('.restore-go').click()
  await expect(dialog.locator('.result-overall')).toHaveText('Finished: everything is on the server.')
  const holder = await holdQueue(context, 'expenses')
  await dialog.locator('.result-undo-go').click()
  await page.waitForTimeout(300)
  await reload(page)
  await holder.close()
  await menu(page, '.data-btn')
  const batch = page.locator('.data-batch').first()
  await expect(batch).not.toContainText('undone')
  await batch.locator('.data-undo').click()
  await expect.poll(() => serverIds(page, 'expenses')).toEqual([id(12)])
  await expect.poll(() => serverIds(page, 'expense-cards')).toEqual([VISA])
})

test('offline, after a reload: restored and undone from this device’s own copy, and the history never calls it done', async ({ page }) => {
  await boot(page, { ...HERE, backend: 'none' })
  await reload(page)
  // No series in it: whether migration 010 has run can't be asked offline.
  const dialog = await pick(page, { ...FILE, expenses: [spent(10), spent(11)] })
  await dialog.locator('.restore-go').click()
  await expect(dialog.locator('.result-expenses')).toContainText('Waiting to sync: 4.')
  await dialog.locator('.result-done').click()
  const batch = page.locator('.data-batch').first()
  await expect(batch.locator('.data-batch-state')).toHaveText('saved on this device, waiting to sync')
  await reload(page)
  await menu(page, '.data-btn')
  await batch.locator('.data-undo').click()
  await expect(page.locator('.toast')).toContainText('Undo: removed 2 expenses, 1 card, 1 budget')
})

test('an expense the server refuses: not called finished, and once undone it is not left to send again', async ({ page }) => {
  await boot(page, HERE)
  await synced(page)
  await page.evaluate(() => localStorage.setItem('e2e:fail', JSON.stringify({ status: 400, message: 'violates check constraint', code: '23514', times: 1 })))
  const dialog = await pick(page, { ...FILE, expenseCards: [], expenseBudgets: [], expenses: [spent(10)] })
  await dialog.locator('.restore-go').click()
  await expect(dialog.locator('.result-expenses')).toContainText('No longer here: 1.')
  await expect(dialog.locator('.result-overall')).toHaveText('Finished, but none of it is on the server (see above).')
  await dialog.locator('.result-done').click()
  await page.locator('.data-batch').first().locator('.data-undo').click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.refused-notice')).toHaveCount(0)
})
