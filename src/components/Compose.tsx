import { useEffect, useId, useRef, useState } from 'react'
import { addressProblem } from '../../shared/addresses'
import type { Account } from '../../shared/types'
import type { Draft } from '../store'
import { AddressInput } from './AddressInput'
import { Files } from './Files'
import { GRAMMAR_TITLE, grammarLabel, isGrammarKey, useGrammar } from './Grammar'
import { Grow } from './Grow'
import { Signature } from './Signature'
import { Header, type HeaderProps } from './Header'

interface Props {
  readonly draft: Draft
  readonly accounts: readonly Account[]
  readonly header: HeaderProps
  readonly attaching: boolean
  readonly onChange: (draft: Draft) => void
  readonly onSend: () => void
  readonly onDiscard: () => void
}

const nextAccount = (draft: Draft, accounts: readonly Account[]): Draft => {
  const index = accounts.findIndex((account) => account.id === draft.account)
  const next = accounts[(index + 1) % accounts.length]
  return next ? { ...draft, account: next.id } : draft
}

interface Problem {
  readonly text: string
  readonly field: string
}

const problemWith = (draft: Draft, connected: boolean, attaching: boolean): Problem | null => {
  if (!connected) return { text: 'Connect a Gmail account in Settings first.', field: 'compose-to' }
  if (draft.to.trim() === '') return { text: 'Add someone to send this to.', field: 'compose-to' }
  const fields = [['to', 'To'], ['cc', 'Cc'], ['bcc', 'Bcc']] as const
  for (const [field, label] of fields) {
    const wrong = addressProblem(draft[field], label)
    if (wrong) return { text: wrong, field: `compose-${field}` }
  }
  if (draft.body.trim() === '') return { text: 'Write the message first.', field: 'compose-body' }
  if (attaching) return { text: 'Attachments are still being added.', field: 'compose-body' }
  return null
}

export const Compose = ({ draft, accounts, header, attaching, onChange, onSend, onDiscard }: Props) => {
  const from = accounts.find((account) => account.id === draft.account)
  const [copies, setCopies] = useState(draft.cc !== '' || draft.bcc !== '')
  const [problem, setProblem] = useState<Problem | null>(null)
  const problemId = useId()
  const fromLabel = useId()
  const fromButton = useId()
  const flagged = (field: string) =>
    problem?.field === field ? { 'aria-invalid': true as const, 'aria-describedby': problemId } : {}
  const ready = problemWith(draft, from !== undefined, attaching) === null
  const latest = useRef(draft)
  latest.current = draft
  const { grammar, checking, fix, undo } = useGrammar(draft.body, (body) => onChange({ ...latest.current, body }))
  const grammarTool = () => (grammar.status === 'fixed' ? undo() : void fix())
  useEffect(() => setProblem(null), [draft.to, draft.cc, draft.bcc, draft.body])
  const send = () => {
    const found = problemWith(draft, from !== undefined, attaching)
    if (found === null) return onSend()
    setProblem(found)
    requestAnimationFrame(() => document.getElementById(found.field)?.focus())
  }

  return (
    <>
      <Header
        {...header}
        toolsOnTop
        tools={[
          { label: 'Discard', onSelect: onDiscard },
          { label: grammarLabel(grammar), title: GRAMMAR_TITLE, onSelect: grammarTool },
          { label: attaching ? 'Attaching…' : 'Send', keys: '⌘↵', onSelect: send, strong: ready },
        ]}
      />
      <main id="main" tabIndex={-1}>
      <h1 className="visually-hidden" tabIndex={-1}>New message</h1>
      <form
        className="compose"
        aria-label="New message"
        onSubmit={(event) => {
          event.preventDefault()
          send()
        }}
        onKeyDown={(event) => {
          if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
            event.preventDefault()
            send()
          }
          if (isGrammarKey(event)) {
            event.preventDefault()
            void fix()
          }
        }}
      >
        <div className="field">
          <span className="label" id={fromLabel}>From</span>
          <button
            type="button"
            id={fromButton}
            aria-labelledby={`${fromLabel} ${fromButton}`}
            title={accounts.length > 1 ? 'Send from the next account' : undefined}
            onClick={() => onChange(nextAccount(draft, accounts))}
          >
            {from ? `${from.label}, ${from.email}` : 'No account connected'}
          </button>
        </div>
        <div className="field">
          <label className="label" htmlFor="compose-to">To</label>
          <AddressInput
            id="compose-to"
            autoFocus
            {...flagged('compose-to')}
            value={draft.to}
            onChange={(to) => onChange({ ...draft, to })}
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
              <AddressInput
                id={`compose-${field}`}
                autoFocus={field === 'cc'}
                {...flagged(`compose-${field}`)}
                value={draft[field]}
                onChange={(next) => onChange({ ...draft, [field]: next })}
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
        {problem && (
          <p className="problem" role="alert" id={problemId}>
            {problem.text}
          </p>
        )}
        <Grow
          id="compose-body"
          value={draft.body}
          placeholder="Write"
          label="Message"
          {...flagged('compose-body')}
          minRows={8}
          readOnly={checking}
          onChange={(body) => onChange({ ...draft, body })}
        />
        {grammar.status === 'note' && <p className="hint grammar-note" role="status">{grammar.text}</p>}
        {from && from.signature !== '' && <Signature text={from.signature} />}
        <Files files={draft.files} onChange={(files) => onChange({ ...draft, files })} />
      </form>
      </main>
    </>
  )
}
