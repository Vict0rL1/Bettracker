import { describe, expect, it } from 'vitest'
import {
  InputError,
  MAX_AMOUNT,
  MAX_CARD_NAME_LENGTH,
  MAX_FX_RATE,
  MAX_MERCHANT_LENGTH,
  MAX_NOTE_LENGTH,
  MAX_ODDS,
  effectiveUnit,
  isValidDate,
  normalizeBudget,
  normalizeCard,
  normalizeExpense,
  normalizeInput,
  normalizeMove,
  parseMoneyBox,
  roundCents,
  roundRate,
  storableOdds,
  suggestedAmount,
  unitSizePatch
} from './validate'

describe('isValidDate', () => {
  it('accepts a real calendar date', () => {
    expect(isValidDate('2026-02-28')).toBe(true)
    expect(isValidDate('2024-02-29')).toBe(true)
  })

  it('rejects a day that does not exist in that month', () => {
    expect(isValidDate('2026-02-30')).toBe(false)
    expect(isValidDate('2025-02-29')).toBe(false)
    expect(isValidDate('2026-13-01')).toBe(false)
  })

  it('rejects anything not in YYYY-MM-DD form', () => {
    expect(isValidDate('2026-1-1')).toBe(false)
    expect(isValidDate('01/02/2026')).toBe(false)
    expect(isValidDate('')).toBe(false)
  })
})

