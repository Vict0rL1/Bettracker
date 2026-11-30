import { CASINO_MODES, type CasinoMode } from '../lib/casino'
import { isValidDate, MAX_AMOUNT } from '../lib/validate'
import { casinoBalanceKey, readJson, writable } from './offline'

/**
 * The quick add's casino side by balance (lib/casino.ts), as conveniences of
 * this device, never synced:
 *  - the last "Balance now" saved per user and per site (its name in lower
 *    case: "Stake" and "stake " are one site), with the play's date, which
 *    the next play by balance at that site starts from;
 *  - which way the casino side was last used, Result or Balance (per device,
 *    like the view or the range: it survives a sign-out).
 * Every read and write is in try/catch: storage that is off or full only
 * means nothing is remembered. A sign-out forgets the balances
 * (clearUserData); nothing is stored for a user signed out here.
 */

export interface LastBalance {
  /** The balance, in dollars, to the cent. */
  balance: number
  /** The day of the play it was typed with (YYYY-MM-DD). */
  date: string
}

/** A site as balances are filed under: trimmed, in lower case. */
export const siteKey = (site: string): string => site.trim().toLowerCase()

const isLast = (v: unknown): v is LastBalance => {
  if (typeof v !== 'object' || v === null) return false
  const r = v as { balance?: unknown; date?: unknown }
  return typeof r.balance === 'number' && Number.isFinite(r.balance) && r.balance >= 0 && r.balance <= MAX_AMOUNT && typeof r.date === 'string' && isValidDate(r.date)
}

/** Every site's last balance, as stored: anything this version can't read is left out. */
function readAll(userId: string): Record<string, LastBalance> {
  const raw = readJson<unknown>(casinoBalanceKey(userId))
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, LastBalance> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) if (isLast(v)) out[k] = { balance: v.balance, date: v.date }
  return out
}

/** The last balance saved at this site by this user on this device, or null. */
export function loadLastBalance(userId: string, site: string): LastBalance | null {
  return readAll(userId)[siteKey(site)] ?? null
}

/** Remember a site's balance now (failing to is fine: it is a convenience). */
export function saveLastBalance(userId: string, site: string, v: LastBalance): void {
  if (!writable(userId) || !isLast(v)) return
  try {
    localStorage.setItem(casinoBalanceKey(userId), JSON.stringify({ ...readAll(userId), [siteKey(site)]: { balance: v.balance, date: v.date } }))
  } catch {
    // Storage full or off: the next play by balance starts empty.
  }
}

const MODE_KEY = 'bettracker:casino-mode'

/** How the casino side was last used on this device: Result unless Balance is what is stored. */
export function loadCasinoMode(): CasinoMode {
  try {
    const raw = localStorage.getItem(MODE_KEY)
    return (CASINO_MODES as readonly string[]).includes(raw ?? '') ? (raw as CasinoMode) : 'result'
  } catch {
    return 'result'
  }
}

export function saveCasinoMode(mode: CasinoMode): void {
  try {
    localStorage.setItem(MODE_KEY, mode)
  } catch {
    // Not remembered: the sheet opens on Result next time.
  }
}
