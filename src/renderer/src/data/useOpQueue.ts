import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { drainOutbox, type DrainHooks, type DrainResult } from './drain'
import { enqueueOp, generationStart, headAsSent, insertStamp, keepRefused, markHeadSent, requeueRefused, type PendingOp, type Refused } from './offline'
import { batchOf, freshImports, type BatchEvent } from './imports'
import { queueStore, withLock } from './store'

export interface OpQueueOptions<I> {
  userId: string | null
  /** Names the locks: 'bets' or 'moves'. */
  name: string
  /** The storage keys other windows change, watched to stay in step with them. */
  keys: (userId: string) => { queue: string; refused: string }
  read: (userId: string) => PendingOp<I>[]
  save: (userId: string, queue: readonly PendingOp<I>[]) => void
  readRefused: (userId: string) => Refused<I>[]
  saveRefused: (userId: string, list: readonly Refused<I>[]) => void
  /** The server refused a change for good; it is kept in `refused`. */
  onRefused: (err: unknown) => void
  /**
   * Ops of a batch refused for good (told before they leave the queue, so a
   * reload in between tells it again, never loses it), or sent again from the
   * refused list.
   */
  onBatchOps?: (kind: 'rejected' | 'requeued', ops: readonly PendingOp<I>[], reason?: string) => Promise<void>
  newId: () => string
}

export interface OpQueue<I> {
  /** The queue as this window knows it (see store.ts), for rendering. */
  outbox: PendingOp<I>[]
  outboxRef: { readonly current: PendingOp<I>[] }
  /** Storage refused the queue: it is only in this window until it syncs or storage takes it. */
  held: boolean
  /** Changes the server refused for good, kept to send again or let go. */
  refused: Refused<I>[]
  /** Storage refused that list: it is only in this window until storage takes it. */
  refusedHeld: boolean
  /**
   * A change the server refused for good could not be set apart for lack of
   * room: it stays in the queue, which waits, until saveAgain finds room.
   */
  refusalBlocked: boolean
  /** Queue ops (see enqueueOp). Resolves with whether storage holds them. */
  enqueue: (ops: readonly PendingOp<I>[]) => Promise<boolean>
  /**
   * Queue ops unless `already` says the queue holds them, decided on the
   * queue as it is under the lock (another window may have queued them).
   * Resolves with whether storage holds the queue, and whether they were queued now.
   */
  enqueueIf: (already: (q: readonly PendingOp<I>[]) => boolean, ops: readonly PendingOp<I>[]) => Promise<{ saved: boolean; queued: boolean }>
  /** Queue ops, and say what the queue was just before (as stored then, under the lock): what they were queued onto. */
  enqueueSeen: (ops: readonly PendingOp<I>[]) => Promise<{ saved: boolean; before: PendingOp<I>[] }>
  /** The queue as stored, read under its lock. */
  fresh: () => Promise<PendingOp<I>[]>
  /** Send the queue, holding the lock that lets one window at a time do it. Null with no user. */
  drain: <R>(hooks: Pick<DrainHooks<I, R>, 'send' | 'applied'>) => Promise<DrainResult | null>
  /** Put the refused changes back in the queue, to be sent again. */
  retryRefused: () => Promise<boolean>
  /** Let the refused changes go. */
  discardRefused: () => Promise<void>
  /** Let go the refused adds of a batch (it was undone: sending them again would put back what the Undo took out). */
  discardBatchRefused: (batch: string) => Promise<void>
  /** Try storage again for a held queue and refused list (after room was made), and a refusal that found no room. */
  saveAgain: () => Promise<boolean>
}

/** A batch's rows still to reach the server: its adds (an import's rows not yet confirmed), and its Undo's removals. */
export interface BatchQueued {
  adds: number
  removals: number
}

/** What each batch still has in a queue (see BatchQueued). */
export function queuedByBatch<I>(outbox: readonly PendingOp<I>[]): Map<string, BatchQueued> {
  const out = new Map<string, BatchQueued>()
  for (const op of outbox) {
    const of = batchOf(op)
    if (!of) continue
    const cur = out.get(of.batch) ?? { adds: 0, removals: 0 }
    if (of.undo) out.set(of.batch, { ...cur, removals: cur.removals + 1 })
    else out.set(of.batch, { ...cur, adds: cur.adds + (op.kind === 'bulk-add' ? op.entries.length - (op.done ?? 0) : 1) })
  }
  return out
}