describe('normalizeInput', () => {
  const base = { date: '2026-05-04', amount: 10 }

  it('rounds money to cents', () => {
    expect(normalizeInput({ ...base, amount: 10.005 }).amount).toBe(10.01)
    expect(normalizeInput({ ...base, stake: 3.333 }).stake).toBe(3.33)
  })

  it('keeps a missing stake as null instead of 0', () => {
    expect(normalizeInput(base).stake).toBeNull()
    expect(normalizeInput({ ...base, stake: null }).stake).toBeNull()
    expect(normalizeInput({ ...base, stake: undefined }).stake).toBeNull()
  })

  it('allows a zero stake for free bets', () => {
    expect(normalizeInput({ ...base, stake: 0 }).stake).toBe(0)
  })

  it('rejects a negative stake', () => {
    expect(() => normalizeInput({ ...base, stake: -5 })).toThrow(/negative/i)
  })

  it('rejects out-of-range money', () => {
    expect(() => normalizeInput({ ...base, amount: MAX_AMOUNT + 1 })).toThrow(/out of range/i)
    expect(() => normalizeInput({ ...base, stake: MAX_AMOUNT + 1 })).toThrow(/out of range/i)
  })

  it('rejects non-finite money', () => {
    expect(() => normalizeInput({ ...base, amount: Number.NaN })).toThrow(/finite/i)
    expect(() => normalizeInput({ ...base, amount: Number.POSITIVE_INFINITY })).toThrow(/finite/i)
    expect(() => normalizeInput({ ...base, stake: Number.NaN })).toThrow(/finite/i)
  })

  it('rejects an impossible date', () => {
    expect(() => normalizeInput({ date: '2026-02-31', amount: 1 })).toThrow(/not a valid calendar date/i)
  })

  it('trims the note and collapses whitespace in tags', () => {
    const clean = normalizeInput({ ...base, note: '  late bet  ', sport: '  NBA   playoffs ', book: ' DK ' })
    expect(clean.note).toBe('late bet')
    expect(clean.sport).toBe('NBA playoffs')
    expect(clean.book).toBe('DK')
  })

  it('caps long text instead of rejecting it', () => {
    const clean = normalizeInput({ ...base, note: 'x'.repeat(900), betType: 'y'.repeat(200) })
    expect(clean.note).toHaveLength(500)
    expect(clean.betType).toHaveLength(40)
  })

  it('defaults every tag to an empty string', () => {
    expect(normalizeInput(base)).toMatchObject({ note: '', sport: '', book: '', betType: '' })
  })

  describe('status', () => {
    it('follows the sign of the amount when not given — the pre-status rule', () => {
      expect(normalizeInput({ date: '2026-05-04', amount: 25 }).status).toBe('won')
      expect(normalizeInput({ date: '2026-05-04', amount: -25 }).status).toBe('lost')
      expect(normalizeInput({ date: '2026-05-04', amount: 0 }).status).toBe('push')
    })

    it('is pending when there is no amount at all', () => {
      const clean = normalizeInput({ date: '2026-05-04' })
      expect(clean.status).toBe('pending')
      expect(clean.amount).toBeNull()
    })

    it('drops the amount of a pending bet, whatever was passed', () => {
      expect(normalizeInput({ date: '2026-05-04', amount: 40, status: 'pending' }).amount).toBeNull()
    })

    it('insists a won bet nets positive and a lost bet negative', () => {
      expect(() => normalizeInput({ date: '2026-05-04', amount: -1, status: 'won' })).toThrow(/positive/i)
      expect(() => normalizeInput({ date: '2026-05-04', amount: 0, status: 'won' })).toThrow(/positive/i)
      expect(() => normalizeInput({ date: '2026-05-04', amount: 5, status: 'lost' })).toThrow(/negative/i)
      expect(() => normalizeInput({ date: '2026-05-04', status: 'won' })).toThrow(/needs its result/i)
    })

    it('reads the sign off the amount in cents, as it is stored', () => {
      // A result under half a cent is 0.00: a push, never a "won" 0.00.
      expect(normalizeInput({ ...base, amount: 0.004 })).toMatchObject({ status: 'push', amount: 0 })
      expect(normalizeInput({ ...base, amount: -0.004 })).toMatchObject({ status: 'push', amount: 0 })
      expect(() => normalizeInput({ ...base, amount: 0.004, status: 'won' })).toThrow(/positive/)
      expect(() => normalizeInput({ ...base, amount: -0.004, status: 'lost' })).toThrow(/negative/)
      expect(normalizeInput({ ...base, amount: 0.004, status: 'void' })).toMatchObject({ status: 'void', amount: 0 })
      expect(normalizeInput({ ...base, amount: 0.005 })).toMatchObject({ status: 'won', amount: 0.01 })
    })

    it('settles a push or void at exactly 0', () => {
      expect(normalizeInput({ date: '2026-05-04', status: 'push' }).amount).toBe(0)
      expect(normalizeInput({ date: '2026-05-04', status: 'void', amount: 0 }).amount).toBe(0)
      expect(() => normalizeInput({ date: '2026-05-04', status: 'push', amount: 3 })).toThrow(/returns the stake/i)
    })

    it('rejects an unknown status', () => {
      expect(() => normalizeInput({ ...base, status: 'cashout' as never })).toThrow(/not a bet status/i)
    })
  })

  describe('odds', () => {
    it('keeps decimal odds to three places and null when absent', () => {
      expect(normalizeInput({ ...base, odds: 1.9091 }).odds).toBe(1.909)
      expect(normalizeInput(base).odds).toBeNull()
      expect(normalizeInput({ ...base, odds: null }).odds).toBeNull()
    })

    it('rejects a price that is not above 1', () => {
      expect(() => normalizeInput({ ...base, odds: 1 })).toThrow(/greater than 1/i)
      expect(() => normalizeInput({ ...base, odds: 0.5 })).toThrow(/greater than 1/i)
      expect(() => normalizeInput({ ...base, odds: -2 })).toThrow(/greater than 1/i)
      // What the database would store (3 decimals) must be above 1 too.
      expect(() => normalizeInput({ ...base, odds: 1.0004 })).toThrow(/greater than 1/i)
      expect(() => normalizeInput({ ...base, closingOdds: 1.0004 })).toThrow(/greater than 1/i)
      expect(normalizeInput({ ...base, odds: 1.0006 }).odds).toBe(1.001)
      // The top of the range is judged the same way.
      expect(normalizeInput({ ...base, odds: MAX_ODDS + 0.0004 }).odds).toBe(MAX_ODDS)
      expect(() => normalizeInput({ ...base, odds: MAX_ODDS + 0.0005 })).toThrow(/out of range/i)
    })

    it('says which prices the forms and the import may offer: the ones that survive being stored', () => {
      expect(storableOdds(1.91)).toBe(true)
      expect(storableOdds(1.0006)).toBe(true)
      expect(storableOdds(1.0004)).toBe(false)
      expect(storableOdds(1)).toBe(false)
      expect(storableOdds(MAX_ODDS + 0.0004)).toBe(true)
      expect(storableOdds(MAX_ODDS + 0.0005)).toBe(false)
    })

    it('rejects a typo-sized price', () => {
      expect(() => normalizeInput({ ...base, odds: MAX_ODDS + 1 })).toThrow(/out of range/i)
      expect(() => normalizeInput({ ...base, odds: Number.NaN })).toThrow(/finite/i)
    })
  })
})

