import { expect, test, type Page } from '@playwright/test'
import { addExpense, boot, card, expense, fxRequests, reload, type SeedExpense } from './harness'

/**
 * Expenses that repeat every month (migration 010): a template (the first
 * expense of a series) comes back each month on its day, as a line of
 * "Repeats this month" above the month's figures; Add opens the sheet filled
 * in from it, and what is saved is the month's occurrence. The browser's
 * clock is fixed (page.clock), so "next month" is a date the test chooses,
 * never the day the suite happens to run on.
 */

const CARD_A = '6f9619ff-8b86-4011-b42d-00cf4fc964ff'
const cardA = card({ id: CARD_A, name: 'Visa A', last4: '1234' })
const NETFLIX = '20000000-0000-4000-8000-000000000001'
const SPOTIFY = '20000000-0000-4000-8000-000000000002'
const DROPBOX = '20000000-0000-4000-8000-000000000003'

/** A local moment of that day, at noon. */
const on = (date: string): Date => {
  const [y, m, d] = date.split('-').map(Number)
  return new Date(y, m - 1, d, 12, 0, 0)
}

type Row = Record<string, unknown>
const server = (page: Page): Promise<Row[]> => page.evaluate(() => JSON.parse(localStorage.getItem('e2e:expenses') ?? '[]') as Row[])
const writes = (page: Page): Promise<number> => page.evaluate(() => Number(localStorage.getItem('e2e:writes') || 0))

const netflix = (over: Partial<SeedExpense> = {}): SeedExpense =>
  expense({ id: NETFLIX, date: '2026-10-15', amount: 15.99, cardId: CARD_A, merchant: 'Netflix', category: 'subscriptions', repeats: true, ...over })
const spotify = expense({ id: SPOTIFY, date: '2026-10-03', amount: 12.69, cardId: CARD_A, merchant: 'Spotify', category: 'subscriptions', repeats: true })

async function openSheet(page: Page) {
  await addExpense(page)
  const sheet = page.locator('.expense-modal')
  await expect(sheet.locator('.exp-amount')).toBeVisible()
  return sheet
}

/** The day the clock says, then the app opened again on it. */
async function moveTo(page: Page, date: string): Promise<void> {
  await page.clock.setFixedTime(on(date))
  await reload(page, '.exp-bar')
}

