import { expect, test, type Page } from '@playwright/test'
import { card, expense, install, scanFile, USER, type BootOptions } from './harness'

// Links that open straight into an action (src/renderer/src/lib/intent.ts):
// /?add=expense, /?add=scan, /?add=bet and /?add=casino, from the PWA's
// manifest shortcuts or an iOS Shortcut's "Open URL". The app acts once the
// dashboard is ready (after a sign-in, when signed out), then takes the
// parameter out of the address, so a reload doesn't open the sheet again.

const quick = (page: Page) => page.locator('.quick-modal')
const sheet = (page: Page) => page.locator('.expense-modal')
const tab = (page: Page, v: 'bets' | 'expenses') => page.locator(`#view-tab-${v}`)

/** The harness, then the app opened at `path` (not `/`, as boot does). */
async function open(page: Page, path: string, opts: BootOptions = {}): Promise<void> {
  await install(page.context(), opts)
  await page.goto(path)
}

/** The address as the app left it: path and query. */
const address = (page: Page): string => {
  const url = new URL(page.url())
  return url.pathname + url.search + url.hash
}

/** A reload opens the dashboard and nothing else (given time to, were it going to). */
async function reloadOpensNothing(page: Page, ready: string): Promise<void> {
  await page.reload()
  await page.waitForSelector(ready)
  await page.waitForTimeout(400)
  await expect(page.locator('[role="dialog"]')).toHaveCount(0)
}

