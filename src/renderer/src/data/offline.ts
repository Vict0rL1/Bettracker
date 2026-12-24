import { DEFAULT_SETTINGS, isBetStatus, statusForAmount, type BankrollMove, type Bet, type BetInput, type BetStatus, type MoveInput, type Settings, type SettingsPatch } from '../../../shared/types'
import { isValidDate } from '../lib/validate'
import { removeDurable, writeDurable, writeExpendable } from './store'

/**
 * Device-local persistence for offline support.
 *
 * Two things are stored per user:
 *  - a cache of the last-known server rows, so the app opens instantly (and
 *    works read-only) without a connection;
 *  - an outbox of pending mutations made while offline, replayed in order
 *    once the connection returns.
 *
 * Bet ids are client-generated UUIDs, so an optimistic row keeps the same id
 * after it syncs and a retried insert can be recognized as a duplicate instead
 * of creating a second row.
 *
 * The caches can be fetched again, so failing to store one is ignored; the
 * queues exist nowhere else, so failing to store one throws (see store.ts).
 */

/**
 * `sent` marks an op whose request has gone out at least once. Whether that
 * request failed or not, it may have reached the server, so the op is never
 * rewritten or cancelled from then on (see enqueueOp). `sentBy` names the
 * attempt that marked it, so that attempt alone takes the mark back (see
 * drainOutbox); a version from before has none.
 */
export type PendingOp<I = BetInput> = (
  /**
   * `editedAt`, when present, is the last edit folded into a not-yet-sent add.
   * `batch` names the import or restore it belongs to (see data/imports.ts),
   * which hears what the server made of it. `keep`: a row put back from a
   * backup; one the server has already (added or edited on another device,
   * and not known here yet) stays as it is there (see rowTable's add).
   */
  | { opId: string; kind: 'add'; id: string; input: I; queuedAt: string; editedAt?: string; batch?: string; keep?: true; sent?: true }
  /**
   * `editedAt` is when the user made the edit — the conflict key, see data/bets.ts.
   * `legacy` marks an edit queued by a version from before migration 003: its
   * input only has the fields that version knew, and it is sent the way that
   * version sent it (see loadOutbox).
   */
  | { opId: string; kind: 'update'; id: string; input: I; editedAt: string; legacy?: true; sent?: true }
  /**
   * `ifStamp`: the Undo of an import or restore. It removes the row only if
   * the server's `updated_at` is exactly that: the stamp the batch wrote, so
   * a row the batch did not make (one that was there already, or another
   * device's) or one edited since is never removed (see deleteBet). `batch`
   * names the batch being undone.
   */
  | { opId: string; kind: 'delete'; id: string; ifStamp?: string; batch?: string; sent?: true }
  /**
   * A CSV import or a restored backup: many rows in one op so it syncs as a
   * few chunked requests. `done` counts the leading entries the server has
   * confirmed, so a retry after an interruption sends only the rest (see
   * addBets). `batch` as for an add.
   */
  | { opId: string; kind: 'bulk-add'; entries: { id: string; input: I }[]; queuedAt: string; done?: number; batch?: string; sent?: true }
) & { sentBy?: string }

/**
 * A queued deposit or withdrawal: the same op shapes and rules as bets. Only
 * add, update and delete are ever built for moves (no import, no legacy).
 */
export type MoveOp = PendingOp<MoveInput>

/**
 * The time an insert writes as `updated_at`: when its content was last set on
 * the device (the add itself, or the last edit folded into it). Device time,
 * like every edit's, so the conflict check compares like with like.
 */
export const insertStamp = <I>(op: Extract<PendingOp<I>, { kind: 'add' | 'bulk-add' }>): string =>
  op.kind === 'add' ? (op.editedAt ?? op.queuedAt) : op.queuedAt

/**
 * Whether two `updated_at` values are the same moment. The server writes them
 * back in its own format ("…+00:00", microseconds), the device in ISO ("…Z").
 */
export function sameStamp(a: string | null | undefined, b: string | null | undefined): boolean {
  if (!a || !b) return false
  const x = Date.parse(a)
  return Number.isFinite(x) && x === Date.parse(b)
}

/**
 * A stamp for a re-add (an Undo of a delete): now, or just after the newest
 * of the rows it brings back when a clock has run ahead. The server keeps a
 * deleted row's last stamp (migration 007) and takes no insert of that id
 * that is not newer: an old insert sent again after its answer was lost must
 * not bring a deleted row back, but an Undo must.
 */
export function readdStamp(rows: readonly { updatedAt: string }[], now: Date = new Date()): string {
  const newest = rows.reduce((max, r) => Math.max(max, Date.parse(r.updatedAt) || 0), 0)
  return new Date(Math.max(now.getTime(), newest + 1)).toISOString()
}

export interface OfflineUser {
  id: string
  email: string | null
}

/** Users signed out on this device (see clearUserData), until they sign in again here. */
const signedOut = new Set<string>()
export const markSignedIn = (userId: string): void => void signedOut.delete(userId)

