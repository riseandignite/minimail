import { PAGE_SIZE, type Attachment, type DraftContent, type Message, type Thread, type ThreadAction, type ThreadList, type Unsubscribe, type View } from '../shared/types'
import { accountRow, aiRow, db } from './db'
import { snoozesOf } from './snooze'
import { MailLimit, LIMITED_BODY, MOST_MAIL_BYTES } from './mailLimits'
import { logoDomain } from './logos'
import type { BatchAnswer } from './batch'
import { gmail, gmailBatch, GmailError, gmailUpload } from './google'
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
  joinedParts,
  mediaType,
  messageIds,
  parseAddress,
  parseAddresses,
  savedName,
  stripQuoted,
  type Outgoing,
} from './text'
import { SUBSCRIPTION_QUERY, SUBSCRIPTION_THREADS } from './subscriptions'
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
  readonly cc: string
  readonly rfcId: string
  readonly references: string
  readonly labels: readonly string[]
  readonly unsubscribe: StoredUnsubscribe | null
}

type StoredDraft = Omit<DraftContent, 'id'>

interface StoredThread {
  readonly id: string
  readonly subject: string
  readonly messages: readonly StoredMessage[]
  readonly draft: StoredDraft | null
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

interface BodyPart { readonly preferred: GmailPart; readonly plain?: GmailPart }

export const PART_ID = /^\d{1,4}(?:\.\d{1,4}){0,31}$/

const UNNAMED_FILES: ReadonlyMap<string, string> = new Map(Object.entries({
  'application/pdf': 'attachment.pdf',
  'application/zip': 'attachment.zip',
  'application/ics': 'invite.ics',
  'application/msword': 'attachment.doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'attachment.docx',
  'application/vnd.ms-excel': 'attachment.xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'attachment.xlsx',
  'message/rfc822': 'message.eml',
  'message/global': 'message.eml',
  'text/calendar': 'invite.ics',
  'text/plain': 'attachment.txt',
  'text/html': 'attachment.html',
  'text/csv': 'attachment.csv',
  'image/png': 'image.png',
  'image/jpeg': 'image.jpg',
  'image/gif': 'image.gif',
  'image/webp': 'image.webp',
  'image/heic': 'image.heic',
}))

const partType = (part: GmailPart): string => part.mimeType?.toLowerCase() ?? ''

const partName = (part: GmailPart): string => part.filename || (UNNAMED_FILES.get(partType(part)) ?? 'attachment')

const attachmentOf = (part: GmailPart): Attachment => ({
  part: PART_ID.test(part.partId ?? '') ? (part.partId as string) : '',
  name: fileName(partName(part)),
  size: Math.max(0, Math.floor(Number(part.body?.size) || 0)),
})

const disposedAsAttachment = (part: GmailPart): boolean =>
  headers(part, 'Content-Disposition').some((value) => !/^inline(?:\s*;|\s*$)/i.test(value.trim()))

const embeddedInPage = (part: GmailPart, underRelated: boolean): boolean =>
  underRelated && header(part, 'Content-ID').trim() !== '' && !disposedAsAttachment(part)

const isFile = (part: GmailPart, underRelated: boolean): boolean => {
  if (part.filename) return true
  const type = partType(part)
  if (type.startsWith('multipart/') || !(part.body?.data || part.body?.attachmentId)) return false
  if (disposedAsAttachment(part)) return true
  return !type.startsWith('text/') && !embeddedInPage(part, underRelated)
}

interface PartBudget { parts: number; bytes: number }

const isHtml = (part: GmailPart): boolean => partType(part) === 'text/html'

const isPlain = (part: GmailPart | undefined): boolean => part !== undefined && partType(part) === 'text/plain'

const oneOfTwo = (selected: BodyPart, candidate: BodyPart): BodyPart => {
  const plain = [selected.preferred, candidate.preferred, selected.plain, candidate.plain].find(isPlain)
  const preferred = isHtml(candidate.preferred) ? candidate.preferred : selected.preferred
  return plain === preferred || plain === undefined ? { preferred } : { preferred, plain }
}

const chooseAlternative = (selected: readonly BodyPart[], candidate: readonly BodyPart[]): readonly BodyPart[] => {
  if (candidate.length === 0) return selected
  if (selected.length === 0) return candidate
  const [one] = selected
  const [other] = candidate
  if (selected.length === 1 && candidate.length === 1 && one && other) return [oneOfTwo(one, other)]
  return candidate.some((body) => isHtml(body.preferred)) ? candidate : selected
}

const findBody = (root: GmailPart, budget: PartBudget, attachments: Attachment[]): readonly BodyPart[] => {
  const visit = (part: GmailPart, depth: number, allowBody: boolean, underRelated: boolean): readonly BodyPart[] => {
    if (depth > 32 || ++budget.parts > 2048) throw new MailLimit()
    const type = partType(part)
    if (isFile(part, underRelated)) attachments.push(attachmentOf(part))
    if (part.filename || disposedAsAttachment(part) || type.startsWith('message/')) return []
    const children = part.parts ?? []
    if (!type.startsWith('multipart/')) {
      const readable = (part.body?.data || part.body?.attachmentId) && (type === 'text/plain' || type === 'text/html')
      return allowBody && readable ? [{ preferred: part }] : []
    }
    if (type === 'multipart/alternative') {
      return children.reduce<readonly BodyPart[]>(
        (selected, child) => chooseAlternative(selected, visit(child, depth + 1, allowBody, underRelated)),
        [],
      )
    }
    if (type !== 'multipart/related') return children.flatMap((child) => visit(child, depth + 1, allowBody, underRelated))
    const start = /\bstart\s*=\s*"?([^";\s]+)/i.exec(header(part, 'Content-Type'))?.[1]
    return children.reduce<readonly BodyPart[]>((selected, child, index) => {
      const rootPart = start ? header(child, 'Content-ID').trim() === start : index === 0
      const found = visit(child, depth + 1, allowBody && rootPart && selected.length === 0, true)
      return selected.length === 0 ? found : selected
    }, [])
  }
  return visit(root, 0, true, false)
}

