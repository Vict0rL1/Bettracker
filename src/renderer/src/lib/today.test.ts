import { describe, expect, it } from 'vitest'
import { untilTomorrow } from './today'

describe('untilTomorrow', () => {
  it('lands just past the next local midnight, also over a month, a year and a clock change', () => {
    for (const at of [new Date(2026, 11, 31, 23, 59, 59), new Date(2026, 11, 31, 0, 0, 0), new Date(2026, 10, 1, 0, 30), new Date(2027, 2, 14, 1, 0), new Date(2028, 1, 29, 12, 0)]) {
      const then = new Date(at.getTime() + untilTomorrow(at))
      const next = new Date(at.getFullYear(), at.getMonth(), at.getDate() + 1)
      expect([then.getFullYear(), then.getMonth(), then.getDate(), then.getHours(), then.getMinutes()]).toEqual([next.getFullYear(), next.getMonth(), next.getDate(), next.getHours(), next.getMinutes()])
    }
  })
})