describe('suggestedAmount', () => {
  it('works a win out from stake and odds, a loss from the stake alone', () => {
    expect(suggestedAmount('won', 100, 1.91)).toBe(91)
    expect(suggestedAmount('won', 50, 2.5)).toBe(75)
    expect(suggestedAmount('lost', 100, null)).toBe(-100)
  })

  it('returns the stake on a push or void', () => {
    expect(suggestedAmount('push', 100, 1.91)).toBe(0)
    expect(suggestedAmount('void', null, null)).toBe(0)
  })

  it('has nothing to suggest without the inputs it needs', () => {
    expect(suggestedAmount('won', 100, null)).toBeNull()
    expect(suggestedAmount('won', null, 1.91)).toBeNull()
    expect(suggestedAmount('lost', null, 1.91)).toBeNull()
    expect(suggestedAmount('pending', 100, 1.91)).toBeNull()
  })
})

describe('normalizeMove — a deposit or withdrawal before it is queued', () => {
  it('keeps the sign: + deposit, − withdrawal, in cents', () => {
    expect(normalizeMove({ date: '2026-03-01', amount: 500 })).toEqual({ date: '2026-03-01', amount: 500, note: '' })
    expect(normalizeMove({ date: '2026-03-01', amount: -120.5, note: '  rent  ' })).toEqual({ date: '2026-03-01', amount: -120.5, note: 'rent' })
  })

  it('rounds a withdrawal by its size, so it matches the same deposit', () => {
    for (const typed of [12.345, 0.005, 1.005, 99.995]) {
      expect(normalizeMove({ date: '2026-03-01', amount: -typed }).amount).toBe(-normalizeMove({ date: '2026-03-01', amount: typed }).amount)
    }
    expect(roundCents(-12.346)).toBe(-12.35)
    expect(roundCents(0)).toBe(0)
  })

  it('refuses what the database would: zero once rounded, out of range, not a number, not a date', () => {
    expect(() => normalizeMove({ date: '2026-03-01', amount: 0 })).toThrow(/zero/)
    expect(() => normalizeMove({ date: '2026-03-01', amount: 0.004 })).toThrow(/zero/)
    expect(() => normalizeMove({ date: '2026-03-01', amount: -0.004 })).toThrow(/zero/)
    expect(() => normalizeMove({ date: '2026-03-01', amount: MAX_AMOUNT + 1 })).toThrow(/range/)
    expect(() => normalizeMove({ date: '2026-03-01', amount: -(MAX_AMOUNT + 1) })).toThrow(/range/)
    expect(() => normalizeMove({ date: '2026-03-01', amount: Number.NaN })).toThrow(/finite/)
    expect(() => normalizeMove({ date: '2026-02-30', amount: 5 })).toThrow(/calendar date/)
  })

  it('caps the note like a bet note', () => {
    expect(normalizeMove({ date: '2026-03-01', amount: 5, note: 'x'.repeat(600) }).note).toHaveLength(500)
  })
})

