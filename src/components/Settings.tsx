import { useState, type ReactNode } from 'react'
import type { Account, AccountRemoval, AppState } from '../../shared/types'
import { api, errorText, type SettingsChange } from '../api'
import { GmailGuide } from './GmailGuide'
import { Grow } from './Grow'
import { Header, type HeaderProps } from './Header'

interface Props {
  readonly app: AppState
  readonly header: HeaderProps
  readonly onApp: (app: AppState) => void
}

const AccountRow = ({ account, onApp, onRemove }: { readonly account: Account; readonly onApp: Props['onApp']; readonly onRemove: () => Promise<void> }) => {
  const [label, setLabel] = useState(account.label)
  const [confirming, setConfirming] = useState(false)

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
        <span className="confirm">
          Remove from Minimail?
          <button type="button" onClick={() => void onRemove()}>
            Remove
          </button>
          <button type="button" onClick={() => setConfirming(false)}>
            Keep
          </button>
        </span>
      ) : (
        <button type="button" onClick={() => setConfirming(true)}>
          Remove
        </button>
      )}
    </li>
  )
}

/** One account's signature, saved when you leave the field. */
const SignatureRow = ({ account, labelled, onApp }: { readonly account: Account; readonly labelled: boolean; readonly onApp: Props['onApp'] }) => {
  const [signature, setSignature] = useState(account.signature)
  const [problem, setProblem] = useState<string | null>(null)
  const save = async () => {
    if (signature === account.signature) return
    setProblem(null)
    try {
      const app = await api.saveSignature(account.id, signature)
      onApp(app)
      // The server tidies what it keeps; show that.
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
      {problem && <p className="problem">{problem}</p>}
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
      {problem && <p className="problem">{problem}</p>}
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

/** Text to paste somewhere else, with a button that copies it. */
const Command = ({ label, text }: { readonly label: string; readonly text: string }) => {
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      setCopied(true)
      setTimeout(() => setCopied(false), 1500)
    } catch {
      // Without clipboard access the text can still be selected with one click.
    }
  }
  return (
    <div className="setting">
      <span className="faint">
        {label} · <button type="button" onClick={() => void copy()}>{copied ? 'Copied' : 'Copy'}</button>
      </span>
      <pre className="command">{text}</pre>
    </div>
  )
}

/** How to connect Claude Code and Codex, with this server's address and the key filled in. */
const AgentSetup = ({ agentKey }: { readonly agentKey: string }) => {
  const url = `${window.location.origin}/mcp`
  return (
    <>
      <Command
        label="Claude Code: run in Terminal"
        text={`claude mcp add --scope user --transport http minimail ${url} --header "Authorization: Bearer ${agentKey}"`}
      />
      <Command
        label="Codex: add to ~/.codex/config.toml"
        text={`[mcp_servers.minimail]\nurl = "${url}"\nhttp_headers = { "Authorization" = "Bearer ${agentKey}" }`}
      />
      <p className="faint">
        The key is a password to all your mail. To lock out every agent that has it, turn this off and on again:
        that makes a new key.
      </p>
    </>
  )
}

/**
 * Take the key back from every other browser and window (server/lock.ts). This
 * page gets the new key, so it stays open. `inApp` says how the others get in again.
 */
const LockOthers = ({ inApp }: { readonly inApp: boolean }) => {
  const [note, setNote] = useState<{ readonly problem: boolean; readonly text: string } | null>(null)
  const lock = async () => {
    setNote(null)
    try {
      await api.renewKey()
      setNote({ problem: false, text: 'Locked. Only this page holds the key now.' })
    } catch (error) {
      setNote({ problem: true, text: `Not locked: ${errorText(error)}` })
    }
  }
  return (
    <section>
      <h2>Other browsers</h2>
      <p className="faint">
        Every browser and window you opened Minimail in keeps a key to it, so it opens again without asking.
        If one of them should not have it any more, lock them all: this page stays open, and the others ask
        to be opened again {inApp ? 'from Minimail’s Dock icon' : 'with the link Minimail prints when it is next started'}.
        Agents have a key of their own, above.
      </p>
      <p>
        <button type="button" onClick={() => void lock()}>
          Lock other browsers
        </button>
      </p>
      {note && <p className={note.problem ? 'problem' : undefined} role="status">{note.text}</p>}
    </section>
  )
}

/** A setting: its name and state on one line, and what it does right under it, in the same gray. */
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
}) => (
  <div className="setting">
    <button type="button" className="switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
      <span>{label}</span>
      <span className={on ? 'strong' : 'faint'}>{on ? 'On' : 'Off'}</span>
    </button>
    {children}
  </div>
)

export const Settings = ({ app, header, onApp }: Props) => {
  const { accounts, settings } = app
  const [removal, setRemoval] = useState<(Omit<AccountRemoval, 'app'> & { email: string }) | null>(null)
  const [removeError, setRemoveError] = useState('')
  const [guideOpen, setGuideOpen] = useState(false)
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
  /** Go to Google's sign-in. The server makes the address, which is good for one sign-in. */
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
      <Header {...header} tools={[]} />
      <div className="settings">

        {/* Claude comes first: the Accounts section can run long while the Gmail guide is open. */}
        <section>
          <h2>Claude</h2>
          {settings.claude.found ? (
            <p>
              Summaries and drafts send the conversation to Anthropic through the Claude CLI on this Mac
              {settings.claude.version ? ` (version ${settings.claude.version})` : ''}.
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
              connected account, while Minimail is running. They need the key below. Mail is written by strangers,
              so a message can try to talk an agent into sending or forwarding things: keep an eye on what it does.
            </p>
          </Switch>
          {settings.agents && settings.agentKey && <AgentSetup agentKey={settings.agentKey} />}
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
                  {connectError && <p className="problem">{connectError}</p>}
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

        {/* Demo mail has no key to take back. */}
        {!settings.demo && <LockOthers inApp={settings.openIn !== undefined} />}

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
    </>
  )
}
