# minimail

a minimal mail client for several gmail accounts, and a foundation for the one
you actually want.

everyone has a picture of their ideal mail client. almost nobody builds it,
because first you have to get through sign-in, expiring tokens, mime, threading,
senders who lie and html that wants to run code. minimail is that part, done
carefully. fork it and build the rest.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="minimail's inbox: one list across three gmail accounts, with unread mail in bold and tags like newsletter, notification and promotion" src="docs/screenshot-light.png">
</picture>

## mac app

```bash
bun install
```

```bash
bun run app
```

this builds `Minimail.app`, puts it in `/Applications` (or `~/Applications` if
that is not writable) and opens it. run it again after pulling changes: it quits
the running copy and replaces it. `bun run app:build` only builds, into
`build/stable-macos-arm64/` (`-x64` on intel). you need a mac and
[bun](https://bun.sh); there is no download, you build it yourself.

it runs the same server as `bun start` inside the app,
on `127.0.0.1:8790`, so it can run next to `bun dev`. it uses the mac's own
webkit, not a bundled chromium.

- closing the window keeps minimail running. the dock icon brings it back.
- google sign-in opens in your default browser, then comes back to the app.
- links in mail open in your browser. only web and mailto links leave the app.
- the app and `bun start` share accounts and mail (`~/.minimail`). don't run
  both on your real mail at once: the database expects one writer.

### app or browser

the app always runs the server; you choose where you look at it.

- view › open in browser opens http://127.0.0.1:8790 in your default
  browser, once. the window stays as it was.
- settings › mac app › open in your browser makes the browser the place
  minimail opens: at launch and from the dock icon you get a browser tab
  instead of the window, and google sign-in finishes in that tab. turn it off
  to get the window back. window › minimail (⌘0) shows the window either way.
- settings › mac app › start when you log in starts minimail quietly at login,
  with no window or tab, so a bookmark or pinned tab of http://127.0.0.1:8790
  works after a restart, in a browser the app has opened minimail in before
  (that is how the browser gets its key). it is a launchd agent,
  `~/Library/LaunchAgents/app.minimail.desktop.plist`, listed under login items
  in system settings. only the installed app (in an applications folder) offers
  it, so a build run from `build/` never takes over your login.

in a browser, extensions allowed on every site can read your mail, and some
shortcuts (⌘W, ⌘L) belong to the browser. the app's window runs no extensions.

`bun run app:dev` builds and opens it with logs in the terminal.

the first build downloads electrobun's toolchain (hutch) into `~/.hutch`, and its
installer adds `~/.hutch/bin` to your `PATH` with a line in `~/.zshrc` without
asking. delete that line if you don't want it; the build still works. the
icon is drawn in `desktop/icon.svg`; after changing it, remake the iconset with
`rsvg-convert` at 16, 32, 128, 256 and 512 px, each also at 2x.

## use it with gmail

in the app, or in the browser (below), choose settings and follow the steps
there. in short:

1. create a google cloud project and turn on the gmail api.
2. set up the sign-in screen with audience external.
3. create an oauth client of type "desktop app".
4. publish the app, or add each address as a test user. left in testing, google
   signs you out every 7 days. publish stays grey until the four app domain
   fields on the branding page are saved.
5. paste the client id and secret into settings, then connect each account.

with `bun start`, the id and secret can also go in `.env` as `GOOGLE_CLIENT_ID`
and `GOOGLE_CLIENT_SECRET`. the app does not read `.env`. minimail asks google for
one permission, `gmail.modify`: read, send and label mail.

## in a browser

```bash
bun run demo
```

open http://localhost:8787. invented mail, nothing connected, gone when you stop
it.

```bash
bun start
```

open the link it prints for your real mail, without the app. the link works
once and gives that browser the key to minimail; after that, plain
http://127.0.0.1:8787 opens it (see security). if you have the
app, use its browser mode instead (above), so one program writes your mail.
`bun dev` is the way to work on minimail: it reloads as you edit.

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

## agents

claude code, codex and other agents on your mac can use your mail through
minimail, across every connected account. from a fresh fork to asking claude
about your inbox:

1. build and open the app: `bun install`, then `bun run app` (see "mac app").
   without the app, `bun start` serves it at http://localhost:8787.
2. connect gmail: settings, then the google setup and "connect a gmail account"
   for each address (see "use it with gmail").
3. install [claude code](https://claude.com/claude-code) and run `claude` once
   to sign in.
4. in minimail, turn on settings › agents › let agents use your mail. it shows
   a key and the line to paste in terminal, with your address and key filled in:

   ```bash
   claude mcp add --scope user --transport http minimail http://127.0.0.1:8790/mcp --header "Authorization: Bearer <key>"
   ```

   `--scope user` makes it available in every project, not one folder. the
   code tab of the claude desktop app uses the same setup.
5. check it: `claude mcp list` shows `minimail` as connected. then ask, in any
   session, "what's unread across my inboxes?"

for codex, paste the other block from settings into `~/.codex/config.toml`:

```toml
[mcp_servers.minimail]
url = "http://127.0.0.1:8790/mcp"
http_headers = { "Authorization" = "Bearer <key>" }
```

claude asks before each tool call. to let it read without asking but still ask
before it sends, add to `~/.claude/settings.json`:

```json
{ "permissions": { "allow": ["mcp__minimail__list_accounts", "mcp__minimail__search_threads", "mcp__minimail__read_thread"] } }
```

it is an mcp server (streamable http, json answers, no sessions) inside
minimail's own server, so it works only while minimail runs: "start when you
log in" keeps it there. claude.ai on the web or phone cannot reach it, since it
listens on your mac alone. the tools: `list_accounts`, `search_threads` (gmail
search syntax), `read_thread`, `send_email`, `reply_to_thread`, `update_thread`
(archive, spam, inbox, read, unread). sending happens at once, from the account
you name, with its signature. no attachments yet.

- off until you turn it on. turning it off forgets the key; on again makes a
  new one, which locks out every agent that had the old one.
- the key is checked on every request. requests a browser marks as coming from
  a page, minimail's own included, are refused, so a web page cannot use it.
- mail is written by strangers. an agent with your shell that reads it can be
  talked into sending or forwarding things. the tools tell the agent to treat
  mail as data, which helps but is not a wall: watch what it sends.

## where your data lives

- sign-in keys: the macos keychain, service `Minimail`. elsewhere, or with
  `MINIMAIL_KEYCHAIN=0`, the database.
- `~/.minimail/minimail.db`, readable only by you: accounts, signatures, cached
  threads, tags, summaries. `MINIMAIL_HOME` moves it. attachments are not kept:
  each is fetched from gmail when you save it.
- mail travels between google and your computer. text you summarize, draft from
  or tag goes to anthropic. "tag new mail" (off by default) sends the sender,
  subject and first 1,200 characters of incoming mail.
- logos of confirmed senders come from google's favicon service, by domain only,
  kept for 30 days (`server/logos.ts`).

## security

built for one person on their own computer.

- mail opens as plain text. "original" shows the designed layout in a sandboxed
  frame: no scripts, no forms, no outside fonts or styles. pictures the sender
  keeps on their own side stay unloaded until you press "pictures" on that
  message, because fetching them tells the sender you opened it.
- an open message shows the address as it was sent. "(not verified)" appears when
  gmail could not confirm the domain, only confirmed senders get a logo, and
  lookalike domains show as `xn--...`.
- only web and mailto links work. a link whose words name one site while it goes
  to another says so. links inside an "original" are the sender's own: the app
  holds them to the same rules on their way to your browser, without the
  warning.
- invisible characters are removed before you or claude read the text.
- attachments only ever download, under a name that cannot reach another folder
  or hide its real ending. they never open inside minimail, where a web page
  attachment could act as minimail itself.
- mail goes only to addresses that read as plain addresses, the same ones you
  see. bcc recipients are not shown to anyone else.
- if the reply target changes after you looked, sending pauses with the draft
  intact.
- the server listens on `127.0.0.1`, answers only its own page and refuses to be
  framed (`check` in `server/index.ts`). `MINIMAIL_HOST` with
  `MINIMAIL_ALLOW_NETWORK=1` opens it to a network; do that only on one that is
  yours alone.
- every request to the server needs a key, made once per install and kept with
  the sign-in keys (`server/lock.ts`). the app hands it to each window or tab
  it opens; from a terminal, the server prints a link that works once. without
  it, other users of this computer and programs that cannot read your files
  get nothing from the port. a browser that shows "minimail is locked" was not
  opened that way yet. demo mail has no key.

not covered yet: a program running as you can read the key, the keychain items
and the unencrypted database, so it can read your mail. the app is not signed or
notarized: build it yourself. on a stolen, unlocked mac, remove accounts in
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
server/mcp.ts       agents' way in: the /mcp endpoint, its key and its tools
server/text.ts      html email to plain text, and back to raw mail
server/index.ts     routes, request checks, background tagging
server/lock.ts      the key every request needs, and the links that hand it over
src/store.ts        all interface state, one reducer
src/components/     one file per screen
src/styles.css      the whole look
desktop/main.ts     the mac app: window, menus, which links may leave
tests/              hostile mail, pushed through the gmail layer
```

## not there yet

- drafts saved to gmail. a message you are writing lasts until you close minimail.
- cc on replies: a reply goes to the people it answers.
- a login for using it from a phone.

## license

mit. see [LICENSE](LICENSE).
