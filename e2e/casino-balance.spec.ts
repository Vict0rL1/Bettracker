import { expect, test, type Page } from '@playwright/test'
import { addBet, boot, USER } from './harness'

// A casino play logged by balance (the quick add's Casino side, Result |
// Balance): the site's balance before and now, the difference is the result,
// one Save. "Before" starts from the last "now" saved at that site on this
// device (src/renderer/src/data/casinoBalance.ts), and the device remembers
// which way it was last used.

const sheet = (page: Page) => page.locator('.quick-modal')
const rows = (page: Page) => page.locator('.history-card tbody tr')
const kind = (page: Page, k: 'sports' | 'casino') => sheet(page).locator(`.quick-kind-${k}`)
const mode = (page: Page, m: 'result' | 'balance') => sheet(page).locator(`.quick-mode-${m}`)
const before = (page: Page) => sheet(page).locator('.quick-balance-before input')
const now = (page: Page) => sheet(page).locator('.quick-balance-now input')
const line = (page: Page) => sheet(page).locator('.quick-balance-result')
const figure = (page: Page) => sheet(page).locator('.quick-balance-figure')
const last = (page: Page) => sheet(page).locator('.quick-balance-last')
const save = (page: Page) => sheet(page).locator('.quick-balance-save')
const siteBox = (page: Page) => sheet(page).locator('.quick-site input')
const chip = (page: Page, game: string) => sheet(page).getByRole('button', { name: game, exact: true })

/** Today as the "Last balance" line says it. */
const shortToday = (locale: string): string => new Date().toLocaleDateString(locale, { month: 'short', day: 'numeric' })

/** The quick add on its Casino side, by balance. */
async function byBalance(page: Page): Promise<void> {
  await addBet(page)
  await kind(page, 'casino').click()
  await mode(page, 'balance').click()
  await expect(before(page)).toBeVisible()
}

/** The bets waiting in the outbox, as queued. */
const queued = (page: Page) =>
  page.evaluate(
    (uid) => (JSON.parse(localStorage.getItem(`bettracker:outbox:${uid}`) ?? '[]') as { kind: string; input: Record<string, unknown> }[]).filter((op) => op.kind === 'add').map((op) => op.input),
    USER.id
  )

