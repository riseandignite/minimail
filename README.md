# minimail

a minimal mail client for several gmail accounts, and a foundation for the one
you actually want.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/screenshot-dark.png">
  <img alt="minimail's inbox: one list across three gmail accounts, with unread mail in bold and tags like newsletter, notification and promotion" src="docs/screenshot-light.png">
</picture>

## what it does

- one keyboard-driven inbox for all your gmail accounts. `⌘ k` finds any
  command by name, `x` selects threads to archive or snooze together, and `z`
  undoes the last change, then the one before.
- reply to everyone on a thread, forward with attachments, drafts that save
  to gmail as you type, and ten seconds to undo a send.
- snooze a thread, or have one you sent come back if nobody replies. it
  returns while minimail is running, or the next time it starts.
- summaries, reply drafts, tags and grammar fixes from claude, with no api key.
- the mac app counts unread conversations in the dock and notifies you of new
  ones, not of newsletters or receipts. this needs tagging on.
- claude code, codex and other agents can search and read your mail, send it,
  or leave drafts for you to check and send.
- mail opens as plain text, and senders can't see that you opened it.
- unsubscribe from a newsletter in one click, or open subscriptions (`⌘ k`)
  to see every sender from the last six months and leave the ones you pick
  at once. it remembers who you left, and flags anyone still writing after.
- runs on your mac. no minimail server, account or analytics.

## try it

```bash
bun install
```

```bash
bun run demo
```

open http://localhost:8787. invented mail, nothing connected.

## use it

two ways to run it on your mail. both need [bun](https://bun.sh), share
`~/.minimail`, and should not run at the same time.

**mac app.** its own window, keeps running when you close it, can start at
login.

```bash
bun run app
```

builds `Minimail.app` into `/Applications` and opens it. run it again after
pulling changes. the first build adds `~/.hutch/bin` to your `PATH` in
`~/.zshrc`. settings › mac app can open it in your browser instead of the
window.

**browser.** no build, nothing installed. runs while the terminal does.

```bash
bun start
```

open the link it prints. the link works once; after that,
http://127.0.0.1:8787 opens it until the server stops.

either way, settings walks you through connecting gmail. minimail asks google
for one permission, `gmail.modify`.

every 10 minutes that it talked to gmail, it adds a line to
`~/.minimail/gmail-calls.log`: how many calls, of which kinds, and about how
many quota units. it keeps the last 1000 lines.

## claude and agents

- summaries, reply drafts (`⌘ j`), grammar fixes (`⌘ ;`) and tags run through
  `claude -p` on your mac, so there is no api key. run `claude` once to sign in.
  a grammar fix sends only what you wrote, not the thread or a forwarded
  message, and undo fix puts your text back.
- settings › agents lets claude code, codex and other mcp clients search, read
  and send your mail. it shows the line to paste.

## accessibility

made to work with the keyboard alone and with a screen reader. single-key
shortcuts can be turned off in settings › keyboard, for speech input, and
settings › display › more contrast darkens the light greys (it follows your
system's increase contrast setting too). toasts stay until you close them.
audited
against [RAWeb 1.1](https://accessibilite.public.lu/en/raweb1.1/), level AA,
with [checkfox.eu](https://checkfox.eu). see
[ACCESSIBILITY.md](ACCESSIBILITY.md) for the results, what is left and how to
check it yourself.

## security

mail opens as plain text, the sender's pictures stay unloaded, links and
lookalike domains are checked, and the server answers only on your mac. see
[SECURITY.md](SECURITY.md), including what is not covered yet.

## fork it

```
server/mailbox.ts   what a mail source must do. gmail.ts and demo.ts implement it
server/claude.ts    every prompt, and how the model is fenced in
server/mcp.ts       the tools agents get
src/store.ts        all interface state, one reducer
src/styles.css      the whole look
desktop/main.ts     the mac app
```

`bun dev` reloads as you edit. [AGENTS.md](AGENTS.md) says how to work on it.

## license

mit. see [LICENSE](LICENSE).