/** The user another window has just signed out (it removed the last user, see clearUserData), if this storage event says so. */
export function signedOutElsewhere(e: Pick<StorageEvent, 'key' | 'newValue' | 'oldValue'>): string | null {
  if (e.key !== LAST_USER_KEY || e.newValue !== null || !e.oldValue) return null
  try {
    const gone = JSON.parse(e.oldValue) as Partial<OfflineUser>
    return typeof gone.id === 'string' ? gone.id : null
  } catch {
    // not a user this app stored
    return null
  }
}
// Signed out in another window: a sync of theirs still out in this one must
// not write their copy back either (and the window leaves the account, see
// AuthProvider).
if (typeof window !== 'undefined') {
  window.addEventListener('storage', (e) => {
    const gone = signedOutElsewhere(e)
    if (gone) signedOut.add(gone)
  })
}
/** Store something of `userId`'s, unless they have signed out in this window since. */
/** Whether this user's data may still be written on this device (not signed out). */
export const writable = (userId: string): boolean => !signedOut.has(userId)

const forUser = (userId: string, write: () => void): void => {
  if (!signedOut.has(userId)) write()
}

const cacheKey = (userId: string): string => `bettracker:cache:${userId}`
const outboxKey = (userId: string): string => `bettracker:outbox:${userId}`
const settingsKey = (userId: string): string => `bettracker:settings:${userId}`
const settingsOutboxKey = (userId: string): string => `bettracker:settings-outbox:${userId}`
const movesKey = (userId: string): string => `bettracker:moves:${userId}`
const movesOutboxKey = (userId: string): string => `bettracker:moves-outbox:${userId}`
const refusedKey = (userId: string): string => `bettracker:refused:${userId}`
const movesRefusedKey = (userId: string): string => `bettracker:moves-refused:${userId}`
const LAST_USER_KEY = 'bettracker:last-user'
/** An unfinished form (see data/drafts.ts): the quick add, or the day's form. */
export const draftKey = (userId: string, slot: 'quick' | 'day'): string => `bettracker:draft-${slot}:${userId}`
/** The casino balance last typed per site, for the quick add's Balance mode (see data/casinoBalance.ts). */
export const casinoBalanceKey = (userId: string): string => `bettracker:casino-balance:${userId}`
/** The imports made on this device, for their Undo (see data/imports.ts). */
export const importsKey = (userId: string): string => `bettracker:imports:${userId}`
/** Changes the server confirmed lately, for reads in other windows to lay over what they got (see data/confirmed.ts). */
export const confirmedKey = (userId: string, name: string): string => `bettracker:confirmed-${name}:${userId}`
/** The simple user-owned tables synced by useRowSync (see data/rowTable.ts). */
export const ROW_TABLE_NAMES = ['expenses', 'expense-cards', 'expense-budgets'] as const
export type RowTableName = (typeof ROW_TABLE_NAMES)[number]
/** A row table's cache, queue and refused list. The colon after the name keeps "-outbox"/"-refused" out of EXPENDABLE (store.ts). */
export const rowKeys = (userId: string, name: RowTableName) => ({
  cache: `bettracker:${name}:${userId}`,
  outbox: `bettracker:${name}-outbox:${userId}`,
  refused: `bettracker:${name}-refused:${userId}`
})
/** The card and category the expense sheet last used on this device (see data/expenseLast.ts). */
export const expenseLastKey = (userId: string): string => `bettracker:expense-last:${userId}`
/** This database was seen to have migration 010 (see data/migration010.ts). */
export const db010Key = (userId: string): string => `bettracker:db010:${userId}`
/** The repeating expenses put off with "Not now" this month on this device (see data/repeatLater.ts). */
export const repeatLaterKey = (userId: string): string => `bettracker:repeat-later:${userId}`
/** Settings edits on their way into the queue, one list per window (see useSettings). */
export const settingsJournalPrefix = (userId: string): string => `bettracker:settings-journal:${userId}:`

/** The storage keys of a user's queues, which other windows watch for (see the hooks' storage listeners). */
export const queueKeys = (userId: string) => ({
  outbox: outboxKey(userId),
  moves: movesOutboxKey(userId),
  settings: settingsOutboxKey(userId),
  refused: refusedKey(userId),
  movesRefused: movesRefusedKey(userId),
  cache: cacheKey(userId),
  movesCache: movesKey(userId),
  settingsCache: settingsKey(userId),
  // The row tables (useRowSync reads rowKeys itself; listed so every queue key is in one place).
  expenses: rowKeys(userId, 'expenses').outbox,
  expensesRefused: rowKeys(userId, 'expenses').refused,
  expensesCache: rowKeys(userId, 'expenses').cache,
  expenseCards: rowKeys(userId, 'expense-cards').outbox,
  expenseCardsRefused: rowKeys(userId, 'expense-cards').refused,
  expenseCardsCache: rowKeys(userId, 'expense-cards').cache,
  expenseBudgets: rowKeys(userId, 'expense-budgets').outbox,
  expenseBudgetsRefused: rowKeys(userId, 'expense-budgets').refused,
  expenseBudgetsCache: rowKeys(userId, 'expense-budgets').cache
})

export function readJson<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key)
    return raw ? (JSON.parse(raw) as T) : null
  } catch {
    return null
  }
}

const finiteOrNull = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null)

