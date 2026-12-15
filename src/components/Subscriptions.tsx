import { useEffect, useRef, useState } from 'react'
import type { Subscription, Subscriptions as Found } from '../../shared/types'
import { api, errorText } from '../api'
import { conversations, formatShort } from '../format'
import { isTyping } from '../keys'
import { singleKeyAllowed } from '../shortcuts'
import {
  leftInInbox,
  outcomeOf,
  pageOf,
  selectable,
  statusText,
  statusTitle,
  subscriptionKey,
  summaryText,
  type Outcome,
  type ThreadRef,
} from '../subscriptions'
import { Header, type HeaderProps, type Tool } from './Header'
import { openOutside } from './Reader'
import { Avatar } from './Sender'

interface Props {
  readonly header: HeaderProps
  readonly account: string
  readonly accountLabels: ReadonlyMap<string, string> | null
  readonly onClose: () => void
  readonly onArchive: (threads: readonly ThreadRef[]) => void
  readonly onToast: (text: string) => void
}

type Loading = { readonly status: 'loading' } | { readonly status: 'failed'; readonly text: string } | { readonly status: 'loaded'; readonly found: Found }

const emails = (count: number): string => (count === 1 ? '1 email' : `${count} emails`)
export const Subscriptions = ({ header, account, accountLabels, onClose, onArchive, onToast }: Props) => {
  const [loading, setLoading] = useState<Loading>({ status: 'loading' })
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [outcomes, setOutcomes] = useState<ReadonlyMap<string, Outcome>>(new Map())
  const [archived, setArchived] = useState<ReadonlySet<string>>(new Set())
  const [running, setRunning] = useState(false)
  const [cursor, setCursor] = useState(0)
  const current = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    let live = true
    api
      .subscriptions(account)
      .then((found) => live && setLoading({ status: 'loaded', found }))
      .catch((error: unknown) => live && setLoading({ status: 'failed', text: errorText(error) }))
    return () => {
      live = false
    }
  }, [account])

  const items = loading.status === 'loaded' ? loading.found.subscriptions : []
  const chosen = items.filter((item) => selected.has(subscriptionKey(item)))
  const inbox = leftInInbox(items, outcomes, archived)

  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const toggle = (item: Subscription) => {
    if (running || !selectable(item, outcomes.get(subscriptionKey(item)))) return
    const key = subscriptionKey(item)
    setSelected((was) => {
      const next = new Set(was)
      if (!next.delete(key)) next.add(key)
      return next
    })
  }

  const openPage = (item: Subscription) => {
    const page = pageOf(item, outcomes.get(subscriptionKey(item)))
    if (page === null) return
    openOutside(page)
    setOutcomes((was) => new Map(was).set(subscriptionKey(item), { kind: 'opened' }))
  }

  const unsubscribeChosen = async () => {
    if (running || chosen.length === 0) return
    setRunning(true)
    const results: Outcome[] = []
    for (const item of chosen) {
      const key = subscriptionKey(item)
      setOutcomes((was) => new Map(was).set(key, { kind: 'working' }))
      const outcome = await api
        .unsubscribe({ account: item.account, id: item.thread }, item.how, true)
        .then(outcomeOf)
        .catch((error: unknown): Outcome => ({ kind: 'failed', text: errorText(error) }))
      results.push(outcome)
      setOutcomes((was) => new Map(was).set(key, outcome))
      setSelected((was) => {
        const next = new Set(was)
        next.delete(key)
        return next
      })
    }
    setRunning(false)
    onToast(summaryText(results))
  }

  const archiveInbox = () => {
    if (inbox.length === 0) return
    onArchive(inbox)
    setArchived((was) => new Set([...was, ...items.filter((item) => outcomes.get(subscriptionKey(item))?.kind === 'done').map(subscriptionKey)]))
  }

  const latest = useRef({ items, cursor, toggle, openPage, unsubscribeChosen })
  latest.current = { items, cursor, toggle, openPage, unsubscribeChosen }

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey || isTyping(event.target) || !singleKeyAllowed(event.key)) return
      const { items, cursor, toggle, openPage, unsubscribeChosen } = latest.current
      const item = items[cursor]
      const step =
        event.key === 'j' || event.key === 'ArrowDown'
          ? () => setCursor(Math.min(items.length - 1, cursor + 1))
          : event.key === 'k' || event.key === 'ArrowUp'
            ? () => setCursor(Math.max(0, cursor - 1))
            : event.key === 'x' && item
              ? () => toggle(item)
              : event.key === 'Enter' && item
                ? () => (pageOf(item, outcomes.get(subscriptionKey(item))) === null ? toggle(item) : openPage(item))
                : event.key === 'u'
                  ? () => void unsubscribeChosen()
                  : null
      if (!step) return
      event.preventDefault()
      step()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const tools: Tool[] = [
    ...(running
      ? [{ label: 'Unsubscribing…', onSelect: () => undefined }]
      : chosen.length > 0
        ? [
            { label: `Unsubscribe from ${chosen.length}`, keys: 'U', strong: true, onSelect: () => void unsubscribeChosen() },
            { label: 'Clear', onSelect: () => setSelected(new Set()) },
          ]
        : []),
    { label: 'Close', keys: 'Esc', onSelect: onClose },
  ]

  return (
    <>
      <Header {...header} tools={tools} />
      <main id="main" tabIndex={-1}>
      <h1 className="page-title" tabIndex={-1}>Subscriptions</h1>
      <p className="subscriptions-about">
        Senders whose mail offers an unsubscribe, from the last six months. Select them with X, then Unsubscribe. Nothing
        is selected for you.
      </p>
      <div role="status">
        {loading.status === 'loading' && <p className="empty">Looking through your mail…</p>}
      </div>
      {loading.status === 'failed' && <p className="empty" role="alert">Could not look: {loading.text}</p>}
      {loading.status === 'loaded' && loading.found.problem && <p className="problem">{loading.found.problem}</p>}
      {loading.status === 'loaded' && items.length === 0 && <p className="empty">No mail with an unsubscribe in the last six months.</p>}
      {inbox.length > 0 && !running && (
        <p className="subscriptions-next">
          <button type="button" className="strong" onClick={archiveInbox}>
            Archive their {conversations(inbox.length)} in Inbox
          </button>
        </p>
      )}
      {items.length > 0 && (
        <ul className={accountLabels ? 'list subscriptions with-accounts' : 'list subscriptions'}>
          {items.map((item, index) => {
            const key = subscriptionKey(item)
            const outcome = outcomes.get(key)
            const picked = selected.has(key)
            const page = pageOf(item, outcome)
            const quiet = !selectable(item, outcome) && page === null
            const when = (time: number) => formatShort(time)
            return (
              <li key={key}>
                <button
                  type="button"
                  className={['row', picked ? 'picked' : '', quiet ? 'settled' : ''].filter(Boolean).join(' ')}
                  aria-pressed={selectable(item, outcome) ? picked : undefined}
                  aria-current={index === cursor ? 'true' : undefined}
                  ref={index === cursor ? current : undefined}
                  title={statusTitle(item, outcome, when)}
                  onPointerMove={() => index !== cursor && setCursor(index)}
                  onClick={() => (page === null ? toggle(item) : openPage(item))}
                >
                  {picked ? <span className="avatar check" aria-hidden="true">✓</span> : <Avatar name={item.sender} />}
                  {picked && <span className="visually-hidden">Selected, </span>}
                  <span className="who">{item.sender}</span>
                  <span className="line">
                    <span className="subject">{emails(item.count)}</span>
                    <span className="snippet">{item.address}</span>
                  </span>
                  <span className={outcome?.kind === 'failed' || item.stillSending ? 'tag alarm' : page !== null ? 'tag draft' : 'tag'}>
                    {page !== null && outcome?.kind !== 'page' ? 'Open their page' : statusText(item, outcome, when)}
                  </span>
                  {accountLabels && <span className="account">{accountLabels.get(item.account) ?? ''}</span>}
                  <span className="when">{formatShort(item.last)}</span>
                </button>
              </li>
            )
          })}
        </ul>
      )}
      </main>
    </>
  )
}
