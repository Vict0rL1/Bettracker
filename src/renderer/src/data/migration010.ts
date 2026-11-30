import { useEffect, useState } from 'react'
import { supabase } from '../lib/supabase'
import { db010Key, writable } from './offline'
import { signedInUserId } from './session'

/**
 * Whether the database has migration 010 (expenses that repeat every month:
 * `expenses.repeats` and `expenses.repeat_of`).
 *
 * Unlike 009, whose columns every expense write names (a change waits on the
 * device until it runs), the app never names 010's columns until it has seen
 * them: without 010 everything works as before and only "Repeats every
 * month" is hidden. So the app asks: one read of the two columns, limited to
 * one row. It goes through ('yes'), or the database says they don't exist
 * ('no'); anything else (offline, signed out, a passing failure) tells
 * nothing ('unknown'). Once seen, it is remembered for the user on this
 * device (migrations are never undone), so the repeat controls are there
 * offline too.
 */
export type Seen010 = 'yes' | 'no' | 'unknown'

/** A read's error that says 010's columns are not there (Postgres's 42703, or PostgREST's schema cache). */
export const missing010 = (message: string): boolean =>
  /\brepeat(?:s|_of)\b/i.test(message) && /does not exist|could not find/i.test(message)

/** Ask the database (as `asUser`) whether it has 010's two columns. Never throws. */
export async function probe010(asUser: string): Promise<Seen010> {
  try {
    await signedInUserId(asUser)
    const { error } = await supabase.from('expenses').select('id, repeats, repeat_of').limit(1)
    if (!error) return 'yes'
    return missing010(error.message) ? 'no' : 'unknown'
  } catch {
    return 'unknown'
  }
}

/** This user's database was seen with 010 on this device. */
export function seen010(userId: string): boolean {
  try {
    return localStorage.getItem(db010Key(userId)) === '1'
  } catch {
    return false
  }
}

function remember010(userId: string): void {
  if (!writable(userId)) return
  try {
    localStorage.setItem(db010Key(userId), '1')
  } catch {
    // A convenience: asked again next time.
  }
}

/** How often to ask again while 010 is not known to be there: the owner may run it with the app open. */
const ASK_AGAIN_MS = 60_000

/**
 * `has010`: the database has 010 (seen in this session, or before on this
 * device); `needs010`: it was asked in this session and said the columns are
 * missing. Asked once the expenses table has answered (`ready`: 008 is
 * there), then every minute, on reconnecting and on coming back to the app,
 * until it says yes.
 */
export function useMigration010(userId: string | null, canSync: boolean, ready: boolean): { has010: boolean; needs010: boolean } {
  const [state, setState] = useState<{ user: string | null; seen: Seen010 }>(() => ({ user: userId, seen: userId && seen010(userId) ? 'yes' : 'unknown' }))
  // Another account: what was known of the last one's doesn't carry over.
  const current: Seen010 = state.user === userId ? state.seen : userId && seen010(userId) ? 'yes' : 'unknown'
  if (state.user !== userId) setState({ user: userId, seen: current })
  const has010 = current === 'yes'

  useEffect(() => {
    if (!userId || !canSync || !ready || has010) return
    let live = true
    const ask = (): void => {
      void probe010(userId).then((seen) => {
        if (!live || seen === 'unknown') return
        if (seen === 'yes') remember010(userId)
        setState((s) => (s.user === userId ? { user: userId, seen } : s))
      })
    }
    ask()
    const timer = setInterval(ask, ASK_AGAIN_MS)
    const onVisible = (): void => {
      if (document.visibilityState === 'visible') ask()
    }
    window.addEventListener('online', ask)
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      live = false
      clearInterval(timer)
      window.removeEventListener('online', ask)
      document.removeEventListener('visibilitychange', onVisible)
    }
  }, [userId, canSync, ready, has010])

  return { has010, needs010: current === 'no' }
}
