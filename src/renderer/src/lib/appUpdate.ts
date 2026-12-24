import { draftsOnlyHere } from '../data/drafts'

/**
 * A new version of the installed app, taken up without leaving the old one
 * broken on screen.
 *
 * The service worker installs a new version by itself, takes over the open
 * page and deletes the old version's files. The page goes on running the old
 * code, and from then on a part it had not loaded yet (the Expenses view, its
 * sheet, a chart) is gone: the lazy import fails. So:
 *
 *  - the page reloads into the new version as soon as that interrupts nothing:
 *    just opened (or just come back to) and untouched, or on the next return
 *    to it; never with a dialog, a menu or a toast up, or a box in use;
 *  - a part that can't load reloads the page once (LoadBoundary), and says so
 *    instead when that doesn't help;
 *  - coming back to the app asks for a new version, at most once an hour: iOS
 *    keeps an installed app in memory for days and never asks by itself.
 */

/** How long after opening, or coming back, an untouched page may still reload by itself. */
const SETTLE_MS = 10_000
/** The least time between two questions for a new version. */
const CHECK_EVERY_MS = 60 * 60 * 1000
/** The least time between two reloads for a part that can't load: a file that is really missing must not loop. */
const RETRY_AFTER_MS = 60_000

const RELOADED_KEY = 'bettracker:part-reload'

/** Whether an error is a lazily loaded file that didn't arrive (Chrome, Safari and Firefox each say it their way). */
export function isMissingPart(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error)
  return /dynamically imported module|importing a module script failed|unable to preload|valid javascript mime type/i.test(text)
}

/**
 * Something a reload would interrupt or lose: a dialog, the menu, a toast (its Undo), a box being typed in, changes or
 * drafts that storage refused (they are in this window only), and the word on an email link that didn't work.
 */
export function isBusy(doc: Document): boolean {
  if (doc.querySelector('[role="dialog"], [role="menu"], .toast, .unsaved-notice, .auth-error') || draftsOnlyHere()) return true
  const at = doc.activeElement
  return at !== null && /^(INPUT|TEXTAREA|SELECT)$/.test(at.tagName)
}

/** Whether a page that opened `since` ms ago may take the new version now. */
export const mayReload = (o: { sinceMs: number; touched: boolean; busy: boolean }): boolean => !o.busy && !o.touched && o.sinceMs < SETTLE_MS

let updated = false

/**
 * Reload the page for a part that didn't load (`before`: what to note down first, only if it does). False when it
 * would interrupt something or can't help: offline, or, with no new version waiting, already tried in this tab or with
 * no service worker to open the page again if the connection has just dropped.
 */
export function reloadForPart(before?: () => void, now = Date.now()): boolean {
  if (isBusy(document) || (!updated && (navigator.onLine === false || !navigator.serviceWorker?.controller))) return false
  try {
    const last = Number(sessionStorage.getItem(RELOADED_KEY) ?? 0)
    if (last > 0 && (!updated || now - last < RETRY_AFTER_MS)) return false
    sessionStorage.setItem(RELOADED_KEY, String(now))
  } catch {
    // Nowhere to note that it was tried: a reload could go round and round.
    return false
  }
  before?.()
  window.location.reload()
  return true
}

/** Follow the service worker's versions from this page (the web app only: nothing happens without a service worker). */
export function watchForUpdates(): void {
  const sw = navigator.serviceWorker as ServiceWorkerContainer | undefined
  if (!sw) return
  // The first worker to take over a page that had none is an install, not an update.
  let controlled = sw.controller !== null
  let since = performance.now()
  let touched = false
  let checked = Date.now()

  const reload = (): void => window.location.reload()
  const touch = (): void => {
    touched = true
  }
  window.addEventListener('pointerdown', touch, { capture: true, passive: true })
  window.addEventListener('keydown', touch, { capture: true })

  sw.addEventListener('controllerchange', () => {
    if (!controlled) {
      controlled = true
      return
    }
    updated = true
    if (mayReload({ sinceMs: performance.now() - since, touched, busy: isBusy(document) })) reload()
  })

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'visible') return
    if (updated && !isBusy(document)) return reload()
    since = performance.now()
    touched = false
    if (Date.now() - checked < CHECK_EVERY_MS) return
    checked = Date.now()
    // Offline, or no worker registered: nothing to learn.
    void sw.getRegistration().then((r) => r?.update()).catch(() => undefined)
  })
}
