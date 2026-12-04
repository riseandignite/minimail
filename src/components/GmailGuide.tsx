// The whole walk-through for connecting Gmail, shown in Settings. Google renames
// its console pages from time to time; these steps were last checked on 4 December 2026.

import type { ReactNode } from 'react'

const CONSOLE = 'https://console.cloud.google.com'

// Google only asks that the four App domain fields are filled in; for an app it
// has not verified it never opens the addresses. These are Minimail's own pages.
const SITE = 'https://riseandignite.github.io/minimail/'
const DOMAIN_FIELDS: readonly { name: string; value: string }[] = [
  { name: 'Application home page', value: SITE },
  { name: 'Privacy policy link', value: `${SITE}privacy.html` },
  { name: 'Terms of service link', value: `${SITE}terms.html` },
  { name: 'Authorized domains, Add domain', value: 'riseandignite.github.io' },
]

const Out = ({ href, children }: { readonly href: string; readonly children: string }) => (
  <a href={href} target="_blank" rel="noreferrer noopener">
    {children}
  </a>
)

const Part = ({ title, children }: { readonly title: string; readonly children: ReactNode }) => (
  <div className="guide-part">
    <h3>{title}</h3>
    {children}
  </div>
)

const Trouble = ({ sign, children }: { readonly sign: string; readonly children: ReactNode }) => (
  <p>
    <span className="strong">{sign}</span> {children}
  </p>
)

interface Props {
  /** The client ID and secret form, while they still have to be entered. */
  readonly form?: ReactNode
}

export const GmailGuide = ({ form }: Props) => (
  <div className="guide">
    <Part title="1. Create the project">
      <ol className="steps">
        <li>
          Open <Out href={`${CONSOLE}/projectcreate`}>New project</Out> in the Google Cloud console and create
          one. Any name works. Make a new project for Minimail instead of reusing one: everything on a project
          shares one sign-in screen.
        </li>
        <li>
          Open the <Out href={`${CONSOLE}/apis/library/gmail.googleapis.com`}>Gmail API</Out> page, check that
          your new project is selected at the top, and press Enable.
        </li>
      </ol>
    </Part>

    <Part title="2. Set up the sign-in screen">
      <ol className="steps">
        <li>
          Open <Out href={`${CONSOLE}/auth/overview`}>Google Auth Platform</Out> and start the setup.
        </li>
        <li>App name: Minimail. Support email: yours.</li>
        <li>Audience: External. Internal exists only for company accounts.</li>
        <li>Contact email: yours. Agree to the policy and create.</li>
      </ol>
    </Part>

    <Part title="3. Create the client">
      <ol className="steps">
        <li>
          Open <Out href={`${CONSOLE}/auth/clients`}>Clients</Out> and create a client.
        </li>
        <li>Application type: Desktop app. Not Web application.</li>
        <li>Copy the client ID and the client secret. The secret is shown in full only now.</li>
      </ol>
    </Part>

    <Part title="4. Choose how long a sign-in lasts">
      <p>
        A new project starts in Testing. You can stay there or publish. Publishing puts nothing online or in a
        store; it only changes who may sign in and for how long.
      </p>
      <p>
        <span className="strong">Stay in Testing.</span> Quickest, but Google signs you out every 7 days.
      </p>
      <ol className="steps">
        <li>
          Open <Out href={`${CONSOLE}/auth/audience`}>Audience</Out>.
        </li>
        <li>Under Test users, add each Gmail address you want to connect.</li>
      </ol>
      <p>
        <span className="strong">Publish.</span> A sign-in then lasts until you revoke it.
      </p>
      <ol className="steps">
        <li>
          Open <Out href={`${CONSOLE}/auth/branding`}>Branding</Out>. The Publish button stays grey until the
          four fields under App domain are filled in.
        </li>
        <li>
          Fill them in. If you have no site of your own, these will do:
          <ul className="paste-list">
            {DOMAIN_FIELDS.map((field) => (
              <li key={field.name}>
                <span className="faint">{field.name}</span> <span className="paste">{field.value}</span>
              </li>
            ))}
          </ul>
        </li>
        <li>Leave App logo empty. A logo makes Google require a review.</li>
        <li>Save.</li>
        <li>
          Go back to <Out href={`${CONSOLE}/auth/audience`}>Audience</Out>, press Publish app and confirm.
        </li>
      </ol>
      <p>
        The console will now say the app needs verification. Leave that alone. Verification is for apps
        offered to the public; an unverified app works for up to 100 accounts.
      </p>
    </Part>

    <Part title="5. Connect">
      <ol className="steps">
        <li>
          {form ? 'Paste the client ID and secret here, and save.' : 'The client ID and secret are already saved.'}
          {form}
        </li>
        <li>Choose Connect a Gmail account and pick the account.</li>
        <li>
          Google warns that it has not verified this app. That is expected, because the app is your own:
          choose Advanced, then continue to Minimail.
        </li>
        <li>Allow access. For each further account, choose Connect another Gmail account and do the same.</li>
      </ol>
    </Part>

    <Part title="If something goes wrong">
      <Trouble sign="“Access blocked: Minimail has not completed the Google verification process.”">
        The project is in Testing and this address is not on the Test users list. Add it, or publish.
      </Trouble>
      <Trouble sign="Publish app is grey.">
        The App domain fields on the Branding page are empty or not saved.
      </Trouble>
      <Trouble sign="You are signed out every week.">The project is still in Testing. Publish it.</Trouble>
      <Trouble sign="A work or school address is refused.">
        Its administrator blocks apps that Google has not verified. Only they can allow it.
      </Trouble>
      <Trouble sign="Google emails you about verification.">You can ignore it; the app keeps working.</Trouble>
    </Part>

    <Part title="Keeping it safe">
      <p>
        Treat the client secret like a password and keep it out of anything you share. If it ever leaks,
        reset it on the <Out href={`${CONSOLE}/auth/clients`}>Clients</Out> page. To cut Minimail off from an
        account, remove the account here or revoke it at{' '}
        <Out href="https://myaccount.google.com/permissions">myaccount.google.com/permissions</Out>.
      </p>
    </Part>
  </div>
)
