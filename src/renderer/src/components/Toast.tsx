import { useEffect, useState } from 'react'

export interface ToastAction {
  label: string
  onClick: () => void
}

export interface ToastMsg {
  kind: 'ok' | 'error'
  text: string
  /** An offer the toast makes, e.g. Undo. The toast stays up longer when it has one. */
  action?: ToastAction
}

interface Props {
  msg: ToastMsg
  onDone: () => void
}

export default function Toast({ msg, onDone }: Props) {
  // Being read or reached with the keyboard: it stays (its fade waits too, see .toast in index.css).
  const [held, setHeld] = useState(false)
  useEffect(() => {
    if (held) return
    const t = setTimeout(onDone, msg.action ? 8000 : 4200)
    return () => clearTimeout(t)
  }, [msg, onDone, held])

  return (
    // Announced by the live region it sits in (App.tsx), which outlives it.
    <div
      className={`toast ${msg.kind}${held ? ' is-held' : ''}`}
      onPointerEnter={(e) => e.pointerType === 'mouse' && setHeld(true)}
      onPointerLeave={() => setHeld(false)}
      onFocus={() => setHeld(true)}
      onBlur={() => setHeld(false)}
    >
      <span className="toast-text">{msg.text}</span>
      {msg.action && (
        <button type="button" className="toast-action" onClick={msg.action.onClick}>
          {msg.action.label}
        </button>
      )}
    </div>
  )
}