/** Whether the queue holds adds of `batch` sent with `stamp` (that generation of it). */
export function addsQueued<I>(queue: readonly PendingOp<I>[], batch: string, stamp: string): boolean {
  return queue.some((o) => (o.kind === 'bulk-add' || o.kind === 'add') && (batchOf(o)?.batch ?? '') === batch && (o.queuedAt === stamp || insertStamp(o) === stamp))
}

/** Whether the queue holds the removal of each target by `batch`'s Undo (asked about its stamp). */
export function removalsQueued<I>(queue: readonly PendingOp<I>[], batch: string, targets: readonly { id: string; stamp: string }[]): boolean {
  return targets.every(({ id, stamp }) => queue.some((o) => o.kind === 'delete' && o.id === id && o.batch === batch && o.ifStamp === stamp))
}

/**
 * What queueing an Undo's delete did, on the queue it was queued onto: it is
 * in the queue (the server answers: null); it cancelled the batch's own add
 * of that generation, which had not gone out (removed: the row never reaches
 * the server); or it was left out, because a change queued since for the row
 * keeps it (kept). See enqueueOp.
 */
export function undoQueued<I>(before: readonly PendingOp<I>[], op: Extract<PendingOp<I>, { kind: 'delete' }>): { removed: boolean } | null {
  const after = enqueueOp(before, op)
  if (after.some((o) => o.opId === op.opId)) return null
  const stamp = op.ifStamp ?? ''
  const from = generationStart(before, op.id, stamp, op.batch)
  const own = (o: PendingOp<I>): boolean => o.kind === 'add' && o.id === op.id && !o.sent && o.queuedAt === stamp && insertStamp(o) === stamp
  return { removed: before.slice(from).some(own) && !after.some(own) }
}

/**
 * An Undo's deletes that never needed the server (see undoQueued), told to
 * the batch now, as the server's answer is for the rest. `before` is the
 * queue the deletes were queued onto, in order.
 */
export async function settledHere<I>(
  before: readonly PendingOp<I>[],
  targets: readonly { id: string; stamp: string }[],
  batch: string,
  table: 'bets' | 'moves',
  tell: (e: BatchEvent) => Promise<void>
): Promise<void> {
  let q: PendingOp<I>[] = [...before]
  let n = 0
  for (const { id, stamp } of targets) {
    const op = { opId: `settled-${n++}`, kind: 'delete', id, ifStamp: stamp, batch } as Extract<PendingOp<I>, { kind: 'delete' }>
    const r = undoQueued(q, op)
    q = enqueueOp(q, op)
    if (r) await tell({ kind: 'undo', batch, table, stamp, id, removed: r.removed })
  }
}

/** The batches with a change the server refused for good. */
export function refusedBatches<I>(list: readonly Refused<I>[]): Set<string> {
  const out = new Set<string>()
  for (const r of list) for (const op of r.ops) {
    const batch = op.kind === 'bulk-add' ? (op.batch ?? op.opId) : op.kind === 'update' ? undefined : op.batch
    if (batch) out.add(batch)
  }
  return out
}

const sameRefused = <I>(a: Refused<I>, b: Refused<I>): boolean => a.at === b.at && a.ops[0]?.opId === b.ops[0]?.opId

/** Takes these entries off the refused list, by identity: replayed later (see store.ts), it takes no others. */
/**
 * A refused change that is only adds of batches since undone: sent again, it
 * would put back what the Undo took out (with no Undo left to offer). A change
 * with anything else in it stays theirs to send: an edit of the user's, also
 * one folded into the add itself (`editedAt`; a restored expense has one from
 * the start, and `keep` until the user edits it).
 */
export function onlyUndoneAdds<I>(ops: readonly PendingOp<I>[], undone: (batch: string) => boolean): boolean {
  return (
    ops.length > 0 &&
    ops.every((op) => {
      const of = batchOf(op)
      const editedByUser = op.kind === 'add' && op.editedAt !== undefined && op.keep !== true
      return of !== null && !of.undo && undone(of.batch) && !editedByUser
    })
  )
}

