import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { isBusy, isMissingPart, mayReload } from './appUpdate'

describe('isMissingPart', () => {
  it('knows a lazy file that did not arrive in each browser’s words', () => {
    expect(isMissingPart(new TypeError('Failed to fetch dynamically imported module: https://x/assets/ExpensesView-a1.js'))).toBe(true)
    expect(isMissingPart(new TypeError('Importing a module script failed.'))).toBe(true)
    expect(isMissingPart(new TypeError('error loading dynamically imported module: https://x/a.js'))).toBe(true)
    // A host that answers index.html for a file it no longer has.
    expect(isMissingPart(new TypeError("'text/html' is not a valid JavaScript MIME type."))).toBe(true)
  })

  it('leaves an ordinary error alone: a reload would only repeat it', () => {
    expect(isMissingPart(new TypeError("Cannot read properties of undefined (reading 'amount')"))).toBe(false)
    expect(isMissingPart('boom')).toBe(false)
  })
})

describe('mayReload', () => {
  const quiet = { sinceMs: 3000, touched: false, busy: false }
  it('only just after opening, untouched and with nothing to interrupt', () => {
    expect(mayReload(quiet)).toBe(true)
    expect(mayReload({ ...quiet, sinceMs: 10_000 })).toBe(false)
    expect(mayReload({ ...quiet, touched: true })).toBe(false)
    expect(mayReload({ ...quiet, busy: true })).toBe(false)
  })
})

describe('isBusy', () => {
  const doc = (found: boolean, tag: string | null): Document =>
    ({ querySelector: () => (found ? {} : null), activeElement: tag === null ? null : { tagName: tag } }) as unknown as Document
  it('a dialog, menu or toast, or a box in use', () => {
    expect(isBusy(doc(false, 'BODY'))).toBe(false)
    expect(isBusy(doc(false, 'BUTTON'))).toBe(false)
    expect(isBusy(doc(false, null))).toBe(false)
    expect(isBusy(doc(true, 'BODY'))).toBe(true)
    expect(isBusy(doc(false, 'INPUT'))).toBe(true)
    expect(isBusy(doc(false, 'TEXTAREA'))).toBe(true)
  })

  it('a draft storage refused: it is in this window only', async () => {
    const { saveQuickDraft } = await import('../data/drafts')
    vi.stubGlobal('localStorage', { setItem: () => { throw new Error('full') }, removeItem: () => { throw new Error('full') }, getItem: () => null })
    saveQuickDraft('u1', { stake: '5', odds: '', sport: '', book: '', betType: '', profit: '' })
    expect(isBusy(doc(false, 'BODY'))).toBe(true)
    saveQuickDraft('u1', null)
    expect(isBusy(doc(false, 'BODY'))).toBe(false)
    vi.unstubAllGlobals()
  })
})

describe('reloadForPart', () => {
  const reload = vi.fn()
  let online = true
  let worker: object | null = {}
  let store: Map<string, string>
  beforeEach(() => {
    vi.resetModules()
    reload.mockClear()
    online = true
    store = new Map()
    vi.stubGlobal('window', { location: { reload }, addEventListener: () => undefined })
    vi.stubGlobal('document', { querySelector: () => null, activeElement: null })
    vi.stubGlobal('navigator', { get onLine() { return online }, get serviceWorker() { return { controller: worker } } })
    worker = {}
    online = true
    vi.stubGlobal('sessionStorage', { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v) })
  })
  afterEach(() => vi.unstubAllGlobals())

  it('reloads once in a tab, noting first what to come back to', async () => {
    const { reloadForPart } = await import('./appUpdate')
    const before = vi.fn()
    expect(reloadForPart(before, 1_000_000)).toBe(true)
    expect(before).toHaveBeenCalledTimes(1)
    expect(reloadForPart(before, 1_030_000)).toBe(false)
    expect(before).toHaveBeenCalledTimes(1)
    expect(reload).toHaveBeenCalledTimes(1)
    // A file that is really missing: the same answer however long after, or every return to the view would reload.
    expect(reloadForPart(undefined, 9_000_000)).toBe(false)
  })

  it('not without a service worker: with the connection just gone, nothing could open the page again', async () => {
    worker = null
    const { reloadForPart } = await import('./appUpdate')
    expect(reloadForPart(undefined, 1_000_000)).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('not offline: the file can’t come', async () => {
    online = false
    const { reloadForPart } = await import('./appUpdate')
    expect(reloadForPart(undefined, 1_000_000)).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })

  it('not without storage to note it in: it could go round and round', async () => {
    vi.stubGlobal('sessionStorage', { getItem: () => { throw new Error('off') }, setItem: () => undefined })
    const { reloadForPart } = await import('./appUpdate')
    expect(reloadForPart(undefined, 1_000_000)).toBe(false)
    expect(reload).not.toHaveBeenCalled()
  })
})