describe('parseMoneyBox — a settings money box', () => {
  const zeroOk = { allowZero: true }
  const zeroNo = { allowZero: false }

  it('reads an empty box as cleared', () => {
    expect(parseMoneyBox('', zeroNo)).toBeNull()
    expect(parseMoneyBox('   ', zeroOk)).toBeNull()
  })

  it('keeps an amount in cents, trimmed', () => {
    expect(parseMoneyBox('25', zeroNo)).toBe(25)
    expect(parseMoneyBox(' 12.346 ', zeroNo)).toBe(12.35)
    expect(parseMoneyBox(String(MAX_AMOUNT), zeroNo)).toBe(MAX_AMOUNT)
    // parseFloat reads the leading number, as the existing boxes always have.
    expect(parseMoneyBox('12abc', zeroNo)).toBe(12)
  })

  it('refuses what the database would: not a number, negative, out of range', () => {
    expect(parseMoneyBox('abc', zeroOk)).toBe('invalid')
    expect(parseMoneyBox('-5', zeroOk)).toBe('invalid')
    expect(parseMoneyBox('-0.001', zeroOk)).toBe('invalid')
    expect(parseMoneyBox(String(MAX_AMOUNT + 1), zeroOk)).toBe('invalid')
    expect(parseMoneyBox('Infinity', zeroOk)).toBe('invalid')
  })

  it('judges zero once rounded to cents, as stored', () => {
    expect(parseMoneyBox('0', zeroOk)).toBe(0)
    expect(parseMoneyBox('0', zeroNo)).toBe('invalid')
    expect(parseMoneyBox('0.004', zeroNo)).toBe('invalid')
    expect(parseMoneyBox('0.004', zeroOk)).toBe(0)
    expect(parseMoneyBox('0.005', zeroNo)).toBe(0.01)
    expect(Object.is(parseMoneyBox('-0', zeroOk), 0)).toBe(true)
  })
})

describe('effectiveUnit', () => {
  it('is the unit size only while units are on and the size is usable', () => {
    expect(effectiveUnit({ showUnits: true, unitSize: 20 })).toBe(20)
    expect(effectiveUnit({ showUnits: false, unitSize: 20 })).toBeNull()
    expect(effectiveUnit({ showUnits: true, unitSize: null })).toBeNull()
    expect(effectiveUnit({ showUnits: true, unitSize: 0 })).toBeNull()
    expect(effectiveUnit({ showUnits: true, unitSize: -5 })).toBeNull()
  })
})

describe('unitSizePatch — committing the unit size box', () => {
  const on = { unitSize: 20, showUnits: true }
  const off = { unitSize: null, showUnits: false }

  it('reverts a box the database would refuse, zero once rounded included', () => {
    for (const text of ['abc', '0', '0.004', '-1', String(MAX_AMOUNT + 1)]) expect(unitSizePatch(text, on)).toBe('revert')
  })

  it('clearing the unit turns units off too, unless both already are', () => {
    expect(unitSizePatch('', on)).toEqual({ unitSize: null, showUnits: false })
    expect(unitSizePatch('  ', { unitSize: 20, showUnits: false })).toEqual({ unitSize: null, showUnits: false })
    expect(unitSizePatch('', { unitSize: null, showUnits: true })).toEqual({ unitSize: null, showUnits: false })
    expect(unitSizePatch('', off)).toBeNull()
  })

  it('sends nothing for the same value, in cents', () => {
    expect(unitSizePatch('20', on)).toBeNull()
    expect(unitSizePatch('20.001', on)).toBeNull()
  })

  it('sends only the new size, leaving units on or off as they were', () => {
    expect(unitSizePatch('25', on)).toEqual({ unitSize: 25 })
    expect(unitSizePatch(' 12.5 ', off)).toEqual({ unitSize: 12.5 })
    expect(unitSizePatch('0.005', off)).toEqual({ unitSize: 0.01 })
  })
})

describe('free bets (a stake of 0)', () => {
  const base = { date: '2026-05-04' }

  it('a lost free bet costs nothing: lost at $0', () => {
    const clean = normalizeInput({ ...base, stake: 0, status: 'lost', amount: 0 })
    expect(clean).toMatchObject({ status: 'lost', amount: 0, stake: 0 })
    // A stake that rounds to 0 is a free bet too.
    expect(normalizeInput({ ...base, stake: 0.004, status: 'lost', amount: -0.004 }).amount).toBe(0)
  })

  it('a lost bet at $0 with a real or unrecorded stake is still refused', () => {
    expect(() => normalizeInput({ ...base, stake: 10, status: 'lost', amount: 0 })).toThrow(/negative/)
    expect(() => normalizeInput({ ...base, status: 'lost', amount: 0 })).toThrow(/negative/)
  })

  // Stake $0, decimal odds 2.0, WON: the profit can't be worked out from the
  // stake, and 0 is no win. The form asks for the promotional profit instead.
  it('a won free bet needs its actual profit: the stake works out $0', () => {
    expect(suggestedAmount('won', 0, 2)).toBe(0)
    expect(() => normalizeInput({ ...base, stake: 0, odds: 2, status: 'won', amount: 0 })).toThrow(/positive/)
    expect(normalizeInput({ ...base, stake: 0, odds: 2, status: 'won', amount: 25 })).toMatchObject({ status: 'won', amount: 25, stake: 0 })
  })
})

