import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { Session } from '@supabase/supabase-js'
import { AUTH_STORAGE_KEY, openedForRecovery, SIGNING_OUT_KEY, supabase } from '../lib/supabase'
import { forgetDrafts } from '../data/drafts'
import { forgetImports } from '../data/imports'
import { clearUserData, loadLastUser, markSignedIn, saveLastUser, signedOutElsewhere, type OfflineUser } from '../data/offline'
import { authFailure } from './authErrors'

interface AuthState {
  session: Session | null
  loading: boolean
  email: string | null
  userId: string | null
  /** Cached identity from the last sign-in on this device — lets the app open
   *  with local data when a session can't be refreshed (e.g. fully offline). */
  offlineUser: OfflineUser | null
  signIn: (email: string, password: string) => Promise<void>
  signUp: (email: string, password: string) => Promise<{ needsConfirmation: boolean }>
  signOut: () => Promise<void>
  /**
   * Opened from a password reset email: signed in by the link, and asked for
   * a new password before anything else (see NewPassword).
   */
  recovering: boolean
  /** Email a link to set a new password. Says nothing about whether the account exists. */
  resetPassword: (email: string) => Promise<void>
  updatePassword: (password: string) => Promise<void>
  /** Done with the new password (or kept the old one): on into the app. */
  finishRecovery: () => void
}

/** Where an email link should come back to: this address, when it is a web one (not a desktop file:// page). */
const here = (): string | undefined => (/^https?:$/.test(window.location.protocol) ? window.location.origin : undefined)

