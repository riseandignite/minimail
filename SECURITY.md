# security

minimail is built for one person on their own computer. found a hole? open an
issue.

## where your data lives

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

## reading mail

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

## sending mail

- mail goes only to addresses that read as plain addresses, the same ones you
  see. bcc recipients are not shown to anyone else.
- if the reply target changes after you looked, sending pauses with the draft
  intact.
- "unsubscribe" appears only on mail gmail confirmed came from its sender, and
  uses the sender's `List-Unsubscribe` header (`server/unsubscribe.ts`). with
  one-click (rfc 8058) the server posts the fixed text
  `List-Unsubscribe=One-Click` to the sender's https address: no cookies, no
  redirects followed, never to an ip address or a local name. if the sender
  refuses that post, it opens the message's own unsubscribe link (found as
  below) in your browser instead, as if you had clicked it. otherwise it
  emails the list address from your account, taking only the subject and body
  from the header. failing both, it opens the sender's page in your browser:
  the header's, or else the last link in the message whose words say
  unsubscribe, or else one that says email preferences or settings, the same
  as clicking it yourself.
  the button says where it goes; if that changes before you click, nothing is
  sent.
- subscriptions unsubscribes the same way, one sender at a time and only the
  ones you select. it lists no spam and no sender gmail did not verify, and it
  never opens a page by itself: a sender that needs one gets a link to click.

## claude

summaries, drafts, grammar fixes and tags call `claude -p` with no tools, no mcp servers, no
settings, in an empty folder (`server/claude.ts`). demo mail never reaches
claude.

## agents

agents run `server/mcpStdio.ts`, a small mcp server over stdio, which passes
each message to minimail's own server through a unix socket in `~/.minimail`.

- there is no key. the socket and its folder are open to your mac account
  alone, and the command refuses a socket that is not yours or sits in a folder
  other users can open, so no other user can stand in for minimail.
- turning agents off in settings locks every agent out at once.
- `reply_to_thread` needs the recipient and message `read_thread` showed. if
  the thread changed since, nothing is sent.
- versions before this one took agents at `http://127.0.0.1:8790/mcp` with a
  key. that address now only says to add minimail again, and the old key is
  deleted.
- mail is written by strangers. an agent with your shell that reads it can be
  talked into sending or forwarding things. the tools tell the agent to treat
  mail as data, which helps but is not a wall: watch what it sends.

## the server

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
  terminal, the server prints a link that works once. a browser that shows
  "minimail is locked" was not opened that way yet. demo mail has no key.
- in a browser, extensions allowed on every site can read your mail. the app's
  window runs no extensions.

## not covered yet

a program running as you can read the keychain items and the unencrypted
database, and can use the agents' socket, so it can read your mail. while
minimail is not running, another program that takes its port gets the page you
open from a bookmark, and whatever you type into it; the key it finds there no
longer works. the app is not signed or notarized: build it yourself. on a
stolen, unlocked mac, remove accounts in settings, or revoke at
https://myaccount.google.com/permissions.

`bun test` pushes hostile mail through the gmail layer
(`tests/hostile-mail.test.ts`).
