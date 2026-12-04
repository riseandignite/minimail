// Gmail as a Mailbox: listing, reading, labelling and sending through the
// Gmail API, with fetched threads cached in SQLite.

import type { Message, Thread, ThreadAction, ThreadList, View } from '../shared/types'
import { accountRow, aiRow, db } from './db'
import { gmail } from './google'
import type { Mailbox, NewMail } from './mailbox'
import {
  buildRaw,
  cleanPlain,
  decodeHeader,
  displayText,
  fileName,
  htmlToText,
  messageIds,
  parseAddress,
  parseAddresses,
  stripQuoted,
} from './text'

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
  /** The Reply-To header (or From), as sent. */
  readonly replyTo: string
  /** The To header, as sent. */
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

/** Every value of a header that appears more than once. */
const headers = (part: GmailPart | undefined, name: string): string[] =>
  (part?.headers ?? []).filter((candidate) => candidate.name.toLowerCase() === name.toLowerCase()).map((h) => h.value)

const flatten = (part: GmailPart): GmailPart[] => [part, ...(part.parts ?? []).flatMap(flatten)]

const related = (a: string, b: string): boolean => a === b || a.endsWith(`.${b}`) || b.endsWith(`.${a}`)

/**
 * True when Gmail checked a message and could not tie it to the domain in its
 * From address. Anyone can type any From address; what cannot be faked is a
 * signature (DKIM) or sending server (SPF) belonging to that domain. Gmail
 * records what it found in an Authentication-Results header:
 *
 *   mx.google.com; dkim=pass header.i=@x.test; spf=pass smtp.mailfrom=a@x.test; dmarc=pass header.from=x.test
 *
 * Only Gmail's own header is read (a sender can add look-alikes below it), and
 * a message without one is left alone: the answer is then "unknown", not "bad".
 */
export const senderUnverified = (results: string, fromEmail: string): boolean => {
  if (!/^\s*mx\.google\.com\s*;/i.test(results)) return false
  const domain = fromEmail.slice(fromEmail.lastIndexOf('@') + 1).toLowerCase()
  if (domain === '') return false
  // Comments in brackets are free text; drop them before reading the verdicts.
  const text = results.slice(0, 5000).toLowerCase().replace(/\([^()]*\)/g, ' ')
  if (/\bdmarc=pass\b/.test(text)) return false
  const proven = text.split(';').flatMap((part): string[] => {
    const dkim = /\bdkim=pass\b/.test(part) ? /\bheader\.[id]=(\S+)/.exec(part)?.[1] : undefined
    const spf = /\bspf=pass\b/.test(part) ? /\bsmtp\.mailfrom=(\S+)/.exec(part)?.[1] : undefined
    return [dkim, spf].flatMap((value) => (value ? [value.slice(value.lastIndexOf('@') + 1)] : []))
  })
  return !proven.some((candidate) => related(candidate, domain))
}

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
    // A message should have one From header with one address. With more, mail
    // programs disagree about which is "the" sender, so all of it is shown.
    const from = parseAddress(headers(payload, 'From').join(', '))
    const labels = message.labelIds ?? []
    const mine = labels.includes('SENT')
    return {
      id: message.id,
      from: from.name,
      fromEmail: from.email,
      // The topmost Authentication-Results header is the one Gmail added.
      ...(!mine && senderUnverified(header(payload, 'Authentication-Results'), from.email) ? { unverified: true } : {}),
      replyTo: header(payload, 'Reply-To') || header(payload, 'From'),
      to: header(payload, 'To'),
      mine,
      at: Number(message.internalDate ?? 0),
      body: bodyOf(payload, index > 0),
      attachments: flatten(payload)
        .map((part) => fileName(part.filename ?? ''))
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

/**
 * Every address a reply to that message goes to. Reply-To wins over From, as
 * the sender asked. The reader shows this list and the reply is sent to this
 * list, so the two cannot differ. An entry that could not be read as a plain
 * address comes back as '' (see parseAddress).
 */
const replyRecipients = (target: StoredMessage): string[] =>
  parseAddresses(target.mine ? target.to : target.replyTo).map((address) => address.email)

const toThread = (account: string, stored: StoredThread): Thread => {
  const has = (label: string): boolean => stored.messages.some((message) => message.labels.includes(label))
  const other = stored.messages.findLast((message) => !message.mine)
  const target = replyTarget(stored)
  // Every address the reply will go to, not only the first: a Reply-To header may hold several.
  const replyTo = target
    ? replyRecipients(target)
        .map((email) => email || '(unreadable address)')
        .join(', ')
    : ''
  const tag = aiRow(account, stored.id)?.tag ?? undefined
  return {
    id: stored.id,
    account,
    subject: stored.subject,
    who: other?.from ?? (parseAddresses(stored.messages[0]?.to ?? '')[0]?.name || 'You'),
    ...(replyTo ? { replyTo } : {}),
    unread: has('UNREAD'),
    inInbox: has('INBOX'),
    inSpam: has('SPAM'),
    ...(tag ? { tag } : {}),
    messages: stored.messages.map(({ id, from, fromEmail, unverified, mine, at, body, attachments }) => ({
      id,
      from: mine ? 'You' : from,
      ...(mine || fromEmail === '' ? {} : { address: fromEmail }),
      ...(unverified ? { unverified } : {}),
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
    const recipients = replyRecipients(target)
    if (recipients.length === 0 || recipients.includes('')) {
      // Sending the header on as it came would let Gmail read an address out of
      // it that was never shown here.
      throw new Error('The reply address of this message cannot be read safely. Write a new message instead.')
    }
    const raw = buildRaw({
      from: fromHeader(account),
      to: recipients.join(', '),
      subject: /^re:/i.test(stored.subject) ? stored.subject : `Re: ${stored.subject}`,
      body,
      // Both come from the other person's mail, so only real message ids are passed on.
      inReplyTo: messageIds(target.rfcId),
      references: messageIds(`${target.references} ${target.rfcId}`),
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