describe('InputError', () => {
  it('carries a code the forms put in words, and keeps the English message', () => {
    const caught = (input: Parameters<typeof normalizeInput>[0]): InputError => {
      try {
        normalizeInput(input)
      } catch (err) {
        if (err instanceof InputError) return err
      }
      throw new Error('no InputError')
    }
    expect(caught({ date: '2026-02-31', amount: 1 }).code).toBe('date')
    expect(caught({ date: '2026-05-04', amount: 0, status: 'won' }).code).toBe('wonPositive')
    expect(caught({ date: '2026-05-04', amount: 3, status: 'void' })).toMatchObject({ code: 'zeroResult', vars: { status: 'void' } })
    expect(caught({ date: '2026-05-04', amount: 1, stake: -1 }).code).toBe('stakeNegative')
    expect(caught({ date: '2026-05-04', amount: 1, odds: 1 }).code).toBe('oddsLow')
    expect(caught({ date: '2026-05-04', amount: 1, closingOdds: MAX_ODDS + 1 }).code).toBe('closingRange')
    expect(caught({ date: '2026-05-04', amount: 1, odds: 1 }).message).toBe('Odds must be greater than 1 (decimal)')
    expect(() => normalizeMove({ date: '2026-03-01', amount: 0 })).toThrow(InputError)
  })
})

const code = (fn: () => unknown): string | null => {
  try {
    fn()
    return null
  } catch (err) {
    return err instanceof InputError ? err.code : 'not an InputError'
  }
}

