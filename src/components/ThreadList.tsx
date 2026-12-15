import { api } from '../api'
import { Avatar } from './Sender'
import { useEffect, useRef, type PointerEvent } from 'react'
import { CONVERSATION, type Thread } from '../../shared/types'
import { formatShort, snippet } from '../format'
import type { RowStatus } from '../store'

export type Picking = 'one' | 'run'

export const rowKey = (thread: Pick<Thread, 'account' | 'id'>): string => `${thread.account}:${thread.id}`

interface Props {
  readonly threads: readonly Thread[]
  readonly cursor: number
  readonly selected: ReadonlySet<string>
  readonly onPick: (thread: Thread, how: Picking) => void
  readonly accountLabels: ReadonlyMap<string, string> | null
  readonly onOpen: (thread: Thread) => void
  readonly onPoint: (thread: Thread) => void
  readonly drafts: boolean
  readonly snoozed: boolean
  readonly outgoing: ReadonlyMap<string, RowStatus>
  readonly onToggleRead: (thread: Thread) => void
  readonly more: { readonly loading: boolean; readonly onMore: () => void } | null
}

const LOAD_AHEAD_PX = 1200

const More = ({ loading, onMore }: { readonly loading: boolean; readonly onMore: () => void }) => {
  const button = useRef<HTMLButtonElement>(null)
  const latest = useRef(onMore)
  latest.current = onMore

  useEffect(() => {
    const target = button.current
    if (!target || loading) return
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) latest.current()
      },
      { rootMargin: `0px 0px ${LOAD_AHEAD_PX}px 0px` },
    )
    watcher.observe(target)
    return () => watcher.disconnect()
  }, [loading])

  return (
    <button ref={button} type="button" className="more faint" aria-disabled={loading} onClick={loading ? undefined : onMore}>
      {loading ? 'Loading' : 'More'}
    </button>
  )
}

const rowClass = (thread: Thread, picked: boolean): string => ['row', thread.unread ? 'unread' : '', picked ? 'picked' : ''].filter(Boolean).join(' ')

export const ThreadList = ({ threads, cursor, selected, onPick, accountLabels, onOpen, onPoint, drafts, snoozed, outgoing, onToggleRead, more }: Props) => {
  const current = useRef<HTMLButtonElement>(null)
  const pointed = useRef(false)
  const pointer = useRef({ x: Number.NaN, y: Number.NaN })

  useEffect(() => {
    if (pointed.current) pointed.current = false
    else current.current?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  const pointAt = (thread: Thread, index: number) => {
    if (index === cursor) return
    pointed.current = true
    onPoint(thread)
  }

  const moved = (event: PointerEvent<HTMLButtonElement>): boolean => {
    const was = pointer.current
    pointer.current = { x: event.clientX, y: event.clientY }
    return event.pointerType !== 'mouse' || was.x !== event.clientX || was.y !== event.clientY
  }

  return (
    <>
      <ul className={accountLabels ? 'list with-accounts' : 'list'}>
        {threads.map((thread, index) => {
          const last = thread.messages[thread.messages.length - 1]
          const sender = thread.messages.findLast((message) => !message.mine)
          const shown = drafts && thread.draft
            ? { body: thread.draft.body, at: thread.draft.at }
            : { body: last?.body ?? '', at: snoozed && thread.snoozedUntil !== undefined ? thread.snoozedUntil : last?.at ?? 0 }
          const tag = thread.draft && !drafts
            ? 'Draft'
            : thread.snoozedUntil !== undefined && !snoozed && !thread.inInbox
              ? 'Snoozed'
              : thread.tag && thread.tag !== CONVERSATION ? thread.tag : ''
          const picked = selected.has(rowKey(thread))
          return (
            <li key={rowKey(thread)}>
              <button
                type="button"
                className={rowClass(thread, picked)}
                aria-pressed={selected.size > 0 ? picked : undefined}
                ref={index === cursor ? current : undefined}
                aria-current={index === cursor ? 'true' : undefined}
                onPointerMove={(event) => {
                  if (moved(event)) pointAt(thread, index)
                }}
                onFocus={() => pointAt(thread, index)}
                onMouseDown={(event) => {
                  if (event.shiftKey) event.preventDefault()
                }}
                onClick={(event) => {
                  if (event.metaKey || event.ctrlKey) onPick(thread, 'one')
                  else if (event.shiftKey) onPick(thread, 'run')
                  else onOpen(thread)
                }}
              >
                {picked ? <span className="avatar check" aria-hidden="true">✓</span> : <Avatar name={thread.who} logo={api.logoUrl(thread, sender?.logo)} />}
                {(picked || thread.unread) && (
                  <span className="visually-hidden">{[picked ? 'Selected' : '', thread.unread ? 'Unread' : ''].filter(Boolean).join(', ')}, </span>
                )}
                <span className="who">
                  {thread.who}
                  {thread.messages.length > 1 && (
                    <span className="replies">
                      {thread.messages.length}
                      <span className="visually-hidden"> messages</span>
                    </span>
                  )}
                </span>
                <span className="line">
                  <span className="subject">{thread.subject}</span>
                  <span className="snippet">{snippet(shown.body)}</span>
                </span>
                <span className={tag === 'Draft' || tag === 'Snoozed' ? 'tag draft' : 'tag'}>{tag}</span>
                {accountLabels && <span className="account">{accountLabels.get(thread.account) ?? ''}</span>}
                <span className="when">{outgoing.get(`${thread.account}:${thread.id}`) ?? formatShort(shown.at)}</span>
              </button>
              <button
                type="button"
                className="mark"
                tabIndex={-1}
                aria-label={thread.unread ? 'Mark read' : 'Mark unread'}
                title={thread.unread ? 'Mark read' : 'Mark unread'}
                onClick={() => onToggleRead(thread)}
              />
            </li>
          )
        })}
      </ul>
      {more && <More {...more} />}
    </>
  )
}