/**
 * Bring a cached row up to the current shape. A cache written by an older
 * version has no stake/tag/odds/status fields; without this they'd read as
 * `undefined`, which is neither "no stake" nor a number and would poison ROI
 * with NaN. A row with no status gets the one its amount implies — the same
 * rule the 003 migration used — and a row with no amount at all is pending.
 */
export function hydrateBet(raw: Partial<Bet> & { id: string; date: string }): Bet {
  const amount = finiteOrNull(raw.amount)
  const status = isBetStatus(raw.status) ? raw.status : amount === null ? 'pending' : statusForAmount(amount)
  return {
    id: raw.id,
    date: raw.date,
    amount: status === 'pending' ? null : (amount ?? 0),
    stake: finiteOrNull(raw.stake),
    odds: finiteOrNull(raw.odds),
    closingOdds: finiteOrNull(raw.closingOdds),
    status,
    note: raw.note ?? '',
    sport: raw.sport ?? '',
    book: raw.book ?? '',
    betType: raw.betType ?? '',
    createdAt: raw.createdAt ?? '',
    updatedAt: raw.updatedAt ?? ''
  }
}

export function loadCache(userId: string): Bet[] | null {
  const raw = readJson<(Partial<Bet> & { id: string; date: string })[]>(cacheKey(userId))
  return raw === null ? null : raw.map(hydrateBet)
}

export const saveCache = (userId: string, bets: readonly Bet[]): void => forUser(userId, () => writeExpendable(cacheKey(userId), bets))

/**
 * The queue as stored. One written by a version from before migration 003
 * has edits without `editedAt`, whose input only carries the fields that
 * version knew (date, amount, note, and from 002 stake and tags). Sent as a
 * full edit, it would blank odds, closing odds and whatever else it lacks,
 * and its $0 for a pending bet (that version shows one as $0) would settle it
 * as a push; sent with no edit time, the conflict check would refuse it. So
 * it is marked `legacy` and stamped with the moment the queue is loaded, and
 * goes out the way that version sent it: its own fields, no status (see
 * updateBetLegacy), which the 003 trigger treats like any write from it.
 */
export function loadOutbox(userId: string, loadedAt: string = new Date().toISOString()): PendingOp[] {
  return headAsSent(readOutbox(userId, loadedAt))
}

/** The queue exactly as stored (legacy edits stamped, see loadOutbox), for a change made under its lock. */
export function readOutbox(userId: string, loadedAt: string = new Date().toISOString()): PendingOp[] {
  const ops = readJson<PendingOp[]>(outboxKey(userId)) ?? []
  return ops.map((op) => (op.kind === 'update' && typeof op.editedAt !== 'string' ? { ...op, editedAt: loadedAt, legacy: true as const } : op))
}

/**
 * The head of a stored queue may have gone out with its answer lost. This
 * version saves `sent` before a request leaves; one from before it did not,
 * and its queue looks the same (and a save can fail when storage is full).
 * So the head is taken as sent either way: never rewritten or cancelled, at
 * the cost of a request at most (an edit queued behind it instead of folded
 * in, a delete sent after it).
 */
export const headAsSent = <T extends { sent?: true }>(ops: readonly T[]): T[] =>
  ops.map((op, i) => (i === 0 && !op.sent ? { ...op, sent: true as const } : op))

/**
 * headAsSent as a change of the stored queue: the head is decided the first
 * time it runs, so replayed later (see store.ts) it marks that same op, not
 * whichever leads the queue by then.
 */
export function markHeadSent<T extends { opId: string; sent?: true }>(): (ops: T[]) => T[] {
  let head: string | null = null
  return (ops) => {
    head ??= ops[0]?.opId ?? ''
    return ops.map((op) => (op.opId === head && !op.sent ? { ...op, sent: true as const } : op))
  }
}

// Migration 006's rule: a free bet (stake 0) that lost nets 0 and stays lost.
const fitsStatus = (status: BetStatus, amount: number | null, stake: number | null): boolean =>
  status === 'pending'
    ? amount === null
    : amount !== null && (status === 'won' ? amount > 0 : status === 'lost' ? amount < 0 || (amount === 0 && stake === 0) : amount === 0)

/**
 * A legacy edit (see loadOutbox) laid over the row it edits, the way the
 * database applies it: only the fields it carries are written, and the
 * status follows migration 003's trigger — a pending bet sent back as $0
 * stays pending, a status the new amount no longer fits is worked out again.
 */
export function applyLegacyEdit(current: Bet, input: BetInput): Bet {
  let amount = typeof input.amount === 'number' ? input.amount : current.amount
  const stake = 'stake' in input ? (input.stake ?? null) : current.stake
  let status = current.status
  if (status === 'pending' && amount === 0) amount = null
  else if (!fitsStatus(status, amount, stake)) status = amount === null ? 'pending' : statusForAmount(amount)
  return {
    ...current,
    date: input.date,
    amount,
    status,
    ...('note' in input ? { note: input.note ?? '' } : {}),
    ...('stake' in input ? { stake: input.stake ?? null } : {}),
    ...('sport' in input ? { sport: input.sport ?? '' } : {}),
    ...('book' in input ? { book: input.book ?? '' } : {}),
    ...('betType' in input ? { betType: input.betType ?? '' } : {})
  }
}
/** Throws StorageWriteError when the queue can't be stored. */
export const saveOutbox = (userId: string, outbox: readonly PendingOp[]): void => forUser(userId, () => writeDurable(outboxKey(userId), outbox))