type Reading = 'whole' | 'reply' | 'draft'

const CONTROL_EXCEPT_TAB_AND_NEWLINE = /[\u0000-\u0008\u000b-\u001f\u007f]/g

const draftText = (decoded: string): string => decoded.replace(/\r\n/g, '\n').replace(CONTROL_EXCEPT_TAB_AND_NEWLINE, '')

const textOf = (decoded: string, html: boolean, reading: Reading): string => {
  if (html) return htmlToText(decoded, reading === 'reply')
  if (reading === 'draft') return draftText(decoded)
  return reading === 'reply' ? stripQuoted(decoded) : cleanPlain(decoded)
}

const readMessage = (root: GmailPart, reading: Reading, budget: PartBudget) => {
  const attachments: Attachment[] = []
  try {
    const bodies = findBody(root, budget, attachments)
    if (bodies.length === 0) return { body: '', attachments }
    const render = (part: GmailPart): string => {
      if (!part.body?.data && part.body?.attachmentId) throw new MailLimit()
      const bytes = Math.ceil((part.body?.data?.length ?? 0) * 3 / 4)
      if (bytes > 2_000_000 || bytes > budget.bytes) throw new MailLimit()
      budget.bytes -= bytes
      return textOf(decodeBody(part), isHtml(part), reading)
    }
    const texts = bodies.map(({ preferred, plain }) => render(preferred) || (plain ? render(plain) : ''))
    const body = reading === 'draft' ? texts.filter((text) => text !== '').join('\n\n') : joinedParts(texts)
    return { body, attachments, ...(bodies.some((part) => isHtml(part.preferred)) ? { html: true } : {}) }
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
  const visit = (part: GmailPart, depth: number, underRelated: boolean): GmailPart | undefined => {
    if (depth > 32 || ++seen > 2048) return undefined
    if (part.partId === partId) return isFile(part, underRelated) ? part : undefined
    const related = underRelated || partType(part) === 'multipart/related'
    for (const child of part.parts ?? []) {
      const found = visit(child, depth + 1, related)
      if (found) return found
    }
    return undefined
  }
  return visit(root, 0, false)
}

const limitedThread = (id: string): StoredThread => ({
  id, subject: 'Conversation exceeds the safe preview limit',
  messages: [{ id, from: '(unknown sender)', fromEmail: '', mine: false, at: 0, body: LIMITED_BODY,
    partial: true, attachments: [], labels: [], replyTo: '', to: '', cc: '', rfcId: '', references: '', unsubscribe: null }],
  draft: null,
})

const listUnsubscribe = (payload: GmailPart): StoredUnsubscribe | null => {
  const targets = headers(payload, 'List-Unsubscribe')
  const oneClick = headers(payload, 'List-Unsubscribe-Post')
  if (targets.length !== 1 || oneClick.length > 1) return null
  return parseUnsubscribe(targets[0] as string, oneClick[0] ?? '')
}

const headerText = (payload: GmailPart, name: string): string => displayText(decodeHeader(headers(payload, name).join(', ')), 20_000)

const storedDraft = (message: GmailMessage): StoredDraft => {
  const payload = message.payload ?? {}
  const read = readMessage(payload, 'draft', { parts: 0, bytes: 2_000_000 })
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
      ...readMessage(payload, index > 0 ? 'reply' : 'whole', budget),
      rfcId: header(payload, 'Message-ID'),
      references: header(payload, 'References'),
      labels,
      unsubscribe: mine ? null : listUnsubscribe(payload),
    }
  })
  const subject = displayText(decodeHeader(header((delivered[0] ?? latestDraft)?.payload, 'Subject')))
  const draft = latestDraft ? storedDraft(latestDraft) : null
  return { id: raw.id, subject, messages, draft }
}