describe('normalizeExpense — an expense before it is queued', () => {
  const base = { date: '2026-11-17', amount: 4.5 }
  const CARD = '6F9619FF-8B86-D011-B42D-00CF4FC964FF'

  it('fills the defaults: no card, no merchant, other, no note, typed by hand', () => {
    expect(normalizeExpense(base)).toEqual({
      date: '2026-11-17',
      amount: 4.5,
      originalAmount: null,
      originalCurrency: null,
      fxRate: null,
      cardId: null,
      merchant: '',
      category: 'other',
      note: '',
      source: 'manual'
    })
  })

  describe('repeating every month (migration 010)', () => {
    const TEMPLATE = 'E0E0E0E0-0000-4000-8000-000000000001'

    it('keeps the two only when given, so a write without them never names their columns', () => {
      expect('repeats' in normalizeExpense(base) || 'repeatOf' in normalizeExpense(base)).toBe(false)
      expect(normalizeExpense({ ...base, repeats: true, repeatOf: null })).toMatchObject({ repeats: true, repeatOf: null })
      expect(normalizeExpense({ ...base, repeats: false })).toMatchObject({ repeats: false })
      expect('repeatOf' in normalizeExpense({ ...base, repeats: false })).toBe(false)
      expect(normalizeExpense({ ...base, repeats: false, repeatOf: TEMPLATE }).repeatOf).toBe(TEMPLATE.toLowerCase())
    })

    it('refuses a flag that is no boolean, a template that is no id, and a template that is an occurrence too', () => {
      expect(code(() => normalizeExpense({ ...base, repeats: 1 as unknown as boolean }))).toBe('expenseRepeat')
      expect(code(() => normalizeExpense({ ...base, repeatOf: 'Netflix' }))).toBe('expenseRepeat')
      expect(code(() => normalizeExpense({ ...base, repeatOf: 7 as unknown as string }))).toBe('expenseRepeat')
      expect(code(() => normalizeExpense({ ...base, repeats: true, repeatOf: TEMPLATE }))).toBe('expenseRepeat')
    })
  })

  describe('paid in another currency (migration 009)', () => {
    const usd = { ...base, amount: 16.84, originalAmount: 12, originalCurrency: 'USD', fxRate: 1.4034 }

    it('keeps what was paid, its currency and the rate, next to the amount in the user’s currency', () => {
      expect(normalizeExpense(usd)).toMatchObject({ amount: 16.84, originalAmount: 12, originalCurrency: 'USD', fxRate: 1.4034 })
    })

    it('reads all three missing, undefined or null as an expense in the user’s own currency', () => {
      for (const none of [{}, { originalAmount: null, originalCurrency: null, fxRate: null }, { originalAmount: undefined, originalCurrency: undefined, fxRate: undefined }]) {
        expect(normalizeExpense({ ...base, ...none })).toMatchObject({ originalAmount: null, originalCurrency: null, fxRate: null })
      }
    })

    it('refuses one or two of the three: all, or none', () => {
      expect(code(() => normalizeExpense({ ...base, originalAmount: 12 }))).toBe('expenseOriginal')
      expect(code(() => normalizeExpense({ ...base, originalCurrency: 'USD' }))).toBe('expenseOriginal')
      expect(code(() => normalizeExpense({ ...base, fxRate: 1.4 }))).toBe('expenseOriginal')
      expect(code(() => normalizeExpense({ ...usd, fxRate: null }))).toBe('expenseOriginal')
      expect(code(() => normalizeExpense({ ...usd, originalCurrency: undefined }))).toBe('expenseOriginal')
      expect(code(() => normalizeExpense({ ...usd, originalAmount: null }))).toBe('expenseOriginal')
    })

    it('rounds the original to cents, signed like the amount, never 0 and within range', () => {
      expect(normalizeExpense({ ...usd, originalAmount: 12.345 }).originalAmount).toBe(12.35)
      expect(normalizeExpense({ ...usd, amount: -16.84, originalAmount: -12.345 }).originalAmount).toBe(-12.35)
      expect(code(() => normalizeExpense({ ...usd, originalAmount: 0 }))).toBe('expenseOriginal')
      expect(code(() => normalizeExpense({ ...usd, originalAmount: 0.004 }))).toBe('expenseOriginal')
      expect(code(() => normalizeExpense({ ...usd, originalAmount: NaN }))).toBe('expenseOriginal')
      expect(code(() => normalizeExpense({ ...usd, originalAmount: '12' as unknown as number }))).toBe('expenseOriginal')
      expect(code(() => normalizeExpense({ ...usd, originalAmount: MAX_AMOUNT + 0.01 }))).toBe('amountRange')
      expect(normalizeExpense({ ...usd, originalAmount: MAX_AMOUNT }).originalAmount).toBe(MAX_AMOUNT)
      // A refund is a refund in both currencies.
      expect(code(() => normalizeExpense({ ...usd, originalAmount: -12 }))).toBe('expenseOriginal')
      expect(code(() => normalizeExpense({ ...usd, amount: -16.84 }))).toBe('expenseOriginal')
    })

    it('takes only an ISO code as stored: three capital letters', () => {
      expect(normalizeExpense({ ...usd, originalCurrency: 'COP' }).originalCurrency).toBe('COP')
      for (const bad of ['usd', 'US', 'US$', 'DOLLARS', ' USD', '', 840 as unknown as string]) {
        expect(code(() => normalizeExpense({ ...usd, originalCurrency: bad })), String(bad)).toBe('expenseOriginal')
      }
    })

    it('rounds the rate to 8 decimals: finite, more than 0 once rounded, and one the column has room for', () => {
      expect(normalizeExpense({ ...usd, fxRate: 1.403412345678 }).fxRate).toBe(1.40341235)
      expect(normalizeExpense({ ...usd, fxRate: 0.000341234567 }).fxRate).toBe(0.00034123)
      expect(roundRate(0.1 + 0.2)).toBe(0.3)
      expect(code(() => normalizeExpense({ ...usd, fxRate: 0 }))).toBe('expenseRate')
      expect(code(() => normalizeExpense({ ...usd, fxRate: -1.4 }))).toBe('expenseRate')
      expect(code(() => normalizeExpense({ ...usd, fxRate: 0.000000004 }))).toBe('expenseRate')
      expect(code(() => normalizeExpense({ ...usd, fxRate: Infinity }))).toBe('expenseRate')
      expect(code(() => normalizeExpense({ ...usd, fxRate: NaN }))).toBe('expenseRate')
      expect(code(() => normalizeExpense({ ...usd, fxRate: '1.4' as unknown as number }))).toBe('expenseRate')
      expect(normalizeExpense({ ...usd, fxRate: MAX_FX_RATE }).fxRate).toBe(MAX_FX_RATE)
      expect(code(() => normalizeExpense({ ...usd, fxRate: MAX_FX_RATE + 1 }))).toBe('expenseRate')
    })

    it('does not insist the amount is original × rate: the user may type what the bank charged', () => {
      expect(normalizeExpense({ ...usd, amount: 17.25 })).toMatchObject({ amount: 17.25, originalAmount: 12, fxRate: 1.4034 })
    })

    it('is idempotent: what it returns passes unchanged', () => {
      const once = normalizeExpense({ ...usd, originalAmount: 12.345, fxRate: 1.403412345678 })
      expect(normalizeExpense(once)).toEqual(once)
    })
  })

  it('refuses a date that is no date', () => {
    expect(code(() => normalizeExpense({ ...base, date: '2026-02-30' }))).toBe('date')
    expect(code(() => normalizeExpense({ ...base, date: '17/11/2026' }))).toBe('date')
  })

  it('reads the amount in cents, signed (a refund is negative), never 0 and within range', () => {
    expect(normalizeExpense({ ...base, amount: 4.505 }).amount).toBe(4.51)
    expect(normalizeExpense({ ...base, amount: -12.345 }).amount).toBe(-12.35)
    expect(normalizeExpense({ ...base, amount: -12 }).amount).toBe(-12)
    expect(code(() => normalizeExpense({ ...base, amount: 0 }))).toBe('moveZero')
    expect(code(() => normalizeExpense({ ...base, amount: 0.004 }))).toBe('moveZero')
    expect(code(() => normalizeExpense({ ...base, amount: -0.004 }))).toBe('moveZero')
    expect(code(() => normalizeExpense({ ...base, amount: MAX_AMOUNT + 0.01 }))).toBe('amountRange')
    expect(normalizeExpense({ ...base, amount: -MAX_AMOUNT }).amount).toBe(-MAX_AMOUNT)
    expect(code(() => normalizeExpense({ ...base, amount: NaN }))).toBe('amountNumber')
    expect(code(() => normalizeExpense({ ...base, amount: '4' as unknown as number }))).toBe('amountNumber')
  })

  it('keeps a card id as a lowercase UUID, and reads none from null, undefined or an empty string', () => {
    expect(normalizeExpense({ ...base, cardId: CARD }).cardId).toBe(CARD.toLowerCase())
    expect(normalizeExpense({ ...base, cardId: null }).cardId).toBeNull()
    expect(normalizeExpense({ ...base, cardId: '' }).cardId).toBeNull()
    expect(code(() => normalizeExpense({ ...base, cardId: 'visa' }))).toBe('expenseCard')
    expect(code(() => normalizeExpense({ ...base, cardId: 12 as unknown as string }))).toBe('expenseCard')
  })

  it('cleans the merchant and the note: no control characters, one space between words, trimmed, capped', () => {
    const e = normalizeExpense({ ...base, merchant: '  Café\n\tCentral\u0000  ', note: ' two\r\nlines\u007f ' })
    expect(e.merchant).toBe('Café Central')
    expect(e.note).toBe('two lines')
    expect(normalizeExpense({ ...base, merchant: 'm'.repeat(200) }).merchant).toHaveLength(MAX_MERCHANT_LENGTH)
    expect(normalizeExpense({ ...base, note: 'n'.repeat(900) }).note).toHaveLength(MAX_NOTE_LENGTH)
    // A cap never ends in a space, or half an emoji.
    expect(normalizeExpense({ ...base, merchant: `${'a'.repeat(79)} b` }).merchant).toBe('a'.repeat(79))
    const emoji = normalizeExpense({ ...base, merchant: `${'a'.repeat(79)}☕️` }).merchant
    expect(emoji).toBe(`${'a'.repeat(79)}☕`)
    const split = normalizeExpense({ ...base, merchant: `${'a'.repeat(79)}😀` }).merchant
    expect(split).toBe('a'.repeat(79))
  })

  it('files an unknown category as other, and keeps a known one', () => {
    expect(normalizeExpense({ ...base, category: 'coffee' }).category).toBe('coffee')
    expect(normalizeExpense({ ...base, category: 'Coffee' }).category).toBe('other')
    expect(normalizeExpense({ ...base, category: 'fuel' }).category).toBe('other')
  })

  it('keeps "ai" as the source, and reads anything else as typed by hand', () => {
    expect(normalizeExpense({ ...base, source: 'ai' }).source).toBe('ai')
    expect(normalizeExpense({ ...base, source: 'scan' as 'ai' }).source).toBe('manual')
  })
})

