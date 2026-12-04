// Gmail as a Mailbox: listing, reading, labelling and sending through the
// Gmail API, with fetched threads cached in SQLite.

import type { Attachment, Message, Thread, ThreadAction, ThreadList, View } from '../shared/types'
import { accountRow, aiRow, db } from './db'
import { MailLimit, LIMITED_BODY } from './mailLimits'
import { logoDomain } from './logos'
import { gmail, gmailUpload } from './google'
import { checkReplyTarget } from './mailbox'
import { isPlainQuery, matchesQuery, words } from './search'
import type { AttachmentFile, Mailbox, NewMail } from './mailbox'
import {
  buildMessage,
  buildRaw,
  cleanPlain,
  decodeHeader,
  displayText,
  fileName,
  htmlToText,
  messageIds,
  parseAddress,
  parseAddresses,
  savedName,
  stripQuoted,
  type Outgoing,
} from './text'

const PAGE = 40

interface GmailPart {
  partId?: string
  mimeType?: string
  filename?: string
  headers?: { name: string; value: string }[]
  body?: { data?: string; attachmentId?: string; size?: number }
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

/**
 * An Authentication-Results value with its comments and quoted strings taken
 * out. Both can hold text the sender chose (Gmail quotes a bounce address that
 * contains "="), so a ";" or "dmarc=pass" inside one must never be read as a
 * verdict. Null when either is left open, or the value is otherwise malformed.
 */
const bareResults = (results: string): string | null => {
  let bare = ''
  let depth = 0
  let quoted = false
  for (let index = 0; index < results.length; index++) {
    const char = results[index]
    if (char === '\\') {
      // A backslash only means something inside a comment or a quoted string.
      if (!quoted && depth === 0) return null
      index++
    } else if (quoted) {
      if (char === '"') quoted = false
    } else if (depth > 0) {
      if (char === '(') depth++
      else if (char === ')') depth--
    } else if (char === '(') {
      depth = 1
      bare += ' '
    } else if (char === '"') {
      quoted = true
      // Stands in for the quoted text, and can never equal a domain.
      bare += '?'
    } else if (char === ')') return null
    else bare += char
  }
  return quoted || depth > 0 ? null : bare
}

/** The one value of `name=` in a clause; null when it is missing or given twice. */
const property = (clause: string, name: string): string | null => {
  const found = clause.split(/\s+/).filter((word) => word.startsWith(`${name}=`))
  return found.length === 1 ? (found[0] as string).slice(name.length + 1) : null
}

// Only consume the receiving service's first result. An absent, ambiguous or
// unfamiliar result cannot authenticate the address shown in the reader.
const senderAuthentication = (results: string, address: string): Message['authentication'] => {
  const [local, domain, extra] = address.toLowerCase().split('@')
  if (!local || !domain || extra !== undefined || results.length > 5000 || !/^\s*mx\.google\.com\s*;/i.test(results)) return 'unknown'
  const value = bareResults(results)
  if (value === null) return 'unknown'
  const clauses = value.toLowerCase().split(';').map((clause) => clause.trim())
  const verdicts = clauses.filter((clause) => /^dmarc\s*=/.test(clause))
  if (verdicts.length > 1) return 'unknown'
  const verdict = verdicts[0]
  if (verdict !== undefined) {
    if (/^dmarc\s*=\s*fail\b/.test(verdict)) return 'fail'
    if (!/^dmarc\s*=\s*pass\b/.test(verdict)) return 'unknown'
    // Gmail names the domain whose policy it applied: the sender's own, or the
    // organisation above it (mail.shop.example is covered by shop.example).
    const policy = property(verdict, 'header.from')
    const covered = policy !== null && policy.includes('.') && (policy === domain || domain.endsWith(`.${policy}`))
    return covered ? 'pass' : 'unknown'
  }
  // A domain that publishes no policy gets no DMARC verdict. A valid signature
  // by exactly the sender's domain is the same proof a policy would have asked for.
  const signed = clauses.some((clause) => /^dkim\s*=\s*pass\b/.test(clause) && property(clause, 'header.i') === `@${domain}`)
  return signed ? 'pass' : 'unknown'
}

const receivedAuthentication = (payload: GmailPart, address: string): Message['authentication'] => {
  // Gmail places its result after the inbound MX trace. Imported messages and
  // other layouts without a recognizable receiving boundary remain unknown.
  let inbound = false
  for (const field of payload.headers ?? []) {
    const name = field.name.toLowerCase()
    if (name === 'authentication-results') return inbound ? senderAuthentication(field.value, address) : 'unknown'
    if (name === 'received') {
      if (inbound) return 'unknown'
      inbound = /\bby\s+mx\.google\.com(?=\s|;)/i.test(field.value)
      if (!inbound && /^\s*from\b/i.test(field.value)) return 'unknown'
    } else if (inbound && name !== 'received-spf') return 'unknown'
  }
  return 'unknown'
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

interface BodyParts { preferred: GmailPart; plain?: GmailPart }

// Gmail numbers each part by where it sits: "0", "1.2". Anything else is not a part id.
export const PART_ID = /^\d{1,4}(?:\.\d{1,4}){0,31}$/

const attachmentOf = (part: GmailPart): Attachment => ({
  part: PART_ID.test(part.partId ?? '') ? (part.partId as string) : '',
  name: fileName(part.filename ?? ''),
  size: Math.max(0, Math.floor(Number(part.body?.size) || 0)),
})
interface PartBudget { parts: number; bytes: number }

const isHtml = (part: GmailPart): boolean => part.mimeType?.toLowerCase() === 'text/html'

// Visit each accessible MIME node once. Recursion stops before descending past
// the depth limit. Only multipart/alternative may replace a plain body with HTML.
// Attachment names are added to `attachments` as they are met, so the ones found
// before a limit is hit are kept.
const findBody = (root: GmailPart, budget: PartBudget, attachments: Attachment[]): BodyParts | undefined => {
  const visit = (part: GmailPart, depth: number, allowBody: boolean): BodyParts | undefined => {
    if (depth > 32 || ++budget.parts > 2048) throw new MailLimit()
    const type = part.mimeType?.toLowerCase() ?? ''
    if (part.filename) attachments.push(attachmentOf(part))
    if (part.filename || headers(part, 'Content-Disposition').some((value) => !/^inline(?:\s*;|\s*$)/i.test(value.trim())) || type.startsWith('message/')) return
    const children = part.parts ?? []
    if (!type.startsWith('multipart/')) {
      if (allowBody && (part.body?.data || part.body?.attachmentId) && (type === 'text/plain' || type === 'text/html')) return { preferred: part }
      return
    }
    const alternative = type === 'multipart/alternative'
    const related = type === 'multipart/related'
    const start = related ? /\bstart\s*=\s*"?([^";\s]+)/i.exec(header(part, 'Content-Type'))?.[1] : undefined
    let selected: BodyParts | undefined
    for (const [index, child] of children.entries()) {
      const rootPart = !related || (start ? header(child, 'Content-ID').trim() === start : index === 0)
      const candidate = visit(child, depth + 1, allowBody && rootPart && (alternative || !selected))
      if (!candidate) continue
      if (!selected) selected = candidate
      else if (alternative) {
        const plain = [selected.preferred, candidate.preferred, selected.plain, candidate.plain]
          .find((part) => part?.mimeType?.toLowerCase() === 'text/plain')
        const preferred = candidate.preferred.mimeType?.toLowerCase() === 'text/html' ? candidate.preferred : selected.preferred
        selected = { preferred, plain: plain === preferred ? undefined : plain }
      }
    }
    return selected
  }
  return visit(root, 0, true)
}

