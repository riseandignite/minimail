import { useState } from 'react'
import type { Account } from '../../shared/types'
import type { Draft } from '../store'
import { Files } from './Files'
import { Grow } from './Grow'
import { Signature } from './Signature'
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
  // Cc and Bcc stay hidden until asked for, or while either holds an address.
  const [copies, setCopies] = useState(draft.cc !== '' || draft.bcc !== '')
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
        <div className="field">
          <label className="label" htmlFor="compose-to">To</label>
          <input
            id="compose-to"
            autoFocus
            type="text"
            inputMode="email"
            autoCapitalize="off"
            spellCheck={false}
            autoComplete="off"
            value={draft.to}
            onChange={(event) => onChange({ ...draft, to: event.target.value })}
          />
          {!copies && (
            <button type="button" className="faint" onClick={() => setCopies(true)}>
              Cc Bcc
            </button>
          )}
        </div>
        {copies &&
          (['cc', 'bcc'] as const).map((field) => (
            <label key={field} className="field">
              <span className="label">{field === 'cc' ? 'Cc' : 'Bcc'}</span>
              <input
                autoFocus={field === 'cc'}
                type="text"
                inputMode="email"
                autoCapitalize="off"
                spellCheck={false}
                autoComplete="off"
                value={draft[field]}
                onChange={(event) => onChange({ ...draft, [field]: event.target.value })}
              />
            </label>
          ))}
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
        {from && from.signature !== '' && <Signature text={from.signature} />}
        <Files files={draft.files} disabled={sending} onChange={(files) => onChange({ ...draft, files })} />
      </form>
    </>
  )
}
