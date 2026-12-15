import type { View } from '../../shared/types'

export interface Tool {
  readonly label: string
  readonly title?: string
  readonly keys?: string
  readonly onSelect: () => void
  readonly strong?: boolean
}

export interface HeaderProps {
  readonly current: View | null
  readonly unread: number
  readonly onView: (view: View) => void
}

const VIEWS: readonly { id: View; label: string }[] = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'snoozed', label: 'Snoozed' },
  { id: 'drafts', label: 'Drafts' },
  { id: 'sent', label: 'Sent' },
  { id: 'spam', label: 'Spam' },
]

interface Props extends HeaderProps {
  readonly tools: readonly Tool[]
  readonly toolsOnTop?: boolean
}

const UnreadCount = ({ unread }: { readonly unread: number }) => (
  <>
    <span className="count" aria-hidden="true">
      {unread}
    </span>
    <span className="visually-hidden">, {unread} unread</span>
  </>
)

const Views = ({ current, unread, onView }: HeaderProps) => (
  <nav className="views" aria-label="Mailboxes">
    {VIEWS.map(({ id, label }, index) => (
      <button
        key={id}
        type="button"
        title={`${label} (${index + 1})`}
        aria-current={current === id ? 'page' : undefined}
        onClick={() => onView(id)}
      >
        {label}
        {id === 'inbox' && unread > 0 && <UnreadCount unread={unread} />}
      </button>
    ))}
  </nav>
)

export const Header = ({ current, unread, onView, tools, toolsOnTop = false }: Props) => (
  <header className={toolsOnTop ? 'top tools-on-top' : 'top'}>
    <Views current={current} unread={unread} onView={onView} />
    {tools.length > 0 && (
      <div className="tools">
        {tools.map((tool) => (
          <button
            key={tool.label}
            type="button"
            className={tool.strong ? 'strong' : undefined}
            data-key={tool.keys}
            title={tool.title ?? (tool.keys ? `${tool.label} (${tool.keys})` : undefined)}
            onClick={tool.onSelect}
          >
            {tool.label}
          </button>
        ))}
      </div>
    )}
  </header>
)