const readMessage = (root: GmailPart, isReply: boolean, budget: PartBudget) => {
  const attachments: Attachment[] = []
  try {
    const selected = findBody(root, budget, attachments)
    if (!selected) return { body: '', attachments }
    const render = (part: GmailPart): string => {
      if (!part.body?.data && part.body?.attachmentId) throw new MailLimit()
      const bytes = Math.ceil((part.body?.data?.length ?? 0) * 3 / 4)
      if (bytes > 2_000_000 || bytes > budget.bytes) throw new MailLimit()
      budget.bytes -= bytes
      const decoded = decodeBody(part)
      if (isHtml(part)) return htmlToText(decoded, isReply)
      return isReply ? stripQuoted(decoded) : cleanPlain(decoded)
    }
    const body = render(selected.preferred) || (selected.plain ? render(selected.plain) : '')
    return { body, attachments, ...(isHtml(selected.preferred) ? { html: true } : {}) }
  } catch (error) {
    if (!(error instanceof MailLimit)) throw error
    return { body: LIMITED_BODY, partial: true, attachments }
  }
}

// Pictures a message carries inside itself and shows with "cid:" addresses.
// SVG is left out: it is a document, not a picture, and can hold more than shapes.
const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const MAX_INLINE_IMAGES = 12
const MAX_INLINE_BYTES = 6_000_000
const MAX_ORIGINAL_BYTES = 2_000_000