test.describe('links that open straight into an action', () => {
  test('?add=expense opens the Expenses view and the expense sheet; the parameter goes, and a reload opens nothing', async ({ page }) => {
    await open(page, '/?add=expense', { moves: [] })
    await expect(sheet(page)).toBeVisible()
    await expect(sheet(page).locator('h2')).toHaveText('Add expense')
    await expect(sheet(page).locator('.exp-form')).toBeVisible()
    await expect(tab(page, 'expenses')).toHaveAttribute('aria-selected', 'true')
    expect(address(page)).toBe('/')
    expect(await page.evaluate(() => sessionStorage.getItem('bettracker:intent'))).toBeNull()
    await page.keyboard.press('Escape')
    await expect(sheet(page)).toHaveCount(0)
    await reloadOpensNothing(page, '.exp-bar')
    // The view chosen stays, as any switch of view does.
    await expect(tab(page, 'expenses')).toHaveAttribute('aria-selected', 'true')
  })

  test('?add=scan opens the sheet at its scan stage without opening the file picker; a tap on Choose image does', async ({ page }) => {
    const choosers: unknown[] = []
    page.on('filechooser', (c) => choosers.push(c))
    await open(page, '/?add=scan', { backend: 'live', moves: [], ai: { rows: [{ date: '2026-11-20', amount: 4.5, merchant: 'Café Central', category: 'coffee', cardLast4: null, cardHint: null, note: '', pending: false, confidence: 'high' }] } })
    await expect(sheet(page)).toBeVisible()
    await expect(sheet(page).locator('h2')).toHaveText('Scan a receipt')
    await expect(sheet(page).locator('.exp-scan-pick-stage')).toBeVisible()
    await expect(sheet(page).locator('.exp-form')).toHaveCount(0)
    await expect(tab(page, 'expenses')).toHaveAttribute('aria-selected', 'true')
    expect(address(page)).toBe('/')
    // Signed in and the lists loaded: the button works, and only a tap opens the picker (iOS insists on one).
    const pick = sheet(page).locator('.exp-scan-pick')
    await expect(pick).toBeEnabled()
    await page.waitForTimeout(300)
    expect(choosers).toHaveLength(0)
    const chooser = page.waitForEvent('filechooser')
    await pick.click()
    await (await chooser).setFiles(scanFile)
    await expect(sheet(page).locator('h2')).toHaveText('Check what was read')
    await expect(sheet(page).locator('.exp-review-row')).toHaveCount(1)
    await reloadOpensNothing(page, '.exp-bar')
  })

  test('?add=bet opens the quick add on the Bets view, on the side it always would; ?add=casino on Casino whatever was logged last', async ({ page }) => {
    // Opened on the Expenses view: the link moves it to Bets.
    await open(page, '/?add=bet', { view: 'expenses' })
    await expect(quick(page)).toBeVisible()
    await expect(tab(page, 'bets')).toHaveAttribute('aria-selected', 'true')
    // The last bet is a sports one: Sports, as the + would.
    await expect(quick(page).locator('.quick-kind-sports')).toHaveAttribute('aria-checked', 'true')
    expect(address(page)).toBe('/')
    await page.keyboard.press('Escape')
    await reloadOpensNothing(page, '.history-card')

    await page.goto('/?add=casino')
    await expect(quick(page)).toBeVisible()
    await expect(quick(page).locator('.quick-kind-casino')).toHaveAttribute('aria-checked', 'true')
    await expect(quick(page).locator('.quick-casino-amount input')).toBeFocused()
    expect(address(page)).toBe('/')
    await page.keyboard.press('Escape')
    await reloadOpensNothing(page, '.history-card')
  })

  test('the rest of the address stays; an unknown value is ignored', async ({ page }) => {
    await open(page, '/?ref=ios&add=bet#top')
    await expect(quick(page)).toBeVisible()
    expect(address(page)).toBe('/?ref=ios#top')
    await page.keyboard.press('Escape')

    await page.goto('/?add=deposit')
    await page.waitForSelector('.history-card')
    await page.waitForTimeout(400)
    await expect(page.locator('[role="dialog"]')).toHaveCount(0)
    expect(address(page)).toBe('/?add=deposit')
  })

  test('signed out: the action waits for the sign-in, a reload in between included, then happens once', async ({ page }) => {
    await install(page.context(), { backend: 'live' })
    // Signed out on this device (the first load only): the sign-in screen.
    await page.addInitScript((uid) => {
      if (sessionStorage.getItem('t:signed-out')) return
      sessionStorage.setItem('t:signed-out', '1')
      localStorage.removeItem('bettracker:last-user')
      localStorage.removeItem(`bettracker:cache:${uid}`)
      localStorage.setItem('e2e:signed-out', '1')
    }, USER.id)
    await page.goto('/?add=expense')
    const form = page.locator('.auth-card')
    await expect(form).toBeVisible()
    await expect(sheet(page)).toHaveCount(0)
    // Still asked for, in this tab, after a reload of the sign-in screen without the parameter.
    await page.goto('/')
    await expect(form).toBeVisible()
    expect(await page.evaluate(() => sessionStorage.getItem('bettracker:intent'))).toBe('expense')

    await form.locator('input[type=email]').fill(USER.email)
    await form.locator('input[type=password]').fill('hunter22')
    await form.locator('.auth-submit').click()
    await expect(sheet(page)).toBeVisible()
    await expect(tab(page, 'expenses')).toHaveAttribute('aria-selected', 'true')
    expect(await page.evaluate(() => sessionStorage.getItem('bettracker:intent'))).toBeNull()
    await page.keyboard.press('Escape')
    await reloadOpensNothing(page, '.exp-bar')
  })

  test('an expense waits for the cards to load, so the sheet starts on the card it would with the + button', async ({ page }) => {
    const VISA = '6f9619ff-8b86-4011-b42d-00cf4fc964ff'
    await install(page.context(), {
      backend: 'live',
      latencyMs: 800,
      cards: [card({ id: VISA, name: 'Visa' }), card({ id: '7a1c3e55-0d2b-4f6e-9a8b-1c2d3e4f5a6b', name: 'Débito' })],
      expenses: [expense({ id: '30000000-0000-4000-8000-000000000001', date: '2026-11-02', amount: 4, cardId: VISA })],
      budgets: [],
      settings: {}
    })
    // A device that has never loaded the cards, but used Visa last.
    await page.addInitScript(
      ({ uid, card }) => {
        if (sessionStorage.getItem('t:no-cards')) return
        sessionStorage.setItem('t:no-cards', '1')
        localStorage.removeItem(`bettracker:expense-cards:${uid}`)
        localStorage.setItem(`bettracker:expense-last:${uid}`, JSON.stringify({ cardId: card, category: 'coffee' }))
      },
      { uid: USER.id, card: VISA }
    )
    await page.goto('/?add=expense')
    await expect(sheet(page)).toBeVisible({ timeout: 15_000 })
    await expect(sheet(page).locator('.exp-paycard-seg .scope-btn[aria-pressed="true"]')).toHaveText('Visa')
    await expect(sheet(page).locator('.cat-chip[aria-pressed="true"]')).toHaveAttribute('data-cat', 'coffee')
  })

  test('the manifest offers the three as shortcuts (Android and desktop; iOS ignores them)', async ({ request }) => {
    const res = await request.get('/manifest.webmanifest')
    expect(res.ok()).toBe(true)
    const manifest = (await res.json()) as { shortcuts?: { name: string; url: string }[] }
    expect(manifest.shortcuts?.map((s) => [s.name, s.url])).toEqual([
      ['Add expense', '/?add=expense'],
      ['Scan receipt', '/?add=scan'],
      ['Add bet', '/?add=bet']
    ])
  })
})
