import { repeatLaterKey, writable } from './offline'

/**
 * The repeating expenses put off with "Not now" on the Expenses view: hidden
 * from "Repeats this month" until the month ends, on this device only (a
 * convenience, never synced). Stored as the month ("YYYY-MM") and the
 * templates' ids; another month's list counts as none. Storage that can't be
 * read or written is no list: the item shows again.
 */

interface Stored {
  month: string
  ids: string[]
}

/** The templates put off in `month` ("YYYY-MM"). */
export function loadLater(userId: string, month: string): string[] {
  try {
    const raw = JSON.parse(localStorage.getItem(repeatLaterKey(userId)) ?? 'null') as Partial<Stored> | null
    if (!raw || raw.month !== month || !Array.isArray(raw.ids)) return []
    return raw.ids.filter((id): id is string => typeof id === 'string')
  } catch {
    return []
  }
}

/** Put a template off for `month`; the list of an earlier month goes. */
export function putOff(userId: string, month: string, id: string): string[] {
  const ids = [...new Set([...loadLater(userId, month), id])]
  if (!writable(userId)) return ids
  try {
    localStorage.setItem(repeatLaterKey(userId), JSON.stringify({ month, ids } satisfies Stored))
  } catch {
    // A convenience: it shows again on the next visit.
  }
  return ids
}
