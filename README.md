# minimail

a minimal mail client for several gmail accounts, and a foundation for the one
you actually want.

everyone has a picture of their ideal mail client. almost nobody builds it,
because first you have to get through sign-in, expiring tokens, mime, threading,
senders who lie and html that wants to run code. minimail is that part, done
carefully and kept small enough to read in an afternoon. fork it and build the
rest.

## what it stands for

- **a floor, not a ceiling.** read, reply, write, archive, spam, search, several
  accounts. everything past that is yours.
- **small enough to hold in your head.** about 5,000 lines, three runtime
  dependencies. one reducer, one stylesheet, one file per screen.
- **fork, don't configure.** there is no plugin system. change the code.
- **safe at the bottom, so you can be bold on top.** email is text written by
  strangers. the layers you build on assume that, and the tests check it.
- **yours, all the way down.** it runs on your computer, through your google
  project. there is no minimail service and no minimail account.
- **the model reads; you act.** claude can read a message and answer. it cannot
  send, delete or browse. nothing goes out without you.
- **nothing you can't take back.** it cannot permanently delete anything.
- **plain.** no icons, lines or cards: every control is a word. a blank page for
  your own taste.

## try it

```bash
bun install
```

```bash
bun run demo
```

open http://localhost:8787. invented mail, nothing connected.

## use it with gmail

```bash
bun start
```

open http://localhost:8787, choose settings and follow the steps there. in short:

1. create a google cloud project and turn on the gmail api.
2. set up the sign-in screen with audience external.
3. create an oauth client of type "desktop app".
4. publish the app, or add each address as a test user. left in testing, google
   signs you out every 7 days. publish stays grey until the four app domain
   fields on the branding page are saved.
5. paste the client id and secret into settings, then connect each account.

the id and secret can also go in `.env` as `GOOGLE_CLIENT_ID` and
`GOOGLE_CLIENT_SECRET`. minimail asks google for one permission, `gmail.modify`:
read, send and label mail.

## claude

summaries, drafts and tags call `claude -p` on your machine, so there is no api
key. run `claude` once to sign in. every call runs with no tools, no mcp servers,
no settings, in an empty folder (`server/claude.ts`).

- **tags**: receipt, notification, newsletter, promotion, cold outreach, scam.
  mail from a person gets none.
- **move junk to spam**: off until you turn it on. claude is asked twice about
  each message, and it lands in gmail's own spam.
- **models**: `haiku` for tags and drafts, `sonnet` for summaries. change them
  with `MINIMAIL_MODEL_FAST`, `MINIMAIL_MODEL_DRAFT` and `MINIMAIL_MODEL_WRITING`.

## where your data lives

- sign-in keys: the macos keychain, service `Minimail`. elsewhere, or with
  `MINIMAIL_KEYCHAIN=0`, the database.
- `~/.minimail/minimail.db`, readable only by you: accounts, cached threads, tags,
  summaries. `MINIMAIL_HOME` moves it.
- mail travels between google and your computer. text you summarize, draft from
  or tag goes to anthropic. "tag new mail" (off by default) sends the sender,
  subject and first 1,200 characters of incoming mail.
- logos of confirmed senders come from google's favicon service, by domain only,
  kept for 30 days (`server/logos.ts`).

## security

built for one person on their own computer.

- mail opens as plain text. "original" shows the designed layout in a sandboxed
  frame: no scripts, no forms, no outside fonts or styles.
- an open message shows the address as it was sent. "(not verified)" appears when
  gmail could not confirm the domain, only confirmed senders get a logo, and
  lookalike domains show as `xn--...`.
- only web and mailto links work. a link whose words name one site while it goes
  to another says so.
- invisible characters are removed before you or claude read the text.
- if the reply target changes after you looked, sending pauses with the draft
  intact.
- the server listens on `127.0.0.1`, answers only its own page and refuses to be
  framed (`check` in `server/index.ts`). `MINIMAIL_HOST` with
  `MINIMAIL_ALLOW_NETWORK=1` opens it to a network; do that only on one that is
  yours alone.

not covered yet: other programs on your computer can reach `localhost:8787` and
read the unencrypted database. on a stolen, unlocked mac, remove accounts in
settings, or revoke at https://myaccount.google.com/permissions.

`bun test` pushes hostile mail through the gmail layer
(`tests/hostile-mail.test.ts`). found a hole? open an issue.

## keys

| key | action |
| --- | --- |
| `j` `k` | next, previous. in a thread, opens it |
| `enter` / `esc` | open / back |
| `e` | archive. in a thread, opens the next one |
| `!` | spam |
| `u` | mark read or unread |
| `r` | reply |
| `c` | write |
| `/` | search (gmail syntax) |
| `1` `2` `3` | inbox, spam, sent |
| `⌘ enter` | send |
| `⌘ j` | draft a reply from your notes |
| `?` | show this list |

## where to change things

```
server/mailbox.ts   what a mail source must do. gmail.ts and demo.ts implement it
server/gmail.ts     gmail: list, read, label, send
server/claude.ts    the one place a model is called, and how it is fenced in
server/text.ts      html email to plain text, and back to raw mail
server/index.ts     routes, request checks, background tagging
src/store.ts        all interface state, one reducer
src/components/     one file per screen
src/styles.css      the whole look
tests/              hostile mail, pushed through the gmail layer
```

## not there yet

- opening or sending attachments (their names are listed).
- drafts saved to gmail, signatures, cc and bcc.
- a login for using it from a phone.

## license

mit. see [LICENSE](LICENSE).
