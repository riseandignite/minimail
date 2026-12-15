import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import type { Account, AccountRemoval, AppState } from '../../shared/types'
import { api, errorText, type SettingsChange } from '../api'
import { GmailGuide } from './GmailGuide'
import { Grow } from './Grow'
import { Header, type HeaderProps } from './Header'
import { setSingleKeys, singleKeysOn } from '../shortcuts'
import { moreContrastOn, setMoreContrast } from '../contrast'

interface Props {
  readonly app: AppState
  readonly header: HeaderProps
  readonly onApp: (app: AppState) => void
  readonly onClose: () => void
  readonly onShortcuts: () => void
}

const AccountRow = ({ account, onApp, onRemove }: { readonly account: Account; readonly onApp: Props['onApp']; readonly onRemove: () => Promise<void> }) => {
  const [label, setLabel] = useState(account.label)
  const [confirming, setConfirming] = useState(false)
  const keep = useRef<HTMLButtonElement>(null)
  const removeButton = useRef<HTMLButtonElement>(null)
  const asked = useRef(false)
  useEffect(() => {
    if (!asked.current) return
    if (confirming) keep.current?.focus()
    else removeButton.current?.focus()
  }, [confirming])
  const confirm = (next: boolean) => {
    asked.current = true
    setConfirming(next)
  }

  const rename = async () => {
    if (label.trim() === '' || label === account.label) return setLabel(account.label)
    onApp(await api.renameAccount(account.id, label))
  }

  return (
    <li className="account-row">
      <input
        aria-label={`Short name for ${account.email}`}
        value={label}
        maxLength={24}
        onChange={(event) => setLabel(event.target.value)}
        onBlur={() => void rename()}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur()
        }}
      />
      <span className="faint">{account.email}</span>
      {confirming ? (
        <span className="confirm" role="group" aria-label={`Remove ${account.email} from Minimail?`}>
          Remove from Minimail?
          <button type="button" onClick={() => void onRemove()}>
            Remove<span className="visually-hidden"> {account.email}</span>
          </button>
          <button type="button" ref={keep} onClick={() => confirm(false)}>
            Keep
          </button>
        </span>
      ) : (
        <button type="button" ref={removeButton} onClick={() => confirm(true)}>
          Remove<span className="visually-hidden"> {account.email}</span>
        </button>
      )}
    </li>
  )
}

const SignatureRow = ({ account, labelled, onApp }: { readonly account: Account; readonly labelled: boolean; readonly onApp: Props['onApp'] }) => {
  const [signature, setSignature] = useState(account.signature)
  const [problem, setProblem] = useState<string | null>(null)
  const save = async () => {
    if (signature === account.signature) return
    setProblem(null)
    try {
      const app = await api.saveSignature(account.id, signature)
      onApp(app)
      setSignature(app.accounts.find((each) => each.id === account.id)?.signature ?? signature)
    } catch (error) {
      setProblem(`Not saved: ${errorText(error)}`)
    }
  }
  return (
    <div className="signature" onBlur={() => void save()}>
      {labelled && <span className="faint">{account.label}</span>}
      <Grow
        value={signature}
        placeholder={`No signature for ${account.email}`}
        label={`Signature for ${account.email}`}
        onChange={setSignature}
      />
      {problem && <p className="problem" role="alert">{problem}</p>}
    </div>
  )
}