test('an expense marked as repeating comes back next month on its day: Add fills the sheet in, the occurrence carries the mark, and the card goes', async ({ page }) => {
  await page.clock.setFixedTime(on('2026-10-20'))
  await boot(page, { backend: 'live', view: 'expenses', cards: [cardA], expenses: [], budgets: [], settings: {} })

  // October: Netflix on the 15th, ticked to repeat every month.
  const sheet = await openSheet(page)
  const box = sheet.locator('.exp-repeats')
  await expect(box).toBeVisible()
  await expect(box).not.toBeChecked()
  await expect(sheet.locator('.exp-repeat-check')).toHaveText('Repeats every month')
  await sheet.locator('.exp-amount').fill('15.99')
  await sheet.locator('.exp-date').fill('2026-10-15')
  await sheet.locator('.cat-chip[data-cat="subscriptions"]').click()
  await sheet.locator('.exp-merchant').fill('Netflix')
  await sheet.locator('.exp-repeat-check').click()
  await expect(box).toBeChecked()
  await sheet.locator('.exp-save').click()
  await expect(sheet).toHaveCount(0)
  await expect.poll(async () => (await server(page)).map((r) => [r.merchant, r.date, r.repeats, r.repeat_of, r.card_id])).toEqual([['Netflix', '2026-10-15', true, null, CARD_A]])
  const templateId = String((await server(page))[0].id)

  // It is October's own: nothing is due, and its row carries the mark (in words for a screen reader).
  await expect(page.locator('.repeat-due')).toHaveCount(0)
  const row = page.locator('.exp-row', { hasText: 'Netflix' })
  await expect(row.locator('.exp-repeat svg')).toBeVisible()
  await expect(row.locator('.exp-repeat .visually-hidden')).toHaveText(', repeats monthly')

  // November, before the 15th: not yet.
  await moveTo(page, '2026-11-14')
  await expect(page.locator('.exp-month-title')).toHaveText('November 2026')
  await expect(page.locator('.repeat-due')).toHaveCount(0)

  // From the 15th: one quiet line above the figures.
  await moveTo(page, '2026-11-16')
  const due = page.locator('.repeat-due')
  await expect(due.locator('.repeat-due-title')).toHaveText('Repeats this month')
  await expect(due.locator('.repeat-due-row')).toHaveCount(1)
  await expect(due.locator('.repeat-due-name')).toHaveText('Netflix')
  await expect(due.locator('.repeat-due-amount')).toHaveText('$15.99')
  await expect(due.locator('.repeat-due-date')).toHaveText('Nov 15')
  expect(await due.evaluate((el) => Boolean(el.nextElementSibling?.matches('.hero.spend-strip')))).toBe(true)
  await expect(due.locator('.repeat-add')).toHaveAccessibleName('Add Netflix for Nov 15')

  // Add: the sheet as the template, on its day this month; the box is the series'.
  await due.locator('.repeat-add').click()
  const again = page.locator('.expense-modal')
  await expect(again.locator('h2')).toHaveText('Add expense')
  await expect(again.locator('.exp-amount')).toHaveValue('15.99')
  await expect(again.locator('.exp-merchant')).toHaveValue('Netflix')
  await expect(again.locator('.exp-date')).toHaveValue('2026-11-15')
  await expect(again.locator('.cat-chip[data-cat="subscriptions"]')).toHaveAttribute('aria-pressed', 'true')
  await expect(again.locator('.exp-paycard-seg .scope-btn', { hasText: 'Visa A' })).toHaveAttribute('aria-pressed', 'true')
  await expect(again.locator('.exp-repeats')).toBeChecked()
  await expect(again.locator('.exp-repeat-series')).toHaveText('For every month, not just this one.')
  await again.locator('.exp-save').click()
  await expect(again).toHaveCount(0)

  // Saved as this month's occurrence of it; the card is gone, and the new row carries the mark.
  await expect
    .poll(async () => (await server(page)).map((r) => [r.date, r.repeats, r.repeat_of]))
    .toEqual([
      ['2026-10-15', true, null],
      ['2026-11-15', false, templateId]
    ])
  await expect(due).toHaveCount(0)
  await expect(page.locator('.exp-row', { hasText: 'Netflix' }).locator('.exp-repeat')).toBeVisible()
  await expect(page.locator('.sync-badge')).toHaveText('Synced')

  // Editing the occurrence: its box is the template's; unticking it stops the series.
  await page.locator('.exp-row', { hasText: 'Netflix' }).locator('.exp-edit').click()
  const edit = page.locator('.expense-modal')
  await expect(edit.locator('.exp-repeats')).toBeChecked()
  await edit.locator('.exp-repeat-check').click()
  await edit.locator('.exp-save').click()
  await expect(edit).toHaveCount(0)
  await expect
    .poll(async () => (await server(page)).map((r) => [r.date, r.repeats, r.repeat_of]))
    .toEqual([
      ['2026-10-15', false, null],
      ['2026-11-15', false, templateId]
    ])
  // A stopped series has no mark, on the template or its occurrences.
  await expect(page.locator('.exp-row .exp-repeat')).toHaveCount(0)
})

