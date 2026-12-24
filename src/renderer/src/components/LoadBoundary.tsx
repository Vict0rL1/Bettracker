import { Component, Suspense, type ReactNode } from 'react'
import { isMissingPart, reloadForPart } from '../lib/appUpdate'
import { useLang } from '../lib/i18n'

interface Props {
  children: ReactNode
  /** In its place while a lazy part loads. */
  loading?: ReactNode
  /** In place of a part that failed. */
  failed?: ReactNode
  /** The part failed and the page isn't reloading for it (a dialog closes itself and says so). */
  onFail?: () => void
  /** Just before the page reloads to get the part: what to come back to. */
  onReload?: () => void
}

/**
 * A part of the app that fails takes only itself down, never the page: an
 * error nobody catches unmounts everything. A lazy part whose file is gone
 * (the app was updated while open, see lib/appUpdate.ts) reloads the page
 * once, which brings the new version; if that doesn't help, or offline, what
 * `failed` says stands. No retry in place: the browser remembers the module URL
 * that failed and rejects it again without asking the network.
 */
export default class LoadBoundary extends Component<Props, { failed: boolean; shown: boolean }> {
  state = { failed: false, shown: false }

  static getDerivedStateFromError(): { failed: boolean } {
    return { failed: true }
  }

  componentDidCatch(error: unknown): void {
    if (isMissingPart(error) && reloadForPart(this.props.onReload)) return
    this.setState({ shown: true })
    this.props.onFail?.()
  }

  render(): ReactNode {
    if (!this.state.failed) return <Suspense fallback={this.props.loading ?? null}>{this.props.children}</Suspense>
    return this.state.shown ? (this.props.failed ?? null) : null
  }
}

/** A view that couldn't load, in its place: the tabs, and the rest of the app, still work. */
export function PartFailed() {
  const { t } = useLang()
  return (
    <div className="card part-failed" role="alert">
      <p>{t('load.failed')}</p>
      <button type="button" className="btn btn-ghost" onClick={() => window.location.reload()}>
        {t('load.reload')}
      </button>
    </div>
  )
}

/** The whole app failed: the last resort (main.tsx), instead of an empty page. */
export function AppFailed() {
  const { t } = useLang()
  return (
    <div className="auth-screen">
      <div className="card auth-card" role="alert">
        <div className="auth-brand">
          <h1>{t('load.appFailed')}</h1>
        </div>
        <p className="auth-tag">{t('load.appFailedText')}</p>
        <button type="button" className="btn btn-primary" onClick={() => window.location.reload()}>
          {t('load.reload')}
        </button>
      </div>
    </div>
  )
}
