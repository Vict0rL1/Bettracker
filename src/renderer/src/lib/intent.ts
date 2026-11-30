/**
 * Links that open straight into an action: `/?add=expense`, `/?add=scan`,
 * `/?add=bet` and `/?add=casino` (the PWA's manifest shortcuts, an iOS
 * Shortcut's "Open URL", a bookmark). The app reads the parameter as it
 * starts, keeps it in this tab's sessionStorage while the user signs in, acts
 * on it once the dashboard is ready, then takes it out of the address
 * (history.replaceState), so a reload doesn't open the sheet again. Anything
 * else in `add` is ignored. Never the hash: that belongs to Supabase's
 * sign-in links (see lib/view.ts).
 */

export type AddIntent = 'expense' | 'scan' | 'bet' | 'casino'

export const ADD_INTENTS: readonly AddIntent[] = ['expense', 'scan', 'bet', 'casino']

const PARAM = 'add'
const KEY = 'bettracker:intent'

const isIntent = (v: unknown): v is AddIntent => typeof v === 'string' && (ADD_INTENTS as readonly string[]).includes(v)

/** The action a query string asks for ("?add=scan"), or null: none, or a value this app doesn't know. */
export function parseAddIntent(search: string): AddIntent | null {
  const value = new URLSearchParams(search).get(PARAM)
  return isIntent(value) ? value : null
}

/**
 * The address without `add` (the rest of the query and the hash kept), as a
 * path to hand history.replaceState; null when there is no `add` to take out.
 */
export function withoutAddParam(href: string): string | null {
  const url = new URL(href)
  if (!url.searchParams.has(PARAM)) return null
  url.searchParams.delete(PARAM)
  return url.pathname + url.search + url.hash
}

/** The view a link opens on. */
export const intentView = (intent: AddIntent): 'bets' | 'expenses' => (intent === 'expense' || intent === 'scan' ? 'expenses' : 'bets')

/** Keep the action for this tab while the user signs in (a reload in between included). */
export function keepIntent(intent: AddIntent): void {
  try {
    sessionStorage.setItem(KEY, intent)
  } catch {
    // Storage off: the action is kept in memory until the app acts on it.
  }
}

/** The action kept in this tab, if any. */
export function keptIntent(): AddIntent | null {
  try {
    const raw = sessionStorage.getItem(KEY)
    return isIntent(raw) ? raw : null
  } catch {
    return null
  }
}

export function forgetIntent(): void {
  try {
    sessionStorage.removeItem(KEY)
  } catch {
    // Nothing kept.
  }
}

/**
 * As the app starts: the action the address asks for (kept for this tab), or
 * else the one kept from before a reload in the middle of signing in.
 */
export function startIntent(search: string): AddIntent | null {
  const asked = parseAddIntent(search)
  if (asked) {
    keepIntent(asked)
    return asked
  }
  return keptIntent()
}

/** Done: forget it, and take `add` out of the address so a reload doesn't do it again. */
export function settleIntent(): void {
  forgetIntent()
  try {
    const path = withoutAddParam(window.location.href)
    if (path !== null) window.history.replaceState(window.history.state, '', path)
  } catch {
    // No history to edit (an embedded view): the next start acts on it again, which is harmless.
  }
}