/** Settings are one row; the cache holds the last-known row and the outbox at most one pending patch. */
export const loadSettingsCache = (userId: string): Settings | null => {
  const raw = readJson<Partial<Settings>>(settingsKey(userId))
  return raw === null ? null : { ...DEFAULT_SETTINGS, ...raw }
}
export const saveSettingsCache = (userId: string, s: Settings): void => forUser(userId, () => writeExpendable(settingsKey(userId), s))

export interface PendingSettings {
  patch: SettingsPatch
  editedAt: string
  /** When each field was last set. A patch stored by an older version has none. */
  fieldEditedAt?: Partial<Record<keyof SettingsPatch, string>>
  /**
   * Fields that apply only where the server still holds this value (the
   * Undo of a restore putting a setting back: a change made since, here or
   * on another device, stays). See saveSettings. A later edit of a field
   * here drops its guard: the user's own choice applies as it is.
   */
  guard?: SettingsPatch
  /**
   * The operation each field's pending value comes from: a restore (its id)
   * or its Undo (`undo:<id>`, see data/imports.ts). The answer to that write
   * is that operation's to hear (see useSettings' settingsOutcomes); a field
   * the user set since has none.
   */
  fieldOrigin?: Partial<Record<keyof SettingsPatch, string>>
}
export const loadSettingsOutbox = (userId: string): PendingSettings | null => readJson<PendingSettings>(settingsOutboxKey(userId))
/** Throws StorageWriteError when the patch can't be stored. */
export const saveSettingsOutbox = (userId: string, p: PendingSettings | null): void =>
  forUser(userId, () => (p === null ? removeDurable(settingsOutboxKey(userId)) : writeDurable(settingsOutboxKey(userId), p)))

/**
 * A settings edit made at `editedAt`, merged into what is pending, field by
 * field: the newer edit of a field wins. Replayed later on a patch another
 * window stored since (see store.ts), an older edit made here does not undo
 * a newer one made there. A patch stored by an older version has no times
 * per field: its fields count as edited when the patch was.
 */
export function editSettings(current: PendingSettings | null, patch: SettingsPatch, editedAt: string, guard?: SettingsPatch, origin?: string): PendingSettings {
  const times = current?.fieldEditedAt as Record<string, string | undefined> | undefined
  const at = (k: string): string => (times ? (times[k] ?? '') : current && k in current.patch ? current.editedAt : '')
  const fresh = Object.entries(patch).filter(([k]) => at(k) <= editedAt)
  const guards: Record<string, unknown> = { ...(current?.guard ?? {}) }
  const origins: Record<string, string> = { ...((current?.fieldOrigin ?? {}) as Record<string, string>) }
  for (const [k] of fresh) {
    if (guard && k in guard) guards[k] = (guard as Record<string, unknown>)[k]
    else delete guards[k]
    if (origin) origins[k] = origin
    else delete origins[k]
  }
  return {
    patch: { ...(current?.patch ?? {}), ...Object.fromEntries(fresh) },
    editedAt: current && current.editedAt > editedAt ? current.editedAt : editedAt,
    fieldEditedAt: { ...(current?.fieldEditedAt ?? {}), ...Object.fromEntries(fresh.map(([k]) => [k, editedAt])) },
    ...(Object.keys(guards).length > 0 ? { guard: guards as SettingsPatch } : {}),
    ...(Object.keys(origins).length > 0 ? { fieldOrigin: origins as PendingSettings['fieldOrigin'] } : {})
  }
}

/** When a field of a pending patch was set (a patch from an older version: when the patch was). */
export const fieldTime = (p: PendingSettings, k: keyof SettingsPatch): string => p.fieldEditedAt?.[k] ?? p.editedAt

/**
 * The writes of operations (see fieldOrigin) that an edit at `editedAt`
 * replaces before they were sent: by origin and the time they were made, the
 * fields that will not be written by them. A later change won: theirs to hear.
 */
export function supersededBy(
  current: PendingSettings | null,
  patch: SettingsPatch,
  editedAt: string,
  origin?: string
): { origin: string; editedAt: string; fields: (keyof SettingsPatch)[] }[] {
  if (!current?.fieldOrigin) return []
  const out = new Map<string, { origin: string; editedAt: string; fields: (keyof SettingsPatch)[] }>()
  for (const k of Object.keys(patch) as (keyof SettingsPatch)[]) {
    const was = current.fieldOrigin[k]
    if (!was || was === origin || !(k in current.patch)) continue
    const at = fieldTime(current, k)
    if (at > editedAt) continue
    const key = `${was}|${at}`
    const cur = out.get(key) ?? { origin: was, editedAt: at, fields: [] }
    out.set(key, { ...cur, fields: [...cur.fields, k] })
  }
  return [...out.values()]
}

/** Whether a write of `origin` made at `editedAt` is pending still, in some field at least. */
export function pendingWrite(p: PendingSettings | null, origin: string, editedAt: string): boolean {
  if (!p?.fieldOrigin) return false
  return (Object.keys(p.patch) as (keyof SettingsPatch)[]).some((k) => p.fieldOrigin?.[k] === origin && fieldTime(p, k) === editedAt)
}

