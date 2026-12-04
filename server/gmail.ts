// Gmail as a Mailbox: listing, reading, labelling and sending through the
// Gmail API, with fetched threads cached in SQLite.

import type { Message, Thread, ThreadAction, ThreadList, View } from '../shared/types'
import { accountRow, aiRow, db } from './db'
import { gmail } from './google'
import type { Mailbox, NewMail } from './mailbox'
import { buildRaw, cleanPlain, decodeHeader, displayText, htmlToText, parseAddress, stripQuoted } from './text'

const PAGE = 40

interface GmailPart {
  mimeType?: string
  filename?: string
  headers?: { name: string; value: string }[]
  body?: { data?: string; attachmentId?: string }
  parts?: GmailPart[]
}

interface GmailMessage {
  id: string
  labelIds?: string[]
  internalDate?: string
  payload?: GmailPart
}

interface GmailThread {
  id: string
  historyId: string
  messages?: GmailMessage[]
}

/** A message as cached: what the interface shows, plus what a reply needs. */
interface StoredMessage extends Message {
  readonly fromEmail: string
  readonly replyTo: string
  readonly to: string
  readonly rfcId: string
  readonly references: string
  readonly labels: readonly string[]
}

interface StoredThread {
  readonly id: string
  readonly subject: string
  readonly messages: readonly StoredMessage[]
}

const header = (part: GmailPart | undefined, name: string): string =>
  part?.headers?.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase())?.value ?? ''

const flatten = (part: GmailPart): GmailPart[] => [part, ...(part.parts ?? []).flatMap(flatten)]