describe('normalizeCard — a card before it is queued', () => {
  it('fills the defaults: no digits, credit, not archived', () => {
    expect(normalizeCard({ name: ' My  Visa ' })).toEqual({ name: 'My Visa', last4: '', kind: 'credit', archived: false })
  })

  it('needs a name of 1 to 40 characters once cleaned', () => {
    expect(code(() => normalizeCard({ name: '' }))).toBe('cardName')
    expect(code(() => normalizeCard({ name: '  \n ' }))).toBe('cardName')
    expect(normalizeCard({ name: 'v'.repeat(MAX_CARD_NAME_LENGTH) }).name).toHaveLength(MAX_CARD_NAME_LENGTH)
    expect(code(() => normalizeCard({ name: 'v'.repeat(MAX_CARD_NAME_LENGTH + 1) }))).toBe('cardName')
  })

  it('takes the last 4 digits, or none', () => {
    expect(normalizeCard({ name: 'Visa', last4: '1234' }).last4).toBe('1234')
    expect(normalizeCard({ name: 'Visa', last4: '' }).last4).toBe('')
    for (const bad of ['123', '12345', 'abcd', ' 1234']) expect(code(() => normalizeCard({ name: 'Visa', last4: bad })), bad).toBe('cardLast4')
  })

  it('is credit or debit, and archived only when said so', () => {
    expect(normalizeCard({ name: 'Visa', kind: 'debit', archived: true })).toMatchObject({ kind: 'debit', archived: true })
    expect(code(() => normalizeCard({ name: 'Visa', kind: 'cash' as 'debit' }))).toBe('cardKind')
    expect(normalizeCard({ name: 'Visa', archived: 'yes' as unknown as boolean }).archived).toBe(false)
  })
})