test('Stop ends a series with an Undo; Not now hides a line on this device until next month, and writes nothing', async ({ page }) => {
  await page.clock.setFixedTime(on('2026-11-20'))
  await boot(page, { backend: 'live', view: 'expenses', cards: [cardA], expenses: [netflix(), spotify], budgets: [], settings: {} })
  const due = page.locator('.repeat-due')
  const rows = due.locator('.repeat-due-row')
  // By the day each is due.
  await expect(rows.locator('.repeat-due-name')).toHaveText(['Spotify', 'Netflix'])
  await expect(rows.locator('.repeat-due-date')).toHaveText(['Nov 3', 'Nov 15'])

  // Stop: the template stops repeating, with an Undo.
  await rows.filter({ hasText: 'Netflix' }).locator('.repeat-stop').click()
  await expect(page.locator('.toast')).toContainText('Netflix stops repeating')
  await expect(rows).toHaveCount(1)
  await expect.poll(async () => (await server(page)).find((r) => r.id === NETFLIX)?.repeats).toBe(false)
  await page.locator('.toast-action').click()
  await expect.poll(async () => (await server(page)).find((r) => r.id === NETFLIX)?.repeats).toBe(true)
  await expect(rows.locator('.repeat-due-name')).toHaveText(['Spotify', 'Netflix'])
  await expect(page.locator('.sync-badge')).toHaveText('Synced')

  // Not now: gone from the card at once, on this device alone; nothing is written. The focus moves on to the next line.
  const before = await writes(page)
  await rows.filter({ hasText: 'Spotify' }).locator('.repeat-later').click()
  await expect(rows.locator('.repeat-due-name')).toHaveText(['Netflix'])
  await expect(rows.filter({ hasText: 'Netflix' }).locator('.repeat-add')).toBeFocused()
  await reload(page, '.exp-bar')
  await expect(rows.locator('.repeat-due-name')).toHaveText(['Netflix'])
  expect(await writes(page)).toBe(before)
  expect((await server(page)).find((r) => r.id === SPOTIFY)).toMatchObject({ repeats: true, repeat_of: null })
  // Netflix put off too: the card goes altogether, and the focus lands on the view, not on nothing.
  await rows.filter({ hasText: 'Netflix' }).locator('.repeat-later').click()
  await expect(due).toHaveCount(0)
  await expect(page.locator('#view-panel-expenses')).toBeFocused()

  // A past month never shows the card.
  await page.locator('.exp-month-nav .nav-btn').first().click()
  await expect(page.locator('.exp-month-title')).toHaveText('October 2026')
  await expect(due).toHaveCount(0)

  // Next month both are back, each on its day of December.
  await moveTo(page, '2026-12-16')
  await expect(rows.locator('.repeat-due-name')).toHaveText(['Spotify', 'Netflix'])
  await expect(rows.locator('.repeat-due-date')).toHaveText(['Dec 3', 'Dec 15'])
})

test('a template paid in US dollars comes back in dollars: the sheet asks for the rate of its new day, and the occurrence keeps what was paid', async ({ page }) => {
  await page.clock.setFixedTime(on('2026-11-10'))
  await boot(page, {
    backend: 'live',
    view: 'expenses',
    cards: [cardA],
    expenses: [expense({ id: DROPBOX, date: '2026-10-03', amount: 16.8, originalAmount: 12, originalCurrency: 'USD', fxRate: 1.4, cardId: CARD_A, merchant: 'Dropbox', category: 'subscriptions', repeats: true })],
    budgets: [],
    settings: { expenseCurrency: 'CAD' },
    fx: { rates: { 'USD>CAD': 1.5 } }
  })
  const due = page.locator('.repeat-due')
  // What was paid, with its code: the amount in CAD comes from this month's rate.
  await expect(due.locator('.repeat-due-amount')).toHaveText('USD 12.00')
  await expect(due.locator('.repeat-due-date')).toHaveText('Nov 3')
  expect(fxRequests(page)).toEqual([])

  await due.locator('.repeat-add').click()
  const sheet = page.locator('.expense-modal')
  await expect(sheet.locator('.exp-currency')).toHaveValue('USD')
  await expect(sheet.locator('.exp-amount')).toHaveValue('12.00')
  await expect(sheet.locator('.exp-date')).toHaveValue('2026-11-03')
  await expect(sheet.locator('.exp-fx-converted')).toHaveValue('18.00')
  expect(fxRequests(page)).toEqual(['/v1/2026-11-03?base=USD&symbols=CAD'])
  await sheet.locator('.exp-save').click()
  await expect(sheet).toHaveCount(0)
  await expect
    .poll(async () => (await server(page)).filter((r) => r.repeat_of === DROPBOX).map((r) => [r.date, Number(r.amount), Number(r.original_amount), r.original_currency, Number(r.fx_rate), r.repeats]))
    .toEqual([['2026-11-03', 18, 12, 'USD', 1.5, false]])
  await expect(due).toHaveCount(0)
  // The template keeps its own rate.
  expect((await server(page)).find((r) => r.id === DROPBOX)).toMatchObject({ fx_rate: '1.40000000', repeats: true })
})

