import { Header, type HeaderProps } from './Header'

const KEYS: readonly (readonly [string, string])[] = [
  ['J  K', 'Next, previous (in a thread, opens it)'],
  ['Enter', 'Open'],
  ['Esc', 'Back'],
  ['E', 'Archive (in a thread, opens the next one)'],
  ['!', 'Spam'],
  ['B', 'Snooze, or bring back if no reply'],
  ['U', 'Mark read or unread'],
  ['R', 'Reply'],
  ['F', 'Forward'],
  ['C', 'Write'],
  ['/', 'Search'],
  ['1 – 5', 'Inbox, Spam, Sent, Drafts, Snoozed'],
  ['⌘ Enter', 'Send'],
  ['⌘ J', 'Draft a reply from your notes'],
]

export const Help = ({ header }: { readonly header: HeaderProps }) => (
  <>
    <Header {...header} tools={[]} />
    <dl className="keys">
      {KEYS.map(([key, action]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{action}</dd>
        </div>
      ))}
    </dl>
  </>
)