test.describe('casino plays by balance', () => {
  test('the result follows the two boxes; Save logs the difference with a note; the next play starts from that balance, said as the last one; the mode is remembered', async ({ page }) => {
    await boot(page)
    await addBet(page)
    await kind(page, 'casino').click()
    // Result | Balance under the games, Result first and chosen: the sheet as it was.
    const group = sheet(page).getByRole('radiogroup', { name: 'How to log it' })
    await expect(group.getByRole('radio')).toHaveText(['Result', 'Balance'])
    await expect(mode(page, 'result')).toHaveAttribute('aria-checked', 'true')
    await expect(sheet(page).locator('.quick-casino-amount')).toBeVisible()
    const games = await sheet(page).locator('.quick-games').boundingBox()
    const track = await group.boundingBox()
    expect(games && track && track.y >= games.y + games.height).toBe(true)

    await mode(page, 'balance').click()
    await expect(mode(page, 'balance')).toHaveAttribute('aria-checked', 'true')
    // Two boxes, a live line and one Save; no amount, no Won / Lost, no wager, no More details.
    await expect(sheet(page).locator('.quick-balance .field-label')).toHaveText(['Balance before', 'Balance now'])
    await expect(sheet(page).locator('.quick-casino-amount')).toHaveCount(0)
    await expect(sheet(page).locator('.quick-casino-results')).toHaveCount(0)
    await expect(sheet(page).locator('.quick-wagered')).toHaveCount(0)
    await expect(sheet(page).locator('.quick-more')).toHaveCount(0)
    await expect(save(page)).toHaveText('Save')
    await expect(sheet(page).locator('.hint')).toHaveText('Use it instead of logging each play. If you deposited or withdrew since, fix the balance before.')
    // Nothing remembered at Stake yet: both boxes empty, no "last balance", and no figure until both read.
    await expect(before(page)).toHaveValue('')
    await expect(last(page)).toHaveCount(0)
    await expect(line(page)).toHaveText('Result: —')

    await before(page).fill('200')
    await expect(line(page)).toHaveText('Result: —')
    await now(page).fill('150')
    await expect(line(page)).toHaveText('Result: -$50.00')
    // The colour is the money's, on the figure only.
    await expect(figure(page)).toHaveClass(/loss/)
    await expect(line(page).locator('span').first()).not.toHaveClass(/loss/)
    await now(page).fill('250.5')
    await expect(figure(page)).toHaveText('+$50.50')
    await expect(figure(page)).toHaveClass(/win/)
    await now(page).fill('200')
    await expect(figure(page)).toHaveText('$0.00')
    await expect(figure(page)).toHaveClass(/flat/)

    // The game stays optional; Dice it is.
    await chip(page, 'Dice').click()
    await now(page).fill('150')
    await save(page).click()
    await expect(page.locator('.toast')).toContainText('Added a bet')
    await expect(sheet(page)).toHaveCount(0)
    const lost = rows(page).first()
    await expect(lost.locator('.pill')).toHaveText('LOST')
    await expect(lost.locator('.td-amt')).toHaveText('-$50.00')
    await expect(lost.locator('.td-tags .tag')).toHaveText(['Casino', 'Dice', 'Stake'])
    await expect(lost.locator('.td-note-text')).toHaveText('Balance $200.00 → $150.00')
    await expect(lost.locator('.td-stake').first()).toHaveText('—')

    // Next time: Casino (the last bet), by balance (this device's choice), "before" from the balance saved at Stake.
    await addBet(page)
    await expect(kind(page, 'casino')).toHaveAttribute('aria-checked', 'true')
    await expect(mode(page, 'balance')).toHaveAttribute('aria-checked', 'true')
    await expect(before(page)).toHaveValue('150.00')
    await expect(last(page)).toHaveText(`Last balance, ${shortToday('en-US')}`)
    // "Before" holds a balance already: "now" is the box to type in.
    await expect(now(page)).toBeFocused()
    await now(page).fill('175.25')
    await expect(figure(page)).toHaveText('+$25.25')
    // Enter in "now" saves, as the button does.
    await now(page).press('Enter')
    await expect(sheet(page)).toHaveCount(0)
    const won = rows(page).first()
    await expect(won.locator('.pill')).toHaveText('WON')
    await expect(won.locator('.td-amt')).toHaveText('+$25.25')
    await expect(won.locator('.td-note-text')).toHaveText('Balance $150.00 → $175.25')
    // No game chosen this time? The last game came chosen (Dice), as on the Result side.
    await expect(won.locator('.td-tags .tag')).toHaveText(['Casino', 'Dice', 'Stake'])

    // Queued as ordinary casino plays: the difference, its status, no stake, no odds, the note.
    expect((await queued(page)).map((b) => [b.sport, b.amount, b.status, b.stake, b.odds, b.closingOdds, b.book, b.betType, b.note])).toEqual([
      ['Casino', -50, 'lost', null, null, null, 'Stake', 'Dice', 'Balance $200.00 → $150.00'],
      ['Casino', 25.25, 'won', null, null, null, 'Stake', 'Dice', 'Balance $150.00 → $175.25']
    ])

    // After a reload too: the mode and the balance are this device's.
    await page.reload()
    await page.waitForSelector('.history-card')
    await addBet(page)
    await expect(mode(page, 'balance')).toHaveAttribute('aria-checked', 'true')
    await expect(before(page)).toHaveValue('175.25')
    // Typed over, it is no longer the last balance: the line goes.
    await before(page).fill('180')
    await expect(last(page)).toHaveCount(0)
    await before(page).fill('175.25')
    await expect(last(page)).toBeVisible()
    // Another site has its own (none yet); back at Stake, its balance again.
    await siteBox(page).fill('Roobet')
    await expect(before(page)).toHaveValue('')
    await expect(last(page)).toHaveCount(0)
    await siteBox(page).fill('stake')
    await expect(before(page)).toHaveValue('175.25')
    await expect(last(page)).toBeVisible()

    // Back to Result: the sheet as it was, remembered too.
    await mode(page, 'result').click()
    await expect(sheet(page).locator('.quick-casino-results .seg-btn')).toHaveText(['Won', 'Lost'])
    await page.keyboard.press('Escape')
    await addBet(page)
    await expect(mode(page, 'result')).toHaveAttribute('aria-checked', 'true')
  })

  test('both boxes are required, 0 or more, said next to each; nothing is logged until they are; 0 now and level balances log', async ({ page }) => {
    await boot(page)
    await byBalance(page)
    await save(page).click()
    await expect(sheet(page).locator('.quick-balance-before .field-error')).toHaveText('Enter the balance, 0 or more.')
    await expect(sheet(page).locator('.quick-balance-now .field-error')).toHaveText('Enter the balance, 0 or more.')
    await expect(before(page)).toBeFocused()
    await expect(before(page)).toHaveAttribute('aria-invalid', 'true')
    await before(page).fill('-5')
    await now(page).fill('10')
    await save(page).click()
    await expect(sheet(page).locator('.quick-balance-before .field-error')).toHaveText('The balance must be a number, 0 or more.')
    await expect(sheet(page).locator('.quick-balance-now .field-error')).toHaveCount(0)
    await expect(sheet(page)).toBeVisible()
    expect(await queued(page)).toEqual([])

    // Everything lost: 0 now is a balance.
    await before(page).fill('20')
    await now(page).fill('0')
    await expect(figure(page)).toHaveText('-$20.00')
    await save(page).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(rows(page).first().locator('.td-amt')).toHaveText('-$20.00')

    // Level: a push.
    await addBet(page)
    await expect(before(page)).toHaveValue('0.00')
    await now(page).fill('0')
    await save(page).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(rows(page).first().locator('.pill')).toHaveText('PUSH')
    await expect(rows(page).first().locator('.td-note-text')).toHaveText('Balance $0.00 → $0.00')
  })

  test('closing by accident keeps both boxes and the mode as a draft; Discard goes back to the last balance', async ({ page }) => {
    await boot(page)
    await byBalance(page)
    await before(page).fill('300')
    await now(page).fill('260')
    await save(page).click()
    await expect(sheet(page)).toHaveCount(0)

    await addBet(page)
    await expect(before(page)).toHaveValue('260.00')
    await before(page).fill('250')
    await now(page).fill('240')
    await page.keyboard.press('Escape')
    await expect(page.locator('.toast')).toContainText('Not saved yet')
    // Even with this device's choice changed meanwhile, the draft opens as it was typed.
    await page.evaluate(() => localStorage.setItem('bettracker:casino-mode', 'result'))

    await addBet(page)
    await expect(sheet(page).locator('.draft-note')).toBeVisible()
    await expect(mode(page, 'balance')).toHaveAttribute('aria-checked', 'true')
    await expect(before(page)).toHaveValue('250')
    await expect(now(page)).toHaveValue('240')
    await expect(figure(page)).toHaveText('-$10.00')
    await sheet(page).locator('.draft-discard').click()
    await expect(before(page)).toHaveValue('260.00')
    await expect(now(page)).toHaveValue('')
    await expect(now(page)).toBeFocused()
    await expect(last(page)).toBeVisible()
  })

  test('Result | Balance is a radio group: Tab reaches the chosen one, the arrows, Home and End move and choose', async ({ page }) => {
    await boot(page)
    await addBet(page)
    await kind(page, 'casino').click()
    await expect(mode(page, 'result')).toHaveAttribute('tabindex', '0')
    await expect(mode(page, 'balance')).toHaveAttribute('tabindex', '-1')
    await sheet(page).locator('.quick-game-other').focus()
    await page.keyboard.press('Tab')
    await expect(mode(page, 'result')).toBeFocused()
    await page.keyboard.press('ArrowRight')
    await expect(mode(page, 'balance')).toBeFocused()
    await expect(mode(page, 'balance')).toHaveAttribute('aria-checked', 'true')
    await expect(before(page)).toBeVisible()
    await page.keyboard.press('ArrowRight')
    await expect(mode(page, 'result')).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('End')
    await expect(mode(page, 'balance')).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('Home')
    await expect(mode(page, 'result')).toHaveAttribute('aria-checked', 'true')
    await page.keyboard.press('ArrowLeft')
    await expect(mode(page, 'balance')).toHaveAttribute('aria-checked', 'true')
    // Tab goes on into the boxes.
    await page.keyboard.press('Tab')
    await expect(before(page)).toBeFocused()
  })

  test('in Spanish: the labels, the line, the hint, the note and the last balance', async ({ page }) => {
    await page.addInitScript(() => localStorage.setItem('bettracker:lang', 'es'))
    await boot(page)
    await addBet(page)
    await kind(page, 'casino').click()
    const group = sheet(page).getByRole('radiogroup', { name: 'Cómo registrarla' })
    await expect(group.getByRole('radio')).toHaveText(['Resultado', 'Saldo'])
    await mode(page, 'balance').click()
    await expect(sheet(page).locator('.quick-balance .field-label')).toHaveText(['Saldo al empezar', 'Saldo ahora'])
    await expect(line(page)).toHaveText('Resultado: —')
    await expect(save(page)).toHaveText('Guardar')
    await expect(sheet(page).locator('.hint')).toHaveText('Úsalo en vez de registrar cada jugada. Si depositaste o retiraste desde entonces, corrige el saldo al empezar.')
    await save(page).click()
    await expect(sheet(page).locator('.quick-balance-before .field-error')).toHaveText('Escribe el saldo, 0 o más.')
    await before(page).fill('200')
    await now(page).fill('150')
    await expect(line(page)).toHaveText('Resultado: -$50.00')
    await save(page).click()
    await expect(sheet(page)).toHaveCount(0)
    await expect(rows(page).first().locator('.td-note-text')).toHaveText('Saldo $200.00 → $150.00')
    await addBet(page)
    await expect(last(page)).toHaveText(`Último saldo, ${shortToday('es-ES')}`)
  })

  for (const width of [320, 390]) {
    test(`at ${width}px the Balance side fits: the two boxes side by side, nothing sideways, thumb-sized controls`, async ({ page }) => {
      await page.setViewportSize({ width, height: 740 })
      await page.addInitScript(() => localStorage.setItem('bettracker:lang', 'es'))
      await boot(page)
      await byBalance(page)
      await before(page).fill('12345.67')
      await now(page).fill('99999.99')
      await expect(figure(page)).toHaveText('+$87,654.32')
      const modal = sheet(page)
      expect(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth)).toBe(true)
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true)
      const [b, n, m] = await Promise.all([before(page).boundingBox(), now(page).boundingBox(), modal.boundingBox()])
      if (!b || !n || !m) throw new Error('no boxes')
      expect(Math.abs(b.y - n.y)).toBeLessThanOrEqual(1)
      expect(n.x).toBeGreaterThan(b.x + b.width - 1)
      expect(n.x + n.width).toBeLessThanOrEqual(m.x + m.width)
      for (const el of [mode(page, 'result'), mode(page, 'balance'), save(page)]) {
        const box = await el.boundingBox()
        expect(box?.height ?? 0).toBeGreaterThanOrEqual(44)
      }
      // The result line on one line.
      expect(await line(page).evaluate((el) => el.getClientRects().length === 1 && el.scrollWidth <= el.clientWidth)).toBe(true)
      await save(page).scrollIntoViewIfNeeded()
      await expect(save(page)).toBeInViewport()
    })
  }
})