test('without migration 010: no repeat controls, a quiet line where the box would be, nothing sent with the two columns, the rest works; once it runs the box is there', async ({ page }) => {
  await page.clock.setFixedTime(on('2026-11-20'))
  await boot(page, {
    backend: 'behind-010',
    view: 'expenses',
    cards: [cardA],
    expenses: [expense({ id: NETFLIX, date: '2026-11-15', amount: 15.99, cardId: CARD_A, merchant: 'Netflix', category: 'subscriptions' })],
    budgets: [],
    settings: {}
  })
  await expect(page.locator('.exp-row', { hasText: 'Netflix' })).toHaveCount(1)

  const sheet = await openSheet(page)
  await expect(sheet.locator('.exp-repeat-needs')).toHaveText('Repeating every month needs a database update: supabase/migrations/010_recurring_expenses.sql.')
  await expect(sheet.locator('.exp-repeats')).toHaveCount(0)
  await sheet.locator('.exp-amount').fill('4.50')
  await sheet.locator('.exp-merchant').fill('Café')
  await sheet.locator('.exp-save').click()
  await expect(sheet).toHaveCount(0)

  // An edit of one already there goes through as before too.
  await page.locator('.exp-row', { hasText: 'Netflix' }).locator('.exp-edit').click()
  const edit = page.locator('.expense-modal')
  await expect(edit.locator('.exp-repeat-needs')).toBeVisible()
  await expect(edit.locator('.exp-repeats')).toHaveCount(0)
  await edit.locator('.exp-amount').fill('16.99')
  await edit.locator('.exp-save').click()
  await expect(edit).toHaveCount(0)

  // Both landed (a write naming 010's columns would have been refused and left waiting): the badge says Synced, no
  // banner, no card, no mark.
  await expect(page.locator('.sync-badge')).toHaveText('Synced')
  await expect.poll(async () => (await server(page)).map((r) => [r.merchant, Number(r.amount)])).toEqual([
    ['Netflix', 16.99],
    ['Café', 4.5]
  ])
  for (const r of await server(page)) expect(Object.keys(r).filter((k) => k.startsWith('repeat'))).toEqual(r.id === NETFLIX ? ['repeats', 'repeat_of'] : [])
  await expect(page.locator('.exp-migration')).toHaveCount(0)
  await expect(page.locator('.repeat-due')).toHaveCount(0)
  await expect(page.locator('.exp-repeat')).toHaveCount(0)

  // 010 runs: the next start finds it, and the box is there.
  await page.evaluate(() => localStorage.setItem('e2e:migrated-010', '1'))
  await reload(page, '.exp-bar')
  const later = await openSheet(page)
  await expect(later.locator('.exp-repeats')).toBeVisible()
  await expect(later.locator('.exp-repeat-needs')).toHaveCount(0)
})

