import { useEffect, useState } from 'react'
import { todayStr } from './dates'

/** How long until the next local midnight, and a moment past it. */
export const untilTomorrow = (now: Date): number => new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).getTime() - now.getTime() + 500

/**
 * Today's date, still right when the app stays open into the next day: an
 * installed app is left open for days, and "today", "this week" or the month
 * on screen would stay on the day it was opened. Looked at again just after
 * midnight and whenever the app comes back to the front (a phone sleeps
 * through timers).
 */
export function useToday(): string {
  const [today, setToday] = useState(todayStr)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const look = (): void => {
      setToday(todayStr())
      clearTimeout(timer)
      timer = setTimeout(look, untilTomorrow(new Date()))
    }
    look()
    document.addEventListener('visibilitychange', look)
    window.addEventListener('focus', look)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', look)
      window.removeEventListener('focus', look)
    }
  }, [])
  return today
}
