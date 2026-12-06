import { PAGE_SIZE, type Attachment, type DraftContent, type Message, type Thread, type ThreadAction, type ThreadList, type Unsubscribe, type View } from '../shared/types'
import { accountRow, aiRow, db } from './db'
import { snoozesOf } from './snooze'
import { MailLimit, LIMITED_BODY } from './mailLimits'
import { logoDomain } from './logos'
import { gmail, GmailError, gmailUpload } from './google'
import { checkReplyTarget, checkUnsubscribe } from './mailbox'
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
  mediaType,
  messageIds,
  parseAddress,
  parseAddresses,
  savedName,
  stripQuoted,
  type Outgoing,
} from './text'
import { parseUnsubscribe, postOneClick, shownUnsubscribe, UnsubscribeFailed, unsubscribeLink, type StoredUnsubscribe } from './unsubscribe'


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

interface StoredMessage extends Message {
  readonly fromEmail: string
  readonly replyTo: string
  readonly to: string
  readonly cc?: string
  readonly rfcId: string
  readonly references: string
  readonly labels: readonly string[]
  readonly unsubscribe?: StoredUnsubscribe | null
}

type StoredDraft = Omit<DraftContent, 'id'>

interface StoredThread {
  readonly id: string
  readonly subject: string
  readonly messages: readonly StoredMessage[]
  readonly draft?: StoredDraft | null
}

const header = (part: GmailPart | undefined, name: string): string =>
  part?.headers?.find((candidate) => candidate.name.toLowerCase() === name.toLowerCase())?.value ?? ''

const headers = (part: GmailPart | undefined, name: string): string[] =>
  (part?.headers ?? []).filter((candidate) => candidate.name.toLowerCase() === name.toLowerCase()).map((h) => h.value)

const bareResults = (results: string): string | null => {
  let bare = ''
  let depth = 0
  let quoted = false
  for (let index = 0; index < results.length; index++) {
    const char = results[index]
    if (char === '\\') {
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
      bare += '?'
    } else if (char === ')') return null
    else bare += char
  }
  return quoted || depth > 0 ? null : bare
}

const property = (clause: string, name: string): string | null => {
  const found = clause.split(/\s+/).filter((word) => word.startsWith(`${name}=`))
  return found.length === 1 ? (found[0] as string).slice(name.length + 1) : null
}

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
    const policy = property(verdict, 'header.from')
    const covered = policy !== null && policy.includes('.') && (policy === domain || domain.endsWith(`.${policy}`))
    return covered ? 'pass' : 'unknown'
  }
  const signed = clauses.some((clause) => /^dkim\s*=\s*pass\b/.test(clause) && property(clause, 'header.i') === `@${domain}`)
  return signed ? 'pass' : 'unknown'
}

const receivedAuthentication = (payload: GmailPart, address: string): Message['authentication'] => {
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

export const PART_ID = /^\d{1,4}(?:\.\d{1,4}){0,31}$/

const attachmentOf = (part: GmailPart): Attachment => ({
  part: PART_ID.test(part.partId ?? '') ? (part.partId as string) : '',
  name: fileName(part.filename ?? ''),
  size: Math.max(0, Math.floor(Number(part.body?.size) || 0)),
})
interface PartBudget { parts: number; bytes: number }

const isHtml = (part: GmailPart): boolean => part.mimeType?.toLowerCase() === 'text/html'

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

const IMAGE_TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp'])
const MAX_INLINE_IMAGES = 12
const MAX_INLINE_BYTES = 6_000_000
const MAX_ORIGINAL_BYTES = 2_000_000
const MAX_ORIGINAL_RESPONSE = 10_000_000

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
  let size = html.length
  return html.replace(CID, (address, id: string) => {
    const picture = embedded.get(id)
    if (picture === undefined || size + picture.length - address.length > MAX_ORIGINAL_RESPONSE) return address
    size += picture.length - address.length
    return picture
  })
}