/** The message's own pictures, by the Content-ID its page refers to them with. */
const inlineImages = (root: GmailPart): Map<string, GmailPart> => {
  const found = new Map<string, GmailPart>()
  let seen = 0
  const visit = (part: GmailPart, depth: number): void => {
    if (depth > 32 || ++seen > 2048) return
    const id = header(part, 'Content-ID').trim().replace(/^<|>$/g, '')
    if (id !== '' && IMAGE_TYPES.has(part.mimeType?.toLowerCase() ?? '')) found.set(id, part)
    for (const child of part.parts ?? []) visit(child, depth + 1)
  }
  visit(root, 0)
  return found
}

const CID = /cid:([^"'\s>)]{1,200})/gi

/** Replace "cid:" addresses with the pictures themselves, within the limits above. */
const withInlineImages = async (account: string, messageId: string, root: GmailPart, html: string): Promise<string> => {
  const images = inlineImages(root)
  const wanted = new Set([...html.matchAll(CID)].map((match) => match[1] as string))
  const embedded = new Map<string, string>()
  let room = MAX_INLINE_BYTES
  for (const id of wanted) {
    const image = images.get(id)
    if (!image || embedded.size >= MAX_INLINE_IMAGES) continue
    const attachment = image.body?.attachmentId
    const data =
      image.body?.data ??
      (attachment
        ? await gmail<{ data?: string }>(account, `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachment)}`)
            .then((answer) => answer.data, () => undefined)
        : undefined)
    if (!data) continue
    const bytes = Buffer.from(data, 'base64url')
    if (bytes.length > room) continue
    room -= bytes.length
    embedded.set(id, `data:${image.mimeType?.toLowerCase()};base64,${bytes.toString('base64')}`)
  }
  return html.replace(CID, (address, id: string) => embedded.get(id) ?? address)
}

// Gmail will not send more than 25 MB, so no attachment of a real message is larger.
const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

/** The part with this id, if it is a file. Gives up past the same depth and count as findBody. */
const filePart = (root: GmailPart, partId: string): GmailPart | undefined => {
  let seen = 0
  const visit = (part: GmailPart, depth: number): GmailPart | undefined => {
    if (depth > 32 || ++seen > 2048) return undefined
    if (part.partId === partId) return part.filename ? part : undefined
    for (const child of part.parts ?? []) {
      const found = visit(child, depth + 1)
      if (found) return found
    }
    return undefined
  }
  return visit(root, 0)
}

const limitedThread = (id: string): StoredThread => ({
  id, subject: 'Conversation exceeds the safe preview limit',
  messages: [{ id, from: '(unknown sender)', fromEmail: '', mine: false, at: 0, body: LIMITED_BODY,
    partial: true, attachments: [], labels: [], replyTo: '', to: '', rfcId: '', references: '' }],
})

const toStored = (raw: GmailThread): StoredThread => {
  if ((raw.messages?.length ?? 0) > 256) return limitedThread(raw.id)
  const budget: PartBudget = { parts: 0, bytes: 4_000_000 }
  const delivered = (raw.messages ?? []).filter((message) => !message.labelIds?.includes('DRAFT'))
  const messages = delivered.map((message, index): StoredMessage => {
    const payload = message.payload ?? {}
    // A message should have one From header with one address. With more, mail
    // programs disagree about which is "the" sender, so all of it is shown.
    const fromHeaders = headers(payload, 'From')
    const from = parseAddress(fromHeaders.join(', '))
    const fromEmail = fromHeaders.length === 1 ? from.email : ''
    const labels = message.labelIds ?? []
    const mine = labels.includes('SENT')
    return {
      id: message.id,
      from: from.name,
      fromEmail,
      ...(!mine ? { authentication: receivedAuthentication(payload, fromEmail) } : {}),
      replyTo: headers(payload, 'Reply-To').join(', ') || fromEmail,
      to: header(payload, 'To'),
      mine,
      at: Number(message.internalDate ?? 0),
      ...readMessage(payload, index > 0, budget),
      rfcId: header(payload, 'Message-ID'),
      references: header(payload, 'References'),
      labels,
    }
  })
  const subject = displayText(decodeHeader(header(delivered[0]?.payload, 'Subject'))) || 'No subject'
  return { id: raw.id, subject, messages }
}

/** The message a reply answers: the last one from someone else, or failing that the last one. */
const replyTarget = (stored: StoredThread): StoredMessage | undefined => {
  const available = stored.messages.filter((message) => !message.labels.some((label) => ['SPAM', 'TRASH', 'DRAFT'].includes(label)))
  return available.findLast((message) => !message.mine) ?? available.at(-1)
}

/**
 * Every address a reply to that message goes to. Reply-To wins over From, as
 * the sender asked. The reader shows this list and the reply is sent to this
 * list, so the two cannot differ. An entry that could not be read as a plain
 * address comes back as '' (see parseAddress).
 */
const replyRecipients = (target: StoredMessage): string[] =>
  parseAddresses(target.mine ? target.to : target.replyTo).map((address) => address.email)

const withLogo = (address: string, authentication: Message['authentication']): { logo?: string } => {
  const logo = logoDomain(address, authentication)
  return logo ? { logo } : {}
}

const toThread = (account: string, stored: StoredThread): Thread => {
  const has = (label: string): boolean => stored.messages.some((message) => message.labels.includes(label))
  const other = stored.messages.findLast((message) => !message.mine)
  const target = replyTarget(stored)
  // Every address the reply will go to, not only the first: a Reply-To header may hold several.
  const replyTo = target
    ? replyRecipients(target)
        .map((email) => email || '(unreadable address)')
        .join(', ') || '(unreadable address)'
    : ''
  const tag = aiRow(account, stored.id)?.tag ?? undefined
  return {
    id: stored.id,
    account,
    subject: stored.subject,
    who: other?.from ?? (parseAddresses(stored.messages[0]?.to ?? '')[0]?.name || 'You'),
    ...(target ? { replyTo, replyMessageId: target.id } : {}),
    unread: has('UNREAD'),
    inInbox: has('INBOX'),
    inSpam: has('SPAM') && !has('INBOX'),
    ...(tag ? { tag } : {}),
    messages: stored.messages.map(({ id, from, fromEmail, authentication, partial, html, labels, mine, at, body, attachments }) => ({
      id,
      from: mine ? 'You' : from,
      ...(mine || fromEmail === '' ? {} : { address: fromEmail }),
      ...(authentication ? { authentication } : {}),
      ...withLogo(mine ? '' : fromEmail, authentication),
      ...(partial ? { partial } : {}),
      ...(html ? { html } : {}),
      inInbox: labels.includes('INBOX') && !labels.includes('SPAM') && !labels.includes('TRASH'),
      unread: labels.includes('UNREAD'),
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

// Loads of one version of a thread that are still on their way. Lists for
// different views, or a refresh while the first load is running, often want
// the same thread, and each fetch counts against the account's Gmail limit.
const loading = new Map<string, Promise<StoredThread>>()

/** Load one thread, from the cache when Gmail says it has not changed. */
const load = async (account: string, id: string, historyId?: string): Promise<StoredThread> => {
  if (historyId === undefined) return fetchThread(account, id)
  const hit = cached(account, id)
  if (hit?.historyId === historyId) return hit.thread
  // Only loads of a known version are shared: one without it (after a reply)
  // must not get an answer that was asked for before the change.
  const key = JSON.stringify([account, id, historyId])
  const running = loading.get(key)
  if (running) return running
  const next = fetchThread(account, id, historyId).finally(() => loading.delete(key))
  loading.set(key, next)
  return next
}

/** Fetch one thread from Gmail and keep it in the cache. */
const fetchThread = async (account: string, id: string, historyId?: string): Promise<StoredThread> => {
  let stored: StoredThread
  let revision = historyId ?? ''
  try {
    const raw = await gmail<GmailThread>(account, `/threads/${encodeURIComponent(id)}?format=full`)
    stored = toStored(raw)
    revision = raw.historyId
  } catch (error) {
    if (!(error instanceof MailLimit)) throw error
    stored = limitedThread(id)
  }
  if (!accountRow(account)) throw new Error('Account was disconnected.')
  db.run(
    `INSERT INTO threads (account, id, history_id, json) VALUES (?, ?, ?, ?)
     ON CONFLICT (account, id) DO UPDATE SET history_id = excluded.history_id, json = excluded.json`,
    [account, id, revision, JSON.stringify(stored)],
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

/**
 * Hand a message to Gmail to send. Plain text goes the ordinary way; a message
 * with files goes to the upload address, which takes messages up to 35 MB.
 */
const deliver = async (account: string, mail: Outgoing, threadId?: string): Promise<void> => {
  const thread = threadId ? { threadId } : {}
  if ((mail.files ?? []).length === 0) {
    await gmail(account, '/messages/send', { method: 'POST', body: JSON.stringify({ raw: buildRaw(mail), ...thread }) })
  } else {
    await gmailUpload(account, '/messages/send', thread, buildMessage(mail))
  }
}

/**
 * Cached threads where every word of the query starts a word in the mail, most
 * recent first. Gmail's own search matches whole words only, so without this a
 * half-typed word finds almost nothing. Like Gmail's search, it leaves out
 * threads that are only in spam or the trash.
 */
const searchCache = (account: string, query: string): StoredThread[] => {
  // LIKE narrows the rows before any is parsed. It ignores case only for
  // ASCII, so a word with other letters is checked on the parsed thread alone.
  const ascii = words(query).filter((word) => /^[a-z0-9]+$/.test(word))
  const rows = db
    .query<{ json: string }, string[]>(
      `SELECT json FROM threads WHERE account = ?${ascii.map(() => ' AND json LIKE ?').join('')}`,
    )
    .all(account, ...ascii.map((word) => `%${word}%`))
  const last = (thread: StoredThread): number => thread.messages[thread.messages.length - 1]?.at ?? 0
  return rows
    .map(({ json }) => JSON.parse(json) as StoredThread)
    .filter(
      (thread) =>
        thread.messages.some((message) => !message.labels.includes('SPAM') && !message.labels.includes('TRASH')) &&
        matchesQuery(
          [
            thread.subject,
            ...thread.messages.flatMap((message) => [
              message.from,
              message.fromEmail,
              message.to,
              message.body,
              ...message.attachments.map((attachment) => attachment.name),
            ]),
          ],
          query,
        ),
    )
    .toSorted((a, b) => last(b) - last(a))
    .slice(0, PAGE)
}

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
    const found = read.filter((thread) => thread !== null)
    const lost = read.length - found.length
    const seen = new Set(found.map((thread) => thread.id))
    const local = query !== '' && isPlainQuery(query)
      ? searchCache(account, query).filter((thread) => !seen.has(thread.id)).map((thread) => toThread(account, thread))
      : []
    const threads = [...found, ...local]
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

  async original(account, id, messageId) {
    const raw = await gmail<GmailMessage & { threadId?: string }>(account, `/messages/${encodeURIComponent(messageId)}?format=full`)
    if (raw.threadId !== id || !raw.payload) return null
    const part = findBody(raw.payload, { parts: 0, bytes: 0 }, [])?.preferred
    const data = part?.body?.data
    if (!part || !isHtml(part) || !data || data.length * 3 / 4 > MAX_ORIGINAL_BYTES) return null
    return withInlineImages(account, messageId, raw.payload, decodeBody(part))
  },

  async attachment(account, id, messageId, partId): Promise<AttachmentFile | null> {
    if (!PART_ID.test(partId)) return null
    const raw = await gmail<GmailMessage & { threadId?: string }>(account, `/messages/${encodeURIComponent(messageId)}?format=full`)
    // The message must belong to the thread asked about, as with the original.
    if (raw.threadId !== id || !raw.payload) return null
    const part = filePart(raw.payload, partId)
    if (!part) return null
    const attachmentId = part.body?.attachmentId
    const data =
      part.body?.data ??
      (attachmentId
        ? (await gmail<{ data?: string }>(
            account,
            `/messages/${encodeURIComponent(messageId)}/attachments/${encodeURIComponent(attachmentId)}`,
            {},
            undefined,
            // Base64 is a third larger than the file, plus room for the JSON around it.
            Math.ceil(MAX_ATTACHMENT_BYTES * 4 / 3) + 64 * 1024,
          )).data
        : undefined)
    if (data === undefined) return null
    const bytes = Buffer.from(data, 'base64url')
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new MailLimit()
    return { name: savedName(part.filename ?? ''), data: new Uint8Array(bytes) }
  },

  async act(account, id, action) {
    await gmail(account, `/threads/${encodeURIComponent(id)}/modify`, { method: 'POST', body: JSON.stringify(CHANGES[action]) })
    // The cached copy now has stale labels; the next list fetches it again.
    db.run('DELETE FROM threads WHERE account = ? AND id = ?', [account, id])
  },

  async fileJunk(account, id, messageId, allowed) {
    if (!allowed()) return
    const current = await gmail<GmailThread>(account, `/threads/${encodeURIComponent(id)}?format=minimal&fields=messages(id,labelIds)`)
    const latest = current.messages?.at(-1)
    const labels = latest?.labelIds ?? []
    if (latest?.id !== messageId || !labels.includes('INBOX') || !labels.includes('UNREAD') ||
        labels.some((label) => ['SENT', 'DRAFT', 'SPAM', 'TRASH'].includes(label)) || !allowed()) return
    await gmail(account, `/messages/${encodeURIComponent(messageId)}/modify`, {
      method: 'POST', body: JSON.stringify(CHANGES.spam),
    }, allowed)
    db.run('DELETE FROM threads WHERE account = ? AND id = ?', [account, id])
  },

  async send(account, mail: NewMail) {
    await deliver(account, { from: fromHeader(account), ...mail })
  },

  async reply(account, id, body, expected, files = []) {
    const stored = await load(account, id)
    const target = replyTarget(stored)
    if (!target) throw new Error('This thread has no message to reply to.')
    checkReplyTarget(toThread(account, stored), expected)
    const recipients = replyRecipients(target)
    if (recipients.length === 0 || recipients.includes('')) {
      // Sending the header on as it came would let Gmail read an address out of
      // it that was never shown here.
      throw new Error('The reply address of this message cannot be read safely. Write a new message instead.')
    }
    await deliver(account, {
      from: fromHeader(account),
      to: recipients.join(', '),
      subject: /^re:/i.test(stored.subject) ? stored.subject : `Re: ${stored.subject}`,
      body,
      // Both come from the other person's mail, so only real message ids are passed on.
      inReplyTo: messageIds(target.rfcId),
      references: messageIds(`${target.references} ${target.rfcId}`),
      files,
    }, id)
    return toThread(account, await load(account, id))
  },

  ownerName(account) {
    const row = db
      .query<{ json: string }, [string]>('SELECT json FROM threads WHERE account = ? LIMIT 200')
      .iterate(account)
    for (const { json } of row) {
      const mine = (JSON.parse(json) as StoredThread).messages.find((message) => message.mine)
      const name = mine?.from.split(' ')[0]
      if (name && !name.includes('@')) return name
    }
    return null
  },
}
