import { expect, test, type Page } from '@playwright/test'
import { addBet, boot, card, entry, expense, menu, SEED, USER } from './harness'

/**
 * Slips of a normal day, each of which used to cost a wrong figure or
 * something typed: a result corrected, a form left open, a second tap, an
 * Undo another message took the place of.
 */

const uuid = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const rows = (page: Page) => page.locator('.history-card tbody tr')
const row = (page: Page, text: string) => rows(page).filter({ hasText: text })
const day = (page: Page) => page.locator('.day-modal')
const amountBox = (page: Page) => day(page).locator('.bet-form').getByRole('spinbutton', { name: /^(Profit|Amount lost)/ })
const status = (page: Page, name: 'win' | 'loss' | 'push' | 'pending') => day(page).locator(`.bet-form .seg-btn.${name}`)
const saveChanges = (page: Page) => day(page).locator('.bet-form button[type=submit]')

test.describe('correcting a bet', () => {
  test('from won to lost takes the loss the stake says, not the profit it had; back to won, its own profit', async ({ page }) => {
    await boot(page, { entries: [entry({ id: 'a', date: '2026-08-04', amount: 50, stake: 100, odds: 1.5, note: 'mistaken' })], settings: { oddsFormat: 'american' } })
    await row(page, 'mistaken').locator('.td-edit').click()
    await expect(amountBox(page)).toHaveValue('50')
    await status(page, 'loss').click()
    await expect(amountBox(page)).toHaveValue('100')
    await status(page, 'win').click()
    await expect(amountBox(page)).toHaveValue('50')
    await status(page, 'loss').click()
    await saveChanges(page).click()
    await page.keyboard.press('Escape')
    await expect(row(page, 'mistaken').locator('.td-amt')).toHaveText('-$100.00')
  })

  test('a bet without a stake keeps its amount, and so does one typed by hand', async ({ page }) => {
    await boot(page, { entries: [entry({ id: 'a', date: '2026-08-04', amount: 40, note: 'no stake' }), entry({ id: 'b', date: '2026-08-05', amount: 50, stake: 100, odds: 1.5, note: 'typed' })], settings: {} })
    await row(page, 'no stake').locator('.td-edit').click()
    await status(page, 'loss').click()
    await expect(amountBox(page)).toHaveValue('40')
    await page.keyboard.press('Escape')
    await row(page, 'typed').locator('.td-edit').click()
    await amountBox(page).fill('60')
    await status(page, 'loss').click()
    await expect(amountBox(page)).toHaveValue('60')
  })

  const PENDING = entry({ id: 'p', date: '2026-08-04', amount: 0, status: 'pending', stake: 50, odds: 2, note: 'waiting' })

  test('settled from its row with its form open below, saving the form keeps the result', async ({ page }) => {
    await boot(page, { entries: [PENDING], settings: {} })
    await row(page, 'Aug 4, 2026').locator('.td-edit').click()
    await day(page).locator('.bet-list .settle-btn.win').click()
    await expect(status(page, 'win')).toHaveAttribute('aria-pressed', 'true')
    await expect(amountBox(page)).toHaveValue('50')
    await saveChanges(page).click()
    await page.keyboard.press('Escape')
    await expect(row(page, 'Aug 4, 2026').locator('.pill')).toHaveText('WON')
    await expect(row(page, 'Aug 4, 2026').locator('.td-amt')).toHaveText('+$50.00')
  })

  test('settled after an edit was left half typed: the edit comes back with the result, and what was typed', async ({ page }) => {
    await boot(page, { entries: [PENDING], settings: {} })
    await row(page, 'Aug 4, 2026').locator('.td-edit').click()
    await day(page).locator('.bet-form').getByLabel('Note').fill('waiting on the late game')
    await page.keyboard.press('Escape')
    await row(page, 'Aug 4, 2026').locator('.settle-btn.win').click()
    await expect(row(page, 'Aug 4, 2026').locator('.pill')).toHaveText('WON')
    await row(page, 'Aug 4, 2026').locator('.td-edit').click()
    await expect(status(page, 'win')).toHaveAttribute('aria-pressed', 'true')
    await expect(day(page).locator('.bet-form').getByLabel('Note')).toHaveValue('waiting on the late game')
    await saveChanges(page).click()
    await page.keyboard.press('Escape')
    await expect(row(page, 'Aug 4, 2026').locator('.td-amt')).toHaveText('+$50.00')
  })

  test('at -110, $110 settled later wins the same $100.00 as one logged as won', async ({ page }) => {
    await boot(page, { entries: [entry({ id: 'p', date: '2026-08-04', amount: 0, status: 'pending', stake: 110, odds: 1.909, note: 'spread' })], settings: { oddsFormat: 'american' } })
    await row(page, 'Aug 4, 2026').locator('.settle-btn.win').click()
    await expect(row(page, 'Aug 4, 2026').locator('.td-amt')).toHaveText('+$100.00')
  })
})