const MAX_ATTACHMENT_BYTES = 25 * 1024 * 1024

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
    partial: true, attachments: [], labels: [], replyTo: '', to: '', rfcId: '', references: '', unsubscribe: null }],
})

const listUnsubscribe = (payload: GmailPart): StoredUnsubscribe | null => {
  const targets = headers(payload, 'List-Unsubscribe')
  const oneClick = headers(payload, 'List-Unsubscribe-Post')
  if (targets.length !== 1 || oneClick.length > 1) return null
  return parseUnsubscribe(targets[0] as string, oneClick[0] ?? '')
}

const headerText = (payload: GmailPart, name: string): string => displayText(decodeHeader(headers(payload, name).join(', ')), 20_000)

const storedDraft = (message: GmailMessage, isReply: boolean): StoredDraft => {
  const payload = message.payload ?? {}
  const read = readMessage(payload, isReply, { parts: 0, bytes: 2_000_000 })
  const { body, attachments } = read
  return {
    ...('partial' in read && read.partial ? { partial: true } : {}),
    messageId: message.id,
    to: headerText(payload, 'To'),
    cc: headerText(payload, 'Cc'),
    bcc: headerText(payload, 'Bcc'),
    subject: headerText(payload, 'Subject'),
    body,
    attachments,
    at: Number(message.internalDate ?? 0),
  }
}

const toStored = (raw: GmailThread): StoredThread => {
  if ((raw.messages?.length ?? 0) > 256) return limitedThread(raw.id)
  const budget: PartBudget = { parts: 0, bytes: 4_000_000 }
  const delivered = (raw.messages ?? []).filter((message) => !message.labelIds?.includes('DRAFT'))
  const latestDraft = (raw.messages ?? []).findLast((message) => message.labelIds?.includes('DRAFT'))
  const messages = delivered.map((message, index): StoredMessage => {
    const payload = message.payload ?? {}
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
      cc: headers(payload, 'Cc').join(', '),
      mine,
      at: Number(message.internalDate ?? 0),
      ...readMessage(payload, index > 0, budget),
      rfcId: header(payload, 'Message-ID'),
      references: header(payload, 'References'),
      labels,
      unsubscribe: mine ? null : listUnsubscribe(payload),
    }
  })
  const subject = displayText(decodeHeader(header((delivered[0] ?? latestDraft)?.payload, 'Subject'))) || 'No subject'
  const draft = latestDraft ? storedDraft(latestDraft, delivered.length > 0) : null
  return { id: raw.id, subject, messages, draft }
}

const deliveredMessages = (stored: StoredThread): StoredMessage[] =>
  stored.messages.filter((message) => !message.labels.some((label) => ['SPAM', 'TRASH', 'DRAFT'].includes(label)))

const replyTarget = (stored: StoredThread): StoredMessage | undefined => {
  const available = deliveredMessages(stored)
  return available.findLast((message) => !message.mine) ?? available.at(-1)
}

const replyRecipients = (target: StoredMessage): string[] =>
  parseAddresses(target.mine ? target.to : target.replyTo).map((address) => address.email)

const copiedFrom = (stored: StoredThread, target: StoredMessage, own: string): string => {
  const available = deliveredMessages(stored)
  const lastOwn = available.slice(available.indexOf(target) + 1).findLast((message) => message.mine)
  if (lastOwn) return `${lastOwn.to}, ${lastOwn.cc ?? ''}`
  if (target.mine) return target.cc ?? ''
  if (target.authentication === 'fail') return ''
  const everyone = `${target.to}, ${target.cc ?? ''}`
  const named = parseAddresses(everyone).some(({ email }) => email.toLowerCase() === own.toLowerCase())
  return named ? everyone : ''
}

const replyCopies = (stored: StoredThread, target: StoredMessage, own: string, to: readonly string[]): string[] => {
  const skip = new Set([own, ...to].map((email) => email.toLowerCase()))
  const people = parseAddresses(copiedFrom(stored, target, own))
  return people.flatMap(({ email }) => {
    const key = email.toLowerCase()
    if (email === '' || skip.has(key)) return []
    skip.add(key)
    return [email]
  })
}