/**
 * What is left pending once `sent` has had its answer — saved, refused, or
 * beaten by a newer edit from another device: the edits made since it went
 * out. A field still at the value that went has had its answer and goes; a
 * field changed since stays, with the time of the newest edit. So does one
 * set again after it went, even to the same value: the answer may have gone
 * against it (a newer edit elsewhere), and this edit is newer still.
 */
export function afterSettingsAnswer(current: PendingSettings | null, sent: PendingSettings): PendingSettings | null {
  if (!current) return null
  const sentPatch = sent.patch as Record<string, unknown>
  const times = (current.fieldEditedAt ?? {}) as Record<string, string | undefined>
  const left = Object.fromEntries(
    Object.entries(current.patch).filter(([k, v]) => !(k in sentPatch) || !Object.is(sentPatch[k], v) || (times[k] ?? '') > sent.editedAt)
  )
  if (Object.keys(left).length === 0) return null
  const fieldEditedAt = current.fieldEditedAt ? { fieldEditedAt: Object.fromEntries(Object.entries(current.fieldEditedAt).filter(([k]) => k in left)) } : {}
  const guards = Object.entries(current.guard ?? {}).filter(([k]) => k in left)
  const origins = Object.entries(current.fieldOrigin ?? {}).filter(([k]) => k in left)
  return {
    patch: left as SettingsPatch,
    editedAt: current.editedAt,
    ...fieldEditedAt,
    ...(guards.length > 0 ? { guard: Object.fromEntries(guards) as SettingsPatch } : {}),
    ...(origins.length > 0 ? { fieldOrigin: Object.fromEntries(origins) as PendingSettings['fieldOrigin'] } : {})
  }
}

export const loadLastUser = (): OfflineUser | null => readJson<OfflineUser>(LAST_USER_KEY)
export const saveLastUser = (user: OfflineUser): void => writeExpendable(LAST_USER_KEY, user)

/**
 * Changes the server refused for good, kept apart from the queue so they
 * can't block it, until the user sends them again or lets them go. `ops` is
 * the refused op with the edits queued for a bet it never made.
 */
export interface Refused<I = BetInput> {
  ops: PendingOp<I>[]
  reason: string
  at: string
}
/**
 * The refused list with `ops` kept apart: one entry per refused op (the
 * first). `revised` (they changed before they left the queue, see
 * drainOutbox): its entry is written again, if it is still there; one sent
 * again or let go meanwhile does not come back.
 */
export function keepRefused<I>(list: readonly Refused<I>[], ops: PendingOp<I>[], reason: string, at: string, revised = false): Refused<I>[] {
  const first = ops[0]?.opId
  if (list.some((x) => x.ops[0]?.opId === first)) return list.map((x) => (x.ops[0]?.opId === first ? { ...x, ops } : x))
  return revised ? [...list] : [...list, { ops, reason, at }]
}
export const loadRefused = (userId: string): Refused[] => readJson<Refused[]>(refusedKey(userId)) ?? []
export const saveRefused = (userId: string, list: readonly Refused[]): void =>
  forUser(userId, () => (list.length === 0 ? removeDurable(refusedKey(userId)) : writeDurable(refusedKey(userId), list)))
export const loadMovesRefused = (userId: string): Refused<MoveInput>[] => readJson<Refused<MoveInput>[]>(movesRefusedKey(userId)) ?? []
export const saveMovesRefused = (userId: string, list: readonly Refused<MoveInput>[]): void =>
  forUser(userId, () => (list.length === 0 ? removeDurable(movesRefusedKey(userId)) : writeDurable(movesRefusedKey(userId), list)))

/**
 * Wipe everything this device knows about a user (used on sign-out). A sync
 * of theirs still out then would write some of it back when it ends: until
 * they sign in again (markSignedIn), nothing of theirs is stored.
 */
export function clearUserData(userId: string): void {
  signedOut.add(userId)
  try {
    localStorage.removeItem(cacheKey(userId))
    localStorage.removeItem(outboxKey(userId))
    localStorage.removeItem(settingsKey(userId))
    localStorage.removeItem(settingsOutboxKey(userId))
    localStorage.removeItem(movesKey(userId))
    localStorage.removeItem(movesOutboxKey(userId))
    localStorage.removeItem(refusedKey(userId))
    localStorage.removeItem(movesRefusedKey(userId))
    localStorage.removeItem(draftKey(userId, 'quick'))
    localStorage.removeItem(draftKey(userId, 'day'))
    localStorage.removeItem(casinoBalanceKey(userId))
    localStorage.removeItem(importsKey(userId))
    localStorage.removeItem(confirmedKey(userId, 'bets'))
    localStorage.removeItem(confirmedKey(userId, 'moves'))
    for (const name of ROW_TABLE_NAMES) {
      const k = rowKeys(userId, name)
      localStorage.removeItem(k.cache)
      localStorage.removeItem(k.outbox)
      localStorage.removeItem(k.refused)
      localStorage.removeItem(confirmedKey(userId, name))
    }
    localStorage.removeItem(expenseLastKey(userId))
    localStorage.removeItem(db010Key(userId))
    localStorage.removeItem(repeatLaterKey(userId))
    const journals: string[] = []
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i)
      if (k?.startsWith(settingsJournalPrefix(userId))) journals.push(k)
    }
    for (const k of journals) localStorage.removeItem(k)
    localStorage.removeItem(LAST_USER_KEY)
  } catch {
    // best effort
  }
}