const decodeBody = (part: GmailPart): string => {
  const charset = header(part, 'Content-Type').match(/charset="?([^";\s]+)/i)?.[1] ?? 'utf-8'
  const bytes = Buffer.from(part.body?.data ?? '', 'base64url')
  try {
    return new TextDecoder(charset).decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

const bodyOf = (payload: GmailPart, isReply: boolean): string => {
  const parts = flatten(payload).filter((part) => !part.filename && part.body?.data)
  const plain = parts.find((part) => part.mimeType === 'text/plain')
  const html = parts.find((part) => part.mimeType === 'text/html')
  // Prefer the HTML part: mail programs often send a degraded or empty plain
  // part alongside it, and only the HTML carries real links.
  if (html) {
    const text = htmlToText(decodeBody(html), isReply)
    if (text !== '') return text
  }
  if (plain) return isReply ? stripQuoted(decodeBody(plain)) : cleanPlain(decodeBody(plain))
  return ''
}

const toStored = (raw: GmailThread): StoredThread => {
  const messages = (raw.messages ?? []).map((message, index): StoredMessage => {
    const payload = message.payload ?? {}
    const from = parseAddress(header(payload, 'From'))
    const labels = message.labelIds ?? []
    return {
      id: message.id,
      from: from.name,
      fromEmail: from.email,
      replyTo: header(payload, 'Reply-To') || header(payload, 'From'),
      to: displayText(decodeHeader(header(payload, 'To'))),
      mine: labels.includes('SENT'),
      at: Number(message.internalDate ?? 0),
      body: bodyOf(payload, index > 0),
      attachments: flatten(payload)
        .map((part) => displayText(part.filename ?? ''))
        .filter((name) => name !== ''),
      rfcId: header(payload, 'Message-ID'),
      references: header(payload, 'References'),
      labels,
    }
  })
  const subject = displayText(decodeHeader(header(raw.messages?.[0]?.payload, 'Subject'))) || 'No subject'
  return { id: raw.id, subject, messages }
}

/** The message a reply answers: the last one from someone else, or failing that the last one. */
const replyTarget = (stored: StoredThread): StoredMessage | undefined =>
  stored.messages.findLast((message) => !message.mine) ?? stored.messages[stored.messages.length - 1]

/** Where a reply to that message goes. Reply-To wins over From, as the sender asked. */
const replyAddress = (target: StoredMessage): string => (target.mine ? target.to : target.replyTo)

const toThread = (account: string, stored: StoredThread): Thread => {
  const has = (label: string): boolean => stored.messages.some((message) => message.labels.includes(label))
  const other = stored.messages.findLast((message) => !message.mine)
  const target = replyTarget(stored)
  const replyTo = target ? parseAddress(replyAddress(target).split(',')[0] ?? '').email : ''
  const firstTo = stored.messages[0]?.to.split(',')[0] ?? ''
  const tag = aiRow(account, stored.id)?.tag ?? undefined
  return {
    id: stored.id,
    account,
    subject: stored.subject,
    who: other?.from ?? (parseAddress(firstTo).name || 'You'),
    ...(replyTo ? { replyTo } : {}),
    unread: has('UNREAD'),
    inInbox: has('INBOX'),
    inSpam: has('SPAM'),
    ...(tag ? { tag } : {}),
    messages: stored.messages.map(({ id, from, fromEmail, mine, at, body, attachments }) => ({
      id,
      from: mine ? 'You' : from,
      ...(mine ? {} : { address: fromEmail }),
      mine,
      at,
      body,
      attachments,
    })),
  }
}

const cached = (account: string, id: string): { historyId: string; thread: StoredThread } | null => {
  const row = db
    .query<{ history_id: string; json: string }, [string, string]>(
      'SELECT history_id, json FROM threads WHERE account = ? AND id = ?',
    )
    .get(account, id)
  return row ? { historyId: row.history_id, thread: JSON.parse(row.json) as StoredThread } : null
}

/** Load one thread, from the cache when Gmail says it has not changed. */
const load = async (account: string, id: string, historyId?: string): Promise<StoredThread> => {
  const hit = cached(account, id)
  if (hit && historyId !== undefined && hit.historyId === historyId) return hit.thread
  const raw = await gmail<GmailThread>(account, `/threads/${encodeURIComponent(id)}?format=full`)
  const stored = toStored(raw)
  db.run(
    `INSERT INTO threads (account, id, history_id, json) VALUES (?, ?, ?, ?)
     ON CONFLICT (account, id) DO UPDATE SET history_id = excluded.history_id, json = excluded.json`,
    [account, id, raw.historyId, JSON.stringify(stored)],
  )
  return stored
}

/** Run `task` over `items`, at most `limit` at a time, keeping order. */
const mapLimit = async <T, R>(items: readonly T[], limit: number, task: (item: T) => Promise<R>): Promise<R[]> => {
  const results = new Array<R>(items.length)
  let next = 0
  const worker = async (): Promise<void> => {
    while (next < items.length) {
      const index = next++
      results[index] = await task(items[index] as T)
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker))
  return results
}

const LABEL: Readonly<Record<View, string>> = { inbox: 'INBOX', spam: 'SPAM', sent: 'SENT' }

const CHANGES: Readonly<Record<ThreadAction, { addLabelIds: string[]; removeLabelIds: string[] }>> = {
  archive: { addLabelIds: [], removeLabelIds: ['INBOX'] },
  spam: { addLabelIds: ['SPAM'], removeLabelIds: ['INBOX'] },
  inbox: { addLabelIds: ['INBOX'], removeLabelIds: ['SPAM'] },
  read: { addLabelIds: [], removeLabelIds: ['UNREAD'] },
  unread: { addLabelIds: ['UNREAD'], removeLabelIds: [] },
}

const fromHeader = (account: string): string => accountRow(account)?.email ?? account

export const gmailbox: Mailbox = {
  async list(account, view, query): Promise<ThreadList> {
    const params = new URLSearchParams({ maxResults: String(PAGE) })
    if (query !== '') params.set('q', query)
    else {
      params.set('labelIds', LABEL[view])
      if (view === 'spam') params.set('includeSpamTrash', 'true')
    }
    const [listing, inbox] = await Promise.all([
      gmail<{ threads?: { id: string; historyId: string }[] }>(account, `/threads?${params}`),
      gmail<{ threadsUnread?: number }>(account, '/labels/INBOX'),
    ])
    // One thread that cannot be read must not hide all the others.
    const read = await mapLimit(listing.threads ?? [], 8, (item) =>
      load(account, item.id, item.historyId).then(
        (thread) => toThread(account, thread),
        () => null,
      ),
    )
    const threads = read.filter((thread) => thread !== null)
    const lost = read.length - threads.length
    return {
      threads,
      unread: inbox.threadsUnread ?? 0,
      ...(lost > 0 ? { problem: `${lost} ${lost === 1 ? 'thread' : 'threads'} could not be read.` } : {}),
    }
  },

  async thread(account, id) {
    const hit = cached(account, id)
    return toThread(account, hit ? hit.thread : await load(account, id))
  },

  async act(account, id, action) {
    await gmail(account, `/threads/${encodeURIComponent(id)}/modify`, { method: 'POST', body: JSON.stringify(CHANGES[action]) })
    // The cached copy now has stale labels; the next list fetches it again.
    db.run('DELETE FROM threads WHERE account = ? AND id = ?', [account, id])
  },

  async send(account, mail: NewMail) {
    const raw = buildRaw({ from: fromHeader(account), ...mail })
    await gmail(account, '/messages/send', { method: 'POST', body: JSON.stringify({ raw }) })
  },

  async reply(account, id, body) {
    const stored = await load(account, id)
    const target = replyTarget(stored)
    if (!target) throw new Error('This thread has no message to reply to.')
    const raw = buildRaw({
      from: fromHeader(account),
      to: replyAddress(target),
      subject: /^re:/i.test(stored.subject) ? stored.subject : `Re: ${stored.subject}`,
      body,
      inReplyTo: target.rfcId,
      references: `${target.references} ${target.rfcId}`.trim(),
    })
    await gmail(account, '/messages/send', { method: 'POST', body: JSON.stringify({ raw, threadId: id }) })
    return toThread(account, await load(account, id))
  },

  ownerName(account) {
    const row = db
      .query<{ json: string }, [string]>('SELECT json FROM threads WHERE account = ? LIMIT 200')
      .all(account)
    for (const { json } of row) {
      const mine = (JSON.parse(json) as StoredThread).messages.find((message) => message.mine)
      const name = mine?.from.split(' ')[0]
      if (name && !name.includes('@')) return name
    }
    return null
  },
}
