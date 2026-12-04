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

## what it does

- **one inbox for all your gmail accounts.** one list, driven from the keyboard:
  `j` `k` to move, `e` to archive, `r` to reply.
- **your agents can use your mail.** claude code, codex and other mcp clients on
  your mac can search, read, send and archive across every account. ask "what's
  unread across my inboxes?" in any session.
- **claude, with no api key.** summaries, reply drafts and tags run through the
  `claude` you are already signed in to. a summary says what the mail actually
  says: "price update" becomes "price goes from $10 to $12".
- **built for mail from strangers.** mail opens as plain text. the sender's
  pictures stay unloaded, so opening a message does not tell them you read it.
  lookalike domains and links that lie about where they go are called out.
  `bun test` pushes hostile mail through all of it.
- **search that finds "secu" in "security".** gmail matches whole words only.
  minimail also matches the start of words in mail it has already fetched, as
  you type.
- **it all stays on your mac.** it runs as a mac app or a browser tab on
  `127.0.0.1`. mail goes between google and your computer, and to claude only
  when it summarizes, drafts or tags. there is no minimail server, account or
  analytics.

## try it

```bash
bun install
```

```bash
bun run demo
```

open http://localhost:8787. this is invented mail, with nothing connected, and
it is gone when you stop it. you need [bun](https://bun.sh).

## use it on your mail

### the mac app

```bash
bun run app
```

this builds `Minimail.app`, puts it in `/Applications` (or `~/Applications` if
that is not writable) and opens it. run it again after pulling changes: it quits
the running copy and replaces it. you need a mac. there is no download, you
build it yourself.

- the app runs the same server as `bun start`, on `127.0.0.1:8790`, in the mac's
  own webkit, not a bundled chromium.
- closing the window keeps minimail running. the dock icon brings it back.
- google sign-in opens in your default browser, then comes back to the app.
- links in mail open in your browser. only web and mailto links leave the app.
- the first build downloads electrobun's toolchain into `~/.hutch`. its
  installer adds `~/.hutch/bin` to your `PATH` with a line in `~/.zshrc`,
  without asking. delete that line if you don't want it; builds still work.

**window or browser.** the app always runs the server; you choose where you look
at it.

- view › open in browser opens minimail in your default browser, once.
- settings › mac app › open in your browser makes the browser the place minimail
  opens, at launch and from the dock. google sign-in then finishes in that tab.
  window › minimail (⌘0) still shows the window.
- settings › mac app › start when you log in starts minimail quietly at login,
  with no window or tab. a pinned tab of http://127.0.0.1:8790 then works after
  a restart, in a browser the app has opened minimail in before (that is how the
  browser gets its key). it is a launchd agent,
  `~/Library/LaunchAgents/app.minimail.desktop.plist`, listed under login items
  in system settings. only the installed app offers it, so a build run from
  `build/` never takes over your login.

in a browser, extensions allowed on every site can read your mail, and some
shortcuts (⌘W, ⌘L) belong to the browser. the app's window runs no extensions.

### without the app

```bash
bun start
```

open the link it prints. the link works once and gives that browser the key to
minimail; after that, plain http://127.0.0.1:8787 opens it until the server
stops. each start prints a new link. if you have the app,
use its browser mode instead, so only one program writes your mail: the app and
`bun start` share `~/.minimail`, and the database expects one writer.

### connect gmail

choose settings and follow the steps there. in short:

1. create a google cloud project and turn on the gmail api.
2. set up the sign-in screen with audience external.
3. create an oauth client of type "desktop app".
4. publish the app, or add each address as a test user. left in testing, google
   signs you out every 7 days. publish stays grey until the four app domain
   fields on the branding page are saved.
5. paste the client id and secret into settings, then connect each account.

with `bun start`, the id and secret can also go in `.env` as `GOOGLE_CLIENT_ID`
and `GOOGLE_CLIENT_SECRET`. the app does not read `.env`. minimail asks google
for one permission, `gmail.modify`: read, send and label mail.

## claude

summaries, drafts and tags call `claude -p` on your machine, so there is no api
key. run `claude` once to sign in. every call runs with no tools, no mcp
servers, no settings, in an empty folder (`server/claude.ts`). demo mail never
reaches claude: its summaries and drafts are stand-ins.

- **summaries** keep every number, date and name as written, and say what the
  sender wants from you.
- **drafts**: write a few notes in a reply and press `⌘ j`.
- **tags**: receipt, notification, newsletter, promotion, cold outreach, scam.
  mail from a person gets none. "tag new mail" is off until you turn it on.
- **move junk to spam**: off until you turn it on. claude is asked twice about
  each message, and it lands in gmail's own spam.
- **models**: `haiku` for tags and drafts, `sonnet` for summaries. change them
  with `MINIMAIL_MODEL_FAST`, `MINIMAIL_MODEL_DRAFT` and `MINIMAIL_MODEL_WRITING`.

## agents

with minimail running and an account connected, turn on settings › agents › let
agents use your mail. it shows the lines to paste, with the paths on your mac
filled in. for [claude code](https://claude.com/claude-code), with the app:

```bash
claude mcp add --scope user minimail -- "/Applications/Minimail.app/Contents/MacOS/bun" "/Applications/Minimail.app/Contents/Resources/app/server/mcpStdio.js" --socket "/Users/you/.minimail/agents-8790.sock"
```

`--scope user` makes it available in every project. the code tab of the claude
desktop app uses the same setup. `claude mcp list` should show `minimail` as
connected.

for codex, in `~/.codex/config.toml`:

```toml
[mcp_servers.minimail]
command = "/Applications/Minimail.app/Contents/MacOS/bun"
args = ["/Applications/Minimail.app/Contents/Resources/app/server/mcpStdio.js", "--socket", "/Users/you/.minimail/agents-8790.sock"]
```

claude asks before each tool call. to let it read without asking but still ask
before it sends, add to `~/.claude/settings.json`:

```json
{ "permissions": { "allow": ["mcp__minimail__list_accounts", "mcp__minimail__search_threads", "mcp__minimail__read_thread"] } }
```

the tools: `list_accounts`, `search_threads` (gmail search syntax),
`read_thread`, `send_email`, `reply_to_thread`, `update_thread` (archive, spam,
inbox, read, unread). sending happens at once, from the account you name, with
its signature. no attachments yet.

the agent starts `server/mcpStdio.ts`, a small mcp server over stdio, which
passes each message to minimail's own server through a unix socket in
`~/.minimail`. so it works only while minimail runs; "start when you log in"
keeps it there. claude.ai on the web or phone cannot reach it.

- there is no key. the socket and its folder are open to your mac account
  alone, and the command refuses a socket that is not yours or sits in a folder
  other users can open, so no other user can stand in for minimail.
- turning it off locks every agent out at once.
- `reply_to_thread` needs the recipient and message `read_thread` showed. if
  the thread changed since, nothing is sent.
- an account's short name works only while no other account has it; otherwise
  use the address.
- versions before this one took agents at `http://127.0.0.1:8790/mcp` with a
  key. that address now only says to add minimail again, and the old key is
  deleted.
- mail is written by strangers. an agent with your shell that reads it can be
  talked into sending or forwarding things. the tools tell the agent to treat
  mail as data, which helps but is not a wall: watch what it sends.

## privacy and security

built for one person on their own computer.

**where your data lives**

- sign-in keys: the macos keychain, service `Minimail`. elsewhere, or with
  `MINIMAIL_KEYCHAIN=0`, the database.
- `~/.minimail/minimail.db`, readable only by you: accounts, signatures, cached
  threads, tags, summaries. `MINIMAIL_HOME` moves it. attachments are not kept:
  each is fetched from gmail when you save it.
- mail travels between google and your computer. text you summarize, draft from
  or tag goes to anthropic. "tag new mail" sends the sender, subject and first
  1,200 characters of incoming mail.
- logos of confirmed senders come from google's favicon service, by domain only,
  kept for 30 days (`server/logos.ts`).

**reading mail**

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
- claude and agents get the text of a message quoted, every line behind a `|`,
  so a message cannot write itself a second sender, a "sent by you" or notes
  for a draft.
- attachments only ever download, under a name that cannot reach another folder
  or hide its real ending. they never open inside minimail, where a web page
  attachment could act as minimail itself.

**sending mail**

- mail goes only to addresses that read as plain addresses, the same ones you
  see. bcc recipients are not shown to anyone else.
- if the reply target changes after you looked, sending pauses with the draft
  intact.

**the server**

- it listens on `127.0.0.1`, answers only its own page and refuses to be framed
  (`check` in `server/index.ts`). `MINIMAIL_HOST` with
  `MINIMAIL_ALLOW_NETWORK=1` opens it to a network; do that only on one that is
  yours alone.
- it also takes `::1` on the same port, the other address `localhost` stands
  for, so no other program can sit there and collect visits to
  `http://localhost:8787`. if one already does, minimail will not start beside
  it with real mail.
- every request needs a key. the server makes a new one each time it starts and
  never saves it (`server/lock.ts`), so a key a browser kept stops working when
  minimail quits. the app hands it to each window or tab it opens; from a
  terminal, the server prints a link that works once. without it, other users
  of this computer and programs that cannot read your files get nothing from the
  port. a browser that shows "minimail is locked" was not opened that way yet.
  demo mail has no key.
- settings › other browsers › lock other browsers makes a new key. the page you
  press it on keeps working; every other browser and window is locked until you
  open minimail in it again.

**not covered yet**: a program running as you can read the keychain items and
the unencrypted database, and can use the agents' socket, so it can read your
mail. while minimail is not running, another program that takes its port gets
the page you open from a bookmark, and whatever you type into it; the key it
finds there no longer works. the app is not signed or notarized:
build it yourself. on a stolen, unlocked mac, remove
accounts in settings, or revoke at https://myaccount.google.com/permissions.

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

## fork it

minimail is the part every mail client needs. what you build on it is up to
you. some places to start:

- **another mail source.** `server/mailbox.ts` is everything the server needs
  from one. `gmail.ts` and `demo.ts` implement it; imap or fastmail would be one
  more file.
- **your own sorting.** the tags, the summary and the draft are prompts in
  `server/claude.ts`. change what they look for, or add your own.
- **your own look.** the whole look is `src/styles.css`. all interface state is
  one reducer in `src/store.ts`.
- **more for agents.** each tool is one entry in `server/mcp.ts`: a name, what
  it takes, and what it does.

```
server/mailbox.ts   what a mail source must do. gmail.ts and demo.ts implement it
server/gmail.ts     gmail: list, read, label, send
server/claude.ts    the one place a model is called, and how it is fenced in
server/mcp.ts       agents' way in: their socket and its tools
server/mcpStdio.ts  the command an agent runs, which talks to that socket
server/search.ts    search as you type, by the start of a word
server/text.ts      html email to plain text, and back to raw mail
server/index.ts     routes, request checks, background tagging
server/lock.ts      the key every request needs, and the links that hand it over
src/store.ts        all interface state, one reducer
src/components/     one file per screen
src/styles.css      the whole look
desktop/main.ts     the mac app: window, menus, which links may leave
tests/              hostile mail, pushed through the gmail layer
```

`bun dev` reloads as you edit. [AGENTS.md](AGENTS.md) says how to work on
minimail, for you and for your agents.

## not there yet

- drafts saved to gmail. a message you are writing lasts until you close minimail.
- cc on replies: a reply goes to the people it answers.
- a login for using it from a phone.

## license

mit. see [LICENSE](LICENSE).
