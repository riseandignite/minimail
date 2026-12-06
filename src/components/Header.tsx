import type { View } from '../../shared/types'

export interface Tool {
  readonly label: string
  readonly title?: string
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
  { id: 'spam', label: 'Spam' },
  { id: 'sent', label: 'Sent' },
  { id: 'drafts', label: 'Drafts' },
  { id: 'snoozed', label: 'Snoozed' },
]

const labelOf = (view: View | null): string => VIEWS.find(({ id }) => id === view)?.label ?? 'Search'

interface Props extends HeaderProps {
  readonly tools: readonly Tool[]
  readonly toolsOnTop?: boolean
  readonly onBack?: () => void
}

const UnreadCount = ({ unread }: { readonly unread: number }) => (
  <span className="count" aria-label={`${unread} unread`}>
    {unread}
  </span>
)

const Views = ({ current, unread, onView }: HeaderProps) => (
  <nav className="views" aria-label="Mailboxes">
    {VIEWS.map(({ id, label }) => (
      <button
        key={id}
        type="button"
        aria-current={current === id ? 'page' : undefined}
        onClick={() => onView(id)}
      >
        {label}
        {id === 'inbox' && unread > 0 && <UnreadCount unread={unread} />}
      </button>
    ))}
  </nav>
)

const Back = ({ current, unread, onBack }: Pick<HeaderProps, 'current' | 'unread'> & { readonly onBack: () => void }) => (
  <nav className="views" aria-label="Back">
    <button type="button" className="back" aria-label={`Back to ${labelOf(current)}`} onClick={onBack}>
      <span className="chevron" aria-hidden="true">
        ‹
      </span>
      {labelOf(current)}
      {current === 'inbox' && unread > 0 && <UnreadCount unread={unread} />}
    </button>
  </nav>
)

export const Header = ({ current, unread, onView, tools, toolsOnTop = false, onBack }: Props) => (
  <header className={toolsOnTop ? 'top tools-on-top' : 'top'}>
    {onBack ? <Back current={current} unread={unread} onBack={onBack} /> : <Views current={current} unread={unread} onView={onView} />}
    {tools.length > 0 && (
      <div className="tools">
        {tools.map((tool) => (
          <button
            key={tool.label}
            type="button"
            className={tool.strong ? 'strong' : undefined}
            title={tool.title}
            onClick={tool.onSelect}
          >
            {tool.label}
          </button>
        ))}
      </div>
    )}
  </header>
)
