import { Header, type HeaderProps } from './Header'

const KEYS: readonly (readonly [string, string])[] = [
  ['J  K', 'Next, previous'],
  ['Enter', 'Open'],
  ['Esc', 'Back'],
  ['E', 'Archive'],
  ['!', 'Spam'],
  ['U', 'Mark read or unread'],
  ['R', 'Reply'],
  ['C', 'Write'],
  ['/', 'Search'],
  ['1  2  3', 'Inbox, Spam, Sent'],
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
