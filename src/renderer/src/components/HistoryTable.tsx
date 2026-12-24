import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Bet, BetStatus, OddsFormat } from '../../../shared/types'
import type { TagPatch } from '../lib/bulk'
import { betTags, isCasinoBet } from '../lib/casino'
import { humanDate } from '../lib/dates'
import { fmtPctSigned } from '../lib/format'
import { useLang } from '../lib/i18n'
import { useMoney } from '../lib/money'
import { formatOdds } from '../lib/odds'
import { inBounds, type Bounds } from '../lib/range'
import { clvOf, groupKeyOf, returnPct, tagValues } from '../lib/stats'
import { NARROW, useMedia } from '../lib/useMedia'
import { settledAmount } from '../lib/validate'
import { toneOf } from './DayModal'
import { ChevronDownIcon, ChevronLeftIcon, ChevronRightIcon, PencilIcon, TrashIcon } from './icons'

interface Props {
  bets: Bet[]
  oddsFormat: OddsFormat
  /** The date range the stats follow, when one is chosen: the history can be narrowed to it. */
  range: { name: string; bounds: Bounds } | null
  /** Open this bet, in its day, ready to edit. */
  onEdit: (bet: Bet) => void
  /** Open a whole day. */
  onOpenDay: (date: string) => void
  onDelete: (id: string) => void
  /** Settle a pending bet with the result its stake and odds imply, or open it when they can't. */
  onSettle: (bet: Bet, status: BetStatus, amount: number | null) => void
  /** Bulk actions on the selected rows; the app plans them, applies them and offers Undo. */
  onBulkRetag: (ids: string[], patch: TagPatch) => void
  onBulkSettle: (ids: string[], status: Exclude<BetStatus, 'pending'>) => void
  onBulkDelete: (ids: string[]) => void
}

type SortKey = 'date' | 'amount' | 'stake' | 'odds'
type SortDir = 'asc' | 'desc'
type ResultFilter = 'all' | BetStatus

const PAGE_SIZE = 25
const SETTLE: readonly BetStatus[] = ['won', 'lost', 'push', 'void']

/** Nulls sort last in either direction: missing data, not the smallest value. */
function compareNullable(a: number | null, b: number | null, dir: number): number {
  if (a === null || b === null) {
    if (a === b) return 0
    return a === null ? 1 : -1
  }
  return (a - b) * dir
}

