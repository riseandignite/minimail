# Minimail

A minimal mail client for several Gmail accounts. It runs on your own Mac, shows
mail as plain text, and uses the Claude CLI you already have for summaries,
reply drafts and tags.

No icons, lines or cards: every control is a word.

## Try it with invented mail

```bash
bun install
```

```bash
bun run demo
```

Open http://localhost:8787. Nothing is connected in demo mode.

## Use it with Gmail

```bash
bun start
```

Open http://localhost:8787, choose Settings, and follow the steps there. (`bun run dev`
is the same with hot reload, for working on the code.) In short:

1. Create a Google Cloud project and turn on the Gmail API.
2. Set up the consent screen (audience External) and publish the app.
3. Create an OAuth client of type "Desktop app".
4. Paste its client ID and secret into Settings, then choose "Connect a Gmail account".
   Repeat that last step for each account.

The client ID and secret can also be given as `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET` in a `.env` file.

Minimail asks Google for one permission, `gmail.modify`: read, send and label mail.
It cannot permanently delete anything.

## Claude

Summaries, drafts and tags call `claude -p` on this machine, so there is no API
key to set up. Sign in once by running `claude` in a terminal.

Email is text written by strangers, so each call runs with every tool switched
off, no MCP servers, no settings or plugins, in an empty folder, and without
this server's environment (`server/claude.ts`). The model can read a message
and answer; it cannot act.

- **Tags** say what kind of automated mail something is: Receipt, Notification,
  Newsletter, Promotion, Cold outreach, Scam. Mail from a person gets no label.
- **Move junk to Spam** is off until you turn it on in Settings. When on, unread
  mail Claude judges to be junk goes to Gmail's own Spam, where "Not spam" brings
  it back. Before anything is moved, Claude is asked again about that one email
  on its own, so a message cannot talk the model into binning someone else's.
- Models: `haiku` for tags, `sonnet` for summaries and drafts. Change them with
  `MINIMAIL_MODEL_FAST` and `MINIMAIL_MODEL_WRITING`.

## Where your data lives

- Sign-in keys (the Google client secret and one refresh token per account) are
  kept in the macOS Keychain, under the service name "Minimail". On other
  systems, or with `MINIMAIL_KEYCHAIN=0`, they stay in the database file.
- `~/.minimail/minimail.db`, readable only by you: the list of accounts, a cache
  of fetched threads, and tags and summaries. Set `MINIMAIL_HOME` to move it.
- Mail travels between Google and this computer. Text you summarize, draft from
  or tag is sent to Anthropic through the Claude CLI.
- With "Tag new mail" on (the default), the sender, subject and first 1,200
  characters of each new inbox thread go to Anthropic to be tagged. Turn it off
  in Settings to send only what you summarize or draft from.

## Security

Minimail is built for one person on their own computer. What it does about the
ways a mail client usually gets hurt:

- **Hostile email.** Mail is shown as plain text: no HTML, no scripts, no remote
  images, so no tracking pixels. The text converter reads each message once,
  left to right, and cannot be slowed down or crashed by how a message is built
  (`server/text.ts`).
- **Who it is from.** The sender's address is shown beside the name, read from
  the header as it was sent, so an address hidden in an encoded name is not
  believed. "(not verified)" appears when Gmail could not tie the mail to the
  domain it claims. Lookalike domains written in other alphabets are shown in
  their encoded form (`xn--...`). The reply form lists every address a reply
  will go to.
- **Links.** Only web and mailto links work. A link whose words name one site
  while it leads to another says so: "bank.example (goes to other.example)".
  mailto links keep their recipient, subject and body and nothing else.
- **Hidden text.** Characters that take no space on screen, including the ones
  that can carry a message only a language model would read, are removed, so
  Claude is shown exactly what you are shown.
- **Other websites.** The server answers only its own page: requests from other
  sites, from other programs' pages on localhost, and under a made-up Host name
  are refused (`check` in `server/index.ts`). The page refuses to open inside a
  frame and may load nothing from outside Minimail.
- **The model.** Tags, summaries and drafts are a model's reading of text that
  strangers wrote. Treat them as a hint; a draft is never sent without you.
- **The network.** The server listens on `127.0.0.1` only. There is no login, so
  it refuses any other address (`MINIMAIL_HOST`) unless you also set
  `MINIMAIL_ALLOW_NETWORK=1`. Do that only on a network that is yours alone, such
  as a VPN between your own devices. `MINIMAIL_HOSTS` lists extra names the
  server may be reached under.

What it does not protect against yet:

- **Other programs on the same computer.** Anything that can open
  `localhost:8787` can use the API. Anything running as you can read the mail
  cache in `~/.minimail/minimail.db`, which is not encrypted, and can ask the
  Keychain for the sign-in keys.
- **A stolen, unlocked Mac.** Remove an account in Settings to cancel its token
  at Google, or revoke Minimail at https://myaccount.google.com/permissions.

`bun test` pushes a set of hostile messages (spoofed senders, smuggled headers,
invisible text, trick links) through the Gmail layer and checks what would be
shown and sent (`tests/hostile-mail.test.ts`).

Found a hole? Please open an issue.

## Keys

| Key | Action |
| --- | --- |
| `J` `K` | Next, previous |
| `Enter` / `Esc` | Open / back |
| `E` | Archive |
| `!` | Spam |
| `U` | Mark unread |
| `R` | Reply |
| `C` | Write |
| `/` | Search (uses Gmail's search syntax) |
| `1` `2` `3` | Inbox, Spam, Sent |
| `⌘ Enter` | Send |
| `⌘ J` | Draft a reply from your notes |
| `?` | Show this list |

## Layout

```
server/index.ts     routes, request checks, background tagging
server/gmail.ts     Gmail as a mailbox: list, read, label, send
server/google.ts    Google sign-in and access tokens
server/secrets.ts   where sign-in keys are kept (macOS Keychain, or the database)
server/claude.ts    calls to the Claude CLI
server/text.ts      HTML email to plain text, and back to raw mail
server/demo.ts      the invented mailbox used by `bun run demo`
shared/             types and the link format shared with the interface
src/                the interface: one reducer (store.ts), one file per screen
src/styles.css      the whole stylesheet
tests/              hostile mail, pushed through the Gmail layer
```

## Not there yet

- Rich HTML rendering and inline images. HTML mail is shown as text with its links kept.
- Opening or sending attachments (their names are listed).
- Drafts saved to Gmail, signatures, CC and BCC.
- A login for using it from a phone over a network.

## License

MIT. See [LICENSE](LICENSE).
