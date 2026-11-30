import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  session: { data: { session: { user: { id: 'user-1' } } as unknown }, error: null as Error | null },
  reply: { data: [] as unknown, error: null as { message: string; code?: string } | null },
  calls: [] as { method: string; args: unknown[] }[]
}))

vi.mock('../lib/supabase', () => {
  const chain: Record<string, unknown> = {}
  for (const m of ['from', 'select', 'limit']) {
    chain[m] = (...args: unknown[]) => {
      state.calls.push({ method: m, args })
      return chain
    }
  }
  chain.then = (resolve: (v: unknown) => void) => resolve(state.reply)
  return { supabase: { ...chain, auth: { getSession: async () => state.session } } }
})

import { missing010, probe010, seen010 } from './migration010'
import { clearUserData, db010Key, markSignedIn, repeatLaterKey } from './offline'
import { loadLater, putOff } from './repeatLater'

beforeEach(() => {
  localStorage.clear()
  state.calls = []
  state.session = { data: { session: { user: { id: 'user-1' } } }, error: null }
  state.reply = { data: [], error: null }
})

describe('missing010', () => {
  it('is the database saying a column of 010 is not there, in either of its words', () => {
    expect(missing010('column expenses.repeats does not exist')).toBe(true)
    expect(missing010("Could not find the 'repeat_of' column of 'expenses' in the schema cache")).toBe(true)
    expect(missing010('column expenses.fx_rate does not exist')).toBe(false)
    expect(missing010('permission denied for table expenses')).toBe(false)
    expect(missing010('TypeError: Failed to fetch')).toBe(false)
  })
})

describe('probe010', () => {
  it('reads the two columns of one row of the expenses: through is yes', async () => {
    expect(await probe010('user-1')).toBe('yes')
    expect(state.calls).toEqual([
      { method: 'from', args: ['expenses'] },
      { method: 'select', args: ['id, repeats, repeat_of'] },
      { method: 'limit', args: [1] }
    ])
  })

  it('the columns missing is no; any other failure tells nothing', async () => {
    state.reply = { data: null, error: { message: 'column expenses.repeats does not exist', code: '42703' } }
    expect(await probe010('user-1')).toBe('no')
    state.reply = { data: null, error: { message: 'TypeError: Failed to fetch', code: '' } }
    expect(await probe010('user-1')).toBe('unknown')
    state.reply = { data: null, error: { message: 'upstream timeout', code: '57014' } }
    expect(await probe010('user-1')).toBe('unknown')
  })

  it('never asks without this user’s session', async () => {
    state.session = { data: { session: null }, error: null }
    expect(await probe010('user-1')).toBe('unknown')
    state.session = { data: { session: { user: { id: 'someone-else' } } }, error: null }
    expect(await probe010('user-1')).toBe('unknown')
    expect(state.calls).toEqual([])
  })
})

describe('what this device remembers', () => {
  it('010 seen is per user, and goes with the rest at sign-out', () => {
    expect(seen010('u1')).toBe(false)
    localStorage.setItem(db010Key('u1'), '1')
    expect(seen010('u1')).toBe(true)
    expect(seen010('u2')).toBe(false)
    clearUserData('u1')
    expect(seen010('u1')).toBe(false)
    markSignedIn('u1')
  })

  it('"Not now" holds for the month it was said in, per user, and its storage failing is no list', () => {
    expect(loadLater('u1', '2026-11')).toEqual([])
    expect(putOff('u1', '2026-11', 'a')).toEqual(['a'])
    expect(putOff('u1', '2026-11', 'b')).toEqual(['a', 'b'])
    expect(putOff('u1', '2026-11', 'a')).toEqual(['a', 'b'])
    expect(loadLater('u1', '2026-11')).toEqual(['a', 'b'])
    expect(loadLater('u2', '2026-11')).toEqual([])
    // A new month starts with none, and the old month's list goes when the new one is written.
    expect(loadLater('u1', '2026-12')).toEqual([])
    expect(putOff('u1', '2026-12', 'c')).toEqual(['c'])
    expect(loadLater('u1', '2026-11')).toEqual([])
    localStorage.setItem(repeatLaterKey('u1'), '{not json')
    expect(loadLater('u1', '2026-12')).toEqual([])
    const get = vi.spyOn(localStorage, 'getItem').mockImplementation(() => {
      throw new Error('SecurityError')
    })
    expect(loadLater('u1', '2026-12')).toEqual([])
    expect(seen010('u1')).toBe(false)
    get.mockRestore()
    const set = vi.spyOn(localStorage, 'setItem').mockImplementation(() => {
      throw new Error('QuotaExceededError')
    })
    expect(putOff('u1', '2026-12', 'd')).toEqual(['d'])
    set.mockRestore()
    clearUserData('u1')
    expect(localStorage.getItem(repeatLaterKey('u1'))).toBeNull()
    markSignedIn('u1')
  })
})