const shownSubject = (stored: StoredThread): string => stored.subject || 'No subject'

const replySubject = (subject: string): string => {
  if (subject === '') return 'Re:'
  return /^re:/i.test(subject) ? subject : `Re: ${subject}`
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
  if (lastOwn) return `${lastOwn.to}, ${lastOwn.cc}`
  if (target.mine) return target.cc
  if (target.authentication === 'fail') return ''
  const everyone = `${target.to}, ${target.cc}`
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
    subject: shownSubject(stored),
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

const loading = new Map<string, Promise<StoredThread>>()

const load = async (account: string, id: string, historyId?: string): Promise<StoredThread> => {
  if (historyId === undefined) return fetchThread(account, id)
  const hit = cached(account, id)
  if (hit?.historyId === historyId) return hit.thread
  const key = JSON.stringify([account, id, historyId])
  const running = loading.get(key)
  if (running) return running
  const next = fetchThread(account, id, historyId).finally(() => loading.delete(key))
  loading.set(key, next)
  return next
}

const keepThread = (account: string, id: string, revision: string, stored: StoredThread): StoredThread => {
  if (!accountRow(account)) throw new Error('Account was disconnected.')
  db.run(
    `INSERT INTO threads (account, id, history_id, json) VALUES (?, ?, ?, ?)
     ON CONFLICT (account, id) DO UPDATE SET history_id = excluded.history_id, json = excluded.json`,
    [account, id, revision, JSON.stringify(stored)],
  )
  return stored
}

const threadPath = (id: string): string => `/threads/${encodeURIComponent(id)}?format=full`

const fetchThread = async (account: string, id: string, historyId?: string): Promise<StoredThread> => {
  try {
    const raw = await gmail<GmailThread>(account, threadPath(id))
    return keepThread(account, id, raw.historyId, toStored(raw))
  } catch (error) {
    if (!(error instanceof MailLimit)) throw error
    return keepThread(account, id, historyId ?? '', limitedThread(id))
  }
}

const fromBatch = (account: string, item: ListedThread, answer: BatchAnswer | null): Promise<StoredThread> => {
  if (answer?.status === 404) return Promise.reject(new GmailError(404, 'Gmail said 404'))
  if (answer?.status !== 200) return fetchThread(account, item.id, item.historyId)
  if (answer.body.length > MOST_MAIL_BYTES) return Promise.resolve(keepThread(account, item.id, item.historyId, limitedThread(item.id)))
  try {
    const raw = JSON.parse(answer.body) as GmailThread
    return Promise.resolve(keepThread(account, item.id, raw.historyId, toStored(raw)))
  } catch (error) {
    if (error instanceof MailLimit) return Promise.resolve(keepThread(account, item.id, item.historyId, limitedThread(item.id)))
    return Promise.reject(error)
  }
}

const MOST_IN_BATCH = 50

const fetchMissing = (account: string, items: readonly ListedThread[]): void => {
  const missing = items.filter(
    (item) => cached(account, item.id)?.historyId !== item.historyId && !loading.has(JSON.stringify([account, item.id, item.historyId])),
  )
  if (missing.length < 2) return
  for (let start = 0; start < missing.length; start += MOST_IN_BATCH) {
    const chunk = missing.slice(start, start + MOST_IN_BATCH)
    const answers = gmailBatch(account, chunk.map((item) => threadPath(item.id)))
    chunk.forEach((item, index) => {
      const key = JSON.stringify([account, item.id, item.historyId])
      const next = answers
        .then(
          (all) => fromBatch(account, item, all[index] ?? null),
          () => fetchThread(account, item.id, item.historyId),
        )
        .finally(() => loading.delete(key))
      loading.set(key, next)
    })
  }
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

const lastAtOf = (thread: StoredThread): number => thread.messages[thread.messages.length - 1]?.at ?? 0

const latestFirst = (a: StoredThread, b: StoredThread): number => lastAtOf(b) - lastAtOf(a)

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

const changesMade = new Map<string, number>()

const changing = async <T>(account: string, change: () => Promise<T>): Promise<T> => {
  try {
    return await change()
  } finally {
    changesMade.set(account, (changesMade.get(account) ?? 0) + 1)
  }
}

const deliver = (account: string, mail: Outgoing, threadId?: string): Promise<void> =>
  changing(account, async () => {
    const thread = threadId ? { threadId } : {}
    if ((mail.files ?? []).length === 0) {
      await gmail(account, '/messages/send', { method: 'POST', body: JSON.stringify({ raw: buildRaw(mail), ...thread }) })
    } else {
      await gmailUpload(account, '/messages/send', thread, buildMessage(mail))
    }
  })

interface Look {
  readonly from: string
  readonly generation: number
}

const looks = new Map<string, Look>()
const looking = new Map<string, Promise<number>>()

const mailboxHistory = async (account: string): Promise<string> =>
  (await gmail<{ historyId: string }>(account, '/profile?fields=historyId')).historyId

const lookForChanges = async (account: string): Promise<number> => {
  const last = looks.get(account)
  const settle = (from: string, generation: number): number => {
    looks.set(account, { from, generation })
    return generation
  }
  if (!last) return settle(await mailboxHistory(account), 1)
  try {
    const params = new URLSearchParams({ startHistoryId: last.from, maxResults: '1', fields: 'history/id,historyId' })
    const page = await gmail<{ history?: readonly unknown[]; historyId?: string }>(account, `/history?${params}`)
    return settle(page.historyId ?? last.from, last.generation + ((page.history?.length ?? 0) > 0 ? 1 : 0))
  } catch (error) {
    if (!(error instanceof GmailError) || error.status !== 404) throw error
    return settle(await mailboxHistory(account), last.generation + 1)
  }
}

const changesSince = (account: string): Promise<number> => {
  const running = looking.get(account)
  if (running) return running
  const next = lookForChanges(account).finally(() => looking.delete(account))
  looking.set(account, next)
  return next
}

interface Listed {
  readonly generation: number
  readonly changesMade: number
  readonly ids: readonly string[]
  readonly unread: number
  readonly more: boolean
}

const listed = new Map<string, Listed>()

const listedAgain = async (account: string, memo: Listed): Promise<ThreadList | null> => {
  const stored = memo.ids.map((id) => cached(account, id)?.thread)
  if (stored.some((thread) => thread === undefined)) return null
  const threads = stored.flatMap((thread) => (thread ? [thread] : []))
  await withDraftIds(account, threads)
  lastUnread.set(account, memo.unread)
  return { threads: threads.map((thread) => toThread(account, thread)), unread: memo.unread, ...(memo.more ? { more: true } : {}) }
}

const searchCache = (account: string, query: string, limit: number): StoredThread[] => {
  const ascii = words(query).filter((word) => /^[a-z0-9]+$/.test(word))
  const rows = db
    .query<{ json: string }, string[]>(
      `SELECT json FROM threads WHERE account = ?${ascii.map(() => ' AND json LIKE ?').join('')}`,
    )
    .all(account, ...ascii.map((word) => `%${word}%`))
  return rows
    .map(({ json }) => JSON.parse(json) as StoredThread)
    .filter(
      (thread) =>
        thread.messages.some((message) => !message.labels.includes('SPAM') && !message.labels.includes('TRASH')) &&
        matchesQuery(
          [
            shownSubject(thread),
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
    .toSorted(latestFirst)
    .slice(0, Math.min(limit, PAGE_SIZE))
}

const SAVED_IN: Readonly<Record<Exclude<View, 'snoozed'>, string>> = {
  inbox: '%"INBOX"%',
  spam: '%"SPAM"%',
  sent: '%"SENT"%',
  drafts: '%"draft":{%',
}

const inView = (view: Exclude<View, 'snoozed'>, thread: StoredThread): boolean => {
  if (view === 'drafts') return Boolean(thread.draft)
  const labelled = thread.messages.some((message) => message.labels.includes(LABEL[view]))
  return labelled && (view === 'spam' || !trashed(thread))
}

const savedView = (account: string, view: View, limit: number): StoredThread[] => {
  if (view === 'snoozed') {
    return snoozesOf(account).flatMap(({ thread: id }) => {
      const thread = cached(account, id)?.thread
      return thread && !trashed(thread) ? [thread] : []
    })
  }
  return db
    .query<{ json: string }, [string, string]>('SELECT json FROM threads WHERE account = ? AND json LIKE ?')
    .all(account, SAVED_IN[view])
    .map(({ json }) => JSON.parse(json) as StoredThread)
    .filter((thread) => inView(view, thread))
    .toSorted(latestFirst)
    .slice(0, limit)
}

const lastUnread = new Map<string, number>()

const inboxUnread = async (account: string): Promise<number> => {
  const { threadsUnread = 0 } = await gmail<{ threadsUnread?: number }>(account, '/labels/INBOX')
  lastUnread.set(account, threadsUnread)
  return threadsUnread
}

const nullIfUnreachable = (error: unknown): null => {
  if (error instanceof TypeError) return null
  throw error
}

export const SAVED_MAIL = 'Gmail could not be reached. This is mail saved on this Mac, which may be out of date.'

const savedList = (account: string, stored: readonly StoredThread[]): ThreadList => ({
  threads: stored.map((thread) => toThread(account, thread)),
  unread: lastUnread.get(account) ?? 0,
  problem: SAVED_MAIL,
})

const stillSnoozed = (list: ThreadList): ThreadList => ({
  ...list,
  threads: list.threads.filter((thread) => !thread.inInbox && !thread.inSpam),
})

const listSnoozed = async (account: string): Promise<ThreadList> => {
  const reached = await Promise.all([
    Promise.all(snoozesOf(account).map((entry) => current(account, entry.thread).catch(() => null))),
    inboxUnread(account),
  ]).catch(nullIfUnreachable)
  if (reached === null) return stillSnoozed(savedList(account, savedView(account, 'snoozed', Infinity)))
  const [read, unread] = reached
  const stored = read.flatMap((thread) => (thread && !trashed(thread) ? [thread] : []))
  await withDraftIds(account, stored)
  return stillSnoozed({ threads: stored.map((thread) => toThread(account, thread)), unread })
}

type ListedThread = { readonly id: string; readonly historyId: string }
type Listing = { threads?: ListedThread[]; nextPageToken?: string }

const listFromGmail = async (account: string, view: View, query: string, limit: number): Promise<ThreadList> => {
  if (view === 'snoozed' && query === '') return listSnoozed(account)
  const plain = query !== '' && isPlainQuery(query)
  const params = new URLSearchParams({ maxResults: String(limit) })
  if (query !== '') params.set('q', query)
  else if (view !== 'snoozed') {
    params.set('labelIds', LABEL[view])
    if (view === 'spam') params.set('includeSpamTrash', 'true')
  }
  const reached = await Promise.all([gmail<Listing>(account, `/threads?${params}`), inboxUnread(account)]).catch((error: unknown) => {
    if (query !== '' && !plain) throw error
    return nullIfUnreachable(error)
  })
  if (reached === null) return savedList(account, query === '' ? savedView(account, view, limit) : searchCache(account, query, limit))
  const [listing, unread] = reached
  fetchMissing(account, listing.threads ?? [])
  const read = await Promise.all((listing.threads ?? []).map((item) => load(account, item.id, item.historyId).catch(() => null)))
  const found = read.filter((thread) => thread !== null)
  const lost = read.length - found.length
  const seen = new Set(found.map((thread) => thread.id))
  const candidates = plain ? searchCache(account, query, limit).filter((thread) => !seen.has(thread.id)) : []
  const checked = await Promise.all(candidates.map((thread) => current(account, thread.id).catch(() => null)))
  const local = checked.flatMap((thread) => (thread && !trashed(thread) ? [thread] : []))
  const stored = [...found, ...local]
  await withDraftIds(account, stored)
  const threads = stored.map((thread) => toThread(account, thread))
  return {
    threads,
    unread,
    ...(listing.nextPageToken ? { more: true } : {}),
    ...(lost > 0 ? { problem: `${lost} ${lost === 1 ? 'thread' : 'threads'} could not be read.` } : {}),
  }
}

const savedFor = (account: string, view: View, limit: number): ThreadList =>
  view === 'snoozed' ? stillSnoozed(savedList(account, savedView(account, 'snoozed', Infinity))) : savedList(account, savedView(account, view, limit))

export const gmailbox: Mailbox = {
  async list(account, view, query, limit = PAGE_SIZE): Promise<ThreadList> {
    if (query !== '') return listFromGmail(account, view, query, limit)
    const generation = await changesSince(account).catch(nullIfUnreachable)
    if (generation === null) return savedFor(account, view, limit)
    const key = JSON.stringify([account, view, limit, view === 'snoozed' ? snoozesOf(account) : null])
    const made = changesMade.get(account) ?? 0
    const memo = listed.get(key)
    const again = memo && memo.generation === generation && memo.changesMade === made ? await listedAgain(account, memo) : null
    if (again) return again
    const fresh = await listFromGmail(account, view, query, limit)
    if (fresh.problem === undefined) {
      listed.set(key, { generation, changesMade: made, ids: fresh.threads.map((thread) => thread.id), unread: fresh.unread, more: fresh.more === true })
    }
    return fresh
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
    const part = findBody(raw.payload, { parts: 0, bytes: 0 }, []).find((body) => isHtml(body.preferred))?.preferred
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
    return { name: savedName(partName(part)), type: mediaType(part.mimeType ?? ''), data: new Uint8Array(bytes) }
  },

  async act(account, id, action) {
    await changing(account, () =>
      gmail(account, `/threads/${encodeURIComponent(id)}/modify`, { method: 'POST', body: JSON.stringify(CHANGES[action]) }),
    )
    db.run('DELETE FROM threads WHERE account = ? AND id = ?', [account, id])
  },

  async fileJunk(account, id, messageId, allowed) {
    if (!allowed()) return
    const current = await gmail<GmailThread>(account, `/threads/${encodeURIComponent(id)}?format=minimal&fields=messages(id,labelIds)`)
    const latest = current.messages?.at(-1)
    const labels = latest?.labelIds ?? []
    if (latest?.id !== messageId || !labels.includes('INBOX') || !labels.includes('UNREAD') ||
        labels.some((label) => ['SENT', 'DRAFT', 'SPAM', 'TRASH'].includes(label)) || !allowed()) return
    await changing(account, () =>
      gmail(account, `/messages/${encodeURIComponent(messageId)}/modify`, { method: 'POST', body: JSON.stringify(CHANGES.spam) }, allowed),
    )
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
      subject: replySubject(stored.subject),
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
        subject: reply ? replySubject(reply.subject) : draft.subject,
        body: draft.body,
        ...(target ? { inReplyTo: messageIds(target.rfcId), references: messageIds(`${target.references} ${target.rfcId}`) } : {}),
        files: draft.files,
      })
    const write = (existing: string | undefined, message: Uint8Array) =>
      changing(account, () =>
        gmailUpload<{ id: string; message?: { id?: string } }>(
          account,
          existing ? `/drafts/${encodeURIComponent(existing)}` : '/drafts',
          { ...withId(existing), message: draft.threadId ? { threadId: draft.threadId } : {} },
          message,
          existing ? 'PUT' : 'POST',
        ),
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
      await changing(account, () => gmail(account, `/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' }))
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
          cc: message.cc,
          at: message.at,
        })),
      )
  },

  async subscriptionMail(account) {
    return (await gmailbox.list(account, 'inbox', SUBSCRIPTION_QUERY, SUBSCRIPTION_THREADS)).threads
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