const byDateThenCreated = (a: { date: string; createdAt: string; id: string }, b: { date: string; createdAt: string; id: string }): number => {
  if (a.date !== b.date) return a.date < b.date ? -1 : 1
  if (a.createdAt !== b.createdAt) return a.createdAt < b.createdAt ? -1 : 1
  return a.id < b.id ? -1 : 1
}

export const sortBets = (bets: readonly Bet[]): Bet[] => [...bets].sort(byDateThenCreated)

/** How many rows a pending op will write (used for the "queued" badge). */
export const opSize = <I>(op: PendingOp<I>): number => (op.kind === 'bulk-add' ? op.entries.length : 1)

/** The fields an input carries over onto a row, in the row's shape. */
function fieldsFrom(input: BetInput): Pick<Bet, 'date' | 'amount' | 'stake' | 'odds' | 'closingOdds' | 'status' | 'note' | 'sport' | 'book' | 'betType'> {
  const amount = input.amount ?? null
  const status = input.status ?? (amount === null ? 'pending' : statusForAmount(amount))
  return {
    date: input.date,
    amount: status === 'pending' ? null : amount,
    stake: input.stake ?? null,
    odds: input.odds ?? null,
    closingOdds: input.closingOdds ?? null,
    status,
    note: input.note ?? '',
    sport: input.sport ?? '',
    book: input.book ?? '',
    betType: input.betType ?? ''
  }
}

/** The optimistic row an add/bulk-add member renders as before it reaches the server. */
function optimisticRow(id: string, input: BetInput, queuedAt: string, updatedAt: string = queuedAt): Bet {
  return { id, ...fieldsFrom(input), createdAt: queuedAt, updatedAt }
}

/** What the UI shows: last-known server rows with pending local ops layered on top. */
export function applyOutbox(server: readonly Bet[], outbox: readonly PendingOp[]): Bet[] {
  const map = new Map(server.map((b) => [b.id, b]))
  for (const op of outbox) {
    if (op.kind === 'add') {
      map.set(op.id, optimisticRow(op.id, op.input, op.queuedAt, insertStamp(op)))
    } else if (op.kind === 'bulk-add') {
      // Only the rows the server has not confirmed yet show from the import,
      // and only where it has no row: a confirmed row is the server's (see
      // landImport), edited or deleted elsewhere since perhaps.
      for (const { id, input } of op.entries.slice(op.done ?? 0)) if (!map.has(id)) map.set(id, optimisticRow(id, input, op.queuedAt))
    } else if (op.kind === 'update') {
      const current = map.get(op.id)
      if (current && op.legacy) map.set(op.id, { ...applyLegacyEdit(current, op.input), updatedAt: op.editedAt })
      else if (current) map.set(op.id, { ...current, ...fieldsFrom(op.input), updatedAt: op.editedAt })
    } else if (removes(map.get(op.id), op)) {
      map.delete(op.id)
    }
  }
  return sortBets([...map.values()])
}

/**
 * Whether a delete takes `row` away: always, unless it is an Undo's, which
 * takes only the row its batch wrote and nobody changed since (see ifStamp).
 */
export function removes(row: { updatedAt: string } | undefined, op: Extract<PendingOp<unknown>, { kind: 'delete' }>): boolean {
  return !op.ifStamp || (row !== undefined && sameStamp(row.updatedAt, op.ifStamp))
}

/**
 * Queue a mutation, collapsing redundant work:
 *  - editing a not-yet-synced add rewrites that add in place;
 *  - repeated edits of one bet keep a single update op, stamped with the
 *    latest edit time;
 *  - deleting a not-yet-synced add cancels it entirely (the server never
 *    hears about it); deleting a synced bet drops its pending edits.
 *
 * Only ops that have not been sent are collapsed. A `sent` op (its request
 * went out, whether it answered or not) may already be on the server, so it
 * is never rewritten or cancelled: an edit queues behind it, and a delete of
 * its bet is queued even when the op is the add. An edit folds into the last
 * op queued for its bet, never an earlier one, so the newest state is always
 * what is sent last.
 *
 * Rows inside a pending bulk-add are deliberately left alone: the import is
 * replayed as-is and the later edit/delete op applies on top, which costs one
 * extra request but keeps the import an all-or-nothing unit.
 */
