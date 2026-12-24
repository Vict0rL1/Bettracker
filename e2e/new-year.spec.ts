import { expect, test, type Page } from '@playwright/test'
import { boot, card, entry, expense } from './harness'

/**
 * The app left open past midnight, as an installed one is: "today", the
 * ranges, the month on screen and what repeats follow the calendar, without a
 * reload. The browser's clock is the test's (page.clock).
 */

const CARD = '6f9619ff-8b86-4011-b42d-00cf4fc964ff'
const at = (y: number, m: number, d: number, hh: number, mm: number): Date => new Date(y, m - 1, d, hh, mm)
const tiles = (page: Page) => page.locator('.hero')
const back = (page: Page): Promise<void> => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))

test('Dec 31 into Jan 1: "This month" empties everywhere at once, the calendar turns, and the day marked is today', async ({ page }) => {
  await page.clock.install({ time: at(2026, 12, 31, 23, 58) })
  await page.addInitScript(() => localStorage.setItem('bettracker:range', JSON.stringify({ kind: 'month' })))
  await boot(page, {
    entries: [
      entry({ id: 'a', date: '2026-12-10', amount: 50, stake: 25, note: 'december one' }),
      entry({ id: 'b', date: '2026-12-30', amount: 10, stake: 10, note: 'december two' })
    ],
    moves: [],
    settings: {}
  })
  await expect(tiles(page).first()).toContainText('+$60.00')
  await expect(page.locator('.cal-cell.is-today')).toContainText('31')
  await page.clock.fastForward('05:00')
  await expect(tiles(page).first()).toContainText('$0.00')
  await expect(page.locator('.cal-cell.is-today')).toContainText('1')
  await expect(page.locator('.cal-cell.is-today')).toHaveAttribute('title', /^Jan 1, 2027/)
})

test('Expenses: the month on screen turns with the calendar and offers what repeats; a past month being looked at stays', async ({ page }) => {
  await page.clock.install({ time: at(2026, 12, 31, 12, 0) })
  await boot(page, {
    backend: 'live',
    view: 'expenses',
    cards: [card({ id: CARD, name: 'Visa', last4: '1234' })],
    expenses: [expense({ id: '20000000-0000-4000-8000-000000000001', date: '2026-12-01', amount: 15.99, cardId: CARD, merchant: 'Netflix', category: 'subscriptions', repeats: true })],
    budgets: [],
    settings: {}
  })
  await expect(page.locator('.exp-month-title')).toHaveText('December 2026')
  await expect(page.locator('.repeat-due')).toHaveCount(0)
  // A phone asleep through midnight: nothing ran; it looks again on coming back.
  await page.clock.pauseAt(at(2027, 1, 1, 9, 0))
  await back(page)
  await expect(page.locator('.exp-month-title')).toHaveText('January 2027')
  await expect(page.locator('.repeat-due-name')).toHaveText('Netflix')

  await page.locator('.exp-month-nav .nav-btn').first().click()
  await expect(page.locator('.exp-month-title')).toHaveText('December 2026')
  await page.clock.pauseAt(at(2027, 2, 1, 9, 0))
  await back(page)
  await expect(page.locator('.exp-month-title')).toHaveText('December 2026')
})
