import { useEffect, useId, useRef } from 'react'
import type { Bet, BetStatus, OddsFormat } from '../../../shared/types'
import { betTags } from '../lib/casino'
import { humanDate } from '../lib/dates'
import { useLang } from '../lib/i18n'
import { useMoney } from '../lib/money'
import { formatOdds } from '../lib/odds'
import type { OpenBet } from '../lib/pending'
import { riding } from '../lib/stats'
import { settledAmount } from '../lib/validate'
import { toneOf } from './DayModal'
import { CloseIcon, PencilIcon } from './icons'
import { useDialog } from './useDialog'

interface Props {
  open: OpenBet[]
  oddsFormat: OddsFormat
  /** Settle with the result the stake and odds imply, or open the day when they can't. */
  onSettle: (bet: Bet, status: BetStatus, amount: number | null) => void
  /** Open this bet, in its day, ready to edit (as the history's pencil does). */
  onEdit: (bet: Bet) => void
  onClose: () => void
}

const SETTLE: readonly BetStatus[] = ['won', 'lost', 'push', 'void']

/**
 * Every bet still waiting for a result, oldest first, each settled in one tap.
 * A bet whose date has passed is flagged: that is the one the user forgot.
 */
export default function PendingPanel({ open, oddsFormat, onSettle, onEdit, onClose }: Props) {
  const { t, tn } = useLang()
  const money = useMoney()
  const titleId = useId()

  const lastTap = useRef({ at: Number.NEGATIVE_INFINITY, x: 0, y: 0 })
  const dialogRef = useRef<HTMLDivElement>(null)
  useDialog(dialogRef, onClose)
  useEffect(() => dialogRef.current?.focus({ preventScroll: true }), [])

  // The same sum the pending card shows (lib/stats riding).
  const atRisk = riding(open.map((o) => o.bet)).staked
  const pastCount = open.filter((o) => o.past).length
  const sub =
    open.length === 0
      ? t('pend.none')
      : t('pend.sub', { bets: tn('bet', open.length), amount: money.stake(atRisk) }) + (pastCount > 0 ? t('pend.pastSuffix', { n: pastCount }) : '')

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose()
      }}
    >
      <div className="modal card pending-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={dialogRef}>
        <header className="modal-head">
          <div>
            <h2 id={titleId}>{t('pend.title')}</h2>
            <span className="day-sub">{sub}</span>
          </div>
          <button type="button" className="btn-icon" aria-label={t('common.close')} onClick={onClose}>
            <CloseIcon />
          </button>
        </header>

        {open.length === 0 ? (
          <div className="empty-state pend-empty">{t('pend.empty')}</div>
        ) : (
          <ul className="bet-list pend-list">
            {open.map(({ bet: b, past }) => {
              const tags = betTags(b)
              return (
                <li key={b.id} className={`bet-item pend-item ${past ? 'is-past' : ''}`}>
                  <span className="pend-date">
                    {humanDate(b.date)}
                    {past && (
                      <span className="pend-past" title={t('pend.pastTitle')}>
                        {t('pend.past')}
                      </span>
                    )}
                  </span>
                  <span className="bet-body">
                    <span className="bet-note">{b.note || <span className="td-none">{t('modal.noNote')}</span>}</span>
                    <span className="bet-meta">
                      {b.stake !== null && (
                        <span className="bet-stake">
                          {t('modal.riding', { amount: money.stake(b.stake) })}
                          {b.odds !== null && ` @ ${formatOdds(b.odds, oddsFormat)}`}
                        </span>
                      )}
                      {tags.map((x) => (
                        <span key={x} className="tag">
                          {x}
                        </span>
                      ))}
                    </span>
                    <span className="settle" role="group" aria-label={t('hist.settleAria', { date: b.date })}>
                      {SETTLE.map((s) => (
                        <button
                          key={s}
                          type="button"
                          className={`settle-btn ${toneOf(s)}`}
                          title={t('hist.markAs', { status: t(`statusWord.${s}`) })}
                          onClick={(e) => {
                            // The bet settled leaves the list, and the next one's button lands under the finger: a second
                            // tap that quick, in the same place, is the first one's.
                            const { at, x, y } = lastTap.current
                            if (e.timeStamp - at < 400 && Math.abs(e.clientX - x) < 24 && Math.abs(e.clientY - y) < 24) return
                            lastTap.current = { at: e.timeStamp, x: e.clientX, y: e.clientY }
                            onSettle(b, s, settledAmount(s, b, oddsFormat))
                          }}
                        >
                          {t(`status.${s}`)}
                        </button>
                      ))}
                    </span>
                  </span>
                  <span className="bet-actions">
                    <button type="button" className="btn-icon" aria-label={t('hist.editAria', { date: humanDate(b.date) })} title={t('hist.editBet')} onClick={() => onEdit(b)}>
                      <PencilIcon />
                    </button>
                  </span>
                </li>
              )
            })}
          </ul>
        )}

        <footer className="modal-actions">
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t('common.done')}
          </button>
        </footer>
      </div>
    </div>
  )
}
