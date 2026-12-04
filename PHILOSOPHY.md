# Why Minimail exists

Most people who care about email have a picture of the client they wish they had.
Almost nobody builds it. Before you reach the part you care about (how mail should
feel), you have to get through the part nobody cares about: sign-in, tokens that
expire, MIME, threading, encodings, senders who lie, HTML that wants to run code.
Most attempts stop there.

Minimail is that part, done carefully, and kept small enough to read in full. It
is a mail client you can use today, and a starting point you are meant to change.

It is not a framework. There is no plugin system. You fork it and edit it.

## Principles

1. **A floor, not a ceiling.** Minimail does what every mail client has to do,
   and does it properly: read, reply, write, archive, spam, search, several
   accounts. Everything past that is yours. A feature belongs here only if almost
   every client built on top would need it and would likely get it wrong alone.

2. **Small enough to hold in your head.** About 5,000 lines of TypeScript and
   three runtime dependencies. One reducer, one stylesheet, one file per screen.
   A change that makes the whole harder to read in an afternoon needs a very good
   reason. The code being readable is the API.

3. **Fork, don't configure.** Settings are for what differs between people using
   the same client: accounts, models, whether junk is moved. What differs between
   clients (layout, keys, what a tag means, how a thread looks) is code, and you
   change the code.

4. **Safe at the bottom, so you can be bold on top.** Email is text written by
   strangers. The layers you build on already assume that: plain text first, no
   remote content, senders shown as they were sent and checked, misleading links
   named, invisible text removed, the model unable to act. A new interface should
   not be able to undo that by accident, and the hostile-mail tests are there to
   catch it if it does.

5. **Yours, all the way down.** It runs on your computer, through your Google
   project, with keys in your Keychain and mail in your database file. There is no
   Minimail service and no Minimail account, so there is nothing to shut down,
   sell or breach. A client built on Minimail inherits that.

6. **The model reads; you act.** A model can read a message and answer. It cannot
   send, delete or browse. Tags, summaries and drafts are hints, and nothing is
   sent without you. Anything that moves mail on a model's judgment asks twice and
   lands somewhere you can undo.

7. **Nothing you can't take back.** One Gmail permission, which cannot delete
   anything permanently. Spam goes to Gmail's own Spam; archive is a label. When
   other people build on this, the worst mistake should still be recoverable.

8. **Plain, so it gets out of the way.** No icons, lines or cards: every control
   is a word. The plainness is not the dream; it is the blank page. It is easier
   to add your taste to something with none than to remove someone else's.

9. **Say where it ends.** The README lists what Minimail does not protect against
   and what is missing. Something people build on has to be honest about its
   edges.

## Where to start changing it

- `server/mailbox.ts`: what the server needs from a mail source. Gmail implements
  it (`server/gmail.ts`), and so does the invented mailbox (`server/demo.ts`).
  Another provider would be another implementation.
- `server/claude.ts`: the one place a model is called, and how it is fenced in.
  New tasks, prompts and models start here.
- `src/store.ts`: all interface state in one reducer. New behaviour usually starts
  as a new action.
- `src/components/`: one file per screen. Replace one without touching the rest.
- `src/styles.css`: the whole look.
- `bun run demo`: invented mail with nothing connected, so you can work without
  touching a real inbox.

## What Minimail will not become

- A hosted service, or anything that needs an account with us.
- A framework with a plugin API and a settings page for every opinion.
- A client that renders HTML by default, loads remote images or reports reads.
- An agent that acts on your mail on its own.
- Everything to everyone. The dream client is the one you build on top.
