import { beforeEach, describe, expect, it } from 'vitest'
import { loadCasinoMode, loadLastBalance, saveCasinoMode, saveLastBalance, siteKey } from './casinoBalance'
import { clearUserData, markSignedIn } from './offline'

beforeEach(() => {
  localStorage.clear()
  for (const uid of ['u1', 'u2']) markSignedIn(uid)
})

describe('the last casino balance, per user and site, on this device', () => {
  it('round trips per user and per site, the site in lower case and trimmed', () => {
    expect(loadLastBalance('u1', 'Stake')).toBeNull()
    saveLastBalance('u1', 'Stake', { balance: 150, date: '2026-11-28' })
    saveLastBalance('u1', 'Roobet', { balance: 20.5, date: '2026-11-27' })
    saveLastBalance('u2', 'Stake', { balance: 9, date: '2026-11-01' })
    expect(loadLastBalance('u1', 'Stake')).toEqual({ balance: 150, date: '2026-11-28' })
    expect(loadLastBalance('u1', ' stake ')).toEqual({ balance: 150, date: '2026-11-28' })
    expect(loadLastBalance('u1', 'STAKE')).toEqual({ balance: 150, date: '2026-11-28' })
    expect(loadLastBalance('u1', 'roobet')).toEqual({ balance: 20.5, date: '2026-11-27' })
    expect(loadLastBalance('u2', 'Stake')).toEqual({ balance: 9, date: '2026-11-01' })
    expect(loadLastBalance('u1', 'Duelbits')).toBeNull()
    expect(siteKey('  Stake.com ')).toBe('stake.com')
    expect(JSON.parse(localStorage.getItem('bettracker:casino-balance:u1') ?? '{}')).toEqual({
      stake: { balance: 150, date: '2026-11-28' },
      roobet: { balance: 20.5, date: '2026-11-27' }
    })
  })

  it('the last one saved at a site replaces the one before', () => {
    saveLastBalance('u1', 'Stake', { balance: 150, date: '2026-11-28' })
    saveLastBalance('u1', 'stake', { balance: 0, date: '2026-11-29' })
    expect(loadLastBalance('u1', 'Stake')).toEqual({ balance: 0, date: '2026-11-29' })
  })

  it('reads what it cannot use as nothing, and stores nothing it could not read back', () => {
    for (const raw of ['junk', '[]', '3', 'null']) {
      localStorage.setItem('bettracker:casino-balance:u1', raw)
      expect(loadLastBalance('u1', 'Stake'), raw).toBeNull()
    }
    localStorage.setItem(
      'bettracker:casino-balance:u1',
      JSON.stringify({ stake: { balance: '150', date: '2026-11-28' }, roobet: { balance: -1, date: '2026-11-28' }, duelbits: { balance: 5, date: '2026-02-30' }, ok: { balance: 5, date: '2026-11-28' } })
    )
    expect(loadLastBalance('u1', 'Stake')).toBeNull()
    expect(loadLastBalance('u1', 'Roobet')).toBeNull()
    expect(loadLastBalance('u1', 'Duelbits')).toBeNull()
    expect(loadLastBalance('u1', 'ok')).toEqual({ balance: 5, date: '2026-11-28' })
    // Saving keeps the readable ones and drops the rest.
    saveLastBalance('u1', 'Stake', { balance: 1, date: '2026-11-30' })
    expect(Object.keys(JSON.parse(localStorage.getItem('bettracker:casino-balance:u1') ?? '{}')).sort()).toEqual(['ok', 'stake'])
    saveLastBalance('u1', 'Stake', { balance: Number.NaN, date: '2026-11-30' })
    expect(loadLastBalance('u1', 'Stake')).toEqual({ balance: 1, date: '2026-11-30' })
  })

  it('storage that throws only means nothing is remembered', () => {
    const real = globalThis.localStorage
    const broken = {
      getItem: () => {
        throw new Error('denied')
      },
      setItem: () => {
        throw new Error('denied')
      }
    } as unknown as Storage
    globalThis.localStorage = broken
    try {
      expect(() => saveLastBalance('u1', 'Stake', { balance: 1, date: '2026-11-30' })).not.toThrow()
      expect(loadLastBalance('u1', 'Stake')).toBeNull()
      expect(() => saveCasinoMode('balance')).not.toThrow()
      expect(loadCasinoMode()).toBe('result')
    } finally {
      globalThis.localStorage = real
    }
  })

  it('a sign-out forgets them, and nothing is stored for a user signed out here', () => {
    saveLastBalance('u1', 'Stake', { balance: 150, date: '2026-11-28' })
    clearUserData('u1')
    expect(localStorage.getItem('bettracker:casino-balance:u1')).toBeNull()
    saveLastBalance('u1', 'Stake', { balance: 150, date: '2026-11-28' })
    expect(localStorage.getItem('bettracker:casino-balance:u1')).toBeNull()
    markSignedIn('u1')
  })
})

describe('Result or Balance, per device', () => {
  it('is Result until Balance is chosen, and survives what is not a mode', () => {
    expect(loadCasinoMode()).toBe('result')
    saveCasinoMode('balance')
    expect(loadCasinoMode()).toBe('balance')
    expect(localStorage.getItem('bettracker:casino-mode')).toBe('balance')
    saveCasinoMode('result')
    expect(loadCasinoMode()).toBe('result')
    localStorage.setItem('bettracker:casino-mode', 'Balance')
    expect(loadCasinoMode()).toBe('result')
  })
})