const AuthContext = createContext<AuthState | null>(null)

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null)
  const [loading, setLoading] = useState(true)
  // Who signed in on this device last, for offline boots (see saveLastUser).
  const [lastUser, setLastUser] = useState<OfflineUser | null>(loadLastUser)
  const [recovering, setRecovering] = useState(openedForRecovery)
  // From the tap on Sign out until Supabase has done it.
  const signingOut = useRef<Promise<void> | null>(null)
  const sessionRef = useRef(session)
  sessionRef.current = session

  useEffect(() => {
    let active = true
    // Signed in (again): this user's data is stored once more, before
    // anything renders for them (see clearUserData).
    const take = (next: Session | null): void => {
      // A renewal that was on its way when the user signed out: its session is not theirs any more.
      if (next && signingOut.current) return
      if (next?.user) markSignedIn(next.user.id)
      setSession(next)
      setLoading(false)
    }
    supabase.auth
      .getSession()
      .then(({ data }) => {
        if (!active) return
        // A reset link that signed no one in (expired, already used) asks for nothing.
        if (!data.session) setRecovering(false)
        take(data.session)
      })
      .catch(() => active && setLoading(false))

    const { data: sub } = supabase.auth.onAuthStateChange((event, next) => {
      // Another window signed out while this one was renewing the session: the account is not opened again.
      if (event === 'TOKEN_REFRESHED' && sessionRef.current === null && loadLastUser() === null) return
      if (event === 'PASSWORD_RECOVERY') setRecovering(true)
      take(next)
    })
    return () => {
      active = false
      sub.subscription.unsubscribe()
    }
  }, [])

  // Remember who is signed in on this device, for offline boots.
  useEffect(() => {
    if (!session?.user) return
    const user = { id: session.user.id, email: session.user.email ?? null }
    saveLastUser(user)
    setLastUser((was) => (was?.id === user.id && was.email === user.email ? was : user))
  }, [session])

  // Signed out in another window, which cleared this device's copy of the
  // account (see clearUserData): this window leaves it too. Kept, it would show
  // data no longer on the device, and what it changed would be stored nowhere.
  // Supabase tells other windows of a sign-out, but not always: not of one made
  // offline with an expired token, nor does the demo.
  useEffect(() => {
    const onStorage = (e: StorageEvent): void => {
      const gone = signedOutElsewhere(e)
      if (!gone) return
      setSession((s) => (s?.user?.id === gone ? null : s))
      setLastUser((u) => (u?.id === gone ? null : u))
      forgetDrafts(gone)
      forgetImports(gone)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [])

  // Keep the access token fresh across app open/close cycles. An installed app
  // gets backgrounded a lot; refreshing while it's in the foreground (and
  // pausing when hidden) keeps you signed in without re-entering credentials.
  useEffect(() => {
    const manage = (): void => {
      if (document.visibilityState === 'visible') void supabase.auth.startAutoRefresh?.()
      else void supabase.auth.stopAutoRefresh?.()
    }
    manage()
    document.addEventListener('visibilitychange', manage)
    return () => document.removeEventListener('visibilitychange', manage)
  }, [])

  /** A sign-in waits for the sign-out before it: Supabase would otherwise end the new session with the old one. */
  const afterSignOut = async (): Promise<void> => {
    await signingOut.current
    try {
      // Also one that another window, closed too soon, never finished.
      localStorage.removeItem(SIGNING_OUT_KEY)
    } catch {
      // storage unavailable: nothing was noted either
    }
  }

  const value = useMemo<AuthState>(
    () => ({
      session,
      loading,
      email: session?.user?.email ?? null,
      userId: session?.user?.id ?? null,
      offlineUser: session ? null : lastUser,
      async signIn(email, password) {
        await afterSignOut()
        const { error } = await supabase.auth.signInWithPassword({ email, password })
        if (error) throw authFailure(error)
      },
      async signUp(email, password) {
        await afterSignOut()
        // The confirmation email links back to this address when the project
        // allows it (Authentication → URL Configuration → Redirect URLs);
        // otherwise Supabase uses its Site URL. Not from a desktop file:// page.
        const back = here()
        const { data, error } = await supabase.auth.signUp({ email, password, options: back ? { emailRedirectTo: back } : undefined })
        if (error) throw authFailure(error)
        // When email confirmation is on, no session comes back until confirmed.
        return { needsConfirmation: !data.session }
      },
      async signOut() {
        // Signing out removes this device's copy of the data (cache + queued
        // changes) — anything already synced stays safe in the cloud.
        const uid = session?.user?.id ?? lastUser?.id
        try {
          localStorage.setItem(SIGNING_OUT_KEY, '1')
        } catch {
          // storage unavailable: nothing is kept for a next start either
        }
        if (uid) {
          clearUserData(uid)
          forgetDrafts(uid)
          forgetImports(uid)
        }
        // Out of the app at once, not when Supabase answers: that can take many seconds (offline, or behind a
        // renewal on its way), and what was added meanwhile would be stored nowhere.
        setLastUser(null)
        setRecovering(false)
        setSession(null)
        signingOut.current = (async () => {
          try {
            await supabase.auth.signOut()
          } catch {
            // Offline sign-out: the server call failed, clear locally anyway.
          }
          try {
            // Not a session another window has opened since (it took the note away, see afterSignOut).
            if (localStorage.getItem(SIGNING_OUT_KEY)) localStorage.removeItem(AUTH_STORAGE_KEY)
            localStorage.removeItem(SIGNING_OUT_KEY)
          } catch {
            // storage unavailable — nothing more to clear
          }
          signingOut.current = null
        })()
        await signingOut.current
      },
      recovering,
      async resetPassword(email) {
        // Same address rule as the sign-up's confirmation link.
        const back = here()
        const { error } = await supabase.auth.resetPasswordForEmail(email, back ? { redirectTo: back } : undefined)
        if (error) throw authFailure(error)
      },
      async updatePassword(password) {
        const { error } = await supabase.auth.updateUser({ password })
        if (error) throw authFailure(error)
      },
      finishRecovery() {
        setRecovering(false)
      }
    }),
    [session, loading, lastUser, recovering]
  )

  return <AuthContext value={value}>{children}</AuthContext>
}

export function useAuth(): AuthState {
  const ctx = useContext(AuthContext)
  if (!ctx) throw new Error('useAuth must be used within AuthProvider')
  return ctx
}
