import { present, type ErrorEnvelope } from 'treasure-bin/src/err/index.ts'

interface Props {
  error: ErrorEnvelope | string
  onClose?: () => void
}

/**
 * Wyświetla błąd użytkownikowi: tylko `message_for_user` plus kod i `correlation_id`.
 * `message_for_dev` nigdy nie trafia do UI (ERR-R002, ERR-R011).
 */
export default function ErrorBox({ error, onClose }: Props): React.JSX.Element {
  if (typeof error === 'string') {
    return (
      <div className="error">
        <div>{error}</div>
      </div>
    )
  }
  const shown = present(error)
  return (
    <div className="error">
      <div>{shown.text}</div>
      <div className="hint">
        kod: {error.code} · id: {shown.correlationId}{' '}
        <button className="secondary" onClick={() => void navigator.clipboard.writeText(shown.correlationId)}>
          Kopiuj ID błędu
        </button>
        {onClose && (
          <button className="secondary" onClick={onClose}>
            Zamknij
          </button>
        )}
      </div>
    </div>
  )
}
