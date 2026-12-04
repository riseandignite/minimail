import type { View } from '../../shared/types'

export interface Tool {
  readonly label: string
  readonly onSelect: () => void
  readonly strong?: boolean
}

export interface HeaderProps {
  /** The view to mark as current, or null when no list is behind this screen. */
  readonly current: View | null
  /** Unread threads in the inbox. */
  readonly unread: number
  readonly onView: (view: View) => void
}

const VIEWS: readonly { id: View; label: string }[] = [
  { id: 'inbox', label: 'Inbox' },
  { id: 'spam', label: 'Spam' },
  { id: 'sent', label: 'Sent' },
]

interface Props extends HeaderProps {
  readonly tools: readonly Tool[]
  /** Keep the tools in the header on phones instead of the bottom bar. */
  readonly toolsOnTop?: boolean
}

export const Header = ({ current, unread, onView, tools, toolsOnTop = false }: Props) => (
  <header className={toolsOnTop ? 'top tools-on-top' : 'top'}>
    <nav className="views" aria-label="Mailboxes">
      {VIEWS.map(({ id, label }) => (
        <button
          key={id}
          type="button"
          aria-current={current === id ? 'page' : undefined}
          onClick={() => onView(id)}
        >
          {label}
          {id === 'inbox' && unread > 0 && (
            <span className="count" aria-label={`${unread} unread`}>
              {unread}
            </span>
          )}
        </button>
      ))}
    </nav>
    {tools.length > 0 && (
      <div className="tools">
        {tools.map((tool) => (
          <button
            key={tool.label}
            type="button"
            className={tool.strong ? 'strong' : undefined}
            onClick={tool.onSelect}
          >
            {tool.label}
          </button>
        ))}
      </div>
    )}
  </header>
)
