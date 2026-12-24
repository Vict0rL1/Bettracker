import { expect, test, type Page } from '@playwright/test'
import fs from 'node:fs'
import http from 'node:http'
import type { AddressInfo } from 'node:net'
import path from 'node:path'
import { install, SEED, type BootOptions } from './harness'

/**
 * The installed app being updated while it is open, with the real service
 * worker: the site is served from the suite's own build (dist-e2e), then
 * "deployed" again as another version, the same files under other names (as a
 * new build's hashes do) with the old ones gone, which is what the host does.
 * The open page runs the old code, whose files no longer exist anywhere.
 */

const DIST = path.join(process.cwd(), 'dist-e2e')
const TYPES: Record<string, string> = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json'
}

type Files = Map<string, Buffer>

function build(): Files {
  const files: Files = new Map()
  const walk = (dir: string): void => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const at = path.join(dir, e.name)
      if (e.isDirectory()) walk(at)
      else files.set(`/${path.relative(DIST, at)}`, fs.readFileSync(at))
    }
  }
  walk(DIST)
  return files
}

/** The same build as the next version: every hashed file renamed wherever it is named, and marked in the page. */
function nextVersion(files: Files): Files {
  const names = [...files.keys()].filter((f) => f.startsWith('/assets/') && /-[\w-]{8}\.(js|css)$/.test(f)).map((f) => path.basename(f))
  const renamed = (text: string): string => names.reduce((s, n) => s.split(n).join(n.replace(/\.(js|css)$/, 'v2.$1')), text)
  const next: Files = new Map()
  for (const [name, body] of files) {
    const text = /\.(html|js|css)$/.test(name)
    let out = text ? renamed(body.toString('utf8')) : null
    if (name === '/index.html' && out) out = out.replace('<html', '<html data-version="2"')
    // What the worker keeps without a hash in its name has a revision instead.
    if (name === '/sw.js' && out) out = out.replace(/revision:"/g, 'revision:"2')
    next.set(renamed(name), out === null ? body : Buffer.from(out))
  }
  return next
}

/** The site on a port of its own; `deploy` replaces it with the next version. */
async function site(): Promise<{ url: string; deploy: () => void; close: () => void }> {
  let files = build()
  const server = http.createServer((req, res) => {
    const name = new URL(req.url ?? '/', 'http://x').pathname
    const body = files.get(name === '/' ? '/index.html' : name)
    res.writeHead(body ? 200 : 404, { 'content-type': body ? (TYPES[path.extname(name === '/' ? '/index.html' : name)] ?? 'application/octet-stream') : 'text/plain', 'cache-control': 'max-age=0, must-revalidate' })
    res.end(body ?? 'Not found')
  })
  await new Promise<void>((ok) => server.listen(0, ok))
  return {
    url: `http://localhost:${(server.address() as AddressInfo).port}/`,
    deploy: () => {
      files = nextVersion(files)
    },
    close: () => {
      server.closeAllConnections()
      server.close()
    }
  }
}

const version = (page: Page): Promise<string | null> => page.evaluate(() => document.documentElement.getAttribute('data-version'))

/** The app installed: open, with the service worker in charge of the page. */
async function openInstalled(page: Page, url: string, opts: BootOptions = {}): Promise<void> {
  await install(page.context(), { entries: SEED, expenses: [], cards: [], budgets: [], moves: [], settings: {}, ...opts })
  // The expenses' files are fetched a moment after the first paint (App's preload): here that moment never comes, as
  // on a phone locked right after opening the app. Fetched, they are in memory and no deploy can take them away.
  await page.addInitScript(() => {
    const real = window.setTimeout
    window.setTimeout = ((fn: () => void, ms?: number, ...rest: unknown[]) => (ms === 400 ? 0 : real(fn, ms, ...rest))) as typeof window.setTimeout
  })
  await page.goto(url)
  await expect(page.locator('.hero').first()).toBeVisible()
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
  })
  await page.reload()
  await expect(page.locator('.hero').first()).toBeVisible()
  expect(await page.evaluate(() => navigator.serviceWorker.controller !== null)).toBe(true)
}

/** What a launch does by itself, or the app on coming back: the new version is found, installed and takes over. */
const update = (page: Page): Promise<void> =>
  page.evaluate(async () => {
    const over = new Promise((ok) => navigator.serviceWorker.addEventListener('controllerchange', ok, { once: true }))
    await (await navigator.serviceWorker.getRegistration())?.update()
    await over
  })