test('in Spanish on a 320px phone: the card and its three words, each a finger tall; the list’s mark said in words; the sheet’s box a finger tall; nothing sideways', async ({ page }) => {
  await page.setViewportSize({ width: 320, height: 640 })
  await page.addInitScript(() => {
    if (!localStorage.getItem('bettracker:lang')) localStorage.setItem('bettracker:lang', 'es')
  })
  await page.clock.setFixedTime(on('2026-11-20'))
  await boot(page, {
    backend: 'live',
    view: 'expenses',
    cards: [cardA],
    expenses: [netflix({ merchant: 'Netflix Premium familiar' }), spotify, expense({ id: '20000000-0000-4000-8000-000000000004', date: '2026-11-03', amount: 12.69, cardId: CARD_A, merchant: 'Spotify', category: 'subscriptions', repeatOf: SPOTIFY })],
    budgets: [],
    settings: {}
  })
  const due = page.locator('.repeat-due')
  await expect(due.locator('.repeat-due-title')).toHaveText('Se repiten este mes')
  await expect(due.locator('.repeat-due-row')).toHaveCount(1)
  await expect(due.locator('.repeat-due-date')).toHaveText('15 nov')
  await expect(due.locator('.repeat-due-btn')).toHaveText(['Añadir', 'Ahora no', 'Dejar de repetir'])
  await expect(due.locator('.repeat-add')).toHaveAccessibleName('Añadir Netflix Premium familiar del 15 nov')
  await expect(due.locator('.repeat-stop')).toHaveAccessibleName('Dejar de repetir Netflix Premium familiar')

  const sideways = (scope: string): Promise<string[]> =>
    page.evaluate(
      (s) =>
        Array.from(document.querySelectorAll<HTMLElement>(`${s}, ${s} *`))
          .filter((el) => el.getBoundingClientRect().width > 0 && el.getBoundingClientRect().right > 320.5)
          .map((el) => el.className),
      scope
    )
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(320)
  expect(await sideways('.repeat-due')).toEqual([])
  // Each word is its own 44px target: a tap 20px above or below its middle still lands on it.
  for (const button of await due.locator('.repeat-due-btn').all()) {
    const box = await button.boundingBox()
    if (!box) throw new Error('no box')
    expect(box.width).toBeGreaterThanOrEqual(44)
    for (const dy of [-20, 20]) {
      const hit = await page.evaluate(({ x, y }) => document.elementFromPoint(x, y)?.closest('.repeat-due-btn')?.textContent ?? null, { x: box.x + box.width / 2, y: box.y + box.height / 2 + dy })
      expect(hit).toBe(await button.textContent())
    }
  }

  // The list: this month's Spotify is an occurrence of a series that repeats; its button says so.
  const item = page.locator('.exp-item', { hasText: 'Spotify' })
  await expect(item.locator('.exp-repeat svg')).toBeVisible()
  await expect(item.locator('.exp-item-open')).toHaveAccessibleName(/, se repite cada mes$/)

  // The sheet: the box a finger tall, its words and the series' hint in Spanish, nothing past the screen.
  await due.locator('.repeat-add').click()
  const sheet = page.locator('.expense-modal')
  await expect(sheet.locator('.exp-repeat-check')).toHaveText('Se repite cada mes')
  await expect(sheet.locator('.exp-repeat-series')).toHaveText('Vale para todos los meses, no solo este.')
  const check = await sheet.locator('.exp-repeat-check').boundingBox()
  expect(check?.height ?? 0).toBeGreaterThanOrEqual(44)
  expect(await sideways('.expense-modal')).toEqual([])
})

/** "Add card" from the sheet, a card named `name` added in Expense settings, and back to the sheet. */
async function addCardFromSheet(page: Page, name: string): Promise<void> {
  const sheet = page.locator('.expense-modal')
  await sheet.locator('.exp-add-card').click()
  await expect(sheet).toHaveCount(0)
  const settings = page.locator('.expense-settings-modal')
  await settings.locator('.paycard-name-input').fill(name)
  await settings.locator('.paycard-add').click()
  await expect(settings.locator('.paycard-row', { hasText: name })).toHaveCount(1)
  await settings.locator('.expset-done').click()
  await expect(settings).toHaveCount(0)
  await expect(sheet).toBeVisible()
}

test('"Add card" on the way keeps what the sheet was: an occurrence stays linked (no second add), a ticked box stays ticked, an edit stays an edit', async ({ page }) => {
  // No active card, so each sheet offers "Add card". Netflix (October, no card) is due in November.
  await page.clock.setFixedTime(on('2026-11-16'))
  const plain = '20000000-0000-4000-8000-0000000000aa'
  await boot(page, {
    backend: 'live',
    view: 'expenses',
    cards: [],
    expenses: [netflix({ cardId: null }), expense({ id: plain, date: '2026-11-02', amount: 7.25, merchant: 'Kiosk', category: 'food' })],
    budgets: [],
    settings: {}
  })

  // This month's Netflix, from the card: a card added on the way, and back it is still Netflix's occurrence.
  await page.locator('.repeat-due .repeat-add').first().click()
  const sheet = page.locator('.expense-modal')
  await expect(sheet.locator('.exp-merchant')).toHaveValue('Netflix')
  await addCardFromSheet(page, 'Visa')
  await expect(sheet.locator('.exp-merchant')).toHaveValue('Netflix')
  await expect(sheet.locator('.exp-date')).toHaveValue('2026-11-15')
  await expect(sheet.locator('.exp-repeat-series')).toBeVisible()
  // No reading from an occurrence: it would add plain rows, and the month would stay due.
  await expect(sheet.locator('.exp-scan-btn')).toHaveCount(0)
  await sheet.locator('.exp-save').click()
  await expect(sheet).toHaveCount(0)
  await expect.poll(async () => (await server(page)).filter((r) => r.merchant === 'Netflix').map((r) => [r.date, r.repeat_of]).sort()).toEqual([
    ['2026-10-15', null],
    ['2026-11-15', NETFLIX]
  ])
  // Done for November: nothing left to add twice.
  await expect(page.locator('.repeat-due')).toHaveCount(0)
})

