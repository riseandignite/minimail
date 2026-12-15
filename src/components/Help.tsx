import { Header, type HeaderProps } from './Header'

const KEYS: readonly (readonly [string, string])[] = [
  ['⌘ K', 'Every command, by name'],
  ['J  K', 'Next, previous (in a thread, opens it)'],
  ['Enter', 'Open'],
  ['Esc', 'Back, or leave the field you are typing in'],
  ['E', 'Archive (in a thread, opens the next one)'],
  ['!', 'Spam'],
  ['B', 'Snooze, or bring back if no reply'],
  ['U', 'Mark read or unread'],
  ['R', 'Reply'],
  ['F', 'Forward'],
  ['Z', 'Undo the last change, again for the one before'],
  ['X', 'Select; E, B, ! and U then act on all selected'],
  ['⇧ J  ⇧ K', 'Select while moving'],
  ['⌘ Click', 'Select a row; ⇧ Click selects a run of rows'],
  ['C', 'Write'],
  ['/', 'Search; ↑ ↓ and Enter pick a result'],
  ['1 – 5', 'Inbox, Snoozed, Drafts, Sent, Spam'],
  ['⌘ Enter', 'Send'],
  ['⌘ J', 'Draft a reply from your notes'],
  ['⌘ ;', 'Fix spelling and grammar in what you wrote'],
  ['?', 'This page'],
]

interface Props {
  readonly header: HeaderProps
  readonly onClose: () => void
}

export const Help = ({ header, onClose }: Props) => (
  <>
    <Header {...header} tools={[{ label: 'Close', keys: 'Esc', onSelect: onClose }]} />
    <main id="main" tabIndex={-1}>
    <h1 className="page-title" tabIndex={-1}>Keyboard shortcuts</h1>
    <p className="keys-about faint">
      Shortcuts made of a single key can be turned off in Settings › Keyboard. ⌘ K still finds every command.
    </p>
    <dl className="keys">
      {KEYS.map(([key, action]) => (
        <div key={key}>
          <dt>{key}</dt>
          <dd>{action}</dd>
        </div>
      ))}
    </dl>
    </main>
  </>
)
