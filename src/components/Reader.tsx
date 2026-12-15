import { useEffect, useId, useRef, useState, type RefObject } from 'react'
import { addressProblem } from '../../shared/addresses'
import { disguisedHost, forwardText, segments, type Segment } from '../../shared/links'
import type { Attachment, Message, OutgoingFile, Thread, Unsubscribe, Unsubscribed } from '../../shared/types'
import { api, errorText, type Recipients } from '../api'
import { defaultPeople, useDraftSaver, type DraftFields, type HandedDraft, type Outgoing, type ReplyDraft, type SavedIn } from '../drafts'
import { formatFull, formatSize, snippet } from '../format'
import { Avatar, NOT_VERIFIED, unverified } from './Sender'
import { AddressInput } from './AddressInput'
import { Files } from './Files'
import { Grow } from './Grow'
import { GRAMMAR_TITLE, grammarLabel, isGrammarKey, useGrammar } from './Grammar'
import { Signature } from './Signature'
import { Header, type HeaderProps, type Tool } from './Header'

interface Props {
  readonly thread: Thread
  readonly accountLabel: string
  readonly signature: string
  readonly pictures: boolean
  readonly header: HeaderProps
  readonly tools: readonly Tool[]
  readonly onReply: (body: string, files: readonly OutgoingFile[], people: Recipients, saved: HandedDraft) => void
  readonly outgoing: readonly Outgoing[]
  readonly onUndo: () => void
  readonly onEdit: (id: string) => void
  readonly onRetry: (id: string) => void
  readonly stored?: ReplyDraft
  readonly onDraft: (draft: ReplyDraft | null) => void
  readonly onUnsubscribed: (done: Unsubscribed) => void
  readonly onForward: () => void
}

type Summary = { status: 'idle' } | { status: 'loading' } | { status: 'done'; text: string }

const LABELLED = /^([^:]{1,48}):\s+(.+)$/

const SummaryLines = ({ text, box }: { readonly text: string; readonly box: RefObject<HTMLDivElement | null> }) => (
  <div className="summary" ref={box} tabIndex={-1} role="region" aria-label="Summary">
    {text
      .split('\n')
      .map((line) => line.trim())
      .filter((line) => line !== '')
      .map((line, index) => {
        const match = LABELLED.exec(line)
        return (
          <p key={index}>
            {match ? (
              <>
                <span className="summary-label">{match[1]}</span> {match[2]}
              </>
            ) : (
              line
            )}
          </p>
        )
      })}
  </div>
)

const WAYS: Readonly<Record<Unsubscribe['via'], (to: string) => string>> = {
  post: (to) => `Tells ${to} to stop sending you this, then archives it.`,
  mail: (to) => `Sends an unsubscribe email to ${to} from this account, then archives it.`,
  web: (to) => `Opens ${URL.parse(to)?.hostname ?? to} in your browser to unsubscribe.`,
}

export const openOutside = (href: string): void => {
  const link = document.createElement('a')
  link.href = href
  link.target = '_blank'
  link.rel = 'noreferrer noopener'
  link.click()
}

