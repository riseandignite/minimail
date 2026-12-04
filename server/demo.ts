// A Mailbox filled with invented mail, kept in memory. `bun run demo` uses it
// so the interface can be tried, and worked on, without a Gmail account.

import type { Account, Attachment, Thread, ThreadAction, View } from '../shared/types'
import { DEMO, aiRow, saveTag } from './db'
import { ACCOUNTS, THREADS, type Thread as DemoThread } from './demoData'
import { checkReplyTarget } from './mailbox'
import type { FileToSend, Mailbox } from './mailbox'

export const demoAccounts: readonly Account[] = ACCOUNTS.map(({ id, label }) => ({
  id,
  label,
  email: `${id}@example.com`,
  signature: '',
}))

// Tags a real run would get from Claude. A few threads are left without one
// on purpose, so the tagging pipeline has something to do in the demo.
const TAGGED: Readonly<Record<string, string>> = {
  t1: 'Conversation',
  t3: 'Conversation',
  t4: 'Conversation',
  t5: 'Conversation',
  t6: 'Notification',
  t7: 'Conversation',
  t9: 'Conversation',
  t10: 'Notification',
  t11: 'Conversation',
  t12: 'Notification',
  t13: 'Conversation',
  t14: 'Receipt',
  s2: 'Cold outreach',
  s3: 'Newsletter',
  s4: 'Promotion',
  s5: 'Cold outreach',
  s6: 'Promotion',
  s7: 'Scam',
}

const IN_SPAM = new Set(['s2', 's5', 's7'])

/** 'Maya Chen' -> 'maya.chen@example.com' */
const addressOf = (name: string): string =>
  `${name.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '')}@example.com`

// The demo's stand-in for asking Gmail for a message again: its original layout, by message id.
const ORIGINALS = new Map(
  THREADS.flatMap((thread) => thread.messages.flatMap((message) => (message.original ? [[message.id, message.original] as const] : []))),
)

const encoder = new TextEncoder()

// Files carried by the demo's messages, by message id: the few its invented
// mail says it carries (plain text, so the bytes are honest about what they
// are), and whatever is sent while trying it.
const files = new Map<string, readonly { readonly name: string; readonly data: Uint8Array }[]>(
  [
    ['t1-0', 'lease-renewal-signed.txt', 'Lease renewal, 24 months from January 1.\nSigned: Nikita\n'],
    ['t1-1', 'lease-renewal-countersigned.txt', 'Lease renewal, 24 months from January 1.\nSigned: Nikita\nCountersigned: Maya Chen\n'],
    ['o3-0', 'Invoice 0031.txt', 'Invoice 0031\nNovember, design work\nDue in 30 days.\n'],
  ].map(([id, name, text]) => [id as string, [{ name: name as string, data: encoder.encode(text) }]]),
)

const attachmentsOf = (messageId: string): Attachment[] =>
  (files.get(messageId) ?? []).map((file, index) => ({ part: String(index + 1), name: file.name, size: file.data.length }))

/** Keep what was sent, so the demo can hand it back like Gmail would. */
const keep = (messageId: string, sent: readonly FileToSend[]): Attachment[] => {
  if (sent.length > 0) files.set(messageId, sent.map(({ name, data }) => ({ name, data })))
  return attachmentsOf(messageId)
}

const fromDemo = (thread: DemoThread): Thread => {
  const messages = thread.messages.map(({ original, ...message }) => ({
    ...message,
    ...(original ? { html: true } : {}),
    ...(message.mine ? {} : { address: message.address ?? addressOf(message.from), authentication: message.unverified ? 'fail' as const : 'pass' as const, inInbox: thread.place === 'inbox' || thread.place === 'screened', unread: thread.unread }),
    attachments: attachmentsOf(message.id),
  }))
  const other = messages.findLast((message) => !message.mine)
  return {
    id: thread.id,
    account: thread.account,
    subject: thread.subject,
    who: other?.from ?? thread.to ?? 'You',
    replyMessageId: (other ?? messages.at(-1))?.id,
    replyTo: other?.address ?? addressOf(thread.to ?? 'someone'),
    unread: thread.unread,
    inInbox: !IN_SPAM.has(thread.id) && (thread.place === 'inbox' || thread.place === 'screened'),
    inSpam: IN_SPAM.has(thread.id),
    messages,
  }
}