describe('normalizeBudget — a monthly budget before it is queued', () => {
  const CARD = '6F9619FF-8B86-D011-B42D-00CF4FC964FF'

  it('is for the whole month (no target), a card (its id, lowercased) or a category (its key)', () => {
    expect(normalizeBudget({ scope: 'total', target: '', monthlyLimit: 500 })).toEqual({ scope: 'total', target: '', monthlyLimit: 500 })
    expect(normalizeBudget({ scope: 'card', target: CARD, monthlyLimit: 300 }).target).toBe(CARD.toLowerCase())
    expect(normalizeBudget({ scope: 'category', target: 'coffee', monthlyLimit: 40.5 }).target).toBe('coffee')
  })

  it('refuses a scope or a target it does not know', () => {
    expect(code(() => normalizeBudget({ scope: 'week' as 'total', target: '', monthlyLimit: 5 }))).toBe('budgetScope')
    expect(code(() => normalizeBudget({ scope: 'total', target: 'x', monthlyLimit: 5 }))).toBe('budgetScope')
    expect(code(() => normalizeBudget({ scope: 'card', target: 'visa', monthlyLimit: 5 }))).toBe('budgetScope')
    expect(code(() => normalizeBudget({ scope: 'category', target: 'fuel', monthlyLimit: 5 }))).toBe('budgetScope')
    expect(code(() => normalizeBudget({ scope: 'category', target: 'Coffee', monthlyLimit: 5 }))).toBe('budgetScope')
  })

  it('needs a limit above 0 in cents, within range', () => {
    expect(normalizeBudget({ scope: 'total', target: '', monthlyLimit: 99.999 }).monthlyLimit).toBe(100)
    for (const bad of [0, -5, 0.004, NaN, MAX_AMOUNT + 1]) expect(code(() => normalizeBudget({ scope: 'total', target: '', monthlyLimit: bad })), String(bad)).toBe('budgetLimit')
  })
})