const GoogleSetup = ({ onApp }: { readonly onApp: Props['onApp'] }) => {
  const [id, setId] = useState('')
  const [secret, setSecret] = useState('')
  const [problem, setProblem] = useState<string | null>(null)

  const save = async () => {
    try {
      onApp(await api.saveSettings({ googleClientId: id, googleClientSecret: secret }))
    } catch (error) {
      setProblem(errorText(error))
    }
  }

  const form = (
    <form
      className="setup"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <label className="field">
        <span className="label">Client ID</span>
        <input value={id} autoComplete="off" spellCheck={false} onChange={(event) => setId(event.target.value)} />
      </label>
      <label className="field">
        <span className="label">Secret</span>
        <input
          type="password"
          value={secret}
          autoComplete="off"
          onChange={(event) => setSecret(event.target.value)}
        />
      </label>
      <button type="submit" className="strong" disabled={id.trim() === '' || secret.trim() === ''}>
        Save
      </button>
      {problem && <p className="problem" role="alert">{problem}</p>}
    </form>
  )

  return (
    <>
      <p>
        Minimail signs in to Gmail through a Google app that belongs to you, which gives this Mac access to
        your mailbox. Optional AI features send mail text to Anthropic. Setting it up takes about ten
        minutes, once, costs nothing, and never waits for Google to approve anything.
      </p>
      <GmailGuide form={form} />
    </>
  )
}

const Command = ({ label, text }: { readonly label: string; readonly text: string }) => {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
    }
  }
  return (
    <div className="setting">
      <span className="faint">
        {label} ·{' '}
        <button type="button" onClick={() => void copy()}>
          {copied ? 'Copied' : 'Copy'}
          <span className="visually-hidden"> the {label.split(':')[0]} command</span>
        </button>
        <span className="visually-hidden" role="status">
          {copied ? 'Copied' : ''}
        </span>
      </span>
      <pre className="command">{text}</pre>
    </div>
  )
}

const quote = (text: string): string => JSON.stringify(text)

const AgentSetup = ({ command }: { readonly command: { readonly command: string; readonly args: readonly string[] } }) => (
  <>
    <Command
      label="Claude Code: run in Terminal"
      text={`claude mcp add --scope user minimail -- ${[command.command, ...command.args].map(quote).join(' ')}`}
    />
    <Command
      label="Codex: add to ~/.codex/config.toml"
      text={`[mcp_servers.minimail]\ncommand = ${quote(command.command)}\nargs = [${command.args.map(quote).join(', ')}]`}
    />
    <p className="faint">
      There is no key to copy: agents reach Minimail through a file in its folder that only your Mac account can
      open. Turning this off locks every agent out at once.
    </p>
  </>
)

const Switch = ({
  label,
  on,
  onChange,
  children,
}: {
  readonly label: string
  readonly on: boolean
  readonly onChange: (on: boolean) => void
  readonly children?: ReactNode
}) => {
  const about = useId()
  return (
    <div className="setting">
      <button
        type="button"
        className="switch"
        role="switch"
        aria-checked={on}
        aria-describedby={children ? about : undefined}
        onClick={() => onChange(!on)}
      >
        <span>{label}</span>
        <span className={on ? 'strong' : 'switch-off'} aria-hidden="true">
          {on ? 'On' : 'Off'}
        </span>
      </button>
      {children && <div id={about}>{children}</div>}
    </div>
  )
}