let threads: Thread[] = THREADS.map(fromDemo)

if (DEMO) {
  for (const [id, tag] of Object.entries(TAGGED)) {
    const thread = threads.find((candidate) => candidate.id === id)
    if (thread) saveTag(thread.account, id, tag, IN_SPAM.has(id))
  }
}

const withTag = (thread: Thread): Thread => {
  const tag = aiRow(thread.account, thread.id)?.tag
  return tag ? { ...thread, tag } : thread
}

const lastAt = (thread: Thread): number => thread.messages[thread.messages.length - 1]?.at ?? 0

const inView = (thread: Thread, view: View): boolean =>
  view === 'inbox'
    ? thread.inInbox
    : view === 'spam'
      ? thread.inSpam
      : thread.messages.some((message) => message.mine)

const matches = (thread: Thread, query: string): boolean => {
  const needle = query.toLowerCase()
  return (
    !thread.inSpam &&
    (thread.subject.toLowerCase().includes(needle) ||
      thread.messages.some(
        (message) => message.from.toLowerCase().includes(needle) || message.body.toLowerCase().includes(needle),
      ))
  )
}

const change = (id: string, update: (thread: Thread) => Thread): void => {
  threads = threads.map((thread) => (thread.id === id ? update(thread) : thread))
}

const CHANGES: Readonly<Record<ThreadAction, Partial<Thread>>> = {
  archive: { inInbox: false },
  spam: { inInbox: false, inSpam: true },
  inbox: { inInbox: true, inSpam: false },
  read: { unread: false },
  unread: { unread: true },
}

export const demoMailbox: Mailbox = {
  async list(account, view, query) {
    const own = threads.filter((thread) => thread.account === account)
    return {
      threads: own
        .filter((thread) => (query === '' ? inView(thread, view) : matches(thread, query)))
        .toSorted((a, b) => lastAt(b) - lastAt(a))
        .map(withTag),
      unread: own.filter((thread) => thread.inInbox && thread.unread).length,
    }
  },

  async thread(account, id) {
    const found = threads.find((thread) => thread.account === account && thread.id === id)
    return found ? withTag(found) : null
  },

  async original(_account, _id, messageId) {
    return ORIGINALS.get(messageId) ?? null
  },

  async attachment(account, id, messageId, part) {
    const thread = threads.find((candidate) => candidate.account === account && candidate.id === id)
    if (!thread?.messages.some((message) => message.id === messageId)) return null
    const file = files.get(messageId)?.[Number(part) - 1]
    return file ? { name: file.name, data: file.data } : null
  },

  async act(_account, id, action) {
    change(id, (thread) => ({ ...thread, ...CHANGES[action] }))
  },

  async fileJunk(account, id, messageId, allowed) {
    const thread = threads.find((thread) => thread.account === account && thread.id === id)
    if (thread?.messages.length === 1 && thread.messages[0]?.id === messageId &&
        thread.unread && thread.inInbox && allowed()) await demoMailbox.act(account, id, 'spam')
  },

  async send(account, mail) {
    const id = crypto.randomUUID()
    threads = [
      {
        id,
        account,
        subject: mail.subject || 'No subject',
        who: mail.to,
        replyTo: mail.to,
        replyMessageId: id + '-0',
        unread: false,
        inInbox: false,
        inSpam: false,
        messages: [{ id: `${id}-0`, from: 'You', mine: true, at: Date.now(), body: mail.body, attachments: keep(`${id}-0`, mail.files) }],
      },
      ...threads,
    ]
  },

  async reply(account, id, body, expected, sent = []) {
    const current = await demoMailbox.thread(account, id)
    if (!current) throw new Error('Thread not found.')
    checkReplyTarget(current, expected)
    const sentId = crypto.randomUUID()
    change(id, (thread) => ({
      ...thread,
      replyMessageId: thread.messages.findLast((message) => !message.mine)?.id ?? sentId,
      messages: [
        ...thread.messages,
        { id: sentId, from: 'You', mine: true, at: Date.now(), body, attachments: keep(sentId, sent) },
      ],
    }))
    const updated = await demoMailbox.thread(account, id)
    if (!updated) throw new Error('Thread not found.')
    return updated
  },

  ownerName: () => 'Nikita',
}
