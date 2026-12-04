import { useState } from 'react'
import type { Account, AppState } from '../../shared/types'
import { api, errorText } from '../api'
import { Header, type HeaderProps } from './Header'

interface Props {
  readonly app: AppState
  readonly header: HeaderProps
  readonly onApp: (app: AppState) => void
}

const STEPS: readonly { text: string; link: string; href: string }[] = [
  {
    text: 'Create a Google Cloud project. Any name works.',
    link: 'New project',
    href: 'https://console.cloud.google.com/projectcreate',
  },
  {
    text: 'Turn on the Gmail API for it.',
    link: 'Gmail API',
    href: 'https://console.cloud.google.com/apis/library/gmail.googleapis.com',
  },
  {
    text: 'Set up the consent screen with audience External, then publish the app. Left in testing, Google signs you out every 7 days.',
    link: 'Consent screen',
    href: 'https://console.cloud.google.com/auth/overview',
  },
  {
    text: 'Create an OAuth client of type Desktop app.',
    link: 'Clients',
    href: 'https://console.cloud.google.com/auth/clients',
  },
]

const AccountRow = ({ account, onApp }: { readonly account: Account; readonly onApp: Props['onApp'] }) => {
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
          <button type="button" onClick={async () => onApp(await api.removeAccount(account.id))}>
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

  return (
    <>
      <p>
        Minimail signs in to Gmail through a Google app that belongs to you, so your mail only ever passes
        between Google and this computer. Setting it up takes about ten minutes, once.
      </p>
      <ol className="steps">
        {STEPS.map((step) => (
          <li key={step.href}>
            {step.text}{' '}
            <a href={step.href} target="_blank" rel="noreferrer noopener">
              {step.link}
            </a>
          </li>
        ))}
        <li>Paste the client ID and secret here.</li>
      </ol>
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
    </>
  )
}

const Switch = ({
  label,
  on,
  onChange,
}: {
  readonly label: string
  readonly on: boolean
  readonly onChange: (on: boolean) => void
}) => (
  <button type="button" className="switch" role="switch" aria-checked={on} onClick={() => onChange(!on)}>
    <span>{label}</span>
    <span className={on ? 'strong' : 'faint'}>{on ? 'On' : 'Off'}</span>
  </button>
)

export const Settings = ({ app, header, onApp }: Props) => {
  const { accounts, settings } = app
  const change = async (values: { tagMail?: boolean; autoSpam?: boolean }) => onApp(await api.saveSettings(values))

  return (
    <>
      <Header {...header} tools={[]} />
      <div className="settings">
        <section>
          <h2>Accounts</h2>
          {settings.demo ? (
            <p>This is demo mail. Start Minimail with “bun run dev” to use your own accounts.</p>
          ) : (
            <>
              {accounts.length > 0 && (
                <ul className="accounts">
                  {accounts.map((account) => (
                    <AccountRow key={account.id} account={account} onApp={onApp} />
                  ))}
                </ul>
              )}
              {settings.authError && <p className="problem">{settings.authError}</p>}
              <p className="faint">
                {settings.secretsIn === 'keychain'
                  ? 'Sign-in keys are kept in your Mac’s Keychain, not in a file.'
                  : 'Sign-in keys are kept in a file only you can read (~/.minimail).'}
              </p>
              {settings.googleReady ? (
                <>
                  <p>
                    <a className="strong" href="/api/auth/google">
                      {accounts.length === 0 ? 'Connect a Gmail account' : 'Connect another Gmail account'}
                    </a>
                  </p>
                  <p className="faint">
                    Google will say the app is not verified. That is expected, because the app is your own:
                    choose Advanced, then continue.
                  </p>
                </>
              ) : (
                <GoogleSetup onApp={onApp} />
              )}
            </>
          )}
        </section>

        <section>
          <h2>Claude</h2>
          {settings.claude.found ? (
            <p>
              Summaries, drafts and tags run through the Claude CLI on this Mac
              {settings.claude.version ? ` (version ${settings.claude.version})` : ''}.
            </p>
          ) : (
            <p className="problem">
              The Claude CLI was not found. Install Claude Code, sign in with “claude”, then reload this page.
            </p>
          )}
          <Switch label="Tag new mail" on={settings.tagMail} onChange={(tagMail) => void change({ tagMail })} />
          <Switch
            label="Move junk to Spam"
            on={settings.autoSpam}
            onChange={(autoSpam) => void change({ autoSpam })}
          />
          <p className="faint">
            Junk means unread mail Claude judges you never asked for: cold outreach, scams, bulk mail from
            strangers. It goes to Gmail’s own Spam, where “Not spam” brings it back.
          </p>
          {settings.aiError && (
            <p className="problem">
              Last call to Claude failed: {settings.aiError}
              {/authenticat|401|log ?in/i.test(settings.aiError) &&
                ' Open Terminal, run “claude” and sign in again; Minimail retries within five minutes.'}
            </p>
          )}
        </section>
      </div>
    </>
  )
}
