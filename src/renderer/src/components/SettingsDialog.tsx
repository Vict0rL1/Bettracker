import { useEffect, useId, useRef, useState } from 'react'
import { ODDS_FORMATS, type OddsFormat, type Settings, type SettingsPatch } from '../../../shared/types'
import type { Bankroll } from '../lib/bankroll'
import { fmtStake, moneyFormat } from '../lib/format'
import type { SettingsSaveState } from '../data/useSettings'
import { useLang } from '../lib/i18n'
import { formatOdds } from '../lib/odds'
import { useBox } from '../lib/useBox'
import { parseMoneyBox, unitSizePatch } from '../lib/validate'
import FieldError, { describedBy } from './FieldError'
import { CloseIcon } from './icons'
import { useDialog } from './useDialog'

interface Props {
  settings: Settings
  /** True while a change is still waiting to reach the server. */
  dirty: boolean
  /** True when what it waits for is a database migration, not the connection. */
  blocked: boolean
  /** Where the last change is: saving here, stored here and waiting, only in this window, or synced. */
  saveState: SettingsSaveState
  /** No connection: a stored change waits for it. */
  offline: boolean
  bankroll: Bankroll
  onChange: (patch: SettingsPatch) => void
  /** Closes Settings and opens the Bankroll dialog (dialogs never stack). */
  onOpenBankroll: () => void
  /** A box to open with the focus on (the ROI card's "Set a default stake"); none: as usual. */
  focus?: 'defaultStake'
  onClose: () => void
}

/** The price each format button previews: −110 / 1.91 / 10/11, the one everyone knows. */
const SAMPLE = 1.9091

/**
 * Per-user preferences. Every control applies as soon as it changes — there
 * is no save button — and the change is queued for the server the same way a
 * bet is, so it works offline and follows the user to their other devices.
 */
