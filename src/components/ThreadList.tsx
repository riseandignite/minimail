import { api } from '../api'
import { Avatar } from './Sender'
import { useEffect, useRef } from 'react'
import { CONVERSATION, type Thread } from '../../shared/types'
import { formatShort, snippet } from '../format'

interface Props {
  readonly threads: readonly Thread[]
  readonly cursor: number
  /** Account id to short name. Passed only when several accounts are mixed in the list. */
  readonly accountLabels: ReadonlyMap<string, string> | null
  readonly onOpen: (thread: Thread) => void
  /** Flip a thread between read and unread without opening it. */
  readonly onToggleRead: (thread: Thread) => void
}

export const ThreadList = ({ threads, cursor, accountLabels, onOpen, onToggleRead }: Props) => {
  const current = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  return (
    <ul className={accountLabels ? 'list with-accounts' : 'list'}>
      {threads.map((thread, index) => {
        const last = thread.messages[thread.messages.length - 1]
        const sender = thread.messages.findLast((message) => !message.mine)
        return (
          <li key={`${thread.account}:${thread.id}`}>
            <button
              type="button"
              className={thread.unread ? 'row unread' : 'row'}
              ref={index === cursor ? current : undefined}
              aria-current={index === cursor ? 'true' : undefined}
              onClick={() => onOpen(thread)}
            >
              {/* The list shows the name alone; the address is beside it once the thread is open. */}
              <Avatar name={thread.who} logo={api.logoUrl(thread, sender?.logo)} />
              <span className="who">
                {thread.who}
                {thread.messages.length > 1 && <span className="replies">{thread.messages.length}</span>}
              </span>
              <span className="line">
                <span className="subject">{thread.subject}</span>
                <span className="snippet">{snippet(last?.body ?? '')}</span>
              </span>
              {/* Mail from a person needs no label; only automated mail gets one. */}
              <span className="tag">{thread.tag && thread.tag !== CONVERSATION ? thread.tag : ''}</span>
              {accountLabels && <span className="account">{accountLabels.get(thread.account) ?? ''}</span>}
              <span className="when">{formatShort(last?.at ?? 0)}</span>
            </button>
            {/* A sibling of the row, not inside it: a button cannot hold another button.
                Out of the tab order, since U does the same from the keyboard. */}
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
  )
}