test('Pending bets: a double tap settles one bet only, and one settled has an Undo', async ({ page }) => {
  const open = [1, 2, 3, 4].map((n) => entry({ id: `p${n}`, date: `2026-08-0${n}`, amount: 0, status: 'pending', stake: 10 * n, odds: 2, note: `open ${n}` }))
  await boot(page, { entries: open, settings: {} })
  await menu(page, '.pending-btn')
  const panel = page.locator('.pending-modal')
  await expect(panel).toBeFocused()
  const first = panel.locator('.pend-item').first().locator('.settle-btn.loss')
  const box = (await first.boundingBox()) as { x: number; y: number; width: number; height: number }
  await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2, { clickCount: 2, delay: 5 })
  await expect(panel.locator('.pend-item')).toHaveCount(3)
  await page.locator('.toast-action').click()
  await expect(panel.locator('.pend-item')).toHaveCount(4)
})

test('an Undo on offer is not taken by a message nobody asked for: that one waits its turn', async ({ page }) => {
  await boot(page, { backend: 'live', entries: SEED.map((e, i) => ({ ...e, id: uuid(i + 1) })), settings: {} })
  await expect(page.locator('.sync-badge')).toHaveText('Synced')
  const before = await rows(page).count()
  // The server has a passing failure just then.
  await page.evaluate(() => localStorage.setItem('e2e:fail', JSON.stringify({ status: 503, message: 'upstream', times: 1 })))
  const target = rows(page).first()
  await target.locator('.btn-icon.danger').click()
  await target.locator('.btn-icon.danger').click()
  await expect(rows(page)).toHaveCount(before - 1)
  await expect.poll(() => page.evaluate(() => localStorage.getItem('e2e:writes'))).not.toBeNull()
  // A draft is left behind meanwhile: its message is one of those too.
  await addBet(page)
  await page.locator('.quick-modal .quick-row').first().locator('input').first().fill('33')
  await page.keyboard.press('Escape')
  await expect(page.locator('.toast')).toContainText('Undo')
  await page.locator('.toast-action').click()
  await expect(rows(page)).toHaveCount(before)
})

test.describe('what was typed', () => {
  test('More details over a day form left half filled brings that form back, not the quick add’s defaults', async ({ page }) => {
    await boot(page, { settings: {} })
    await addBet(page)
    await page.locator('.quick-more').click()
    await day(page).locator('.bet-form').getByLabel('Note').fill('kept note')
    await day(page).locator('.bet-form').getByLabel(/^Stake/).first().fill('75')
    await page.keyboard.press('Escape')
    await addBet(page)
    await page.locator('.quick-more').click()
    await expect(day(page).locator('.bet-form').getByLabel('Note')).toHaveValue('kept note')
    await expect(day(page).locator('.bet-form').getByLabel(/^Stake/).first()).toHaveValue('75')
    await page.keyboard.press('Escape')
    // Something typed in the quick add goes over it, box by box: its default stake doesn't.
    await addBet(page)
    await page.locator('.quick-modal .quick-row input[type=text]').fill('+150')
    await page.locator('.quick-more').click()
    await expect(day(page).locator('.bet-form').getByLabel(/^Odds/).first()).toHaveValue('+150')
    await expect(day(page).locator('.bet-form').getByLabel(/^Stake/).first()).toHaveValue('75')
    await expect(day(page).locator('.bet-form').getByLabel('Note')).toHaveValue('kept note')
  })

  test('a casino play saved leaves the sports bet half typed on the other side', async ({ page }) => {
    await boot(page, { settings: {} })
    const quick = page.locator('.quick-modal')
    await addBet(page)
    await quick.locator('.quick-row').first().locator('input').first().fill('42')
    await quick.getByRole('radio', { name: 'Casino' }).click()
    await quick.getByLabel(/^Amount/).fill('12')
    await quick.locator('.quick-casino-results .seg-btn', { hasText: 'Lost' }).click()
    await expect(quick).toHaveCount(0)
    await expect(page.locator('.toast')).toContainText('Added a bet')
    await addBet(page)
    await quick.getByRole('radio', { name: 'Sports' }).click()
    await expect(quick.locator('.quick-row').first().locator('input').first()).toHaveValue('42')
  })

  test('undoing a month’s expense also restarts the series the same save stopped', async ({ page }) => {
    await page.clock.setFixedTime(new Date(2026, 10, 20, 12, 0))
    const CARD = '6f9619ff-8b86-4011-b42d-00cf4fc964ff'
    await boot(page, {
      backend: 'live',
      view: 'expenses',
      cards: [card({ id: CARD, name: 'Visa', last4: '1234' })],
      expenses: [expense({ id: uuid(700), date: '2026-10-15', amount: 15.99, cardId: CARD, merchant: 'Netflix', category: 'subscriptions', repeats: true })],
      budgets: [],
      settings: {}
    })
    const template = (): Promise<unknown> => page.evaluate((id) => (JSON.parse(localStorage.getItem('e2e:expenses') ?? '[]') as Record<string, unknown>[]).find((r) => r.id === id)?.repeats, uuid(700))
    await page.locator('.repeat-add').click()
    await page.locator('.expense-modal .exp-repeat-check').click()
    await page.locator('.expense-modal .exp-save').click()
    await expect.poll(template).toBe(false)
    await page.locator('.toast-action').click()
    await expect.poll(template).toBe(true)
    await expect(page.locator('.repeat-due-name')).toHaveText('Netflix')
  })
})