export function enqueueOp<I = BetInput>(outbox: readonly PendingOp<I>[], op: PendingOp<I>): PendingOp<I>[] {
  const forBet = (o: PendingOp<I>, id: string): boolean => o.kind !== 'bulk-add' && o.id === id
  if (op.kind === 'update') {
    let i = outbox.length - 1
    while (i >= 0 && !forBet(outbox[i], op.id)) i--
    const last = outbox[i]
    if (last && !last.sent && (last.kind === 'add' || last.kind === 'update')) {
      const next = [...outbox]
      // A legacy edit overtaken by a full one is a full edit from then on.
      // An edit folded into a restored row is the user's own: it no longer gives way (see `keep`).
      next[i] = last.kind === 'add' ? { ...last, input: op.input, editedAt: op.editedAt, keep: undefined } : { ...last, input: op.input, editedAt: op.editedAt, legacy: undefined }
      return next
    }
    return [...outbox, op]
  }
  if (op.kind === 'delete') {
    // An Undo's delete is about one generation of its batch (see generationStart):
    // what an earlier one left in the queue is not its business.
    const from = op.ifStamp ? generationStart(outbox, op.id, op.ifStamp, op.batch) : 0
    const before = outbox.slice(0, from)
    const after = outbox.slice(from)
    const mine = after.filter((o) => forBet(o, op.id))
    // An Undo's delete (ifStamp) takes only what its batch wrote, unchanged:
    // anything else queued for the row since (an edit, a delete, a re-add)
    // is a change the Undo leaves alone, and so is an add of its own that an
    // edit was folded into. The server would refuse it the same way.
    if (op.ifStamp && mine.some((o) => o.kind !== 'add' || insertStamp(o) !== op.ifStamp || o.batch !== op.batch)) return [...outbox]
    // Only an add that never went out can be cancelled outright, and only if
    // no delete is queued before it: then the row exists on the server and a
    // later add is an Undo re-adding it, so deleting again must reach it.
    const cancellable = mine.some((o) => !o.sent && o.kind === 'add') && !mine.some((o) => o.kind === 'delete')
    const kept = [...before, ...after.filter((o) => !forBet(o, op.id) || o.sent)]
    return cancellable ? kept : [...kept, op]
  }
  return [...outbox, op]
}

/**
 * Where the generation of a row that `stamp` names starts in the queue: its
 * own add (or the batch's import holding it), when that is queued; else just
 * past what an earlier generation of the batch left for the row (an earlier
 * Undo's delete, an add with another stamp); else the start.
 */
export function generationStart<I>(outbox: readonly PendingOp<I>[], id: string, stamp: string, batch?: string): number {
  for (let i = outbox.length - 1; i >= 0; i--) {
    const o = outbox[i]
    if (o.kind === 'add' && o.id === id && (o.queuedAt === stamp || insertStamp(o) === stamp)) return i
    if (o.kind === 'bulk-add' && o.queuedAt === stamp && (!batch || (o.batch ?? o.opId) === batch) && o.entries.some((e) => e.id === id)) return i
  }
  for (let i = outbox.length - 1; i >= 0; i--) {
    const o = outbox[i]
    if (o.kind === 'bulk-add' || o.id !== id || !batch) continue
    if (o.kind === 'delete' && o.batch === batch && o.ifStamp && o.ifStamp !== stamp) return i + 1
    if (o.kind === 'add' && o.batch === batch && o.queuedAt !== stamp) return i + 1
  }
  return 0
}

/**
 * Put a change the server refused back in the queue, to be sent again. It
 * was made before whatever has been queued for its bet since, so it must not
 * override that: an edit adds nothing once a newer edit of the bet, a newer
 * add of it (an Undo) or its delete is queued, as an edit carries the whole
 * bet. Anything else is queued as a new change (see enqueueOp).
 */
export function requeueOp<I = BetInput>(outbox: readonly PendingOp<I>[], op: PendingOp<I>): PendingOp<I>[] {
  if (op.kind === 'update') {
    const newer = outbox.some(
      (o) =>
        o.kind !== 'bulk-add' &&
        o.id === op.id &&
        (o.kind === 'delete' || (o.kind === 'add' ? insertStamp(o) : o.editedAt) > op.editedAt)
    )
    if (newer) return [...outbox]
  }
  return enqueueOp(outbox, op)
}

/**
 * Refused changes, sent again: each entry is the story of one bet (a refused
 * add with what was queued for its bet after it, or a single change), given
 * as new ops (new ids, never sent). It is folded together first, as it was
 * queued, so an add the user then deleted comes to nothing again; what is
 * left is queued without overriding what was queued since (see requeueOp).
 */
export function requeueRefused<I = BetInput>(outbox: readonly PendingOp<I>[], stories: readonly (readonly PendingOp<I>[])[]): PendingOp<I>[] {
  return stories.reduce<PendingOp<I>[]>(
    (queue, story) => story.reduce<PendingOp<I>[]>((told, op) => enqueueOp(told, op), []).reduce((q, op) => requeueOp(q, op), queue),
    [...outbox]
  )
}

/**
 * Fold a successfully synced op (and the row the server returned) into the
 * cached server state. An update that returned no row was refused by the
 * conflict check (or the row is gone): the local state is left as the server
 * had it, and the refresh that follows a drain brings the winning version.
 */
export function reconcile(server: readonly Bet[], op: PendingOp, result: Bet | null): Bet[] {
  // A delete the server answered with a row left it there (an Undo's, see
  // ifStamp): the row as it is now.
  if (op.kind === 'delete') return result ? sortBets([...server.filter((b) => b.id !== result.id), result]) : server.filter((b) => b.id !== op.id)
  // What this attempt sent: the rows an earlier one had confirmed are
  // already the server's (see landImport).
  if (op.kind === 'bulk-add') return landImport(server, op, op.done ?? 0, op.entries.length)
  if (!result) return [...server]
  const rest = server.filter((b) => b.id !== result.id)
  return sortBets([...rest, result])
}