interface UnsubscribeTarget {
  readonly target: StoredUnsubscribe
  readonly shown: Unsubscribe
  readonly page: string | null
}

const unsubscribeTarget = (stored: StoredThread): UnsubscribeTarget | null => {
  const latest = stored.messages.findLast((message) => !message.mine)
  if (latest?.authentication !== 'pass') return null
  const target = latest.unsubscribe ?? unsubscribeLink(latest.body)
  if (!target) return null
  const page = target.via === 'web' ? null : unsubscribeLink(latest.body)
  return { target, shown: shownUnsubscribe(target), page: page?.via === 'web' ? page.url : null }
}

const withLogo = (address: string, authentication: Message['authentication']): { logo?: string } => {
  const logo = logoDomain(address, authentication)
  return logo ? { logo } : {}
}

const draftIds = new Map<string, string>()
const draftsLearned = new Map<string, number>()
const draftKey = (account: string, messageId: string): string => JSON.stringify([account, messageId])

const DRAFT_PAGES = 10
const RELEARN_DRAFTS_MS = 10_000

const learnDraftIds = async (account: string): Promise<void> => {
  const started = Date.now()
  let page: string | undefined
  for (let read = 0; read < DRAFT_PAGES; read++) {
    const params = new URLSearchParams({ maxResults: '500', fields: 'drafts(id,message/id),nextPageToken' })
    if (page) params.set('pageToken', page)
    const listing = await gmail<{ drafts?: { id: string; message?: { id?: string } }[]; nextPageToken?: string }>(
      account,
      `/drafts?${params}`,
    )
    for (const draft of listing.drafts ?? []) if (draft.message?.id) draftIds.set(draftKey(account, draft.message.id), draft.id)
    page = listing.nextPageToken
    if (!page) break
  }
  draftsLearned.set(account, started)
}

const withDraftIds = async (account: string, stored: readonly StoredThread[]): Promise<void> => {
  const unknown = stored.some((thread) => thread.draft && !draftIds.has(draftKey(account, thread.draft.messageId)))
  if (unknown && Date.now() - (draftsLearned.get(account) ?? 0) > RELEARN_DRAFTS_MS) await learnDraftIds(account).catch(() => undefined)
}

const draftIdOf = (account: string, draft: StoredDraft): string | undefined => draftIds.get(draftKey(account, draft.messageId))

const draftWho = (draft: StoredDraft): string => {
  const first = parseAddresses(draft.to)[0]
  return first ? first.name || first.email : 'No recipient'
}