export default function SettingsDialog({ settings, dirty, blocked, saveState, offline, bankroll, onChange, onOpenBankroll, focus, onClose }: Props) {
  const { t } = useLang()
  const titleId = useId()
  const stakeId = useId()
  const lossId = useId()
  const unitId = useId()
  const unitsHintId = useId()
  const stakeRef = useRef<HTMLInputElement>(null)
  // Each box follows its setting until the user types in it (useBox): a
  // setting that loads or changes on another device while this is open shows
  // up here, and closing never sends back a value nobody typed.
  const stake = useBox(settings.defaultStake)
  const loss = useBox(settings.lossLimit)
  const unit = useBox(settings.unitSize)
  // What was typed and refused, per box: said under it (the box goes back to the saved value).
  const [refused, setRefused] = useState<Partial<Record<'stake' | 'loss' | 'unit', string>>>({})
  const refuse = (box: 'stake' | 'loss' | 'unit', text: string | null): void => setRefused((r) => ({ ...r, [box]: text ?? undefined }))
  const refusal = (box: 'stake' | 'loss' | 'unit') => (refused[box] === undefined ? null : { key: 'field.boxRefused' as const, vars: { value: refused[box] as string } })

  const pickFormat = (f: OddsFormat): void => {
    if (f !== settings.oddsFormat) onChange({ oddsFormat: f })
  }

  // The boxes commit on blur or Enter, and nonsense reverts to the saved
  // value. Values are checked once rounded to cents, as the database checks
  // them: a value it refuses would take the whole queued change with it.

  /** The default stake: empty means none, 0 is allowed (a free bet). */
  const commitStake = (): void => {
    const text = stake.pending()
    if (text === null) return
    const parsed = parseMoneyBox(text, { allowZero: true })
    if (parsed === 'invalid') {
      refuse('stake', text.trim())
      stake.settle(settings.defaultStake)
      return
    }
    refuse('stake', null)
    stake.settle(parsed)
    if (parsed !== settings.defaultStake) onChange({ defaultStake: parsed })
  }

  /** The loss limit: zero or empty means no limit (0.004 too: it is $0.00). */
  const commitLoss = (): void => {
    const text = loss.pending()
    if (text === null) return
    const parsed = parseMoneyBox(text, { allowZero: true })
    if (parsed === 'invalid') {
      refuse('loss', text.trim())
      loss.settle(settings.lossLimit)
      return
    }
    refuse('loss', null)
    const next = parsed === 0 ? null : parsed
    loss.settle(next)
    if (next !== settings.lossLimit) onChange({ lossLimit: next })
  }

  /** The unit size: empty means none, and clearing it turns units off with it. */
  const commitUnit = (): void => {
    const text = unit.pending()
    if (text === null) return
    const patch = unitSizePatch(text, settings)
    refuse('unit', patch === 'revert' ? text.trim() : null)
    if (patch === 'revert' || patch === null) {
      unit.settle(settings.unitSize)
      return
    }
    unit.settle(patch.unitSize ?? null)
    onChange(patch)
  }

  // Escape and the backdrop close the dialog without a blur: commit what was
  // typed first, so it is not lost on the way out.
  const commitAll = useRef<() => void>(() => {})
  commitAll.current = () => {
    commitStake()
    commitLoss()
    commitUnit()
  }
  const closeRef = useRef(onClose)
  closeRef.current = onClose
  const close = (): void => {
    commitAll.current()
    closeRef.current()
  }

  const dialogRef = useRef<HTMLDivElement>(null)
  useDialog(dialogRef, close)

  // Opened for one box: the focus goes there (the browser brings it into view; it is near the end on a phone).
  // Otherwise into the dialog itself, not a box: on a phone that would open the keyboard.
  useEffect(() => {
    if (focus === 'defaultStake') stakeRef.current?.focus()
    else dialogRef.current?.focus({ preventScroll: true })
    // Only as it opens.
  }, [])

  const sample = settings.defaultStake ?? 50
  const unitsReady = settings.unitSize !== null && settings.unitSize > 0
  // In dollars here, like the starting bankroll it is set up from.
  const bankrollText = bankroll.known ? moneyFormat(null).bankroll(bankroll.current) : bankroll.reason === 'unset' ? t('settings.bankrollNotSet') : '…'

  return (
    <div
      className="modal-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) close()
      }}
    >
      <div className="modal card settings-modal" role="dialog" aria-modal="true" aria-labelledby={titleId} tabIndex={-1} ref={dialogRef}>
        <header className="modal-head">
          <h2 id={titleId}>{t('settings.title')}</h2>
          <button type="button" className="btn-icon" aria-label={t('common.close')} onClick={close}>
            <CloseIcon />
          </button>
        </header>

        <div className="settings-row">
          <span className="field-label">{t('settings.oddsFormat')}</span>
          <div className="seg settings-seg" role="group" aria-label={t('settings.oddsFormat')}>
            {ODDS_FORMATS.map((f) => (
              <button key={f} type="button" className={`seg-btn ${settings.oddsFormat === f ? 'active' : ''}`} aria-pressed={settings.oddsFormat === f} onClick={() => pickFormat(f)}>
                <span>{t(`odds.${f}`)}</span>
                <span className="seg-sample">{formatOdds(SAMPLE, f)}</span>
              </button>
            ))}
          </div>
          <p className="hint">{t('settings.oddsHint')}</p>
        </div>

        <div className="settings-row">
          <label className="field settings-unit" htmlFor={unitId}>
            <span className="field-label">
              {t('settings.unitSize')} <span className="field-opt">{t('common.optional')}</span>
            </span>
            <div className="amount-wrap">
              <span className="amount-cur">$</span>
              <input
                id={unitId}
                type="number"
                inputMode="decimal"
                min="0.01"
                step="0.01"
                placeholder="0.00"
                value={unit.text}
                aria-invalid={refused.unit !== undefined}
                aria-describedby={describedBy(refused.unit !== undefined && `${unitId}-err`)}
                onChange={(e) => {
                  refuse('unit', null)
                  unit.edit(e.target.value)
                }}
                onBlur={commitUnit}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    commitUnit()
                  }
                }}
              />
            </div>
          </label>
          <FieldError id={`${unitId}-err`} problem={refusal('unit')} />
          <p className="hint">{t('settings.unitSizeHint')}</p>
        </div>

        <div className="settings-row">
          <span className="field-label">{t('settings.showIn')}</span>
          <div className="seg settings-seg seg-2 settings-units" role="group" aria-label={t('settings.showIn')}>
            <button type="button" className={`seg-btn ${!settings.showUnits ? 'active' : ''}`} aria-pressed={!settings.showUnits} onClick={() => settings.showUnits && onChange({ showUnits: false })}>
              <span>{t('settings.dollars')}</span>
              <span className="seg-sample">{fmtStake(sample)}</span>
            </button>
            <button
              type="button"
              className={`seg-btn ${settings.showUnits ? 'active' : ''}`}
              aria-pressed={settings.showUnits}
              disabled={!unitsReady}
              aria-describedby={unitsReady ? undefined : unitsHintId}
              onClick={() => !settings.showUnits && onChange({ showUnits: true })}
            >
              <span>{t('settings.units')}</span>
              <span className="seg-sample">{unitsReady ? moneyFormat(settings.unitSize).stake(sample) : '—'}</span>
            </button>
          </div>
          <p className="hint" id={unitsHintId}>
            {unitsReady ? t('settings.unitsHint') : t('settings.unitsNeedSize')}
          </p>
        </div>

        <div className="settings-row settings-bankroll">
          <span className="field-label">{t('settings.bankroll')}</span>
          <div className="settings-bankroll-line">
            <span className="settings-bankroll-value">{bankrollText}</span>
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => {
                commitAll.current()
                onOpenBankroll()
              }}
            >
              {bankroll.known === false && bankroll.reason === 'unset' ? t('settings.setUp') : t('settings.manage')}
            </button>
          </div>
        </div>

        <div className="settings-row">
          <label className="field settings-stake" htmlFor={stakeId}>
            <span className="field-label">
              {t('settings.defaultStake')} <span className="field-opt">{t('common.optional')}</span>
            </span>
            <div className="amount-wrap">
              <span className="amount-cur">$</span>
              <input
                ref={stakeRef}
                id={stakeId}
                type="number"
                inputMode="decimal"
                min="0"
                step="0.01"
                placeholder="0.00"
                value={stake.text}
                aria-invalid={refused.stake !== undefined}
                aria-describedby={describedBy(refused.stake !== undefined && `${stakeId}-err`)}
                onChange={(e) => {
                  refuse('stake', null)
                  stake.edit(e.target.value)
                }}
                onBlur={commitStake}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    commitStake()
                  }
                }}
              />
            </div>
          </label>
          <FieldError id={`${stakeId}-err`} problem={refusal('stake')} />
          <p className="hint">{t('settings.defaultStakeHint')}</p>
        </div>

        <div className="settings-row">
          <label className="field settings-loss" htmlFor={lossId}>
            <span className="field-label">
              {t('settings.lossLimit')} <span className="field-opt">{t('common.optional')}</span>
            </span>
            <div className="amount-wrap">
              <span className="amount-cur">$</span>
              <input
                id={lossId}
                type="number"
                inputMode="decimal"
                min="0"
                step="1"
                placeholder="0"
                value={loss.text}
                aria-invalid={refused.loss !== undefined}
                aria-describedby={describedBy(refused.loss !== undefined && `${lossId}-err`)}
                onChange={(e) => {
                  refuse('loss', null)
                  loss.edit(e.target.value)
                }}
                onBlur={commitLoss}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault()
                    commitLoss()
                  }
                }}
              />
            </div>
          </label>
          <FieldError id={`${lossId}-err`} problem={refusal('loss')} />
          <p className="hint">{t('settings.lossLimitHint')}</p>
        </div>

        <footer className="modal-actions">
          <span className={`settings-sync ${dirty ? 'is-dirty' : ''}`} aria-live="polite">
            {saveState === 'saving'
              ? t('settings.saving')
              : saveState === 'unsaved'
                ? t('settings.unsaved')
                : dirty
                  ? t(blocked ? 'settings.blocked' : offline ? 'settings.pending' : 'settings.syncing')
                  : ''}
          </span>
          <span className="spacer" />
          <button type="button" className="btn btn-ghost" onClick={close}>
            {t('common.done')}
          </button>
        </footer>
      </div>
    </div>
  )
}