/** The batches of this user's history that are undone. */
async function undoneBatches(userId: string | null): Promise<Set<string>> {
  if (!userId) return new Set()
  try {
    return new Set((await freshImports(userId)).filter((b) => b.undone).map((b) => b.id))
  } catch {
    return new Set()
  }
}

const without =
  <I>(entries: readonly Refused<I>[]) =>
  (list: Refused<I>[]): Refused<I>[] =>
    list.filter((r) => !entries.some((e) => sameRefused(e, r)))

/** Refused entries sent again while the queue was only in this window, and what of theirs is queued: their bets, and their imports by op. */
interface Resent<I> {
  entries: Refused<I>[]
  bets: Set<string>
  imports: Set<string>
}

const resentOf = <I>(entries: Refused<I>[], stories: readonly (readonly PendingOp<I>[])[]): Resent<I> => ({
  entries,
  bets: new Set(stories.flat().flatMap((op) => (op.kind === 'bulk-add' ? [] : [op.id]))),
  imports: new Set(stories.flat().flatMap((op) => (op.kind === 'bulk-add' ? [op.opId] : [])))
})

/** Whether the queue still holds something these entries were sent again as. */
const stillQueued = <I>(x: Resent<I>, queue: readonly PendingOp<I>[]): boolean =>
  queue.some((op) => (op.kind === 'bulk-add' ? x.imports.has(op.opId) : x.bets.has(op.id)))

/**
 * A queue of ops (the bets', or the deposits and withdrawals') kept in
 * storage and shared by every window of the app:
 *  - it changes only by read-modify-write under a lock that spans windows,
 *    so a window never writes back a stale copy over another's changes;
 *  - one window at a time sends it, under a second lock, reading it from
 *    storage before every op;
 *  - a change made in another window shows here through the storage event;
 *  - when storage refuses it, this window holds it (`held`) and says so;
 *  - changes the server refuses for good are kept apart (`refused`).
 */
