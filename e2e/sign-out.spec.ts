import { expect, test, type Page, type Route } from '@playwright/test'
import { menu, USER } from './harness'

/**
 * Signing out with the real Supabase client: it finishes a renewal of the
 * session that is on its way first, or waits for the network to give up. The
 * app leaves the account at once all the same, and nothing brings it back.
 */

const token = (expiresAt: number): Record<string, unknown> => {
  const b64 = (o: object): string => Buffer.from(JSON.stringify(o)).toString('base64url')
  return {
    access_token: `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub: USER.id, exp: expiresAt, role: 'authenticated' })}.${b64({ x: 1 })}`,
    refresh_token: `r${expiresAt}`,
    token_type: 'bearer',
    expires_in: 3600,
    expires_at: expiresAt,
    user: { id: USER.id, email: USER.email, aud: 'authenticated' }
  }
}
const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*', 'access-control-allow-methods': '*', 'access-control-expose-headers': 'content-range', 'content-range': '*/0' }

/** Signed in, with a session about to need renewing; the renewal goes out and waits for `answer`. */
async function openWithRenewal(page: Page, answer: (route: Route) => Promise<void>): Promise<void> {
  await page.clock.install()
  const now = await page.evaluate(() => Math.floor(Date.now() / 1000))
  let renewals = 0
  await page.route('https://example.supabase.co/**', async (route) => {
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers: CORS })
    if (route.request().url().includes('/auth/v1/token')) {
      renewals++
      return answer(route)
    }
    if (route.request().url().includes('/auth/v1/')) return route.fulfill({ status: 204, headers: CORS })
    return route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: '[]' })
  })
  await page.addInitScript(
    ([user, session]) => {
      if (sessionStorage.getItem('seeded')) return
      sessionStorage.setItem('seeded', '1')
      localStorage.setItem('bettracker:last-user', user)
      localStorage.setItem('bettracker-auth', session)
    },
    [JSON.stringify(USER), JSON.stringify(token(now + 600))] as const
  )
  await page.goto('/')
  await expect(page.locator('.fab')).toBeVisible()
  // Renewed once less than a minute and a half is left: the next look at it.
  await page.clock.fastForward(560_000)
  await expect.poll(() => renewals).toBeGreaterThan(0)
}

const stored = (page: Page, key: string): Promise<string | null> => page.evaluate((k) => localStorage.getItem(k), key)

test('while the session is being renewed: out at once, and the renewed session never brings the account back', async ({ page }) => {
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  await openWithRenewal(page, async (route) => {
    await held
    await route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: JSON.stringify(token(Math.floor(Date.now() / 1000) + 7200)) })
  })
  await menu(page, '.btn-signout')
  await expect(page.locator('.auth-card')).toBeVisible()
  await expect(page.locator('.fab')).toHaveCount(0)
  expect(await stored(page, 'bettracker:last-user')).toBeNull()

  release()
  await expect.poll(() => stored(page, 'bettracker-auth')).toBeNull()
  expect(await stored(page, 'bettracker:signing-out')).toBeNull()
  await expect(page.locator('.auth-card')).toBeVisible()
  expect(await stored(page, 'bettracker:last-user')).toBeNull()
})

test('closed before Supabase answered: the next start is signed out too', async ({ page }) => {
  // Never answered: as good as no network.
  await openWithRenewal(page, () => new Promise<void>(() => {}))
  await menu(page, '.btn-signout')
  await expect(page.locator('.auth-card')).toBeVisible()
  expect(await stored(page, 'bettracker-auth')).not.toBeNull()
  await page.reload()
  await expect(page.locator('.auth-card')).toBeVisible()
  await expect(page.locator('.fab')).toHaveCount(0)
  expect([await stored(page, 'bettracker-auth'), await stored(page, 'bettracker:signing-out')]).toEqual([null, null])
})

test('signing in again before the sign-out is over: the new session stays, now and at the next start', async ({ page }) => {
  let release: () => void = () => {}
  const held = new Promise<void>((r) => (release = r))
  const fresh = (): string => JSON.stringify(token(Math.floor(Date.now() / 1000) + 7200))
  await openWithRenewal(page, async (route) => {
    // The renewal is slow; the password is answered at once.
    if (route.request().url().includes('grant_type=refresh_token')) await held
    await route.fulfill({ status: 200, headers: CORS, contentType: 'application/json', body: fresh() })
  })
  await menu(page, '.btn-signout')
  await page.locator('.auth-card input[type=email]').fill('someone@example.com')
  await page.locator('.auth-card input[type=password]').fill('a password')
  await page.locator('.auth-card button[type=submit]').click()
  release()
  await expect(page.locator('.fab')).toBeVisible()
  expect(await stored(page, 'bettracker:signing-out')).toBeNull()
  await page.reload()
  await expect(page.locator('.fab')).toBeVisible()
  await expect(page.locator('.auth-card')).toHaveCount(0)
})