/**
 * The rows of an import from `from` to `to`, which the server has just
 * confirmed, into the cached server copy: the server stored them where it had
 * no row yet, so they show as sent, and the import no longer shows them
 * itself (see applyOutbox). From then on they are the server's: one deleted
 * on another device goes with the next refresh instead of coming back from
 * the import. A row the copy already has stays as it is there. The refresh
 * that follows a drain trues up the timestamps.
 */
export function landImport(server: readonly Bet[], op: Extract<PendingOp, { kind: 'bulk-add' }>, from: number, to: number): Bet[] {
  const have = new Set(server.map((b) => b.id))
  const added = op.entries
    .slice(from, to)
    .filter(({ id }) => !have.has(id))
    .map(({ id, input }) => optimisticRow(id, input, op.queuedAt))
  return added.length > 0 ? sortBets([...server, ...added]) : [...server]
}

/**
 * Deposits and withdrawals: a third cache and outbox beside the bets' and the
 * settings', replayed with the bets' queue rules (enqueueOp, drainOutbox).
 */

/**
 * A cached move as the app can use it, or null for one it can't. There is no
 * older shape to bring forward yet; this only keeps out a row that would
 * poison the bankroll: no id, a date that is no date, or an amount that is no
 * number or the 0 the database refuses.
 */
export function hydrateMove(raw: unknown): BankrollMove | null {
  if (typeof raw !== 'object' || raw === null) return null
  const r = raw as Partial<Record<keyof BankrollMove, unknown>>
  if (typeof r.id !== 'string' || typeof r.date !== 'string' || !isValidDate(r.date)) return null
  const amount = finiteOrNull(r.amount)
  if (amount === null || amount === 0) return null
  const text = (v: unknown): string => (typeof v === 'string' ? v : '')
  return { id: r.id, date: r.date, amount, note: text(r.note), createdAt: text(r.createdAt), updatedAt: text(r.updatedAt) }
}

/**
 * Null when this device has never loaded the moves, which is not the same as
 * having none: until it has, the bankroll can't be known.
 */
export function loadMoveCache(userId: string): BankrollMove[] | null {
  const raw = readJson<unknown>(movesKey(userId))
  if (!Array.isArray(raw)) return null
  return raw.map(hydrateMove).filter((m): m is BankrollMove => m !== null)
}

export const saveMoveCache = (userId: string, rows: readonly BankrollMove[]): void => forUser(userId, () => writeExpendable(movesKey(userId), rows))

/** The moves queue as stored. Its head may have gone out with its answer lost (see headAsSent). */
export const loadMoveOutbox = (userId: string): MoveOp[] => headAsSent(readMoveOutbox(userId))

/** The moves queue exactly as stored, for a change made under its lock. */
export const readMoveOutbox = (userId: string): MoveOp[] => readJson<MoveOp[]>(movesOutboxKey(userId)) ?? []

/** Throws StorageWriteError when the queue can't be stored. */
export const saveMoveOutbox = (userId: string, ops: readonly MoveOp[]): void => forUser(userId, () => writeDurable(movesOutboxKey(userId), ops))

export const sortMoves = (rows: readonly BankrollMove[]): BankrollMove[] => [...rows].sort(byDateThenCreated)

/**
 * What the UI shows: the last-known moves with the queued changes on top, as
 * applyOutbox does for bets. An edit of a move that is not there is skipped
 * (it was deleted; sending the edit will find no row). Imports are never
 * built for moves, so a 'bulk-add' is ignored.
 */
export function applyMoveOutbox(server: readonly BankrollMove[], outbox: readonly MoveOp[]): BankrollMove[] {
  const map = new Map(server.map((m) => [m.id, m]))
  for (const op of outbox) {
    if (op.kind === 'add') {
      map.set(op.id, { id: op.id, date: op.input.date, amount: op.input.amount, note: op.input.note ?? '', createdAt: op.queuedAt, updatedAt: insertStamp(op) })
    } else if (op.kind === 'update') {
      const current = map.get(op.id)
      if (current) map.set(op.id, { ...current, date: op.input.date, amount: op.input.amount, note: op.input.note ?? '', updatedAt: op.editedAt })
    } else if (op.kind === 'delete' && removes(map.get(op.id), op)) {
      map.delete(op.id)
    }
  }
  return sortMoves([...map.values()])
}

/**
 * Fold a synced move op into the cached server state, as reconcile does for
 * bets: a delete removes the row, an add or an edit puts the row the server
 * returned in its place, and an edit that returned none (refused by the
 * conflict check, or the row is gone) leaves the state as the server had it.
 */
export function reconcileMove(server: readonly BankrollMove[], op: MoveOp, row: BankrollMove | null): BankrollMove[] {
  if (op.kind === 'delete') return row ? sortMoves([...server.filter((m) => m.id !== row.id), row]) : server.filter((m) => m.id !== op.id)
  if (!row) return [...server]
  return sortMoves([...server.filter((m) => m.id !== row.id), row])
}