export const Settings = ({ app, header, onApp, onClose, onShortcuts }: Props) => {
  const { accounts, settings } = app
  const [removal, setRemoval] = useState<(Omit<AccountRemoval, 'app'> & { email: string }) | null>(null)
  const [removeError, setRemoveError] = useState('')
  const [guideOpen, setGuideOpen] = useState(false)
  const [singleKeys, setSingleKeysShown] = useState(singleKeysOn)
  const [moreContrast, setMoreContrastShown] = useState(moreContrastOn)
  const remove = async (account: Account) => {
    setRemoval(null)
    setRemoveError('')
    try {
      const { app: updated, ...result } = await api.removeAccount(account.id)
      setRemoval({ ...result, email: account.email })
      onApp(updated)
    } catch (error) {
      setRemoveError(errorText(error))
    }
  }
  const change = async (values: SettingsChange) => onApp(await api.saveSettings(values))
  const [connectError, setConnectError] = useState('')
  const connect = async () => {
    setConnectError('')
    try {
      location.assign((await api.signInUrl()).url)
    } catch (error) {
      setConnectError(errorText(error))
    }
  }

  return (
    <>
      <Header {...header} tools={[{ label: 'Close', keys: 'Esc', onSelect: onClose }]} />
      <main id="main" tabIndex={-1}>
      <h1 className="page-title" tabIndex={-1}>Settings</h1>
      <div className="settings">

        <section>
          <h2>Display</h2>
          <Switch
            label="More contrast"
            on={moreContrast}
            onChange={(on) => {
              setMoreContrast(on)
              setMoreContrastShown(on)
            }}
          >
            <p className="faint">
              Darkens dates, previews, labels and other secondary text so it is easier to read. It is also on whenever
              your system asks for more contrast (macOS: System Settings › Accessibility › Display › Increase contrast).
            </p>
          </Switch>
        </section>

        <section>
          <h2>Reading</h2>
          <Switch label="Load pictures" on={settings.pictures} onChange={(pictures) => void change({ pictures })}>
            <p className="faint">
              Shows pictures kept on the sender’s side when a message is shown as the original. Loading them
              tells the sender you opened the message, when, and roughly where you are.
            </p>
          </Switch>
        </section>

        <section>
          <h2>Keyboard</h2>
          <p>
            Every action has a key. ⌘K finds any command by name and shows its key.{' '}
            <button type="button" className="link" onClick={onShortcuts}>
              All shortcuts
            </button>
          </p>
          <Switch
            label="Single-key shortcuts"
            on={singleKeys}
            onChange={(on) => {
              setSingleKeys(on)
              setSingleKeysShown(on)
            }}
          >
            <p className="faint">
              Keys like E, R or / act without ⌘. Turn them off if you use speech input or a screen reader, or press
              keys by accident. Buttons, ⌘K and keys with ⌘ keep working.
            </p>
          </Switch>
        </section>

        <section>
          <h2>Claude</h2>
          {settings.demo ? (
            <p>Demo mail never goes to Claude: its summaries and drafts are stand-ins.</p>
          ) : settings.claude.found ? (
            <p>
              Summaries and drafts send the conversation to Anthropic through the Claude CLI on this Mac.
            </p>
          ) : (
            <p className="problem">
              The Claude CLI was not found. Install Claude Code, sign in with “claude”, then reload this page.
            </p>
          )}
          <Switch label="Tag new mail" on={settings.tagMail} onChange={(tagMail) => void change({ tagMail })}>
            <p className="faint">
              Sends the sender, subject and up to 1,200 characters of incoming mail from all connected
              accounts to Anthropic automatically.
            </p>
          </Switch>
          <Switch
            label="Move junk to Spam"
            on={settings.autoSpam}
            onChange={(autoSpam) => void change({ autoSpam })}
          >
            <p className="faint">
              Junk means unread mail Claude judges you never asked for: cold outreach, scams, bulk mail from
              strangers. Only the classified unread message moves to Gmail’s own Spam, where “Not spam” brings it back.
            </p>
          </Switch>
          {settings.aiError && (
            <p className="problem">
              Last call to Claude failed: {settings.aiError}
              {/authenticat|401|log ?in/i.test(settings.aiError) &&
                ' Open Terminal, run “claude” and sign in again; Minimail retries within five minutes.'}
            </p>
          )}
        </section>

        <section>
          <h2>Agents</h2>
          <Switch label="Let agents use your mail" on={settings.agents} onChange={(agents) => void change({ agents })}>
            <p className="faint">
              Claude Code, Codex and other agents on this Mac can search, read, send and archive mail in every
              connected account, while Minimail is running. Mail is written by strangers,
              so a message can try to talk an agent into sending or forwarding things: keep an eye on what it does.
            </p>
          </Switch>
          {settings.agents && settings.agentCommand && <AgentSetup command={settings.agentCommand} />}
        </section>

        {accounts.length > 0 && (
          <section>
            <h2>Signatures</h2>
            <p className="faint">Added below everything you send from the account, after a line with two dashes.</p>
            {accounts.map((account) => (
              <SignatureRow key={account.id} account={account} labelled={accounts.length > 1} onApp={onApp} />
            ))}
          </section>
        )}

        <section>
          <h2>Accounts</h2>
          {settings.demo ? (
            <p>This is demo mail. Start Minimail with “bun run dev” to use your own accounts.</p>
          ) : (
            <>
              {accounts.length > 0 && (
                <ul className="accounts">
                  {accounts.map((account) => (
                    <AccountRow key={account.id} account={account} onApp={onApp} onRemove={() => remove(account)} />
                  ))}
                </ul>
              )}
              {removal && <p role="status">
                Removed {removal.email} from Minimail. {removal.revoked ? 'Google confirmed revocation.' :
                  <>Google revocation is unconfirmed. <a href="https://myaccount.google.com/permissions" target="_blank" rel="noreferrer">Review Google account access</a>.</>}
                {!removal.credentialsRemoved && ' Local credential cleanup failed. Remove the Minimail item for this address in Keychain Access.'}
              </p>}
              {removeError && <p role="alert">{removeError}</p>}
              {settings.authError && <p className="problem">{settings.authError}</p>}
              <p className="faint">
                {settings.secretsIn === 'keychain'
                  ? 'Sign-in keys are kept in your Mac’s Keychain, not in a file.'
                  : settings.secretsIn === 'mixed' ? 'New keys use the Mac Keychain. Previously saved keys also exist in the local database.'
                  : 'Sign-in keys are kept in a file only you can read (~/.minimail).'}
              </p>
              {settings.googleReady ? (
                <>
                  <p>
                    <button type="button" className="strong" onClick={() => void connect()}>
                      {accounts.length === 0 ? 'Connect a Gmail account' : 'Connect another Gmail account'}
                    </button>
                  </p>
                  {connectError && <p className="problem" role="alert">{connectError}</p>}
                  <p className="faint">
                    Google will say the app is not verified. That is expected, because the app is your own:
                    choose Advanced, then continue. If it says “Access blocked” instead, the app is neither
                    published nor has this address as a test user.
                  </p>
                  <p>
                    <button type="button" aria-expanded={guideOpen} onClick={() => setGuideOpen(!guideOpen)}>
                      {guideOpen ? 'Hide setup guide' : 'Setup guide'}
                    </button>
                  </p>
                  {guideOpen && <GmailGuide />}
                </>
              ) : (
                <GoogleSetup onApp={onApp} />
              )}
            </>
          )}
        </section>

        {settings.openIn && (
          <section>
            <h2>Mac app</h2>
            <Switch
              label="Open in your browser"
              on={settings.openIn === 'browser'}
              onChange={(browser) => void change({ openIn: browser ? 'browser' : 'window' })}
            >
              <p className="faint">
                {settings.openIn === 'browser'
                  ? 'Minimail opens as a tab in your default browser. The app keeps running in the Dock: click its icon for a new tab, and quit it to stop Minimail.'
                  : 'Minimail opens in its own window. To open it once in your browser, choose View › Open in Browser.'}
              </p>
              <p className="faint">
                In a browser, extensions allowed on every site can read your mail, and the browser keeps some
                shortcuts, like ⌘W and ⌘L, for itself.
              </p>
            </Switch>
            {settings.startAtLogin !== undefined && (
              <>
                <Switch
                  label="Start when you log in"
                  on={settings.startAtLogin}
                  onChange={(startAtLogin) => void change({ startAtLogin })}
                >
                  <p className="faint">
                    Minimail starts quietly, with no window or tab, so {settings.openIn === 'browser'
                      ? 'a bookmark or pinned tab of this page works'
                      : 'your mail is ready'} as soon as you log in. Its Dock icon opens it.
                  </p>
                </Switch>
              </>
            )}
          </section>
        )}
      </div>
      </main>
    </>
  )
}
