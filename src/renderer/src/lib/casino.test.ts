import { describe, expect, it } from 'vitest'
import { bet } from '../test-utils'
import {
  balanceInput,
  balanceNote,
  balanceProblem,
  balanceResult,
  balanceStatus,
  balanceValues,
  betTags,
  CASINO_GAMES,
  CASINO_MODES,
  CASINO_SPORT,
  canonicalGame,
  casinoAmountProblem,
  casinoInput,
  casinoValues,
  isCasino,
  isCasinoBet,
  kindOf,
  wageredProblem,
  type CasinoFields
} from './casino'
import { en, es } from './strings'
import { normalizeInput } from './validate'

describe('isCasino', () => {
  it('is the casino’s sport however it was typed, and nothing else', () => {
    expect(isCasino(CASINO_SPORT)).toBe(true)
    expect(isCasino('casino')).toBe(true)
    expect(isCasino('  CASINO ')).toBe(true)
    expect(isCasino('Casinos')).toBe(false)
    expect(isCasino('NBA')).toBe(false)
    expect(isCasino('')).toBe(false)
    expect(isCasinoBet(bet({ sport: 'casino' }))).toBe(true)
    expect(kindOf(bet({ sport: 'Casino' }))).toBe('casino')
    expect(kindOf(bet({ sport: 'NFL' }))).toBe('sports')
    expect(kindOf(bet({ sport: '' }))).toBe('sports')
  })
})

describe('canonicalGame', () => {
  it('spells an offered game as offered, loosely matched', () => {
    expect(canonicalGame('limbo')).toBe('Limbo')
    expect(canonicalGame('  DICE ')).toBe('Dice')
    expect(canonicalGame('hi-lo')).toBe('HiLo')
    expect(canonicalGame('Hi Lo')).toBe('HiLo')
    expect(canonicalGame('black jack')).toBe('Blackjack')
  })

  it('keeps anything else as typed, whitespace tidied', () => {
    expect(canonicalGame('  Wheel   of  Fortune ')).toBe('Wheel of Fortune')
    expect(canonicalGame('Baccarat')).toBe('Baccarat')
    expect(canonicalGame('   ')).toBe('')
  })

  it('offers Stake’s common games', () => {
    expect([...CASINO_GAMES]).toEqual(['Dice', 'Limbo', 'Mines', 'Plinko', 'Crash', 'Keno', 'HiLo', 'Blackjack', 'Roulette', 'Slots'])
  })
})

describe('betTags', () => {
  it('reads a sports bet as sport · book · type and a casino play as Casino · game · site', () => {
    expect(betTags(bet({ sport: 'NBA', book: 'DK', betType: 'Spread' }))).toEqual(['NBA', 'DK', 'Spread'])
    expect(betTags(bet({ sport: 'Casino', book: 'Stake', betType: 'Limbo' }))).toEqual(['Casino', 'Limbo', 'Stake'])
    // Tagged "casino" by hand: it reads as the breakdown has it.
    expect(betTags(bet({ sport: ' casino', book: '', betType: 'Dice' }))).toEqual(['Casino', 'Dice'])
    expect(betTags(bet({ sport: '', book: 'FD', betType: '' }))).toEqual(['FD'])
  })
})