const Link = ({ link }: { readonly link: Extract<Segment, { kind: 'link' }> }) => {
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

const Attached = ({
  attachments,
  onSave,
}: {
  readonly attachments: readonly Attachment[]
  readonly onSave: (attachment: Attachment) => Promise<void>
}) => {
  const [saving, setSaving] = useState<string | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const save = async (attachment: Attachment) => {
    setSaving(attachment.part)
    setProblem(null)
    try {
      await onSave(attachment)
    } catch (error) {
      setProblem(`${attachment.name} could not be saved: ${errorText(error)}`)
    }
    setSaving(null)
  }
  return (
    <div className="attached">
      <span>Attached</span>
      {attachments.map((attachment, index) =>
        attachment.part === '' ? (
          <span key={index}>{attachment.name}</span>
        ) : (
          <button
            key={attachment.part}
            type="button"
            title={`Save ${attachment.name}`}
            disabled={saving !== null}
            onClick={() => void save(attachment)}
          >
            {attachment.name}
            <span className="faint"> {saving === attachment.part ? 'saving…' : formatSize(attachment.size)}</span>
          </button>
        ),
      )}
      {problem && <p className="problem" role="alert">{problem}</p>}
    </div>
  )
}

const TALLEST_ORIGINAL = 100_000

const reportedHeight = (data: unknown): number | null => {
  if (typeof data !== 'object' || data === null || !('originalHeight' in data)) return null
  const height = data.originalHeight
  return typeof height === 'number' && Number.isFinite(height) && height > 0 ? Math.min(height, TALLEST_ORIGINAL) : null
}

const Original = ({ title, src }: { readonly title: string; readonly src: string }) => {
  const frame = useRef<HTMLIFrameElement>(null)
  const [height, setHeight] = useState<number | null>(null)
  useEffect(() => {
    const measure = (event: MessageEvent) => {
      if (event.source === null || event.source !== frame.current?.contentWindow) return
      const reported = reportedHeight(event.data)
      if (reported !== null) setHeight(reported)
    }
    window.addEventListener('message', measure)
    return () => window.removeEventListener('message', measure)
  }, [])
  return (
    <iframe
      ref={frame}
      className="original"
      title={title}
      sandbox="allow-scripts allow-popups allow-popups-to-escape-sandbox"
      referrerPolicy="no-referrer"
      src={src}
      style={height === null ? undefined : { height }}
    />
  )
}

const ORIGINAL_KEY = 'minimail:original'
const originalWanted = (): boolean => {
  try {
    return localStorage.getItem(ORIGINAL_KEY) === '1'
  } catch {
    return false
  }
}

const peopleLine = (people: Recipients): string =>
  [people.to.trim() && `to ${people.to.trim()}`, people.cc.trim() && `cc ${people.cc.trim()}`].filter(Boolean).join(', ')


const fromThread = (thread: Thread): ReplyDraft =>
  thread.draft
    ? {
        body: forwardText(thread.draft.body),
        people: { to: thread.draft.to || (thread.replyTo ?? ''), cc: thread.draft.cc },
        files: thread.draft.attachments
          .filter((attachment) => attachment.part !== '')
          .map((attachment) => ({ name: attachment.name, size: attachment.size, type: '', data: '' })),
        saved: thread.draft.id ? { id: thread.draft.id, account: thread.account } : null,
      }
    : { body: '', people: defaultPeople(thread), files: [], saved: null }

const CLOCK_SLACK_MS = 5_000

const samePeople = (a: Recipients, b: Recipients): boolean =>
  a.to.trim().toLowerCase() === b.to.trim().toLowerCase() && a.cc.trim().toLowerCase() === b.cc.trim().toLowerCase()

const EMPTY_REPLY: ReplyDraft = { body: '', people: { to: '', cc: '' }, files: [], saved: null }

const startFrom = (thread: Thread, stored: ReplyDraft | undefined): ReplyDraft => {
  if (thread.draft?.partial) return { ...EMPTY_REPLY, people: defaultPeople(thread) }
  const since = (stored?.savedAt ?? stored?.at ?? 0) + CLOCK_SLACK_MS
  const changedElsewhere =
    stored?.saved !== null && stored?.saved !== undefined &&
    (thread.draft ? thread.draft.at > since : thread.messages.some((message) => message.mine && message.at > since))
  const chosen = stored && !changedElsewhere ? stored : fromThread(thread)
  const writtenAt = chosen === stored ? stored.at : thread.draft?.at
  const fresh = defaultPeople(thread)
  const overtaken =
    writtenAt !== undefined &&
    (chosen.body.trim() !== '' || chosen.files.length > 0) &&
    thread.messages.some((message) => !message.mine && message.at > writtenAt)
  if (!overtaken || samePeople(chosen.people, fresh)) return chosen
  return { ...chosen, people: fresh, review: true, note: 'New mail came in after you wrote this, so it now goes to the people on the latest message.' }
}

const replyFields = (thread: Thread, draft: Omit<ReplyDraft, 'saved'>): DraftFields => ({
  account: thread.account,
  threadId: thread.id,
  to: draft.people.to,
  cc: draft.people.cc,
  bcc: '',
  subject: '',
  body: draft.body,
  files: draft.files,
})

interface PeopleFieldProps {
  readonly id: string
  readonly label: string
  readonly value: string
  readonly autoFocus?: boolean
  readonly onChange: (value: string) => void
  readonly onEnter: () => void
  readonly problem?: string | undefined
}

const PeopleField = ({ id, label, value, autoFocus, onChange, onEnter, problem }: PeopleFieldProps) => (
  <label className="field">
    <span className="label">{label}</span>
    <AddressInput
      id={id}
      value={value}
      autoFocus={autoFocus}
      onChange={onChange}
      onEnter={onEnter}
      {...(problem ? { 'aria-invalid': true as const, 'aria-describedby': problem } : {})}
    />
  </label>
)

const focusOn = (id: string) => (): void => document.getElementById(id)?.focus()

const keepsNothing = (): Promise<void> => Promise.resolve()

interface SendingProps {
  readonly reply: Outgoing
  readonly accountLabel: string
  readonly onUndo: () => void
  readonly onEdit: () => void
  readonly onRetry: () => void
}

const Sending = ({ reply, accountLabel, onUndo, onEdit, onRetry }: SendingProps) => (
  <section className={`msg outgoing ${reply.phase}`} aria-live="polite">
    <div className="msg-head">
      <Avatar name="You" />
      <span className="name">You</span>
      <span className="when">{reply.phase === 'failed' ? 'Not sent' : 'Sending…'}</span>
      <span className="to">from {accountLabel}</span>
      <span className="actions">
        {reply.phase === 'held' && (
          <button type="button" onClick={onUndo}>
            Undo
          </button>
        )}
        {reply.phase === 'failed' && (
          <>
            <button type="button" onClick={onEdit}>
              Edit
            </button>
            <button type="button" onClick={onRetry}>
              Retry
            </button>
          </>
        )}
      </span>
    </div>
    <Body text={reply.body} />
    {reply.files.length > 0 && (
      <Attached attachments={reply.files.map((file) => ({ part: '', name: file.name, size: file.size }))} onSave={keepsNothing} />
    )}
    {reply.problem && <p className="problem">{reply.problem}</p>}
  </section>
)

const senderLine = (message: Message, accountLabel: string): string =>
  [
    message.address && message.address !== message.from ? message.address : '',
    unverified(message) ? NOT_VERIFIED : '',
    `${message.mine ? 'from' : 'to'} ${accountLabel}`,
  ]
    .filter((part) => part !== '')
    .join(' ')

export const Reader = ({ thread, accountLabel, signature, pictures, header, tools, onReply, outgoing, onUndo, onEdit, onRetry, stored, onDraft, onUnsubscribed, onForward }: Props) => {
  const last = thread.messages[thread.messages.length - 1]
  const [open, setOpen] = useState<ReadonlySet<string>>(() => new Set(last ? [last.id] : []))
  const [start] = useState(() => startFrom(thread, stored))
  const fromGmail = start !== stored
  const frozen = thread.draft?.partial === true
  const [reply, setReply] = useState(start.body)
  const [files, setFiles] = useState<readonly OutgoingFile[]>(() => (fromGmail ? [] : start.files))
  const [loadingFiles, setLoadingFiles] = useState(() => fromGmail && start.files.length > 0)
  const [people, setPeople] = useState<Recipients>(start.people)
  const savedRef = useRef<SavedIn | null>(start.saved)
  const savedAt = useRef(start.savedAt)
  const current = useRef<Omit<ReplyDraft, 'saved'>>({ body: reply, people, files })
  current.current = { body: reply, people, files }
  const reported = useRef(onDraft)
  reported.current = onDraft
  const report = () => {
    const draft = { ...current.current, saved: savedRef.current, at: Date.now(), ...(savedAt.current ? { savedAt: savedAt.current } : {}) }
    reported.current(draft.body.trim() === '' && draft.files.length === 0 && !draft.saved ? null : draft)
  }
  const saver = useDraftSaver(
    replyFields(thread, { body: reply, people, files }),
    { saved: start.saved, content: start.unsaved ? null : replyFields(thread, start) },
    {
      paused: loadingFiles || frozen,
      onSaved: (saved) => {
        savedRef.current = saved
        savedAt.current = Date.now()
        report()
      },
      onFailed: (error) => setNote(`Draft not saved: ${errorText(error)}`),
    },
  )
  useEffect(() => {
    if (!frozen) report()
  }, [reply, people, files])
  useEffect(() => {
    if (!fromGmail || !thread.draft || frozen) return
    const draft = thread.draft
    void (async () => {
      for (const attachment of draft.attachments.filter((each) => each.part !== '')) {
        try {
          const file = await api.fetchAttachment(thread.account, thread.id, draft.messageId, attachment)
          setFiles((shown) => [...shown, file])
        } catch (error) {
          setNote(`${attachment.name} could not be loaded, so saving this draft will leave it out: ${errorText(error)}`)
        }
      }
      setLoadingFiles(false)
    })()
  }, [])
  const [editingPeople, setEditingPeople] = useState(false)
  const [wrongField, setWrongField] = useState<'to' | 'cc' | null>(null)
  const noteId = useId()
  const toField = useId()
  const ccField = useId()
  const [reviewRecipients, setReviewRecipients] = useState(start.review === true)
  const [busy, setBusy] = useState<'drafting' | 'sending' | null>(null)
  const replyForm = useRef<HTMLFormElement>(null)
  const [note, setNote] = useState<string | null>(
    frozen ? 'This thread has a draft too long to open here. Finish it in Gmail.' : start.note ?? null,
  )
  const { grammar, checking, fix: fixGrammar, undo: undoGrammar } = useGrammar(reply, setReply, !frozen)
  const [summary, setSummary] = useState<Summary>({ status: 'idle' })
  const summaryBox = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (summary.status === 'done' && document.activeElement === document.body) summaryBox.current?.focus()
  }, [summary.status])
  const [unsubscribing, setUnsubscribing] = useState(false)
  const [unsubscribeProblem, setUnsubscribeProblem] = useState<string | null>(null)
  const [original, setOriginal] = useState(originalWanted)
  const showsOriginal = (message: Message): boolean => original && message.html === true

  const toggleOriginal = () => {
    try {
      localStorage.setItem(ORIGINAL_KEY, original ? '0' : '1')
    } catch {
    }
    setOriginal(!original)
  }

  const firstName = thread.who.split(' ')[0] ?? ''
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
    if (busy !== null || frozen || checking) return
    setBusy('drafting')
    setNote(null)
    try {
      setReply((await api.draft(thread.account, thread.id, reply)).text)
    } catch (error) {
      setNote(`No draft: ${errorText(error)}`)
    }
    setBusy(null)
    replyForm.current?.querySelector('textarea')?.focus()
  }

  const blocked = reply.trim() === '' || people.to.trim() === '' || busy !== null || checking || reviewRecipients || loadingFiles || frozen
  const send = () => {
    if (blocked) return
    const wrongTo = addressProblem(people.to, 'To')
    const wrong = wrongTo ?? addressProblem(people.cc, 'Cc')
    if (wrong) {
      setNote(wrong)
      setWrongField(wrongTo ? 'to' : 'cc')
      setEditingPeople(true)
      requestAnimationFrame(focusOn(wrongTo ? toField : ccField))
      return
    }
    setNote(null)
    setWrongField(null)
    const saved = saver.handOff()
    savedRef.current = null
    onReply(reply.trim(), files, people, saved)
    setReply('')
    setFiles([])
    setEditingPeople(false)
  }

  const unsubscribe = async (how: Unsubscribe) => {
    if (how.via === 'web') {
      openOutside(how.to)
      return
    }
    if (unsubscribing) return
    setUnsubscribing(true)
    setUnsubscribeProblem(null)
    try {
      const done = await api.unsubscribe(thread, how)
      if (done.via === 'web' && !done.opened) openOutside(done.to)
      onUnsubscribed(done)
    } catch (error) {
      setUnsubscribeProblem(`Not unsubscribed: ${errorText(error)}`)
      setUnsubscribing(false)
    }
  }

  const how = thread.inSpam ? undefined : thread.unsubscribe
  const fromSender = thread.messages.filter((message) => !message.mine).at(-1)
  const unsubscribeOnSender = how !== undefined && fromSender !== undefined && isOpen(fromSender.id)
  const unsubscribeButton = how && (
    <button type="button" title={WAYS[how.via](how.to)} onClick={() => void unsubscribe(how)}>
      {unsubscribing ? 'Unsubscribing…' : 'Unsubscribe'}
    </button>
  )
  const forwardButton = (
    <button type="button" title="Forward (F)" onClick={onForward}>
      Forward
    </button>
  )

  return (
    <>
      <Header {...header} tools={tools} />
      <main id="main" tabIndex={-1}>
      <article className="thread" aria-labelledby="thread-subject">
        <h1 id="thread-subject" tabIndex={-1}>{thread.subject}</h1>
        {(summary.status !== 'done' || (how && !unsubscribeOnSender)) && (
          <div className="thread-tools">
            {summary.status !== 'done' && (
              <button
                type="button"
                aria-disabled={summary.status === 'loading'}
                onClick={() => {
                  if (summary.status !== 'loading') void runSummary()
                }}
              >
                {summary.status === 'loading' ? 'Summarizing…' : 'Summarize'}
              </button>
            )}
            {!unsubscribeOnSender && unsubscribeButton}
          </div>
        )}
        <p className="visually-hidden" role="status">
          {summary.status === 'loading' ? 'Summarizing…' : summary.status === 'done' ? 'Summary ready' : ''}
        </p>
        {unsubscribeProblem && <p className="problem" role="alert">{unsubscribeProblem}</p>}
        {summary.status === 'done' && <SummaryLines text={summary.text} box={summaryBox} />}

        {thread.messages.map((message) =>
          isOpen(message.id) ? (
            <section key={message.id} className="msg">
              <div className="msg-head">
                <Avatar name={message.from} logo={api.logoUrl(thread, message.logo)} />
                <h2 className="name">{message.from}</h2>
                <span className="when">{formatFull(message.at)}</span>
                <span className="to">{senderLine(message, accountLabel)}</span>
                <span className="actions">
                  {unsubscribeOnSender && message.id === fromSender.id && unsubscribeButton}
                  {message.html && (
                    <button
                      type="button"
                      title={original ? 'Show every message as plain text' : 'Show every message as its sender formatted it'}
                      onClick={toggleOriginal}
                    >
                      {original ? 'Text' : 'Original'}
                    </button>
                  )}
                </span>
              </div>
              {showsOriginal(message) ? (
                <Original
                  title={`Original message from ${message.from}`}
                  src={api.originalUrl(thread, message.id, pictures)}
                />
              ) : (
                <Body text={message.body} />
              )}
              {message.attachments.length > 0 && (
                <Attached
                  attachments={message.attachments}
                  onSave={(attachment) => api.saveAttachment(thread.account, thread.id, message.id, attachment)}
                />
              )}
            </section>
          ) : (
            <button
              key={message.id}
              type="button"
              className="msg folded"
              onClick={() => setOpen(new Set([...open, message.id]))}
            >
              <Avatar name={message.from} logo={api.logoUrl(thread, message.logo)} />
              <span className="name">{message.from}</span>
              {unverified(message) && <span className="to">{NOT_VERIFIED}</span>}
              <span className="snippet">{snippet(message.body)}</span>
              <span className="when">{formatFull(message.at)}</span>
            </button>
          ),
        )}

        {outgoing.map((reply) => (
          <Sending
            key={reply.id}
            reply={reply}
            accountLabel={accountLabel}
            onUndo={onUndo}
            onEdit={() => onEdit(reply.id)}
            onRetry={() => onRetry(reply.id)}
          />
        ))}

        {!thread.inSpam && (
          <form
            ref={replyForm}
            aria-label="Reply"
            className={reply === '' && files.length === 0 && busy === null ? 'reply' : 'reply started'}
            onSubmit={(event) => {
              event.preventDefault()
              void send()
            }}
          >
            <div className="msg-head">
              <Avatar name="You" />
              <span className="name">You</span>
              <span className="to">
                from {accountLabel}
                {!editingPeople && peopleLine(people) !== '' ? ` ${peopleLine(people)}` : ''}
              </span>
              <span className="actions">
                {!editingPeople && (
                  <button type="button" onClick={() => setEditingPeople(true)}>
                    Change<span className="visually-hidden"> recipients</span>
                  </button>
                )}
              </span>
            </div>
            {editingPeople && (
              <div className="people">
                <PeopleField id={toField} label="To" autoFocus value={people.to} onChange={(to) => setPeople({ ...people, to })} onEnter={focusOn(ccField)} problem={wrongField === 'to' && note ? noteId : undefined} />
                <PeopleField id={ccField} label="Cc" value={people.cc} onChange={(cc) => setPeople({ ...people, cc })} onEnter={focusOn('reply')} problem={wrongField === 'cc' && note ? noteId : undefined} />
              </div>
            )}
            {reviewRecipients && (
              <button type="button" onClick={() => { setReviewRecipients(false); setNote(null) }}>
                Confirm recipients: {peopleLine(people)}
              </button>
            )}
            <Grow
              id="reply"
              value={reply}
              placeholder={firstName ? `Reply to ${firstName}` : 'Reply'}
              label={firstName ? `Reply to ${firstName}` : 'Reply'}
              disabled={frozen}
              readOnly={busy !== null || checking}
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
                if (isGrammarKey(event)) {
                  event.preventDefault()
                  void fixGrammar()
                }
              }}
            />
            {signature !== '' && <Signature text={signature} />}
            <div className="reply-more">
              {forwardButton}
              <Files files={files} disabled={frozen} onChange={setFiles} />
            </div>
            <div className="reply-actions">
              <button type="submit" className="strong" title="Send (⌘↵)" disabled={blocked}>
                {loadingFiles ? 'Attaching…' : 'Send'}
              </button>
              <button type="button" title="Write the full reply from your notes (⌘J)" onClick={() => void runDraft()} disabled={busy !== null || frozen}>
                {busy === 'drafting' ? 'Drafting…' : 'Draft'}
              </button>
              <button
                type="button"
                title={GRAMMAR_TITLE}
                onClick={() => (grammar.status === 'fixed' ? undoGrammar() : void fixGrammar())}
                disabled={busy !== null || frozen || checking}
              >
                {grammarLabel(grammar)}
              </button>
              {!note && <span className="hint">Jot a few words, then Draft writes the full reply.</span>}
            </div>
            {note && <p className="problem note" role="alert" id={noteId}>{note}</p>}
            {grammar.status === 'note' && <p className="hint grammar-note" role="status">{grammar.text}</p>}
          </form>
        )}
        {thread.inSpam && <div className="reply-more">{forwardButton}</div>}
      </article>
      </main>
    </>
  )
}
