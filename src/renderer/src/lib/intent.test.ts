import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ADD_INTENTS, forgetIntent, intentView, keepIntent, keptIntent, parseAddIntent, startIntent, withoutAddParam } from './intent'

/** A tab's sessionStorage, which the node environment lacks. */
class TabStorage {
  private map = new Map<string, string>()
  get length(): number {
    return this.map.size
  }
  clear(): void {
    this.map.clear()
  }
  getItem(k: string): string | null {
    return this.map.get(k) ?? null
  }
  key(i: number): string | null {
    return [...this.map.keys()][i] ?? null
  }
  removeItem(k: string): void {
    this.map.delete(k)
  }
  setItem(k: string, v: string): void {
    this.map.set(k, String(v))
  }
}

const g = globalThis as unknown as { sessionStorage?: Storage }

beforeEach(() => {
  g.sessionStorage = new TabStorage() as unknown as Storage
})

afterEach(() => {
  delete g.sessionStorage
})

describe('parseAddIntent', () => {
  it('reads the four actions, and nothing else', () => {
    expect(parseAddIntent('?add=expense')).toBe('expense')
    expect(parseAddIntent('?add=scan')).toBe('scan')
    expect(parseAddIntent('?add=bet')).toBe('bet')
    expect(parseAddIntent('?add=casino')).toBe('casino')
    expect(parseAddIntent('?ref=home&add=bet')).toBe('bet')
    expect(ADD_INTENTS).toEqual(['expense', 'scan', 'bet', 'casino'])
    // Unknown values, other spellings and no parameter at all: ignored.
    for (const search of ['', '?', '?add=', '?add=Bet', '?add=deposit', '?add= bet', '?bet', '?add=bet%20', '?x=1']) {
      expect(parseAddIntent(search), search).toBeNull()
    }
    // The first of two, as URLSearchParams reads it.
    expect(parseAddIntent('?add=scan&add=bet')).toBe('scan')
  })
})

describe('withoutAddParam', () => {
  it('takes `add` out, keeping the rest of the query and the hash', () => {
    expect(withoutAddParam('https://app.example/?add=expense')).toBe('/')
    expect(withoutAddParam('https://app.example/?ref=ios&add=scan')).toBe('/?ref=ios')
    expect(withoutAddParam('https://app.example/?add=bet&ref=ios#top')).toBe('/?ref=ios#top')
    expect(withoutAddParam('https://app.example/app/?add=nope')).toBe('/app/')
  })

  it('is null when there is nothing to take out', () => {
    expect(withoutAddParam('https://app.example/')).toBeNull()
    expect(withoutAddParam('https://app.example/?ref=ios#add=bet')).toBeNull()
  })
})

describe('intentView', () => {
  it('expenses for an expense or a scan, bets for a bet or a casino play', () => {
    expect(intentView('expense')).toBe('expenses')
    expect(intentView('scan')).toBe('expenses')
    expect(intentView('bet')).toBe('bets')
    expect(intentView('casino')).toBe('bets')
  })
})

describe('keeping the action through a sign-in', () => {
  it('the address wins and is kept for the tab; without one, what the tab kept', () => {
    expect(startIntent('')).toBeNull()
    expect(startIntent('?add=scan')).toBe('scan')
    expect(keptIntent()).toBe('scan')
    // A reload while signing in: the address may have lost it, the tab has not.
    expect(startIntent('')).toBe('scan')
    expect(startIntent('?add=bet')).toBe('bet')
    expect(keptIntent()).toBe('bet')
    // An unknown value neither replaces nor clears what was kept.
    expect(startIntent('?add=zzz')).toBe('bet')
    forgetIntent()
    expect(keptIntent()).toBeNull()
    expect(startIntent('?add=zzz')).toBeNull()
  })

  it('reads what is not an action as nothing', () => {
    g.sessionStorage?.setItem('bettracker:intent', 'deposit')
    expect(keptIntent()).toBeNull()
  })

  it('without sessionStorage (off, or none) it only does nothing', () => {
    delete g.sessionStorage
    expect(() => keepIntent('bet')).not.toThrow()
    expect(keptIntent()).toBeNull()
    expect(() => forgetIntent()).not.toThrow()
    expect(startIntent('?add=bet')).toBe('bet')
  })
})