export function useOpQueue<I>(o: OpQueueOptions<I>): OpQueue<I> {
  const { userId, name } = o
  const optsRef = useRef(o)
  optsRef.current = o
  const [outbox, setOutboxState] = useState<PendingOp<I>[]>([])
  const [held, setHeld] = useState(false)
  const [refused, setRefusedState] = useState<Refused<I>[]>([])
  const [refusedHeld, setRefusedHeld] = useState(false)
  // The server refused a change for good and storage had no room to set it
  // apart: it waits at the head of the queue, and so does the rest.
  const [refusalBlocked, setRefusalBlocked] = useState(false)
  const outboxRef = useRef<PendingOp<I>[]>([])
  // The user this render is for: a drain of an earlier one may still end, and
  // its queue must not show as this user's (see useBetSync).
  const userRef = useRef(userId)
  userRef.current = userId
  // Refused entries sent again while storage refused the queue: what they were
  // sent again as is only in this window, so they stay on the stored list (not
  // shown) until the queue is stored, or until that has left it: sent, or
  // refused again into entries of its own. A window closed meanwhile loses the
  // copies, never the entries.
  const resentRef = useRef<Resent<I>[]>([])

  // The callbacks in `o` are module functions: the stores depend on the user alone.
  const stores = useMemo(() => {
    if (!userId) return null
    const opts = optsRef.current
    return {
      queue: queueStore<PendingOp<I>[]>({
        lock: `bettracker:queue:${name}:${userId}`,
        load: () => opts.read(userId),
        save: (q) => opts.save(userId, q)
      }),
      refused: queueStore<Refused<I>[]>({
        lock: `bettracker:refused:${name}:${userId}`,
        load: () => opts.readRefused(userId),
        save: (list) => opts.saveRefused(userId, list)
      })
    }
  }, [userId, name])

  const mirror = useCallback(
    (q: PendingOp<I>[]) => {
      if (userRef.current !== userId) return
      outboxRef.current = q
      setOutboxState(q)
      setHeld(stores?.queue.held ?? false)
    },
    [userId, stores]
  )
  const showRefused = useCallback(
    (list: Refused<I>[]) => {
      if (userRef.current !== userId) return
      setRefusedState(list.filter((r) => !resentRef.current.some((x) => x.entries.some((e) => sameRefused(e, r)))))
      setRefusedHeld(stores?.refused.held ?? false)
    },
    [userId, stores]
  )

  // Boot: the stored queue at once, for instant paint. Its head may have gone
  // out with its answer lost (see headAsSent); storage says so too, so no
  // window folds an edit into it.
  useEffect(() => {
    outboxRef.current = []
    setOutboxState([])
    setHeld(false)
    setRefusedState([])
    setRefusedHeld(false)
    setRefusalBlocked(false)
    resentRef.current = []
    if (!userId || !stores) return
    const stored = optsRef.current.read(userId)
    const boot = headAsSent(stored)
    outboxRef.current = boot
    setOutboxState(boot)
    setRefusedState(optsRef.current.readRefused(userId))
    if (stored.length > 0 && !stored[0].sent) void stores.queue.update(markHeadSent<PendingOp<I>>()).then((r) => mirror(r.value))
  }, [userId, stores, mirror])

  // Another window changed the queue, or the refused list.
  useEffect(() => {
    if (!userId || !stores) return
    const keys = optsRef.current.keys(userId)
    const onStorage = (e: StorageEvent): void => {
      if (e.key !== null && e.key !== keys.queue && e.key !== keys.refused) return
      if (!stores.queue.held) mirror(stores.queue.read())
      if (!stores.refused.held) showRefused(stores.refused.read())
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [userId, stores, mirror, showRefused])

  const update = useCallback(
    async (fn: (q: PendingOp<I>[]) => PendingOp<I>[]) => {
      if (!stores) return { value: outboxRef.current, saved: false }
      const r = await stores.queue.update(fn)
      mirror(r.value)
      // Entries sent again from this window alone (see resentRef) leave the list once that is safe.
      const settled = resentRef.current.filter((x) => r.saved || !stillQueued(x, r.value))
      if (settled.length > 0) {
        resentRef.current = resentRef.current.filter((x) => !settled.includes(x))
        showRefused((await stores.refused.update(without(settled.flatMap((x) => x.entries)))).value)
      }
      return r
    },
    [stores, mirror, showRefused]
  )

  const enqueue = useCallback(
    async (ops: readonly PendingOp<I>[]): Promise<boolean> => {
      if (ops.length === 0) return true
      return (await update((q) => ops.reduce((acc, op) => enqueueOp<I>(acc, op), q))).saved
    },
    [update]
  )

  const enqueueIf = useCallback(
    async (already: (q: readonly PendingOp<I>[]) => boolean, ops: readonly PendingOp<I>[]): Promise<{ saved: boolean; queued: boolean }> => {
      if (ops.length === 0) return { saved: true, queued: false }
      // Decided once, on the queue as stored then: a replay (see store.ts) gives the same answer.
      let decided: boolean | null = null
      const r = await update((q) => {
        if (decided === null) decided = !already(q)
        return decided ? ops.reduce((acc, op) => enqueueOp<I>(acc, op), q) : q
      })
      return { saved: r.saved, queued: decided === true }
    },
    [update]
  )

  const enqueueSeen = useCallback(
    async (ops: readonly PendingOp<I>[]): Promise<{ saved: boolean; before: PendingOp<I>[] }> => {
      // As stored when they were queued onto it (decided once: a replay gives the same).
      let before: PendingOp<I>[] | null = null
      const r = await update((q) => {
        before ??= [...q]
        return ops.reduce((acc, op) => enqueueOp<I>(acc, op), q)
      })
      return { saved: r.saved, before: before ?? [] }
    },
    [update]
  )

  const fresh = useCallback(async (): Promise<PendingOp<I>[]> => (stores ? stores.queue.fresh() : outboxRef.current), [stores])

  const drain = useCallback(
    async <R>(hooks: Pick<DrainHooks<I, R>, 'send' | 'applied'>): Promise<DrainResult | null> => {
      if (!userId || !stores) return null
      return withLock(`bettracker:drain:${name}:${userId}`, () =>
        drainOutbox<I, R>({
          outbox: () => stores.queue.fresh(),
          update: async (fn) => (await update(fn)).value,
          send: hooks.send,
          applied: hooks.applied,
          rejected: async (ops, err, revised) => {
            const reason = err instanceof Error ? err.message : String(err)
            const at = new Date().toISOString()
            // The batches hear it first: told again after a reload, never lost.
            if (userRef.current === userId) {
              try {
                await optsRef.current.onBatchOps?.('rejected', ops, reason)
              } catch {
                // The history is not in the way of the queue.
              }
            }
            // Adds of a batch undone meanwhile (an Undo queued behind them):
            // let go, never kept to be sent again (see onlyUndoneAdds).
            const undone = await undoneBatches(userId)
            if (onlyUndoneAdds(ops, (b) => undone.has(b))) return true
            // Stored, or not made: never kept in this window alone, since the
            // queue lets it go only once it is stored (see drainOutbox).
            const r = await stores.refused.update((list) => keepRefused(list, ops, reason, at, revised), { hold: false })
            showRefused(r.value)
            if (!r.saved) {
              if (userRef.current === userId) setRefusalBlocked(true)
              return false
            }
            if (!revised && userRef.current === userId) optsRef.current.onRefused(err)
            return true
          }
        })
      )
    },
    [userId, name, stores, update, showRefused]
  )

  /** The stored refused list, but for the entries this window has sent again (see resentRef). */
  const shownRefused = useCallback(async (): Promise<Refused<I>[]> => {
    if (!stores) return []
    return (await stores.refused.fresh()).filter((r) => !resentRef.current.some((x) => x.entries.some((e) => sameRefused(e, r))))
  }, [stores])

  const retryRefused = useCallback(async (): Promise<boolean> => {
    if (!stores) return false
    // Queued first, then taken off the list: a window closed in between
    // leaves them in both (sent twice at worst), never in neither. As new
    // changes, with ids given once here (the queue change may be replayed,
    // see store.ts), never over what was queued since (see requeueRefused).
    const shown = await shownRefused()
    // Adds of batches undone since they were refused: let go, not sent (see onlyUndoneAdds).
    const undone = await undoneBatches(userId)
    const letGo = shown.filter((x) => onlyUndoneAdds(x.ops, (b) => undone.has(b)))
    if (letGo.length > 0) showRefused((await stores.refused.update(without(letGo))).value)
    const entries = shown.filter((x) => !letGo.includes(x))
    if (entries.length === 0) return true
    const stories = entries.map((x) => x.ops.map((op) => ({ ...op, opId: optsRef.current.newId(), sent: undefined, sentBy: undefined }) as PendingOp<I>))
    const r = await update((q) => requeueRefused<I>(q, stories))
    const resent = resentOf(entries, stories)
    if (!r.saved && stillQueued(resent, r.value)) {
      // Queued only in this window (storage full): off the notice, but kept
      // on the stored list until that is safe (see resentRef).
      resentRef.current = [...resentRef.current, resent]
      showRefused(stores.refused.read())
      try {
        await optsRef.current.onBatchOps?.('requeued', stories.flat())
      } catch {
        // The history is not in the way of the queue.
      }
      return false
    }
    showRefused((await stores.refused.update(without(entries))).value)
    try {
      await optsRef.current.onBatchOps?.('requeued', stories.flat())
    } catch {
      // as above
    }
    return true
  }, [stores, update, showRefused, shownRefused, userId])

  const discardRefused = useCallback(async (): Promise<void> => {
    if (!stores) return
    // Only what the notice shows: what was sent again is on its way.
    const r = await stores.refused.update(without(await shownRefused()))
    showRefused(r.value)
  }, [stores, showRefused, shownRefused])

  const discardBatchRefused = useCallback(
    async (batch: string): Promise<void> => {
      if (!stores) return
      const r = await stores.refused.update((list) => list.filter((x) => !onlyUndoneAdds(x.ops, (b) => b === batch)))
      showRefused(r.value)
    },
    [stores, showRefused]
  )

  const saveAgain = useCallback(async (): Promise<boolean> => {
    // The next drain tries to set the refused change apart again.
    setRefusalBlocked(false)
    const saved = (await update((q) => q)).saved
    if (!stores?.refused.held) return saved
    const r = await stores.refused.update((list) => list)
    showRefused(r.value)
    return saved && r.saved
  }, [update, stores, showRefused])

  return { outbox, outboxRef, held, refused, refusedHeld, refusalBlocked, enqueue, enqueueIf, enqueueSeen, fresh, drain, retryRefused, discardRefused, discardBatchRefused, saveAgain }
}
