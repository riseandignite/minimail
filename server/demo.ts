import { PAGE_SIZE, type Attachment, type DraftContent, type Thread, type ThreadAction, type View } from '../shared/types'
import { DEMO, aiRow, db, saveTag } from './db'
import { ACCOUNTS, THREADS, type Thread as DemoThread } from './demoData'
import { checkReplyTarget, checkUnsubscribe } from './mailbox'
import { matchesQuery } from './search'
import { snoozedUntil } from './snooze'
import type { DraftToSave, FileToSend, Mailbox } from './mailbox'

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

const addressOf = (name: string): string =>
  `${name.toLowerCase().replace(/[^a-z0-9]+/g, '.').replace(/^\.|\.$/g, '')}@example.com`

const ORIGINALS = new Map(
  THREADS.flatMap((thread) => thread.messages.flatMap((message) => (message.original ? [[message.id, message.original] as const] : []))),
)

const encoder = new TextEncoder()

const files = new Map<string, readonly { readonly name: string; readonly data: Uint8Array }[]>(
  [
    ['t1-0', 'lease-renewal-signed.txt', 'Lease renewal, 24 months from January 1.\nSigned: John\n'],
    ['t1-1', 'lease-renewal-countersigned.txt', 'Lease renewal, 24 months from January 1.\nSigned: John\nCountersigned: Maya Chen\n'],
    ['o3-0', 'Invoice 0031.txt', 'Invoice 0031\nNovember, design work\nDue in 30 days.\n'],
  ].map(([id, name, text]) => [id as string, [{ name: name as string, data: encoder.encode(text) }]]),
)

const attachmentsOf = (messageId: string): Attachment[] =>
  (files.get(messageId) ?? []).map((file, index) => ({ part: String(index + 1), name: file.name, size: file.data.length }))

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
    ...(thread.cc ? { replyCc: thread.cc } : {}),
    unread: thread.unread,
    inInbox: !IN_SPAM.has(thread.id) && (thread.place === 'inbox' || thread.place === 'screened'),
    inSpam: IN_SPAM.has(thread.id),
    ...(thread.unsubscribe ? { unsubscribe: thread.unsubscribe } : {}),
    messages,
  }
}

let threads: Thread[] = THREADS.map(fromDemo)

if (DEMO) {
  ACCOUNTS.forEach(({ id, email, label }, order) =>
    db.run("INSERT INTO accounts (id, email, label, refresh_token, added_at) VALUES (?, ?, ?, '', ?)", [id, email, label, order]),
  )
  for (const [id, tag] of Object.entries(TAGGED)) {
    const thread = threads.find((candidate) => candidate.id === id)
    if (thread) saveTag(thread.account, id, tag, IN_SPAM.has(id))
  }
}

const withTag = (thread: Thread): Thread => {
  const tag = aiRow(thread.account, thread.id)?.tag
  return tag ? { ...thread, tag } : thread
}

const lastAt = (thread: Thread): number => thread.messages.at(-1)?.at ?? thread.draft?.at ?? 0

const inView = (thread: Thread, view: View): boolean =>
  view === 'inbox'
    ? thread.inInbox
    : view === 'spam'
      ? thread.inSpam
      : view === 'drafts'
        ? thread.draft !== undefined
        : view === 'snoozed'
          ? snoozedUntil(thread.account, thread.id) !== undefined && !thread.inInbox && !thread.inSpam
          : thread.messages.some((message) => message.mine)

const draftOf = (draft: DraftToSave, id: string): DraftContent => {
  const messageId = crypto.randomUUID()
  return {
    id,
    messageId,
    to: draft.to,
    cc: draft.cc,
    bcc: draft.bcc,
    subject: draft.subject,
    body: draft.body,
    attachments: keep(messageId, draft.files),
    at: Date.now(),
  }
}

const withoutDraft = (thread: Thread): Thread => {
  const { draft: _dropped, ...rest } = thread
  return rest
}

const matches = (thread: Thread, query: string): boolean =>
  !thread.inSpam &&
  matchesQuery([thread.subject, ...thread.messages.flatMap((message) => [message.from, message.body])], query)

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
  async list(account, view, query, limit = PAGE_SIZE) {
    const own = threads.filter((thread) => thread.account === account)
    const shown = own
      .filter((thread) => (query === '' ? inView(thread, view) : matches(thread, query)))
      .toSorted((a, b) => lastAt(b) - lastAt(a))
    return {
      threads: shown.slice(0, limit).map(withTag),
      unread: own.filter((thread) => thread.inInbox && thread.unread).length,
      ...(shown.length > limit ? { more: true } : {}),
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
    if (!thread?.messages.some((message) => message.id === messageId) && thread?.draft?.messageId !== messageId) return null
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

  async unsubscribe(account, id, expected) {
    const found = await demoMailbox.thread(account, id)
    if (!found?.unsubscribe) throw new Error('This sender gives no unsubscribe Minimail can use.')
    checkUnsubscribe(found.unsubscribe, expected)
    if (found.unsubscribe.via === 'web') throw new Error('Unsubscribe in your browser.')
    return found.unsubscribe
  },

  async saveDraft(account, draft) {
    const owner = draft.threadId
      ? threads.find((thread) => thread.account === account && thread.id === draft.threadId)
      : threads.find((thread) => thread.account === account && draft.id !== undefined && thread.draft?.id === draft.id)
    if (draft.threadId && !owner) throw new Error('Thread not found.')
    if (draft.fresh && owner?.draft) throw new Error('This thread already has a draft.')
    const id = owner?.draft?.id ?? draft.id ?? crypto.randomUUID()
    const saved = draftOf(draft, id)
    if (owner) {
      change(owner.id, (thread) => ({ ...thread, draft: saved, ...(thread.messages.length === 0 ? { subject: draft.subject || 'No subject', who: draft.to || 'No recipient' } : {}) }))
    } else {
      threads = [
        { id: crypto.randomUUID(), account, subject: draft.subject || 'No subject', who: draft.to || 'No recipient', unread: false, inInbox: false, inSpam: false, draft: saved, messages: [] },
        ...threads,
      ]
    }
    return { id }
  },

  async deleteDraft(account, id) {
    threads = threads
      .map((thread) => (thread.account === account && thread.draft?.id === id ? withoutDraft(thread) : thread))
      .filter((thread) => thread.messages.length > 0 || thread.draft !== undefined)
  },

  correspondence(account) {
    return threads
      .filter((thread) => thread.account === account)
      .map((thread) =>
        thread.messages.map((message) => ({
          mine: message.mine,
          name: message.from,
          email: message.address ?? '',
          to: message.mine && thread.replyTo ? `${thread.who} <${thread.replyTo}>` : '',
          cc: message.mine ? thread.replyCc ?? '' : '',
          at: message.at,
        })),
      )
  },

  async subscriptionMail(account) {
    return threads.filter((thread) => thread.account === account && thread.unsubscribe !== undefined).map(withTag)
  },

  ownerName: () => 'John',
}
