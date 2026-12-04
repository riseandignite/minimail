import { useState } from 'react'
import { disguisedHost, segments, type Segment } from '../../shared/links'
import type { Thread, ThreadAction } from '../../shared/types'
import { api, errorText } from '../api'
import { formatFull, snippet } from '../format'
import { Grow } from './Grow'
import { Header, type HeaderProps, type Tool } from './Header'

interface Props {
  readonly thread: Thread
  readonly accountLabel: string
  readonly header: HeaderProps
  readonly onAct: (action: ThreadAction) => void
  readonly onReply: (body: string) => Promise<void>
}

type Summary = { status: 'idle' } | { status: 'loading' } | { status: 'done'; text: string }

const toolsFor = (thread: Thread, onAct: Props['onAct']): Tool[] => {
  if (thread.inSpam) return [{ label: 'Not spam', onSelect: () => onAct('inbox') }]
  if (!thread.inInbox) return [{ label: 'Move to inbox', onSelect: () => onAct('inbox') }]
  return [
    { label: 'Archive', onSelect: () => onAct('archive') },
    { label: 'Spam', onSelect: () => onAct('spam') },
    { label: 'Unread', onSelect: () => onAct('unread') },
  ]
}

const Link = ({ link }: { readonly link: Extract<Segment, { kind: 'link' }> }) => {
  // Words that name one site on a link to another get the real one spelled out.
  const real = disguisedHost(link.text, link.href)
  return (
    <>
      <a href={link.href} title={link.href} target="_blank" rel="noreferrer noopener">
        {link.text}
      </a>
      {real && <span className="faint"> (goes to {real})</span>}
    </>
  )
}

const Body = ({ text }: { readonly text: string }) => (
  <p className="body">
    {segments(text).map((segment, index) =>
      segment.kind === 'link' ? <Link key={index} link={segment} /> : segment.text,
    )}
  </p>
)

export const Reader = ({ thread, accountLabel, header, onAct, onReply }: Props) => {
  const last = thread.messages[thread.messages.length - 1]
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(last ? [last.id] : []))
  const [reply, setReply] = useState('')
  const [busy, setBusy] = useState<'drafting' | 'sending' | null>(null)
  const [note, setNote] = useState<string | null>(null)
  const [summary, setSummary] = useState<Summary>({ status: 'idle' })

  const firstName = thread.who.split(' ')[0] ?? ''
  // A message sent from this screen is new to `open`; show it expanded.
  const isOpen = (id: string): boolean => open.has(id) || id === last?.id

  const runSummary = async () => {
    setSummary({ status: 'loading' })
    try {
      setSummary({ status: 'done', text: (await api.summary(thread.account, thread.id)).text })
    } catch (error) {
      setSummary({ status: 'done', text: `No summary: ${errorText(error)}` })
    }
  }

  const runDraft = async () => {
    setBusy('drafting')
    setNote(null)
    try {
      setReply((await api.draft(thread.account, thread.id, reply)).text)
    } catch (error) {
      setNote(`No draft: ${errorText(error)}`)
    }
    setBusy(null)
  }

  const send = async () => {
    if (reply.trim() === '' || busy) return
    setBusy('sending')
    setNote(null)
    try {
      await onReply(reply.trim())
      setReply('')
    } catch (error) {
      setNote(`Not sent: ${errorText(error)}`)
    }
    setBusy(null)
  }

  const tools: Tool[] = [
    ...toolsFor(thread, onAct),
    ...(summary.status === 'idle' ? [{ label: 'Summarize', onSelect: () => void runSummary() }] : []),
  ]

  return (
    <>
      <Header {...header} tools={tools} />
      <article className="thread">
        <h1>{thread.subject}</h1>
        {summary.status === 'loading' && <p className="summary">Summarizing…</p>}
        {summary.status === 'done' && <p className="summary">{summary.text}</p>}

        {thread.messages.map((message) =>
          isOpen(message.id) ? (
            <section key={message.id} className="msg">
              <div className="msg-head">
                <span className="name">{message.from}</span>
                {/* A name is whatever the sender typed; the address is what Gmail saw. */}
                {message.address && message.address !== message.from && (
                  <span className="to">{message.address}</span>
                )}
                {/* Gmail could not tie this mail to the domain it claims to come from. */}
                {message.unverified && <span className="to">(not verified)</span>}
                <span className="to">
                  {message.mine ? 'from' : 'to'} {accountLabel}
                </span>
                <span className="when">{formatFull(message.at)}</span>
              </div>
              <Body text={message.body} />
              {message.attachments.length > 0 && (
                <p className="attached">Attached: {message.attachments.join(', ')}</p>
              )}
            </section>
          ) : (
            <button
              key={message.id}
              type="button"
              className="msg folded"
              onClick={() => setOpen(new Set([...open, message.id]))}
            >
              <span className="name">{message.from}</span>
              <span className="snippet">{snippet(message.body)}</span>
              <span className="when">{formatFull(message.at)}</span>
            </button>
          ),
        )}

        {!thread.inSpam && (
          <form
            className={reply === '' ? 'reply' : 'reply started'}
            onSubmit={(event) => {
              event.preventDefault()
              void send()
            }}
          >
            {/* Same heading as a message, so the reply reads as the next one in the thread. */}
            <div className="msg-head">
              <span className="name">You</span>
              <span className="to">
                from {accountLabel}
                {thread.replyTo ? ` to ${thread.replyTo}` : ''}
              </span>
            </div>
            <Grow
              id="reply"
              value={reply}
              placeholder={firstName ? `Reply to ${firstName}` : 'Reply'}
              disabled={busy !== null}
              onChange={setReply}
              onKeyDown={(event) => {
                if (!(event.metaKey || event.ctrlKey)) return
                if (event.key === 'Enter') {
                  event.preventDefault()
                  void send()
                }
                if (event.key === 'j') {
                  event.preventDefault()
                  void runDraft()
                }
              }}
            />
            <div className="reply-actions">
              <button type="submit" className="strong" disabled={reply.trim() === '' || busy !== null}>
                {busy === 'sending' ? 'Sending…' : 'Send'}
              </button>
              <button type="button" onClick={() => void runDraft()} disabled={busy !== null}>
                {busy === 'drafting' ? 'Drafting…' : 'Draft'}
              </button>
              <span className="hint">{note ?? 'Jot a few words, then Draft writes the full reply.'}</span>
            </div>
          </form>
        )}
      </article>
    </>
  )
}