test('"Add card" on the way: a new expense keeps its ticked box, and an edit comes back as the same edit (no duplicate)', async ({ page }) => {
  await page.clock.setFixedTime(on('2026-11-16'))
  const plain = '20000000-0000-4000-8000-0000000000ab'
  await boot(page, {
    backend: 'live',
    view: 'expenses',
    cards: [],
    expenses: [expense({ id: plain, date: '2026-11-02', amount: 7.25, merchant: 'Kiosk', category: 'food' })],
    budgets: [],
    settings: {}
  })

  // A new one, ticked to repeat before the card is added: still ticked after, and saved as a template.
  let sheet = await openSheet(page)
  await sheet.locator('.exp-amount').fill('9.99')
  await sheet.locator('.exp-merchant').fill('Spotify')
  await sheet.locator('.exp-repeat-check').click()
  await addCardFromSheet(page, 'Visa')
  sheet = page.locator('.expense-modal')
  await expect(sheet.locator('.exp-repeats')).toBeChecked()
  await sheet.locator('.exp-save').click()
  await expect(sheet).toHaveCount(0)
  await expect.poll(async () => (await server(page)).find((r) => r.merchant === 'Spotify')?.repeats).toBe(true)

  // An edit of Kiosk, with every card archived first so the sheet offers "Add card" again: it comes back as that edit.
  const settings = page.locator('.expense-settings-modal')
  await page.locator('.menu-btn').click()
  await page.locator('.expense-settings-btn').click()
  const visa = settings.locator('.paycard-row', { hasText: 'Visa' })
  await visa.locator('.paycard-delete').click()
  await visa.locator('.paycard-delete').click()
  await settings.locator('.expset-done').click()
  await expect(settings).toHaveCount(0)
  await page.locator('.exp-row', { hasText: 'Kiosk' }).locator('.exp-edit').click()
  sheet = page.locator('.expense-modal')
  await sheet.locator('.exp-amount').fill('8.00')
  await addCardFromSheet(page, 'Mastercard')
  await expect(sheet.locator('.exp-amount')).toHaveValue('8.00')
  await expect(sheet.locator('.exp-sheet-delete')).toBeVisible()
  await sheet.locator('.exp-save').click()
  await expect(sheet).toHaveCount(0)
  await expect.poll(async () => (await server(page)).filter((r) => r.merchant === 'Kiosk').map((r) => r.amount)).toEqual([8])
})

