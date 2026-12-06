import { api } from '../api'
import { Avatar } from './Sender'
import { useEffect, useRef } from 'react'
import { CONVERSATION, type Thread } from '../../shared/types'
import { formatShort, snippet } from '../format'

interface Props {
  readonly threads: readonly Thread[]
  readonly cursor: number
  readonly accountLabels: ReadonlyMap<string, string> | null
  readonly onOpen: (thread: Thread) => void
  readonly drafts: boolean
  readonly onToggleRead: (thread: Thread) => void
}

export const ThreadList = ({ threads, cursor, accountLabels, onOpen, drafts, onToggleRead }: Props) => {
  const current = useRef<HTMLButtonElement>(null)

  useEffect(() => {
    current.current?.scrollIntoView({ block: 'nearest' })
  }, [cursor])

  return (
    <ul className={accountLabels ? 'list with-accounts' : 'list'}>
      {threads.map((thread, index) => {
        const last = thread.messages[thread.messages.length - 1]
        const sender = thread.messages.findLast((message) => !message.mine)
        const shown = drafts && thread.draft ? { body: thread.draft.body, at: thread.draft.at } : { body: last?.body ?? '', at: last?.at ?? 0 }
        const tag = thread.draft && !drafts ? 'Draft' : thread.tag && thread.tag !== CONVERSATION ? thread.tag : ''
        return (
          <li key={`${thread.account}:${thread.id}`}>
            <button
              type="button"
              className={thread.unread ? 'row unread' : 'row'}
              ref={index === cursor ? current : undefined}
              aria-current={index === cursor ? 'true' : undefined}
              onClick={() => onOpen(thread)}
            >
              <Avatar name={thread.who} logo={api.logoUrl(thread, sender?.logo)} />
              <span className="who">
                {thread.who}
                {thread.messages.length > 1 && <span className="replies">{thread.messages.length}</span>}
              </span>
              <span className="line">
                <span className="subject">{thread.subject}</span>
                <span className="snippet">{snippet(shown.body)}</span>
              </span>
              <span className={tag === 'Draft' ? 'tag draft' : 'tag'}>{tag}</span>
              {accountLabels && <span className="account">{accountLabels.get(thread.account) ?? ''}</span>}
              <span className="when">{formatShort(shown.at)}</span>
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
  )
}