test.describe('the history', () => {
  test('a filter whose tag is gone lets go, the casino is one sport, and a date is found as it is shown', async ({ page }) => {
    await boot(page, {
      entries: [
        entry({ id: 'a', date: '2026-08-01', amount: 10, sport: 'NBA', book: 'DK', note: 'one' }),
        entry({ id: 'b', date: '2026-08-02', amount: -5, sport: 'casino', book: 'Stake', betType: 'Limbo', note: 'two' }),
        entry({ id: 'c', date: '2026-08-03', amount: -5, sport: 'Casino', book: 'Stake', betType: 'Dice', note: 'three' })
      ],
      settings: {}
    })
    const sport = page.getByLabel('Filter by sport')
    await expect(sport.locator('option')).toHaveText(['All sports', 'Casino', 'NBA'])
    await sport.selectOption('Casino')
    await expect(rows(page)).toHaveCount(2)
    await sport.selectOption('NBA')
    await expect(rows(page)).toHaveCount(1)
    await rows(page).first().locator('.btn-icon.danger').click()
    await rows(page).first().locator('.btn-icon.danger').click()
    // No NBA bet is left: the box says All sports, and the list is all of them.
    await expect(sport).toHaveValue('')
    await expect(rows(page)).toHaveCount(2)
    await page.locator('.filter-search').fill('Aug 3')
    await expect(rows(page)).toHaveCount(1)
    await expect(rows(page).first()).toContainText('three')
  })
})

test.describe('the keyboard', () => {
  test('Settings, Pending bets and the quick add hold it: Tab never leaves, no second dialog opens, and the focus comes back', async ({ page }) => {
    await boot(page, { entries: [...SEED, entry({ id: 'p', date: '2026-08-04', amount: 0, status: 'pending', stake: 5, odds: 2 })], settings: {} })
    const open: [string, () => Promise<unknown>][] = [
      ['.settings-modal', () => menu(page, '.settings-btn')],
      ['.pending-modal', () => menu(page, '.pending-btn')],
      ['.quick-modal', () => addBet(page)]
    ]
    for (const [selector, go] of open) {
      await go()
      await expect(page.locator(selector)).toBeVisible()
      for (let i = 0; i < 45; i++) {
        await page.keyboard.press(i % 9 === 8 ? 'Shift+Tab' : 'Tab')
        expect(await page.evaluate((s) => document.activeElement?.closest(s) !== null, selector), `${selector}, stop ${i}`).toBe(true)
      }
      await page.keyboard.press('Escape')
      await expect(page.locator(selector)).toHaveCount(0)
      expect(await page.evaluate(() => document.activeElement !== document.body), selector).toBe(true)
    }
  })

  test('the arrows on a chart and in the open menu are theirs; T does nothing on the sign-in screen', async ({ page }) => {
    await boot(page, { settings: {} })
    const month = page.locator('.calendar-card .card-note')
    const shown = await month.textContent()
    const chart = page.locator('.recharts-surface').first()
    await chart.focus()
    await page.keyboard.press('ArrowRight')
    await page.locator('.menu-btn').click()
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('t')
    await expect(page.locator('.quick-modal')).toHaveCount(0)
    await expect(month).toHaveText(shown ?? '')
    await page.keyboard.press('Escape')
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur())
    await page.keyboard.press('ArrowLeft')
    await expect(month).not.toHaveText(shown ?? '')
  })
})