test('saving an occurrence without touching its box leaves the series as it is now: a Stop made meanwhile is not undone', async ({ page }) => {
  await page.clock.setFixedTime(on('2026-11-16'))
  const occ = '20000000-0000-4000-8000-0000000000ac'
  await boot(page, {
    backend: 'live',
    view: 'expenses',
    cards: [cardA],
    expenses: [netflix(), expense({ id: occ, date: '2026-11-15', amount: 15.99, cardId: CARD_A, merchant: 'Netflix', category: 'subscriptions', repeatOf: NETFLIX })],
    budgets: [],
    settings: {}
  })
  // November's Netflix opened (its box: the series, ticked)...
  await page.locator('.exp-row', { hasText: 'Netflix' }).filter({ hasText: '15.99' }).first().locator('.exp-edit').click()
  const sheet = page.locator('.expense-modal')
  await expect(sheet.locator('.exp-repeats')).toBeChecked()
  // ...then the series is stopped elsewhere while it is open (another device, as the list now holds it).
  await page.evaluate((id) => {
    const rows = JSON.parse(localStorage.getItem('e2e:expenses') ?? '[]') as Record<string, unknown>[]
    const t = rows.find((r) => r.id === id)
    if (t) {
      t.repeats = false
      // Stamped before now (the page's clock is fixed), so a write from this device would win: none must be made.
      t.updated_at = new Date(Date.now() - 3_600_000).toISOString()
    }
    localStorage.setItem('e2e:expenses', JSON.stringify(rows))
  }, NETFLIX)
  // The app reads again (as on coming back to it) and its copy now has the series stopped.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  const cached = (): Promise<unknown> =>
    page.evaluate((id) => {
      const key = Object.keys(localStorage).find((k) => /^bettracker:expenses:/.test(k))
      const rows = JSON.parse((key && localStorage.getItem(key)) || '[]') as { id: string; repeats?: boolean }[]
      return rows.find((r) => r.id === id)?.repeats
    }, NETFLIX)
  await expect.poll(cached).toBe(false)
  await sheet.locator('.exp-amount').fill('16.49')
  await sheet.locator('.exp-save').click()
  await expect(sheet).toHaveCount(0)
  // The amount changed; the template's flag was not written back to "repeats".
  await expect.poll(async () => (await server(page)).find((r) => r.id === occ)?.amount).toBe(16.49)
  // Once everything it sent has gone, not while a second write may still be on its way.
  await expect(page.locator('.sync-badge')).toHaveText('Synced')
  expect((await server(page)).find((r) => r.id === NETFLIX)?.repeats).toBe(false)
})

test('two devices and one month: the same id for both, and one that arrives while the sheet is open is said, never doubled', async ({ page }) => {
  await page.clock.setFixedTime(on('2026-11-20'))
  await boot(page, { backend: 'live', view: 'expenses', cards: [cardA], expenses: [netflix()], budgets: [], settings: {} })
  const due = page.locator('.repeat-due')
  const occurrences = async (): Promise<Row[]> => (await server(page)).filter((r) => r.repeat_of === NETFLIX)
  await due.locator('.repeat-add').click()
  const sheet = page.locator('.expense-modal')
  await sheet.locator('.exp-save').click()
  await expect(sheet).toHaveCount(0)
  await expect.poll(async () => (await occurrences()).length).toBe(1)
  // Made from the template and the month: another device adding it too writes this same row.
  const [first] = await occurrences()
  expect(String(first.id)[14]).toBe('8')

  // Deleted here, it is offered again; the sheet opens, and meanwhile another device's version adds its own.
  await page.locator('.exp-row', { hasText: 'Netflix' }).locator('.exp-delete').click()
  await page.locator('.exp-row', { hasText: 'Netflix' }).locator('.exp-delete').click()
  await expect.poll(async () => (await occurrences()).length).toBe(0)
  await due.locator('.repeat-add').click()
  await page.evaluate(
    (row) => {
      const all = JSON.parse(localStorage.getItem('e2e:expenses') ?? '[]') as Record<string, unknown>[]
      localStorage.setItem('e2e:expenses', JSON.stringify([...all, row]))
    },
    { ...first, id: '20000000-0000-4000-8000-0000000000aa', updated_at: '2026-11-20T17:30:00.000Z' }
  )
  await page.evaluate(() => void window.dispatchEvent(new Event('online')))
  await expect(page.locator('.exp-row', { hasText: 'Netflix' })).toHaveCount(1)
  await sheet.locator('.exp-save').click()
  await expect(sheet.locator('.form-error')).toHaveText('Netflix is already there for that month, maybe added on another device.')
  expect(await occurrences()).toHaveLength(1)

  // For another month it goes in.
  await sheet.locator('.exp-date').fill('2026-09-15')
  await sheet.locator('.exp-save').click()
  await expect(sheet).toHaveCount(0)
  await expect.poll(async () => (await occurrences()).map((r) => r.date).sort()).toEqual(['2026-09-15', '2026-11-15'])
})