describe('the casino boxes', () => {
  const fields = (over: Partial<CasinoFields> = {}): CasinoFields => ({ game: 'Limbo', amount: '25', site: 'Stake', wagered: '', ...over })

  it('the wager is optional, and anything typed is more than 0', () => {
    expect(wageredProblem('')).toBeNull()
    expect(wageredProblem('  ')).toBeNull()
    expect(wageredProblem('10')).toBeNull()
    expect(wageredProblem('0')).toEqual({ key: 'field.wageredInvalid' })
    expect(wageredProblem('0.001')).toEqual({ key: 'field.wageredInvalid' })
    expect(wageredProblem('-5')).toEqual({ key: 'field.wageredInvalid' })
    expect(wageredProblem('abc')).toEqual({ key: 'field.wageredInvalid' })
    expect(wageredProblem('200000000')).toEqual({ key: 'field.tooBig' })
  })

  it('the amount is more than 0, and a loss is no more than the wager', () => {
    expect(casinoAmountProblem(fields({ amount: '' }), null)).toEqual({ key: 'field.resultRequired' })
    expect(casinoAmountProblem(fields({ amount: '0.004' }), 'won')).toEqual({ key: 'field.resultRoundsZero' })
    expect(casinoAmountProblem(fields({ amount: '-3' }), 'lost')).toEqual({ key: 'field.resultInvalid' })
    expect(casinoAmountProblem(fields({ amount: '30', wagered: '20' }), 'lost')).toEqual({ key: 'field.lossOverWagered' })
    // A win can be any size; a loss of exactly the wager is the whole wager.
    expect(casinoAmountProblem(fields({ amount: '30', wagered: '20' }), 'won')).toBeNull()
    expect(casinoAmountProblem(fields({ amount: '20', wagered: '20' }), 'lost')).toBeNull()
    expect(casinoAmountProblem(fields({ amount: '30' }), 'lost')).toBeNull()
    // Before a result is tapped there is no loss to compare; a bad wager is its own box's problem.
    expect(casinoAmountProblem(fields({ amount: '30', wagered: '20' }), null)).toBeNull()
    expect(casinoAmountProblem(fields({ amount: '30', wagered: '0' }), 'lost')).toBeNull()
  })
})

describe('casinoInput', () => {
  it('is a bet with sport Casino, the game as its type, the site as its book, no odds, signed by the result', () => {
    const won = casinoInput('2026-11-19', { game: 'limbo', amount: '25.5', site: 'Stake', wagered: '' }, 'won')
    expect(won).toEqual({
      date: '2026-11-19',
      status: 'won',
      amount: 25.5,
      stake: null,
      odds: null,
      closingOdds: null,
      note: '',
      sport: 'Casino',
      book: 'Stake',
      betType: 'Limbo'
    })
    const lost = casinoInput('2026-11-19', { game: 'Plinko', amount: '12.345', site: 'Roobet', wagered: '40' }, 'lost')
    expect(lost).toMatchObject({ status: 'lost', amount: -12.35, stake: 40, betType: 'Plinko', book: 'Roobet', sport: 'Casino' })
  })

  it('is stored as it is: the writer’s checks agree', () => {
    for (const result of ['won', 'lost'] as const) {
      const input = casinoInput('2026-11-19', { game: 'Mines', amount: '7', site: ' Stake ', wagered: '10' }, result)
      expect(normalizeInput(input)).toMatchObject({ status: result, amount: result === 'won' ? 7 : -7, stake: 10, odds: null, closingOdds: null, sport: 'Casino', book: 'Stake', betType: 'Mines' })
    }
    // No game: still a casino play.
    expect(normalizeInput(casinoInput('2026-11-19', { game: '', amount: '5', site: '', wagered: '' }, 'lost'))).toMatchObject({ sport: 'Casino', betType: '', book: '', amount: -5, stake: null })
  })
})

describe('casinoValues', () => {
  it('lists the games or sites of the casino plays only', () => {
    const bets = [
      bet({ sport: 'Casino', betType: 'Limbo', book: 'Stake' }),
      bet({ sport: 'casino', betType: 'Wheel', book: 'Roobet' }),
      bet({ sport: 'Casino', betType: 'Limbo', book: '' }),
      bet({ sport: 'NBA', betType: 'Spread', book: 'DK' })
    ]
    expect(casinoValues(bets, 'betType')).toEqual(['Limbo', 'Wheel'])
    expect(casinoValues(bets, 'book')).toEqual(['Roobet', 'Stake'])
  })
})