export default function HistoryTable({ bets, oddsFormat, range, onEdit, onOpenDay, onDelete, onSettle, onBulkRetag, onBulkSettle, onBulkDelete }: Props) {
  const { t, tn, lang } = useLang()
  const money = useMoney()
  const listId = useId()
  // On a phone: a list of compact cards instead of the wide table.
  const narrow = useMedia(NARROW)
  const [open, setOpen] = useState<string | null>(null)
  // The stats' date range, applied here too only when asked: the history shows every date by default.
  const [inRange, setInRange] = useState(false)
  const onlyRange = inRange && range !== null
  const [sortKey, setSortKey] = useState<SortKey>('date')
  const [sortDir, setSortDir] = useState<SortDir>('desc')
  const [confirming, setConfirming] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [result, setResult] = useState<ResultFilter>('all')
  const [sportPicked, setSport] = useState('')
  const [bookPicked, setBook] = useState('')
  const [page, setPage] = useState(0)
  const confirmTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  // Multi-select: ids survive filtering and paging; rows that vanish (deleted) just stop counting.
  const [selected, setSelected] = useState<Set<string>>(() => new Set())
  const [retag, setRetag] = useState({ sport: '', book: '', betType: '' })
  const [confirmBulk, setConfirmBulk] = useState(false)
  const bulkTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(
    () => () => {
      if (confirmTimer.current) clearTimeout(confirmTimer.current)
      if (bulkTimer.current) clearTimeout(bulkTimer.current)
    },
    []
  )

  // The casino plays are one sport however they were tagged, here as in the breakdown (groupKeyOf).
  const sports = useMemo(() => [...new Set(bets.map((b) => groupKeyOf(b, 'sport')).filter((v) => v !== null))].sort((a, b) => a.localeCompare(b)), [bets])
  const books = useMemo(() => tagValues(bets, 'book'), [bets])
  // A filter whose tag no bet has any more (retagged, deleted) is off: the box can only show "All".
  const sport = sports.includes(sportPicked) ? sportPicked : ''
  const book = books.includes(bookPicked) ? bookPicked : ''
  // The CLV column only earns its space once a closing price has been recorded.
  const hasClv = useMemo(() => bets.some((b) => b.closingOdds !== null), [bets])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return bets.filter((b) => {
      if (onlyRange && !inBounds(b.date, range.bounds)) return false
      if (result !== 'all' && b.status !== result) return false
      if (sport && groupKeyOf(b, 'sport') !== sport) return false
      if (book && b.book !== book) return false
      if (q && !`${b.note} ${b.sport} ${b.book} ${b.betType} ${b.date} ${humanDate(b.date)}`.toLowerCase().includes(q)) return false
      return true
    })
    // The date as it is shown follows the language.
  }, [bets, query, result, sport, book, onlyRange, range, lang])

  const sorted = useMemo(() => {
    const dir = sortDir === 'asc' ? 1 : -1
    const byDate = (a: Bet, b: Bet): number => {
      if (a.date !== b.date) return a.date < b.date ? -dir : dir
      // Same day: keep bets in the order they were logged.
      return a.createdAt < b.createdAt ? -dir : dir
    }
    return [...filtered].sort((a, b) => {
      if (sortKey === 'date') return byDate(a, b)
      const c =
        sortKey === 'stake'
          ? compareNullable(a.stake, b.stake, dir)
          : sortKey === 'odds'
            ? compareNullable(a.odds, b.odds, dir)
            : compareNullable(a.amount, b.amount, dir)
      return c !== 0 ? c : byDate(a, b)
    })
  }, [filtered, sortKey, sortDir])

  const pageCount = Math.max(1, Math.ceil(sorted.length / PAGE_SIZE))
  // Filtering can shrink the list under the current page — clamp instead of
  // rendering a blank table.
  const safePage = Math.min(page, pageCount - 1)
  const visible = sorted.slice(safePage * PAGE_SIZE, safePage * PAGE_SIZE + PAGE_SIZE)

  const resetPage = <T,>(setter: (v: T) => void) => (value: T) => {
    setter(value)
    setPage(0)
  }

  const toggleSort = (key: SortKey): void => {
    if (key === sortKey) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))
    } else {
      setSortKey(key)
      setSortDir('desc')
    }
    setPage(0)
  }

  const handleDeleteClick = (id: string): void => {
    if (confirming === id) {
      setConfirming(null)
      if (confirmTimer.current) clearTimeout(confirmTimer.current)
      onDelete(id)
      return
    }
    setConfirming(id)
    if (confirmTimer.current) clearTimeout(confirmTimer.current)
    confirmTimer.current = setTimeout(() => setConfirming(null), 3000)
  }

  const arrow = (key: SortKey): string => (sortKey === key ? (sortDir === 'asc' ? ' ▲' : ' ▼') : '')

  const selectedBets = useMemo(() => bets.filter((b) => selected.has(b.id)), [bets, selected])
  const selectedIds = selectedBets.map((b) => b.id)
  const pendingSelected = selectedBets.filter((b) => b.status === 'pending').length
  // Selected, but not shown: a filter or a page hides them. The bulk bar says so before acting on them.
  const shownIds = useMemo(() => new Set(filtered.map((b) => b.id)), [filtered])
  const hiddenSelected = selectedBets.filter((b) => !shownIds.has(b.id)).length
  const allVisibleSelected = visible.length > 0 && visible.every((b) => selected.has(b.id))

  const toggleOne = (id: string): void =>
    setSelected((s) => {
      const next = new Set(s)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  const togglePage = (): void =>
    setSelected((s) => {
      const next = new Set(s)
      if (allVisibleSelected) for (const b of visible) next.delete(b.id)
      else for (const b of visible) next.add(b.id)
      return next
    })
  const clearSelection = (): void => setSelected(new Set())

  const retagPatch: TagPatch = {
    ...(retag.sport.trim() ? { sport: retag.sport.trim() } : {}),
    ...(retag.book.trim() ? { book: retag.book.trim() } : {}),
    ...(retag.betType.trim() ? { betType: retag.betType.trim() } : {})
  }
  const applyRetag = (): void => {
    onBulkRetag(selectedIds, retagPatch)
    setRetag({ sport: '', book: '', betType: '' })
  }
  const bulkDeleteClick = (): void => {
    if (confirmBulk) {
      setConfirmBulk(false)
      if (bulkTimer.current) clearTimeout(bulkTimer.current)
      onBulkDelete(selectedIds)
      clearSelection()
      return
    }
    setConfirmBulk(true)
    if (bulkTimer.current) clearTimeout(bulkTimer.current)
    bulkTimer.current = setTimeout(() => setConfirmBulk(false), 3000)
  }

  const hasFilters = query !== '' || result !== 'all' || sport !== '' || book !== '' || onlyRange
  const clearFilters = (): void => {
    setQuery('')
    setResult('all')
    setSport('')
    setBook('')
    setInRange(false)
    setPage(0)
  }

  const sortHeader = (key: SortKey, label: string, right = false) => (
    <th className={right ? 'th-right' : undefined} aria-sort={sortKey === key ? (sortDir === 'asc' ? 'ascending' : 'descending') : undefined}>
      <button type="button" className="th-sort" onClick={() => toggleSort(key)}>
        {label}
        <span aria-hidden="true">{arrow(key)}</span>
      </button>
    </th>
  )

  return (
    <article className="card history-card">
      <header className="card-head">
        <h2>{t('hist.title')}</h2>
        <span className="card-note">
          {/* Which dates the list covers, once a range other than all time is chosen above (then it can differ). */}
          {range !== null && (
            <>
              <span className="scope-tag">{onlyRange ? range.name : t('scope.allDates')}</span>{' '}
            </>
          )}
          <span className="hist-count" aria-live="polite">{hasFilters ? t('hist.countOf', { m: filtered.length, bets: tn('bet', bets.length) }) : tn('bet', bets.length)}</span>
        </span>
      </header>

      {bets.length === 0 ? (
        <div className="empty-state">{t('hist.empty')}</div>
      ) : (
        <>
          <div className="filters">
            <input
              type="search"
              className="filter-search"
              placeholder={t('hist.search')}
              aria-label={t('hist.searchAria')}
              value={query}
              onChange={(e) => resetPage(setQuery)(e.target.value)}
            />
            {range !== null && (
              <select aria-label={t('hist.filterDates')} value={onlyRange ? 'range' : 'all'} onChange={(e) => resetPage(setInRange)(e.target.value === 'range')}>
                <option value="all">{t('scope.allDates')}</option>
                <option value="range">{t('hist.onlyRange', { range: range.name })}</option>
              </select>
            )}
            <select aria-label={t('hist.filterResult')} value={result} onChange={(e) => resetPage(setResult)(e.target.value as ResultFilter)}>
              <option value="all">{t('hist.allResults')}</option>
              <option value="won">{t('statusName.won')}</option>
              <option value="lost">{t('statusName.lost')}</option>
              <option value="push">{t('statusName.push')}</option>
              <option value="void">{t('statusName.void')}</option>
              <option value="pending">{t('statusName.pending')}</option>
            </select>
            {sports.length > 0 && (
              <select aria-label={t('hist.filterSport')} value={sport} onChange={(e) => resetPage(setSport)(e.target.value)}>
                <option value="">{t('hist.allSports')}</option>
                {sports.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            )}
            {books.length > 0 && (
              <select aria-label={t('hist.filterBook')} value={book} onChange={(e) => resetPage(setBook)(e.target.value)}>
                <option value="">{t('hist.allBooks')}</option>
                {books.map((b) => (
                  <option key={b} value={b}>
                    {b}
                  </option>
                ))}
              </select>
            )}
            {hasFilters && (
              <button type="button" className="chip" onClick={clearFilters}>
                {t('hist.clear')}
              </button>
            )}
          </div>

          {selectedIds.length > 0 && (
            <div className="bulk-bar" role="region" aria-label={t('hist.selected', { n: selectedIds.length })}>
              <span className="bulk-count" aria-live="polite">
                {t('hist.selected', { n: selectedIds.length })}
                {hiddenSelected > 0 && <span className="bulk-hidden"> · {t('hist.hiddenSelected', { n: hiddenSelected })}</span>}
              </span>
              <span className="bulk-group" title={t('hist.retagHint')}>
                <input type="text" list={`${listId}-sport`} maxLength={40} placeholder={t('modal.sport')} aria-label={t('modal.sport')} value={retag.sport} onChange={(e) => setRetag({ ...retag, sport: e.target.value })} />
                <input type="text" list={`${listId}-book`} maxLength={40} placeholder={t('modal.book')} aria-label={t('modal.book')} value={retag.book} onChange={(e) => setRetag({ ...retag, book: e.target.value })} />
                <input type="text" maxLength={40} placeholder={t('modal.betType')} aria-label={t('modal.betType')} value={retag.betType} onChange={(e) => setRetag({ ...retag, betType: e.target.value })} />
                <button type="button" className="btn btn-ghost bulk-apply" disabled={Object.keys(retagPatch).length === 0} onClick={applyRetag}>
                  {t('hist.retagN', { n: selectedIds.length })}
                </button>
                <datalist id={`${listId}-sport`}>
                  {sports.map((v) => (
                    <option key={v} value={v} />
                  ))}
                </datalist>
                <datalist id={`${listId}-book`}>
                  {books.map((v) => (
                    <option key={v} value={v} />
                  ))}
                </datalist>
              </span>
              {pendingSelected > 0 && (
                <span className="bulk-group settle" role="group" aria-label={t('hist.settleAs')}>
                  <span className="bulk-label">{t('hist.settleAsN', { pending: tn('pending', pendingSelected) })}</span>
                  {SETTLE.map((s) => (
                    <button key={s} type="button" className={`settle-btn ${toneOf(s)}`} onClick={() => onBulkSettle(selectedIds, s as Exclude<BetStatus, 'pending'>)}>
                      {t(`status.${s}`)}
                    </button>
                  ))}
                </span>
              )}
              <button type="button" className={`btn btn-ghost bulk-delete ${confirmBulk ? 'confirming' : ''}`} onClick={bulkDeleteClick}>
                {confirmBulk ? t('hist.deleteConfirm', { bets: tn('bet', selectedIds.length) }) : t('hist.deleteN', { n: selectedIds.length })}
              </button>
              {confirmBulk && (
                <span className="visually-hidden" role="alert">
                  {t('hist.deleteConfirm', { bets: tn('bet', selectedIds.length) })}
                </span>
              )}
              <button type="button" className="chip" onClick={clearSelection}>
                {t('hist.clearSel')}
              </button>
            </div>
          )}

          {sorted.length === 0 ? (
            <div className="empty-state">{t('hist.noMatch')}</div>
          ) : (
            <>
              {narrow ? (
                <>
                  <div className="hcards-head">
                    <label className="hcards-all">
                      <input type="checkbox" checked={allVisibleSelected} onChange={togglePage} />
                      <span>{t('hist.selectPageShort')}</span>
                    </label>
                    <select
                      aria-label={t('hist.sortBy')}
                      value={`${sortKey}-${sortDir}`}
                      onChange={(e) => {
                        const [key, dir] = e.target.value.split('-') as [SortKey, SortDir]
                        setSortKey(key)
                        setSortDir(dir)
                        setPage(0)
                      }}
                    >
                      <option value="date-desc">{t('hist.sortNewest')}</option>
                      <option value="date-asc">{t('hist.sortOldest')}</option>
                      <option value="amount-desc">{t('hist.sortBest')}</option>
                      <option value="amount-asc">{t('hist.sortWorst')}</option>
                      <option value="stake-desc">{t('hist.sortStake')}</option>
                    </select>
                  </div>
                  <ul className="hcards">
                    {visible.map((b) => {
                      const tone = toneOf(b.status)
                      const when = humanDate(b.date)
                      const expanded = open === b.id
                      const ret = returnPct(b)
                      const clv = b.odds !== null && b.closingOdds !== null ? clvOf(b.odds, b.closingOdds) : null
                      const tags = betTags(b)
                      const desc = b.note || tags.join(' · ')
                      const detailsId = `${listId}-card-${b.id}`
                      const cardClass = ['hcard', b.status === 'pending' ? 'is-pending' : '', selected.has(b.id) ? 'is-selected' : '', expanded ? 'is-open' : '']
                        .filter(Boolean)
                        .join(' ')
                      return (
                        <li key={b.id} className={cardClass}>
                          <div className="hcard-main">
                            {/* The label is the target: a finger needs more than the box itself. */}
                            <label className="hcard-pick">
                              <input type="checkbox" className="hcard-sel" aria-label={t('hist.selectRow', { date: when })} checked={selected.has(b.id)} onChange={() => toggleOne(b.id)} />
                            </label>
                            <button type="button" className="hcard-toggle" aria-expanded={expanded} aria-controls={detailsId} onClick={() => setOpen(expanded ? null : b.id)}>
                              <span className="hcard-top">
                                <span className="hcard-date">{when}</span>
                                <span className={`pill ${tone}`}>{t(`status.${b.status}`)}</span>
                                <span className={`hcard-amt td-amt ${tone}`}>{b.amount === null ? t('hist.open') : money.signed(b.amount)}</span>
                              </span>
                              <span className="hcard-sub">
                                <span className="hcard-desc">{desc || <span className="td-none">{t('hist.noDetails')}</span>}</span>
                                <span className="hcard-stake">
                                  {/* No stake: nothing here (on an account that never records one it would be every line); the opened card says so. */}
                                  {b.stake === null ? '' : b.stake === 0 ? t('modal.freeBet') : t('hist.staked', { amount: money.stake(b.stake) })}
                                </span>
                              </span>
                              <ChevronDownIcon />
                            </button>
                          </div>
                          {b.status === 'pending' && (
                            <span className="settle hcard-settle" role="group" aria-label={t('hist.settleAria', { date: when })}>
                              {SETTLE.map((s) => (
                                <button
                                  key={s}
                                  type="button"
                                  className={`settle-btn ${toneOf(s)}`}
                                  title={t('hist.markAs', { status: t(`statusWord.${s}`) })}
                                  onClick={() => onSettle(b, s, settledAmount(s, b, oddsFormat))}
                                >
                                  {t(`status.${s}`)}
                                </button>
                              ))}
                            </span>
                          )}
                          {expanded && (
                            <div className="hcard-details" id={detailsId}>
                              <dl>
                                {/* A casino play's wager is optional: none is nothing to point out. */}
                                {b.stake === null && !isCasinoBet(b) && (
                                  <div>
                                    <dt>{t('hist.stake')}</dt>
                                    <dd className="td-none">{t('hist.noStakeShort')}</dd>
                                  </div>
                                )}
                                {/* A casino play has no price: two empty rows would only be noise. */}
                                {!(isCasinoBet(b) && b.odds === null && b.closingOdds === null) && (
                                  <>
                                    <div>
                                      <dt>{t('hist.odds')}</dt>
                                      <dd>{b.odds === null ? '—' : formatOdds(b.odds, oddsFormat)}</dd>
                                    </div>
                                    <div>
                                      <dt>{t('modal.closingOdds')}</dt>
                                      <dd>{b.closingOdds === null ? '—' : formatOdds(b.closingOdds, oddsFormat)}</dd>
                                    </div>
                                  </>
                                )}
                                {clv !== null && (
                                  <div>
                                    <dt>{t('hist.clv')}</dt>
                                    <dd className={clv > 0 ? 'win' : clv < 0 ? 'loss' : ''}>{fmtPctSigned(clv)}</dd>
                                  </div>
                                )}
                                <div>
                                  <dt>{t('hist.return')}</dt>
                                  <dd className={ret === null ? '' : ret > 0 ? 'win' : ret < 0 ? 'loss' : ''}>{ret === null ? '—' : fmtPctSigned(ret)}</dd>
                                </div>
                                <div className="hcard-wide">
                                  <dt>{t('hist.tags')}</dt>
                                  <dd>
                                    {tags.length === 0
                                      ? '—'
                                      : tags.map((x) => (
                                          <span key={x} className="tag">
                                            {x}
                                          </span>
                                        ))}
                                  </dd>
                                </div>
                                <div className="hcard-wide">
                                  <dt>{t('hist.note')}</dt>
                                  <dd className="hcard-note">{b.note || '—'}</dd>
                                </div>
                              </dl>
                              <div className="hcard-actions">
                                {/* Short words to fit a phone; the names say which bet and which day. */}
                                <button type="button" className="btn btn-ghost hcard-edit" aria-label={t('hist.editAria', { date: when })} onClick={() => onEdit(b)}>
                                  <PencilIcon /> {t('hist.editShort')}
                                </button>
                                <button type="button" className="btn btn-ghost hcard-day" aria-label={t('hist.openDayAria', { date: when })} onClick={() => onOpenDay(b.date)}>
                                  {t('hist.viewDay')}
                                </button>
                                <button
                                  type="button"
                                  className={`btn btn-ghost danger hcard-delete ${confirming === b.id ? 'confirming' : ''}`}
                                  aria-label={confirming === b.id ? t('common.clickAgain') : t('hist.deleteAria', { date: when })}
                                  onClick={() => handleDeleteClick(b.id)}
                                >
                                  <TrashIcon /> {confirming === b.id ? t('common.sure') : t('common.delete')}
                                </button>
                              </div>
                            </div>
                          )}
                        </li>
                      )
                    })}
                  </ul>
                </>
              ) : (
              <div className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th className="td-sel">
                        <input type="checkbox" aria-label={t('hist.selectPage')} checked={allVisibleSelected} onChange={togglePage} />
                      </th>
                      {sortHeader('date', t('hist.date'))}
                      <th>{t('hist.result')}</th>
                      {sortHeader('stake', t('hist.stake'), true)}
                      {sortHeader('odds', t('hist.odds'), true)}
                      {sortHeader('amount', t('hist.amount'), true)}
                      <th className="th-right">{t('hist.return')}</th>
                      {hasClv && <th className="th-right">{t('hist.clv')}</th>}
                      <th>{t('hist.tags')}</th>
                      <th>{t('hist.note')}</th>
                      <th className="th-right">{t('hist.actions')}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visible.map((b) => {
                      const tone = toneOf(b.status)
                      const ret = returnPct(b)
                      const clv = b.odds !== null && b.closingOdds !== null ? clvOf(b.odds, b.closingOdds) : null
                      const tags = betTags(b)
                      const when = humanDate(b.date)
                      const rowClass = [b.status === 'pending' ? 'is-pending' : '', selected.has(b.id) ? 'is-selected' : ''].filter(Boolean).join(' ')
                      return (
                        <tr key={b.id} className={rowClass || undefined}>
                          <td className="td-sel">
                            <input type="checkbox" aria-label={t('hist.selectRow', { date: when })} checked={selected.has(b.id)} onChange={() => toggleOne(b.id)} />
                          </td>
                          <td className="td-date">
                            <button type="button" className="td-day" title={t('hist.openDay')} aria-label={t('hist.openDayAria', { date: when })} onClick={() => onOpenDay(b.date)}>
                              {when}
                            </button>
                          </td>
                          <td>
                            <span className={`pill ${tone}`}>{t(`status.${b.status}`)}</span>
                          </td>
                          <td className="td-stake">{b.stake === null ? <span className="td-none">—</span> : money.stake(b.stake)}</td>
                          <td className="td-stake td-odds">{b.odds === null ? <span className="td-none">—</span> : formatOdds(b.odds, oddsFormat)}</td>
                          <td className={`td-amt ${tone}`}>{b.amount === null ? <span className="td-none">—</span> : money.signed(b.amount)}</td>
                          <td className={`td-roi ${ret === null ? '' : ret > 0 ? 'win' : ret < 0 ? 'loss' : ''}`}>
                            {ret === null ? <span className="td-none">—</span> : fmtPctSigned(ret)}
                          </td>
                          {hasClv && (
                            <td className={`td-roi td-clv ${clv === null ? '' : clv > 0 ? 'win' : clv < 0 ? 'loss' : ''}`}>
                              {clv === null ? <span className="td-none">—</span> : fmtPctSigned(clv)}
                            </td>
                          )}
                          <td className="td-tags">
                            {tags.length === 0 ? (
                              <span className="td-none">—</span>
                            ) : (
                              tags.map((x) => (
                                <span key={x} className="tag">
                                  {x}
                                </span>
                              ))
                            )}
                          </td>
                          <td className="td-note" title={b.note || undefined}>
                            {b.status === 'pending' ? (
                              <span className="settle" role="group" aria-label={t('hist.settleAria', { date: b.date })}>
                                {SETTLE.map((s) => (
                                  <button
                                    key={s}
                                    type="button"
                                    className={`settle-btn ${toneOf(s)}`}
                                    title={t('hist.markAs', { status: t(`statusWord.${s}`) })}
                                    onClick={() => onSettle(b, s, settledAmount(s, b, oddsFormat))}
                                  >
                                    {t(`status.${s}`)}
                                  </button>
                                ))}
                              </span>
                            ) : (
                              b.note ? <span className="td-note-text">{b.note}</span> : <span className="td-none">—</span>
                            )}
                          </td>
                          <td className="td-actions">
                            <button type="button" className="btn-icon td-edit" aria-label={t('hist.editAria', { date: when })} title={t('hist.editBet')} onClick={() => onEdit(b)}>
                              <PencilIcon />
                            </button>
                            <button
                              type="button"
                              className={`btn-icon danger ${confirming === b.id ? 'confirming' : ''}`}
                              aria-label={confirming === b.id ? t('common.clickAgain') : t('hist.deleteAria', { date: when })}
                              title={confirming === b.id ? t('common.clickAgain') : t('common.delete')}
                              onClick={() => handleDeleteClick(b.id)}
                            >
                              {confirming === b.id ? <span className="confirm-text">{t('common.sure')}</span> : <TrashIcon />}
                            </button>
                          </td>
                        </tr>
                      )
                    })}
                  </tbody>
                </table>
              </div>
              )}

              {pageCount > 1 && (
                <footer className="pager">
                  <button type="button" className="nav-btn" aria-label={t('hist.prevPage')} disabled={safePage === 0} onClick={() => setPage(Math.max(0, safePage - 1))}>
                    <ChevronLeftIcon />
                  </button>
                  <span className="pager-label">
                    {t('hist.pager', { from: safePage * PAGE_SIZE + 1, to: Math.min(sorted.length, (safePage + 1) * PAGE_SIZE), total: sorted.length })}
                  </span>
                  <button
                    type="button"
                    className="nav-btn"
                    aria-label={t('hist.nextPage')}
                    disabled={safePage >= pageCount - 1}
                    onClick={() => setPage(Math.min(pageCount - 1, safePage + 1))}
                  >
                    <ChevronRightIcon />
                  </button>
                </footer>
              )}
            </>
          )}
        </>
      )}
    </article>
  )
}