test('updated just after opening, untouched: the page is on the new version by itself, not at the next opening', async ({ page }) => {
  const s = await site()
  try {
    await openInstalled(page, s.url)
    s.deploy()
    // The page goes away under this call when it reloads.
    await update(page).catch(() => undefined)
    await expect.poll(() => version(page).catch(() => null)).toBe('2')
    await expect(page.locator('.hero').first()).toBeVisible()
  } finally {
    s.close()
  }
})

test('updated while in use: nothing moves, and opening Expenses for the first time brings the new version, never an empty page', async ({ page }) => {
  const s = await site()
  try {
    await openInstalled(page, s.url)
    await page.mouse.click(5, 5)
    s.deploy()
    await update(page)
    expect(await version(page)).toBeNull()
    await page.locator('.view-tab-expenses').click()
    await expect(page.locator('.exp-first, .exp-bar').first()).toBeVisible()
    expect(await version(page)).toBe('2')
  } finally {
    s.close()
  }
})

test('updated while in use: a sheet being typed in stays; coming back to the app with nothing open takes the new version', async ({ page }) => {
  const s = await site()
  const comeBack = (): Promise<void> => page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
  try {
    await openInstalled(page, s.url)
    await page.locator('.fab').click()
    const stake = page.locator('.quick-modal input').nth(1)
    await stake.fill('25')
    s.deploy()
    await update(page)
    await comeBack()
    await expect(page.locator('.quick-modal')).toBeVisible()
    await expect(stake).toHaveValue('25')
    expect(await version(page)).toBeNull()

    await page.keyboard.press('Escape')
    await expect(page.locator('.quick-modal')).toHaveCount(0)
    // Nor over a toast: this one says what was typed is kept, and it is.
    await comeBack()
    await expect(page.locator('.toast')).toContainText('what you typed is kept')
    expect(await version(page)).toBeNull()
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 10_000 })
    await comeBack()
    await expect.poll(() => version(page).catch(() => null)).toBe('2')
    await page.locator('.fab').click()
    await expect(stake).toHaveValue('25')
  } finally {
    s.close()
  }
})

test('a bet that storage refused is in this window only: a new version waits for it', async ({ page }) => {
  const s = await site()
  try {
    await openInstalled(page, s.url)
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException('The quota has been exceeded.', 'QuotaExceededError')
      }
    })
    await page.locator('.fab').click()
    await page.locator('.quick-row').first().locator('input').first().fill('55')
    await page.locator('.quick-modal .seg-btn.loss').click()
    await expect(page.locator('.unsaved-notice')).toBeVisible()
    await expect(page.locator('.toast')).toHaveCount(0, { timeout: 12_000 })
    s.deploy()
    await update(page)
    await comeBack()
    await page.waitForTimeout(500)
    expect(await version(page)).toBeNull()
    await expect(page.locator('.history-card tbody tr')).toHaveCount(SEED.length + 1)
  } finally {
    s.close()
  }

  async function comeBack(): Promise<void> {
    await page.evaluate(() => void document.dispatchEvent(new Event('visibilitychange')))
  }
})

test('the expense sheet’s file gone: the page reloads into the new version with the sheet open', async ({ page }) => {
  const s = await site()
  try {
    await openInstalled(page, s.url, { view: 'expenses' }).catch(() => undefined)
    await expect(page.locator('.exp-first, .exp-bar').first()).toBeVisible()
    await page.mouse.click(5, 5)
    s.deploy()
    await update(page)
    await page.locator('.fab').click()
    await expect(page.locator('.expense-modal')).toBeVisible()
    expect(await version(page)).toBe('2')
  } finally {
    s.close()
  }
})

test('a view that can’t load after trying again says so in its place, in the user’s language, and the rest of the app works', async ({ page, context }) => {
  await context.route('**/ExpensesView*.js', (route) => route.abort('failed'))
  await install(context, { entries: SEED })
  await page.goto('/')
  await page.locator('.view-tab-expenses').click()
  // Once: the page reloads to try again, and it fails again.
  await expect(page.locator('.part-failed')).toContainText('This part of the app couldn’t load.')
  await page.locator('.view-tab-bets').click()
  await expect(page.locator('.hero').first()).toBeVisible()
  await context.unroute('**/ExpensesView*.js')
  await page.locator('.view-tab-expenses').click()
  await page.locator('.part-failed button').click()
  await expect(page.locator('.exp-first, .exp-bar').first()).toBeVisible()
})