describe('casino plays by balance', () => {
  it('two modes, Result first', () => {
    expect(CASINO_MODES).toEqual(['result', 'balance'])
  })

  it('each box is required, a number of 0 or more, up to the amount cap', () => {
    expect(balanceProblem('')).toEqual({ key: 'field.balanceRequired' })
    expect(balanceProblem('   ')).toEqual({ key: 'field.balanceRequired' })
    expect(balanceProblem('-1')).toEqual({ key: 'field.balanceInvalid' })
    expect(balanceProblem('abc')).toEqual({ key: 'field.balanceInvalid' })
    expect(balanceProblem('100000001')).toEqual({ key: 'field.tooBig' })
    // 0 is a balance: everything was lost, or nothing was there yet.
    expect(balanceProblem('0')).toBeNull()
    expect(balanceProblem('200.50')).toBeNull()
    expect(balanceProblem('100000000')).toBeNull()
  })

  it('the result is now − before in cents, null while a box has a problem', () => {
    expect(balanceResult({ before: '200', now: '150' })).toBe(-50)
    expect(balanceResult({ before: '150', now: '200.5' })).toBe(50.5)
    expect(balanceResult({ before: '100', now: '100.00' })).toBe(0)
    // Cents, never floating-point dust: 0.3 − 0.1 is 0.2, not 0.19999999999999998.
    expect(balanceResult({ before: '0.1', now: '0.3' })).toBe(0.2)
    expect(balanceResult({ before: '10.10', now: '10.30' })).toBe(0.2)
    // Each box rounded to the cent first, as shown.
    expect(balanceResult({ before: '10.004', now: '10.006' })).toBe(0.01)
    expect(balanceResult({ before: '', now: '150' })).toBeNull()
    expect(balanceResult({ before: '200', now: '-5' })).toBeNull()
    expect(balanceValues({ before: '200.005', now: '0' })).toEqual({ before: 200.01, now: 0 })
    expect(balanceValues({ before: 'x', now: '0' })).toBeNull()
  })

  it('the status follows the sign: up is won, down is lost, level is a push', () => {
    expect(balanceStatus(0.01)).toBe('won')
    expect(balanceStatus(-0.01)).toBe('lost')
    expect(balanceStatus(0)).toBe('push')
  })

  it('the note says both balances with the app’s dollar formatter, in either language', () => {
    expect(balanceNote(200, 150, en['casino.balanceNote'])).toBe('Balance $200.00 → $150.00')
    expect(balanceNote(1234.5, 0, es['casino.balanceNote'])).toBe('Saldo $1,234.50 → $0.00')
    // A "$" in the money is never read as a replacement pattern ("$&" would be the match).
    expect(balanceNote(0, 5, '{before}|{now}')).toBe('$0.00|$5.00')
  })

  it('is a casino play with the difference as its result, its status from the sign, no stake and no odds', () => {
    const note = 'Balance $200.00 → $150.00'
    expect(balanceInput('2026-11-28', { game: 'dice', site: 'Stake' }, { before: '200', now: '150' }, note)).toEqual({
      date: '2026-11-28',
      status: 'lost',
      amount: -50,
      stake: null,
      odds: null,
      closingOdds: null,
      note,
      sport: 'Casino',
      book: 'Stake',
      betType: 'Dice'
    })
    expect(balanceInput('2026-11-28', { game: '', site: 'Stake' }, { before: '150', now: '175.25' }, '')).toMatchObject({ status: 'won', amount: 25.25, betType: '' })
    expect(balanceInput('2026-11-28', { game: 'Limbo', site: 'Stake' }, { before: '80', now: '80' }, '')).toMatchObject({ status: 'push', amount: 0 })
  })

  it('is stored as it is: the writer’s checks agree, a push included', () => {
    for (const [before, now, status, amount] of [
      ['200', '150', 'lost', -50],
      ['150', '200', 'won', 50],
      ['75.5', '75.50', 'push', 0],
      ['20', '0', 'lost', -20]
    ] as const) {
      const input = balanceInput('2026-11-28', { game: 'Mines', site: 'Stake' }, { before, now }, 'Balance')
      expect(normalizeInput(input), `${before} → ${now}`).toMatchObject({ status, amount, stake: null, odds: null, sport: 'Casino', book: 'Stake', betType: 'Mines', note: 'Balance' })
    }
  })
})