const toThread = (account: string, stored: StoredThread): Thread => {
  const has = (label: string): boolean => stored.messages.some((message) => message.labels.includes(label))
  const other = stored.messages.findLast((message) => !message.mine)
  const target = replyTarget(stored)
  const replyTo = target
    ? replyRecipients(target)
        .map((email) => email || '(unreadable address)')
        .join(', ') || '(unreadable address)'
    : ''
  const replyCc = target ? replyCopies(stored, target, fromHeader(account), replyRecipients(target)).join(', ') : ''
  const tag = aiRow(account, stored.id)?.tag ?? undefined
  const unsubscribe = unsubscribeTarget(stored)
  return {
    id: stored.id,
    account,
    subject: stored.subject,
    who: other?.from ?? (stored.messages.length === 0 && stored.draft ? draftWho(stored.draft) : parseAddresses(stored.messages[0]?.to ?? '')[0]?.name || 'You'),
    ...(target ? { replyTo, replyMessageId: target.id } : {}),
    ...(replyCc ? { replyCc } : {}),
    unread: has('UNREAD'),
    inInbox: has('INBOX'),
    inSpam: has('SPAM') && !has('INBOX'),
    ...(tag ? { tag } : {}),
    ...(stored.draft ? { draft: { ...stored.draft, ...withId(draftIdOf(account, stored.draft)) } } : {}),
    ...(unsubscribe ? { unsubscribe: unsubscribe.shown } : {}),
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

const withId = (id: string | undefined): { id?: string } => (id ? { id } : {})

const savedBeforeListHeaders = (thread: StoredThread): boolean =>
  thread.draft === undefined || thread.messages.some((message) => message.cc === undefined || (!message.mine && message.unsubscribe === undefined))

const rereading = new Set<string>()
const rereadQueues = new Map<string, Promise<void>>()

const rereadLater = (account: string, id: string, historyId: string): void => {
  const key = JSON.stringify([account, id, historyId])
  if (rereading.has(key)) return
  rereading.add(key)
  const queue = (rereadQueues.get(account) ?? Promise.resolve())
    .then(() => fetchThread(account, id, historyId))
    .then(() => undefined, () => undefined)
    .finally(() => rereading.delete(key))
  rereadQueues.set(account, queue)
}

const loading = new Map<string, Promise<StoredThread>>()

const load = async (account: string, id: string, historyId?: string): Promise<StoredThread> => {
  if (historyId === undefined) return fetchThread(account, id)
  const hit = cached(account, id)
  if (hit?.historyId === historyId) {
    if (savedBeforeListHeaders(hit.thread)) rereadLater(account, id, historyId)
    return hit.thread
  }
  const key = JSON.stringify([account, id, historyId])
  const running = loading.get(key)
  if (running) return running
  const next = fetchThread(account, id, historyId).finally(() => loading.delete(key))
  loading.set(key, next)
  return next
}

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

const forgetThread = (account: string, id: string): void => {
  db.run('DELETE FROM threads WHERE account = ? AND id = ?', [account, id])
  db.run('DELETE FROM ai WHERE account = ? AND thread = ?', [account, id])
}

const current = async (account: string, id: string): Promise<StoredThread | null> => {
  try {
    const { historyId } = await gmail<{ historyId: string }>(account, `/threads/${encodeURIComponent(id)}?format=minimal&fields=historyId`)
    return await load(account, id, historyId)
  } catch (error) {
    if (!(error instanceof GmailError) || error.status !== 404) throw error
    forgetThread(account, id)
    return null
  }
}

const trashed = (thread: StoredThread): boolean =>
  thread.messages.every((message) => message.labels.includes('SPAM') || message.labels.includes('TRASH'))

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

const LABEL: Readonly<Record<Exclude<View, 'snoozed'>, string>> = { inbox: 'INBOX', spam: 'SPAM', sent: 'SENT', drafts: 'DRAFT' }

const CHANGES: Readonly<Record<ThreadAction, { addLabelIds: string[]; removeLabelIds: string[] }>> = {
  archive: { addLabelIds: [], removeLabelIds: ['INBOX'] },
  spam: { addLabelIds: ['SPAM'], removeLabelIds: ['INBOX'] },
  inbox: { addLabelIds: ['INBOX'], removeLabelIds: ['SPAM'] },
  read: { addLabelIds: [], removeLabelIds: ['UNREAD'] },
  unread: { addLabelIds: ['UNREAD'], removeLabelIds: [] },
}

const fromHeader = (account: string): string => accountRow(account)?.email ?? account

const onlyAddresses = (raw: string): string =>
  parseAddresses(raw).flatMap((address) => (address.email ? [address.email] : [])).join(', ')

const deliver = async (account: string, mail: Outgoing, threadId?: string): Promise<void> => {
  const thread = threadId ? { threadId } : {}
  if ((mail.files ?? []).length === 0) {
    await gmail(account, '/messages/send', { method: 'POST', body: JSON.stringify({ raw: buildRaw(mail), ...thread }) })
  } else {
    await gmailUpload(account, '/messages/send', thread, buildMessage(mail))
  }
}

const searchCache = (account: string, query: string, limit: number): StoredThread[] => {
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
    .slice(0, Math.min(limit, PAGE_SIZE))
}

const listSnoozed = async (account: string): Promise<ThreadList> => {
  const [read, inbox] = await Promise.all([
    mapLimit(snoozesOf(account), 8, (entry) => current(account, entry.thread).catch(() => null)),
    gmail<{ threadsUnread?: number }>(account, '/labels/INBOX'),
  ])
  const stored = read.flatMap((thread) => (thread && !trashed(thread) ? [thread] : []))
  await withDraftIds(account, stored)
  const threads = stored.map((thread) => toThread(account, thread)).filter((thread) => !thread.inInbox && !thread.inSpam)
  return { threads, unread: inbox.threadsUnread ?? 0 }
}

export const gmailbox: Mailbox = {
  async list(account, view, query, limit = PAGE_SIZE): Promise<ThreadList> {
    if (view === 'snoozed' && query === '') return listSnoozed(account)
    const params = new URLSearchParams({ maxResults: String(limit) })
    if (query !== '') params.set('q', query)
    else if (view !== 'snoozed') {
      params.set('labelIds', LABEL[view])
      if (view === 'spam') params.set('includeSpamTrash', 'true')
    }
    const [listing, inbox] = await Promise.all([
      gmail<{ threads?: { id: string; historyId: string }[]; nextPageToken?: string }>(account, `/threads?${params}`),
      gmail<{ threadsUnread?: number }>(account, '/labels/INBOX'),
    ])
    const read = await mapLimit(listing.threads ?? [], 8, (item) => load(account, item.id, item.historyId).catch(() => null))
    const found = read.filter((thread) => thread !== null)
    const lost = read.length - found.length
    const seen = new Set(found.map((thread) => thread.id))
    const candidates = query !== '' && isPlainQuery(query) ? searchCache(account, query, limit).filter((thread) => !seen.has(thread.id)) : []
    const checked = await mapLimit(candidates, 8, (thread) => current(account, thread.id).catch(() => null))
    const local = checked.flatMap((thread) => (thread && !trashed(thread) ? [thread] : []))
    const stored = [...found, ...local]
    await withDraftIds(account, stored)
    const threads = stored.map((thread) => toThread(account, thread))
    return {
      threads,
      unread: inbox.threadsUnread ?? 0,
      ...(listing.nextPageToken ? { more: true } : {}),
      ...(lost > 0 ? { problem: `${lost} ${lost === 1 ? 'thread' : 'threads'} could not be read.` } : {}),
    }
  },

  async thread(account, id) {
    const found = await current(account, id)
    if (!found) return null
    await withDraftIds(account, [found])
    return toThread(account, found)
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
            Math.ceil(MAX_ATTACHMENT_BYTES * 4 / 3) + 64 * 1024,
          )).data
        : undefined)
    if (data === undefined) return null
    const bytes = Buffer.from(data, 'base64url')
    if (bytes.length > MAX_ATTACHMENT_BYTES) throw new MailLimit()
    return { name: savedName(part.filename ?? ''), type: mediaType(part.mimeType ?? ''), data: new Uint8Array(bytes) }
  },

  async act(account, id, action) {
    await gmail(account, `/threads/${encodeURIComponent(id)}/modify`, { method: 'POST', body: JSON.stringify(CHANGES[action]) })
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

  async reply(account, id, body, expected, files = [], people) {
    const stored = await load(account, id)
    const target = replyTarget(stored)
    if (!target) throw new Error('This thread has no message to reply to.')
    checkReplyTarget(toThread(account, stored), expected)
    const recipients = replyRecipients(target)
    if (!people && (recipients.length === 0 || recipients.includes(''))) {
      throw new Error('The reply address of this message cannot be read safely. Write a new message instead.')
    }
    await deliver(account, {
      from: fromHeader(account),
      to: people?.to ?? recipients.join(', '),
      cc: people?.cc ?? '',
      subject: /^re:/i.test(stored.subject) ? stored.subject : `Re: ${stored.subject}`,
      body,
      inReplyTo: messageIds(target.rfcId),
      references: messageIds(`${target.references} ${target.rfcId}`),
      files,
    }, id)
    return toThread(account, await load(account, id))
  },

  async unsubscribe(account, id, expected): Promise<Unsubscribe> {
    const stored = await current(account, id)
    const found = stored ? unsubscribeTarget(stored) : null
    if (!found) throw new Error('This sender gives no unsubscribe Minimail can use.')
    const { target, shown, page } = found
    checkUnsubscribe(shown, expected)
    if (target.via === 'post') {
      try {
        await postOneClick(target.url)
      } catch (error) {
        if (error instanceof UnsubscribeFailed && page !== null) return { via: 'web', to: page }
        throw error
      }
    } else if (target.via === 'mail') {
      await deliver(account, { from: fromHeader(account), to: target.to, subject: target.subject, body: target.body })
    } else throw new Error(`Unsubscribe on ${new URL(target.url).hostname} in your browser.`)
    return shown
  },

  async saveDraft(account, draft) {
    const reply = draft.threadId ? await current(account, draft.threadId) : null
    if (draft.threadId && !reply) throw new Error('Thread not found.')
    if (reply?.draft?.partial) throw new Error('This thread has a draft too large to change in Minimail. Open it in Gmail.')
    const target = reply ? replyTarget(reply) : undefined
    let id = draft.id
    if (!id && reply?.draft && !draft.fresh) {
      if (!draftIdOf(account, reply.draft)) await learnDraftIds(account)
      id = draftIdOf(account, reply.draft)
    }
    const mail = (to: string, cc: string, bcc: string): Uint8Array =>
      buildMessage({
        from: fromHeader(account),
        to,
        cc,
        bcc,
        subject: reply ? (/^re:/i.test(reply.subject) ? reply.subject : `Re: ${reply.subject}`) : draft.subject,
        body: draft.body,
        ...(target ? { inReplyTo: messageIds(target.rfcId), references: messageIds(`${target.references} ${target.rfcId}`) } : {}),
        files: draft.files,
      })
    const write = (existing: string | undefined, message: Uint8Array) =>
      gmailUpload<{ id: string; message?: { id?: string } }>(
        account,
        existing ? `/drafts/${encodeURIComponent(existing)}` : '/drafts',
        { ...withId(existing), message: draft.threadId ? { threadId: draft.threadId } : {} },
        message,
        existing ? 'PUT' : 'POST',
      )
    const attempt = async (message: Uint8Array) => {
      try {
        return await write(id, message)
      } catch (error) {
        if (id && error instanceof GmailError && error.status === 404) return write(undefined, message)
        throw error
      }
    }
    let saved: { id: string; message?: { id?: string } }
    try {
      saved = await attempt(mail(draft.to, draft.cc, draft.bcc))
    } catch (error) {
      if (!(error instanceof GmailError) || error.status !== 400) throw error
      saved = await attempt(mail(onlyAddresses(draft.to), onlyAddresses(draft.cc), onlyAddresses(draft.bcc)))
    }
    if (saved.message?.id) draftIds.set(draftKey(account, saved.message.id), saved.id)
    return { id: saved.id }
  },

  async deleteDraft(account, id) {
    try {
      await gmail(account, `/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' })
    } catch (error) {
      if (!(error instanceof GmailError) || error.status !== 404) throw error
    }
  },

  correspondence(account) {
    return db
      .query<{ json: string }, [string]>(`SELECT json FROM threads WHERE account = ? AND json LIKE '%"mine":true%'`)
      .all(account)
      .map(({ json }) =>
        (JSON.parse(json) as StoredThread).messages.map((message) => ({
          mine: message.mine,
          name: message.from,
          email: message.fromEmail,
          to: message.to,
          cc: message.cc ?? '',
          at: message.at,
        })),
      )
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