test('signing out leaves nothing of the account on screen: no Undo, no sheet', async ({ page }) => {
  await boot(page, { backend: 'live', entries: SEED.map((e, i) => ({ ...e, id: uuid(i + 1) })), settings: {} })
  await expect(page.locator('.sync-badge')).toHaveText('Synced')
  await rows(page).first().locator('.btn-icon.danger').click()
  await rows(page).first().locator('.btn-icon.danger').click()
  await expect(page.locator('.toast-action')).toBeVisible()
  await expect(page.locator('.sync-badge')).toHaveText('Synced')
  await menu(page, '.btn-signout')
  await expect(page.locator('.auth-card')).toBeVisible()
  await expect(page.locator('.toast')).toHaveCount(0)
  await page.keyboard.press('t')
  expect(await page.evaluate((u) => localStorage.getItem(`bettracker:cache:${u}`), USER.id)).toBeNull()
})

test('the first tap on + in Expenses shows its sheet at once: a second tap never lands on the expense behind the button', async ({ page }) => {
  await page.setViewportSize({ width: 393, height: 852 })
  const today = new Date()
  const date = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-01`
  await boot(page, { backend: 'live', view: 'expenses', cards: [], expenses: Array.from({ length: 30 }, (_, i) => expense({ id: uuid(800 + i), date, amount: 5 + i, merchant: `Shop ${i}` })), budgets: [], settings: {} })
  await expect(page.locator('.exp-item').first()).toBeVisible()
  // What it needs is fetched a moment after the first paint.
  await page.waitForFunction(() => performance.getEntriesByType('resource').some((r) => /ExpenseSheet/.test(r.name)))
  await page.waitForTimeout(300)
  const fab = page.locator('.fab')
  // In the same turn as the tap, before the browser can hand out another one.
  const there = await fab.evaluate(async (el) => {
    ;(el as HTMLButtonElement).click()
    await new Promise((r) => requestAnimationFrame(() => r(null)))
    return document.querySelector('.expense-modal') !== null
  })
  expect(there).toBe(true)
  await expect(page.locator('.expense-modal h2')).toHaveText('Add expense')
})

test.describe('what a second look at the same forms found', () => {
  test('a casino play saved by balance with a sports bet half typed: the next one starts from the new balance, on the side left', async ({ page }) => {
    await boot(page, { settings: {} })
    const quick = page.locator('.quick-modal')
    const byBalance = async (now: string, before?: string): Promise<void> => {
      await quick.getByRole('radio', { name: 'Casino' }).click()
      await quick.getByRole('radio', { name: 'Balance' }).click()
      if (before) await quick.locator('.quick-balance-before input').fill(before)
      await quick.locator('.quick-balance-now input').fill(now)
      await quick.locator('.quick-balance-save').click()
      await expect(quick).toHaveCount(0)
    }
    await addBet(page)
    await byBalance('100', '80')
    await addBet(page)
    await quick.getByRole('radio', { name: 'Sports' }).click()
    await quick.locator('.quick-row').first().locator('input').first().fill('42')
    await byBalance('150')
    await expect(row(page, '$100.00 → $150.00')).toHaveCount(1)
    await addBet(page)
    await expect(quick.getByRole('radio', { name: 'Sports' })).toHaveAttribute('aria-checked', 'true')
    await expect(quick.locator('.quick-row').first().locator('input').first()).toHaveValue('42')
    await byBalance('120')
    await expect(row(page, '$150.00 → $120.00').locator('.td-amt')).toHaveText('-$30.00')
  })

  const WON = entry({ id: 'w', date: '2026-08-04', amount: 50, stake: 100, odds: 1.5, note: 'mistaken' })

  test('a correction closed halfway: back to Won it is its own profit again; a retag meanwhile leaves the result chosen', async ({ page }) => {
    await boot(page, { entries: [WON], settings: {} })
    await row(page, 'mistaken').locator('.td-edit').click()
    await status(page, 'loss').click()
    await expect(amountBox(page)).toHaveValue('100')
    await page.keyboard.press('Escape')
    await row(page, 'mistaken').getByRole('checkbox').check()
    await page.locator('.bulk-bar').getByLabel('Sport').fill('NFL')
    await page.locator('.bulk-apply').click()
    await row(page, 'mistaken').locator('.td-edit').click()
    await expect(status(page, 'loss')).toHaveAttribute('aria-pressed', 'true')
    await expect(amountBox(page)).toHaveValue('100')
    await status(page, 'win').click()
    await expect(amountBox(page)).toHaveValue('50')
  })

  test('More details with another stake over a kept form leaves its old profit out', async ({ page }) => {
    await boot(page, { settings: {} })
    await addBet(page)
    await page.locator('.quick-more').click()
    await day(page).locator('.bet-form').getByLabel(/^Stake/).first().fill('100')
    await day(page).locator('.bet-form').getByLabel(/^Odds/).first().fill('-200')
    await expect(amountBox(page)).toHaveValue('50')
    await page.keyboard.press('Escape')
    await addBet(page)
    await page.locator('.quick-modal .quick-row').first().locator('input').first().fill('20')
    await page.locator('.quick-more').click()
    await expect(day(page).locator('.bet-form').getByLabel(/^Stake/).first()).toHaveValue('20')
    await expect(amountBox(page)).toHaveValue('')
  })

  test('a casino loss typed by hand stays as typed after its form is closed and opened again', async ({ page }) => {
    await boot(page, { settings: {} })
    const open = async (): Promise<void> => {
      await addBet(page)
      await page.locator('.quick-more').click()
    }
    await open()
    await day(page).locator('.bet-form').getByLabel(/^Sport/).first().fill('Casino')
    await status(page, 'loss').click()
    await amountBox(page).fill('30')
    await day(page).locator('.bet-form').getByLabel(/^Stake/).first().fill('30')
    await page.keyboard.press('Escape')
    await open()
    await day(page).locator('.bet-form').getByLabel(/^Stake/).first().fill('50')
    await expect(amountBox(page)).toHaveValue('30')
  })

  test('More details over a kept form of the other kind brings its own tags; a casino game typed alone goes along', async ({ page }) => {
    await boot(page, { settings: {} })
    const quick = page.locator('.quick-modal')
    const box = (name: RegExp) => day(page).locator('.bet-form').getByLabel(name).first()
    await addBet(page)
    await quick.getByRole('radio', { name: 'Casino' }).click()
    await quick.getByLabel(/^Other game/).fill('Baccarat')
    await page.locator('.quick-more').click()
    await expect(box(/^Sport/)).toHaveValue('Casino')
    await expect(box(/^Bet type/)).toHaveValue('Baccarat')
    await box(/^Note/).fill('kept')
    await page.keyboard.press('Escape')
    await addBet(page)
    await quick.getByRole('radio', { name: 'Sports' }).click()
    const sport = await quick.getByLabel(/^Sport/).first().inputValue()
    expect(sport).not.toBe('')
    await quick.locator('.quick-row').first().locator('input').first().fill('25')
    await page.locator('.quick-more').click()
    await expect(box(/^Sport/)).toHaveValue(sport)
    await expect(box(/^Bet type/)).not.toHaveValue('Baccarat')
    await expect(box(/^Note/)).toHaveValue('kept')
  })

  test('"what you typed is kept" waiting behind an Undo is dropped once the bet has been logged', async ({ page }) => {
    await boot(page, { settings: {} })
    await page.evaluate(() => {
      const seen: string[] = ((window as unknown as { __said: string[] }).__said = [])
      new MutationObserver(() => {
        const text = document.querySelector('.toast')?.textContent
        if (text && seen[seen.length - 1] !== text) seen.push(text)
      }).observe(document.body, { subtree: true, childList: true, characterData: true })
    })
    await rows(page).first().locator('.btn-icon.danger').click()
    await rows(page).first().locator('.btn-icon.danger').click()
    await addBet(page)
    await page.locator('.quick-modal .quick-row').first().locator('input').first().fill('33')
    await page.keyboard.press('Escape')
    await addBet(page)
    await page.locator('.quick-modal .seg-btn.pending').click()
    await expect(page.locator('.toast')).toContainText('Logged a pending bet')
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 12_000 })
    expect((await page.evaluate(() => (window as unknown as { __said: string[] }).__said)).join('|')).not.toContain('Not saved yet')
  })
})
