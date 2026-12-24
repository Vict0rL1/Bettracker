import { lazy, type ComponentType, type LazyExoticComponent } from 'react'

/**
 * React.lazy for a part that is loaded ahead of its first use: once its file
 * is here it renders at once, in the same frame. Plain lazy() waits a turn
 * even then, and that gap is a tap on nothing: the + button has gone, the
 * sheet isn't there yet, and a second tap lands on the row behind it.
 */
// The component's own props, whatever they are, as React.lazy has it.
export function lazyPart<T extends ComponentType<any>>(load: () => Promise<{ default: T }>): { Part: LazyExoticComponent<T>; preload: () => void } {
  let loaded: { default: T } | null = null
  const get = (): Promise<{ default: T }> => load().then((m) => (loaded = m))
  return {
    // A thenable that answers on the spot is all lazy() needs to skip the wait.
    Part: lazy(() => (loaded === null ? get() : ({ then: (done: (m: { default: T }) => void) => done(loaded as { default: T }) } as unknown as Promise<{ default: T }>))),
    // One that doesn't load now is asked for again when it is needed, and says so then (LoadBoundary).
    preload: () => void get().catch(() => undefined)
  }
}
