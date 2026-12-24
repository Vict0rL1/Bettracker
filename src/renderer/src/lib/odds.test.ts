import { describe, expect, it } from 'vitest'
import { exactOdds, formatOdds, fromAmerican, fromFractional, oddsInputMode, parseOdds, toAmerican, toFractional } from './odds'

describe('american', () => {
  it('converts both ways at the common prices', () => {
    expect(toAmerican(2.5)).toBe(150)
    expect(toAmerican(2)).toBe(100)
    expect(toAmerican(1.9091)).toBe(-110)
    expect(toAmerican(1.5)).toBe(-200)
    expect(fromAmerican(150)).toBeCloseTo(2.5)
    expect(fromAmerican(-110)).toBeCloseTo(1.9091, 3)
    expect(fromAmerican(100)).toBe(2)
    expect(fromAmerican(-100)).toBe(2)
  })

  it('has no prices between -100 and +100', () => {
    expect(fromAmerican(50)).toBeNull()
    expect(fromAmerican(-99)).toBeNull()
    expect(fromAmerican(0)).toBeNull()
  })
})

describe('fractional', () => {
  it('finds the familiar fraction for a decimal price', () => {
    expect(toFractional(2.5)).toBe('3/2')
    expect(toFractional(2)).toBe('1/1')
    expect(toFractional(1.5)).toBe('1/2')
    expect(toFractional(1.9091)).toBe('10/11')
    expect(toFractional(1.8333)).toBe('5/6')
    expect(toFractional(11)).toBe('10/1')
  })

  it('reads a fraction, with the separators people type', () => {
    expect(fromFractional('3/2')).toBe(2.5)
    expect(fromFractional('5-6')).toBeCloseTo(1.8333, 3)
    expect(fromFractional(' 10 : 11 ')).toBeCloseTo(1.9091, 3)
    expect(fromFractional('x/2')).toBeNull()
    expect(fromFractional('3/0')).toBeNull()
  })
})

describe('formatOdds', () => {
  it('shows a stored decimal in each format', () => {
    expect(formatOdds(2.5, 'american')).toBe('+150')
    expect(formatOdds(1.9091, 'american')).toBe('-110')
    expect(formatOdds(2.5, 'decimal')).toBe('2.50')
    expect(formatOdds(2.5, 'fractional')).toBe('3/2')
  })
})

describe('parseOdds', () => {
  it('understands a fraction or a signed American price whatever the setting', () => {
    for (const f of ['american', 'decimal', 'fractional'] as const) {
      expect(parseOdds('3/2', f)).toBe(2.5)
      expect(parseOdds('+150', f)).toBe(2.5)
      expect(parseOdds('-120', f)).toBeCloseTo(1.8333, 3)
    }
  })

  it('reads a bare number by the setting', () => {
    expect(parseOdds('150', 'american')).toBe(2.5)
    expect(parseOdds('150', 'decimal')).toBe(150)
    expect(parseOdds('1.91', 'american')).toBe(1.91)
    expect(parseOdds('2,50', 'decimal')).toBe(2.5)
    expect(parseOdds('1.91', 'fractional')).toBe(1.91)
  })

  it('rejects what is not a price', () => {
    expect(parseOdds('', 'decimal')).toBeNull()
    expect(parseOdds('abc', 'decimal')).toBeNull()
    expect(parseOdds('1', 'decimal')).toBeNull()
    expect(parseOdds('0.5', 'decimal')).toBeNull()
    expect(parseOdds('+50', 'american')).toBeNull()
  })
})

describe('exactOdds', () => {
  const stored = (n: number): number => Math.round(n * 1000) / 1000
  it('is the price typed, whenever no other one is stored the same', () => {
    for (const a of [-110, -105, -120, -145, -200, -300, 100, 135, 150, 2500]) expect(exactOdds(stored(fromAmerican(a) as number), 'american'), String(a)).toBe(fromAmerican(a))
    expect(exactOdds(stored(1 + 10 / 11), 'fractional')).toBeCloseTo(1 + 10 / 11, 12)
  })

  it('is the stored one when several prices share it: a guess could be further off', () => {
    // -319 and -320 are both 1.313; 6/13 and 43/93 both 1.462.
    expect(exactOdds(stored(fromAmerican(-320) as number), 'american')).toBe(1.313)
    expect(exactOdds(stored(1 + 6 / 13), 'fractional')).toBe(1.462)
    // Never further from the price typed than the stored one is.
    for (let a = 101; a <= 1000; a++) {
      for (const sign of [1, -1]) {
        const typed = fromAmerican(sign * a) as number
        expect(Math.abs((exactOdds(stored(typed), 'american') as number) - typed), String(sign * a)).toBeLessThanOrEqual(Math.abs(stored(typed) - typed) + 1e-12)
      }
    }
  })

  it('leaves a decimal price, and one that is no whole American price, as they are', () => {
    expect(exactOdds(1.909, 'decimal')).toBe(1.909)
    expect(exactOdds(1.91, 'american')).toBe(1.91)
    expect(exactOdds(null, 'american')).toBeNull()
  })
})

describe('oddsInputMode', () => {
  it('asks for the full keyboard where odds need a minus, plus or slash, and the number pad for decimals', () => {
    expect(oddsInputMode('american')).toBe('text')
    expect(oddsInputMode('fractional')).toBe('text')
    expect(oddsInputMode('decimal')).toBe('decimal')
  })
})
