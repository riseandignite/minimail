import type { Account } from '../../shared/types'
import type { Draft } from '../store'
import { Grow } from './Grow'
import { Header, type HeaderProps } from './Header'

interface Props {
  readonly draft: Draft
  readonly accounts: readonly Account[]
  readonly sending: boolean
  readonly header: HeaderProps
  readonly onChange: (draft: Draft) => void
  readonly onSend: () => void
  readonly onDiscard: () => void
}

const nextAccount = (draft: Draft, accounts: readonly Account[]): Draft => {
  const index = accounts.findIndex((account) => account.id === draft.account)
  const next = accounts[(index + 1) % accounts.length]
  return next ? { ...draft, account: next.id } : draft
}

export const Compose = ({ draft, accounts, sending, header, onChange, onSend, onDiscard }: Props) => {
  const from = accounts.find((account) => account.id === draft.account)
  const ready = from !== undefined && draft.to.trim() !== '' && draft.body.trim() !== '' && !sending
  const send = () => {
    if (ready) onSend()
  }

  return (
    <>
      <Header
        {...header}
        toolsOnTop
        tools={[
          { label: 'Discard', onSelect: onDiscard },
          { label: sending ? 'Sending…' : 'Send', onSelect: send, strong: ready },
        ]}
      />
      <form
        className="compose"
        onSubmit={(event) => {
          event.preventDefault()
          send()
        }}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault()
            send()
          }
        }}
      >
        <div className="field">
          <span className="label">From</span>
          {/* With several accounts, selecting the name moves to the next one. */}
          <button type="button" onClick={() => onChange(nextAccount(draft, accounts))}>
            {from ? `${from.label}, ${from.email}` : 'No account connected'}
          </button>
        </div>
        <label className="field">
          <span className="label">To</span>
          <input
            autoFocus
            type="email"
            autoComplete="off"
            value={draft.to}
            onChange={(event) => onChange({ ...draft, to: event.target.value })}
          />
        </label>
        <label className="field">
          <span className="label">Subject</span>
          <input
            type="text"
            value={draft.subject}
            onChange={(event) => onChange({ ...draft, subject: event.target.value })}
          />
        </label>
        <Grow
          value={draft.body}
          placeholder="Write"
          minRows={8}
          onChange={(body) => onChange({ ...draft, body })}
        />
      </form>
    </>
  )
}
