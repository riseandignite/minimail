import { createHash } from 'node:crypto'
import { chmodSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import app from '../index.html'
import { modelText } from '../shared/links'
import {
  MAX_SEND_BYTES,
  MOST_LISTED,
  PAGE_SIZE,
  TAGS,
  type Account,
  type AppState,
  type Contact,
  type OpenIn,
  type Thread,
  type ThreadAction,
  type Subscriptions,
  type ThreadList,
  type Unsubscribe,
  type Unsubscribed,
  type View,
} from '../shared/types'
import { claudeStatus, confirmJunk, draft, fixGrammar, SUMMARY_SYSTEM, summarize, tagThreads, type TagInput } from './claude'
import { MOST_GRAMMAR_CHARS } from './grammar'
import { bySubscription, subscriptionsOf, unsubscribedAddress } from './subscriptions'
import { IDLE_SECONDS } from './timeouts'
import {
  DEMO,
  HOME,
  accountRows,
  aiRow,
  autoSpamEnabled,
  db,
  forgetSignature,
  forgetUnsubscribes,
  kv,
  rememberUnsubscribe,
  saveSignature,
  saveSummary,
  saveTag,
  signatureOf,
  signed,
  tagMailEnabled,
  toAccount,
  unsubscribedFrom,
} from './db'
import { demoMailbox } from './demo'
import { gmailbox, PART_ID } from './gmail'
import { rankContacts } from './contacts'
import { lastAt, listedUpTo, listInShares, type Shares } from './merge'
import { logo } from './logos'
import { ORIGINAL_HEIGHT_SCRIPT } from './original'
import { endHold, holdMail, mailOnHold, sendHeldNow, Undone, type HoldEnding } from './outbox'
import { forgetSnoozes, LONGEST_SNOOZE_MS, moveThread, snooze, snoozedUntil, unsnooze, wakeSnoozes } from './snooze'
import { conversationWatcher, waitsForTag, type Waiting } from './watch'
import { agentsEnabled, mcp, setAgentsEnabled } from './mcp'
import { cancelSignIn, finishSignIn, forget, googleClient, revoke, signInStarted, signInUrl } from './google'
import { holdsKey, logoPass, logoPassFits, openTicket, originalPass, originalPassFits, redeem } from './lock'
import { callSummary, keepCallLog, takeCallCounts } from './gmailCalls'
import { fromEach, reasonOf, type FromEach, ReplyChanged, type FileToSend, type Mailbox, type Recipients } from './mailbox'
import { CLIENT_SECRET, secrets } from './secrets'
import { cleanPlain, mediaType, quoted, recipients, savedName, withoutMeta } from './text'

const PORT = Number(process.env.PORT ?? 8787)
const HOST = process.env.MINIMAIL_HOST ?? '127.0.0.1'

const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1'])
if (!LOOPBACK.has(HOST) && process.env.MINIMAIL_ALLOW_NETWORK !== '1') {
  console.error(
    `Minimail will not listen on ${HOST}: it has no login, so anyone who can reach that address could read and send your mail.\n` +
      'If the network is private to you (for example a VPN between your own devices), set MINIMAIL_ALLOW_NETWORK=1 as well.',
  )
  process.exit(1)
}

const mailbox: Mailbox = DEMO ? demoMailbox : gmailbox
const accounts = (): Account[] => accountRows().map(toAccount)

let authError: string | undefined
let aiError: string | undefined

const signInListeners = new Set<() => boolean>()
export const onSignInFinished = (listener: () => boolean): void => {
  signInListeners.add(listener)
}

const IN_APP = process.env.MINIMAIL_APP === '1'

export const openIn = (): OpenIn => (kv.get('open_in') === 'browser' ? 'browser' : 'window')

const openInListeners = new Set<(place: OpenIn) => void>()
export const onOpenInChanged = (listener: (place: OpenIn) => void): void => {
  openInListeners.add(listener)
}

export interface AppControls {
  readonly startsAtLogin: () => boolean
  readonly setStartsAtLogin: (on: boolean) => void
}
let openOutside: ((url: string) => void) | null = null
export const connectBrowser = (open: (url: string) => void): void => {
  openOutside = open
}

let appControls: AppControls | null = null
export const connectApp = (controls: AppControls): void => {
  appControls = controls
}

const WATCH_MS = 60_000
const WATCH_WHILE_TAGGING_MS = 15_000
const WATCH_AFTER_ACTION_MS = 1500
let watchSoon = (): void => undefined

export const watchConversations = (report: (waiting: Waiting) => void): void => {
  const check = conversationWatcher()
  let timer: ReturnType<typeof setTimeout> | null = null
  let running = false
  let again = false
  const later = (delay: number): void => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(() => void tick(), delay)
  }
  const tick = async (): Promise<void> => {
    if (running) return
    running = true
    let next = WATCH_MS
    try {
      const { done } = await fromEach(accounts(), (account) => mailbox.list(account, 'inbox', ''))
      const threads = done.flatMap(({ value }) => value.threads)
      tagInBackground(threads)
      report(check(threads, done.map(({ account }) => account.id)))
      if (tagMailEnabled() && Date.now() >= pausedUntil && !aiError && waitsForTag(threads)) next = WATCH_WHILE_TAGGING_MS
    } catch {
    } finally {
      running = false
      later(again ? WATCH_AFTER_ACTION_MS : next)
      again = false
    }
  }
  watchSoon = () => {
    if (running) again = true
    else later(WATCH_AFTER_ACTION_MS)
  }
  void tick()
}

class Refusal extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })

const ALLOWED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
  ...(process.env.MINIMAIL_HOSTS?.split(',').map((host) => host.trim()) ?? []),
])

type Access = 'key' | 'page' | 'anyone'

const LOCKED = IN_APP
  ? 'Minimail is locked here. Close this window or tab, then click Minimail in the Dock to open it again.'
  : 'Minimail is locked in this browser. Open the link it printed in the terminal when it started.'

const check = (request: Request, access: Access): void => {
  const fullHost = request.headers.get('host') ?? ''
  if (!ALLOWED_HOSTS.has(fullHost.replace(/:\d+$/, ''))) throw new Refusal('Unknown host.', 403)
  if (access !== 'anyone') {
    const site = request.headers.get('sec-fetch-site')
    if (site !== null && site !== 'same-origin') {
      throw new Refusal('Requests from other pages are not allowed.', 403)
    }
    const origin = request.headers.get('origin')
    if (origin !== null && URL.parse(origin)?.host !== fullHost) {
      throw new Refusal('Requests from other pages are not allowed.', 403)
    }
  }
  if (access === 'key' && !holdsKey(request)) throw new Refusal(LOCKED, 401)
  const type = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
  if (request.method !== 'GET' && type !== 'application/json') throw new Refusal('Send JSON.', 415)
}

const forPage = (thread: Thread): Thread => {
  const original = thread.messages.some((message) => message.html) ? originalPass(thread.account, thread.id) : undefined
  const logos = thread.messages.some((message) => message.logo) ? logoPass() : undefined
  const until = thread.inInbox ? undefined : snoozedUntil(thread.account, thread.id)
  return {
    ...thread,
    ...(original ? { originalPass: original } : {}),
    ...(logos ? { logoPass: logos } : {}),
    ...(until !== undefined ? { snoozedUntil: until } : {}),
  }
}

type Handler = (request: Request, url: URL) => Promise<Response> | Response

const api =
  (handler: Handler, access: Access = 'key') =>
  async (request: Request): Promise<Response> => {
    try {
      check(request, access)
      return await handler(request, new URL(request.url))
    } catch (error) {
      if (error instanceof ReplyChanged) return json({ error: error.message, thread: forPage(error.thread) }, 409)
      const message = error instanceof Error ? error.message : String(error)
      return json({ error: message }, error instanceof Refusal ? error.status : 500)
    }
  }

const MAX_BODY_BYTES = Math.ceil((MAX_SEND_BYTES * 4) / 3) + 1024 * 1024

const atMost = (request: Request, most: number): Request => {
  const length = Number(request.headers.get('content-length') ?? Number.NaN)
  if (!(length <= most)) throw new Refusal('That is too large.', 413)
  return request
}

const body = async (request: Request): Promise<Record<string, unknown>> => {
  const parsed: unknown = await request.json()
  if (typeof parsed !== 'object' || parsed === null) throw new Refusal('Expected a JSON object.', 400)
  return parsed as Record<string, unknown>
}

const text = (fields: Record<string, unknown>, name: string): string => {
  const value = fields[name]
  if (typeof value !== 'string') throw new Refusal(`Missing "${name}".`, 400)
  return value
}

const threadId = (fields: Record<string, unknown>): string => {
  const id = text(fields, 'id')
  if (!MAIL_ID.test(id)) throw new Refusal('Unknown thread.', 400)
  return id
}

const MAIL_ID = /^[A-Za-z0-9_-]{1,64}$/

const MAX_FILES = 50

const DRAFT_ID = /^[A-Za-z0-9_-]{1,200}$/

const draftId = (fields: Record<string, unknown>): string | undefined => {
  if (fields.draftId === undefined) return undefined
  const id = text(fields, 'draftId')
  if (!DRAFT_ID.test(id)) throw new Refusal('Unknown draft.', 400)
  return id
}

const listLimit = (raw: string | null): number => {
  const asked = Number(raw)
  return Number.isInteger(asked) ? Math.min(Math.max(asked, PAGE_SIZE), MOST_LISTED) : PAGE_SIZE
}

const CONTACTS_FOR_MS = 5 * 60_000
let knownContacts: { readonly at: number; readonly list: Contact[] } | null = null

const contacts = (): Contact[] => {
  if (knownContacts && Date.now() - knownContacts.at < CONTACTS_FOR_MS) return knownContacts.list
  const all = accounts()
  const own = new Set(all.map((account) => account.email.toLowerCase()))
  const list = rankContacts(all.flatMap((account) => mailbox.correspondence(account.id)), own)
  knownContacts = { at: Date.now(), list }
  return list
}

const dropDraft = async (account: string, id: string | undefined): Promise<void> => {
  if (id) await mailbox.deleteDraft(account, id).catch(() => undefined)
}

const MAX_DRAFT_FIELD = 20_000

const draftField = (fields: Record<string, unknown>, name: string): string => {
  const value = fields[name] === undefined ? '' : text(fields, name)
  if (value.length > MAX_DRAFT_FIELD) throw new Refusal('That draft is too long to save.', 413)
  return value
}

const outgoingFiles = (fields: Record<string, unknown>): FileToSend[] => {
  const value = fields.files ?? []
  if (!Array.isArray(value) || value.length > MAX_FILES) throw new Refusal(`Attach at most ${MAX_FILES} files.`, 400)
  let total = 0
  return value.map((item: unknown): FileToSend => {
    const file = (typeof item === 'object' && item !== null ? item : {}) as Record<string, unknown>
    const data = text(file, 'data')
    if (!/^[A-Za-z0-9+/]*={0,2}$/.test(data)) throw new Refusal('A file did not arrive whole.', 400)
    const bytes = new Uint8Array(Buffer.from(data, 'base64'))
    total += bytes.length
    if (total > MAX_SEND_BYTES) throw new Refusal('Files can add up to 25 MB at most.', 413)
    return { name: savedName(text(file, 'name')), type: mediaType(text(file, 'type')), data: bytes }
  })
}

const ORIGINAL_HEIGHT_HASH = `'sha256-${createHash('sha256').update(ORIGINAL_HEIGHT_SCRIPT).digest('base64')}'`

const originalRules = (pictures: boolean): string =>
  [
    'sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox',
    "default-src 'none'",
    `script-src ${ORIGINAL_HEIGHT_HASH}`,
    "style-src 'unsafe-inline'",
    `img-src data:${pictures ? ' https:' : ''}`,
    'font-src data:',
    "form-action 'none'",
    "frame-ancestors 'self'",
  ].join('; ')

const escapeHtml = (value: string): string =>
  value.replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char] ?? char)

const originalPage = (content: string, images: boolean, status = 200): Response =>
  new Response(
    '<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="light">' +
      '<base target="_blank">' +
      `<script>${ORIGINAL_HEIGHT_SCRIPT}</script>` +
      '<style>html{background:#fff;color:#000;font:14px/1.5 system-ui,sans-serif}' +
      'html,body{height:auto!important;min-height:0!important}' +
      'body{display:flow-root;margin:0;overflow-wrap:break-word}img{max-width:100%;height:auto}</style></head><body>' +
      content +
      '</body></html>',
    {
      status,
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Content-Security-Policy': originalRules(images),
        'Referrer-Policy': 'no-referrer',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  )

const downloadAs = (name: string): string => {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`
}

const addressField = (fields: Record<string, unknown>, name: string, label: string): string => {
  const value = fields[name] === undefined ? '' : text(fields, name)
  try {
    return recipients(value, label)
  } catch (error) {
    throw new Refusal(error instanceof Error ? error.message : String(error), 400)
  }
}

const replyPeople = (fields: Record<string, unknown>): Recipients | undefined => {
  if (fields.to === undefined) return undefined
  const to = addressField(fields, 'to', 'To')
  if (to === '') throw new Refusal('Add someone to send this to.', 400)
  return { to, cc: addressField(fields, 'cc', 'Cc') }
}

const HOLD_ID = /^[0-9a-f-]{36}$/

const held = async <T>(fields: Record<string, unknown>, send: () => Promise<T>): Promise<T> => {
  if (fields.hold === undefined) return send()
  const hold = (typeof fields.hold === 'object' && fields.hold !== null ? fields.hold : {}) as Record<string, unknown>
  const id = text(hold, 'id')
  if (!HOLD_ID.test(id) || typeof hold.ms !== 'number') throw new Refusal('Unknown hold.', 400)
  try {
    return await holdMail(id, hold.ms, send)
  } catch (error) {
    if (error instanceof Undone) throw new Refusal(error.message, 410)
    throw error
  }
}

const sharesFor = new Map<string, Shares>()

const listEach = async (wanted: readonly Account[], view: View, query: string, limit: number, bySnooze: boolean): Promise<FromEach<ThreadList>> => {
  if (wanted.length < 2 || bySnooze) return fromEach(wanted, (account) => mailbox.list(account, view, query, limit))
  const key = JSON.stringify([view, query])
  const { done, failed, shares } = await listInShares(wanted, limit, sharesFor.get(key), (account, size) => mailbox.list(account, view, query, size))
  sharesFor.set(key, shares)
  return {
    done: wanted.flatMap((account) => {
      const value = done.get(account)
      return value ? [{ account, value }] : []
    }),
    failed: wanted.flatMap((account) =>
      failed.has(account) ? [{ account, reason: reasonOf(failed.get(account)) }] : [],
    ),
  }
}

const knownAccount = (id: string): string => {
  if (!accounts().some((account) => account.id === id)) throw new Refusal('Unknown account.', 400)
  return id
}

const sender = (message: Thread['messages'][number]): string =>
  [
    message.from,
    message.address && message.address !== message.from ? `<${message.address}>` : '',
    !message.mine && message.authentication !== 'pass' ? '(sender authentication: ' + (message.authentication ?? 'unknown') + ')' : '',
  ]
    .filter((part) => part !== '')
    .join(' ')

const transcript = (thread: Thread): string =>
  [
    `Subject: ${thread.subject}`,
    ...thread.messages.map(
      (message) =>
        `From: ${sender(message).replace(/[\r\n]+/g, ' ')}${message.mine ? '\nSent by: you' : ''}\nDate: ${new Date(message.at).toISOString()}\n\n${quoted(modelText(message.body))}`,
    ),
  ].join('\n\n---\n\n')

const BATCH = 10
const RETRY_AFTER_MS = 5 * 60 * 1000
const tagging = new Set<string>()
let pausedUntil = 0
let taggingGeneration = 0

const tagInBackground = (threads: readonly Thread[]): void => {
  if (!tagMailEnabled() || Date.now() < pausedUntil) return
  const generation = taggingGeneration
  const key = (thread: Thread): string => `${thread.account}:${thread.id}`
  const todo = threads.filter((thread) => {
    const latest = thread.messages.at(-1)
    return latest?.inInbox && !latest.mine && !latest.partial && thread.inInbox && !thread.tag && !tagging.has(key(thread))
  })
  for (let start = 0; start < todo.length; start += BATCH) {
    const batch = todo.slice(start, start + BATCH)
    batch.forEach((thread) => tagging.add(key(thread)))
    void (async () => {
      try {
        if (!(await claudeStatus()).found) return
        const items = batch.map((thread, index): TagInput => {
          const last = thread.messages[thread.messages.length - 1]
          return {
            id: String(index),
            from: last && !last.mine ? sender(last) : thread.who,
            subject: thread.subject,
            text: modelText(last?.body ?? '').slice(0, 1200),
          }
        })
        const allowed = () => generation === taggingGeneration && tagMailEnabled() &&
          batch.every((thread) => accounts().some((account) => account.id === thread.account))
        const canFile = () => allowed() && autoSpamEnabled()
        const results = await tagThreads(TAGS, items, allowed)
        if (!allowed()) return
        aiError = undefined
        for (const result of results) {
          const index = Number(result.id)
          const thread = batch[index]
          const item = items[index]
          if (!thread || !item) continue
          if (!allowed()) return
          saveTag(thread.account, thread.id, result.tag, result.junk)
          const message = thread.messages.at(-1)
          if (result.junk && message?.unread && message.inInbox && canFile() && (await confirmJunk(item, canFile))) {
            await mailbox.fileJunk(thread.account, thread.id, message.id, canFile)
          }
        }
      } catch (error) {
        if (error instanceof DOMException && error.name === 'AbortError') return
        aiError = error instanceof Error ? error.message : String(error)
        pausedUntil = Date.now() + RETRY_AFTER_MS
      } finally {
        batch.forEach((thread) => tagging.delete(key(thread)))
      }
    })()
  }
}

const VIEWS: readonly View[] = ['inbox', 'spam', 'sent', 'drafts', 'snoozed']
const ACTIONS: readonly ThreadAction[] = ['archive', 'spam', 'inbox', 'read', 'unread']
const UNSUBSCRIBE_VIA: readonly Unsubscribe['via'][] = ['post', 'mail', 'web']


const state = async (): Promise<AppState> => {
  let googleReady = false
  let setupError = authError
  try {
    googleReady = googleClient() !== null
  } catch (error) {
    setupError = error instanceof Error ? error.message : 'Could not read Google sign-in settings.'
  }
  return {
    accounts: accounts(),
    settings: {
      demo: DEMO,
      googleReady,
      claude: await claudeStatus(),
      secretsIn: secrets.place(),
      tagMail: tagMailEnabled(),
      autoSpam: kv.flag('auto_spam', false),
      pictures: kv.flag('pictures', false),
      agents: agentsEnabled(),
      ...(agentsEnabled() && agentSocket !== null ? { agentCommand: agentCommand(agentSocket) } : {}),
      ...(IN_APP ? { openIn: openIn() } : {}),
      ...(appControls ? { startAtLogin: appControls.startsAtLogin() } : {}),
      ...(setupError ? { authError: setupError } : {}),
      ...(aiError ? { aiError } : {}),
    },
  }
}

const listen = (hostname: string, port: number) => Bun.serve({
  hostname,
  port,
  development: process.env.NODE_ENV !== 'production',
  idleTimeout: IDLE_SECONDS,
  maxRequestBodySize: MAX_BODY_BYTES,
  routes: {
    '/': app,

    '/api/state': { GET: api(async () => json(await state())) },

    '/api/unlock': {
      POST: api(async (request) => {
        const key = redeem(text(await body(atMost(request, 1024)), 'ticket'))
        if (key === null) throw new Refusal('This link was used already, or is too old.', 403)
        return json({ key })
      }, 'page'),
    },

    '/api/settings': {
      PUT: api(async (request) => {
        const fields = await body(request)
        if (typeof fields.tagMail === 'boolean' && fields.tagMail !== tagMailEnabled()) taggingGeneration++
        if (typeof fields.autoSpam === 'boolean' && fields.autoSpam !== kv.flag('auto_spam', false)) taggingGeneration++
        if (typeof fields.tagMail === 'boolean') kv.set('tag_mail', fields.tagMail ? '1' : '0')
        if (typeof fields.autoSpam === 'boolean') kv.set('auto_spam', fields.autoSpam ? '1' : '0')
        if (typeof fields.pictures === 'boolean') kv.set('pictures', fields.pictures ? '1' : '0')
        if (typeof fields.agents === 'boolean') setAgentsEnabled(fields.agents)
        if (appControls && typeof fields.startAtLogin === 'boolean') appControls.setStartsAtLogin(fields.startAtLogin)
        const place = fields.openIn
        if (IN_APP && (place === 'window' || place === 'browser') && place !== openIn()) {
          kv.set('open_in', place)
          setTimeout(() => openInListeners.forEach((listener) => listener(place)), 0)
        }
        if (typeof fields.googleClientId === 'string' && typeof fields.googleClientSecret === 'string') {
          secrets.set(CLIENT_SECRET, fields.googleClientSecret.trim())
          kv.set('google_client_id', fields.googleClientId.trim())
        }
        return json(await state())
      }),
    },

    '/api/threads': {
      GET: api(async (_request, url) => {
        const view = VIEWS.find((candidate) => candidate === (url.searchParams.get('view') ?? 'inbox'))
        if (!view) throw new Refusal('Unknown mailbox.', 400)
        const filter = url.searchParams.get('account') ?? 'all'
        if (filter !== 'all') knownAccount(filter)
        const query = (url.searchParams.get('q') ?? '').trim()
        const limit = listLimit(url.searchParams.get('limit'))
        const wanted = accounts().filter((account) => filter === 'all' || account.id === filter)
        const bySnooze = view === 'snoozed' && query === ''
        const { done, failed: unreached } = await listEach(wanted, view, query, limit, bySnooze)
        const loaded = done.map(({ value }) => value)
        const failed = [
          ...unreached.map(({ account, reason }) => `${account.label}: ${reason}`),
          ...loaded.flatMap((list) => (list.problem ? [list.problem] : [])),
        ]
        const cutoff = bySnooze ? 0 : listedUpTo(loaded)
        const threads = loaded
          .flatMap((list) => list.threads)
          .filter((thread) => lastAt(thread) >= cutoff)
          .map(forPage)
          .toSorted(bySnooze ? (a, b) => (a.snoozedUntil ?? 0) - (b.snoozedUntil ?? 0) : (a, b) => lastAt(b) - lastAt(a))
        if (view === 'inbox' && query === '') tagInBackground(threads.slice(0, PAGE_SIZE * wanted.length))

        const list: ThreadList = {
          threads,
          unread: loaded.reduce((sum, each) => sum + each.unread, 0),
          ...(loaded.some((each) => each.more) ? { more: true } : {}),
          ...(failed.length > 0 ? { problem: [...new Set(failed)].join(' ') } : {}),
        }
        return json(list)
      }),
    },

    '/api/contacts': { GET: api(async () => json({ contacts: contacts() })) },

    '/api/original': {
      GET: async (request) => {
        const url = new URL(request.url)
        try {
          check(request, 'page')
          const id = url.searchParams.get('id') ?? ''
          if (!originalPassFits(url.searchParams.get('pass') ?? '', url.searchParams.get('account') ?? '', id)) {
            throw new Refusal(LOCKED, 401)
          }
          const account = knownAccount(url.searchParams.get('account') ?? '')
          const message = url.searchParams.get('message') ?? ''
          if (!MAIL_ID.test(id) || !MAIL_ID.test(message)) throw new Refusal('Unknown message.', 400)
          const html = await mailbox.original(account, id, message)
          if (html === null) return originalPage('<p>This message has no original layout to show.</p>', false, 404)
          return originalPage(withoutMeta(html), url.searchParams.get('pictures') === '1')
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return originalPage(`<p>The original could not be loaded. ${escapeHtml(message)}</p>`, false, error instanceof Refusal ? error.status : 500)
        }
      },
    },

    '/api/attachment': {
      GET: api(async (_request, url) => {
        const account = knownAccount(url.searchParams.get('account') ?? '')
        const id = url.searchParams.get('id') ?? ''
        const message = url.searchParams.get('message') ?? ''
        const part = url.searchParams.get('part') ?? ''
        if (!MAIL_ID.test(id) || !MAIL_ID.test(message) || !PART_ID.test(part)) throw new Refusal('Unknown attachment.', 400)
        const file = await mailbox.attachment(account, id, message, part)
        if (!file) throw new Refusal('This attachment could not be found.', 404)
        return new Response(file.data as Uint8Array<ArrayBuffer>, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'X-Minimail-Type': mediaType(file.type ?? ''),
            'X-Minimail-Name': encodeURIComponent(file.name),
            'Content-Disposition': downloadAs(file.name),
            'Content-Security-Policy': "sandbox; default-src 'none'",
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store',
          },
        })
      }),
    },

    '/api/logo/:site': {
      GET: api(async (_request, url) => {
        if (!logoPassFits(url.searchParams.get('pass') ?? '')) throw new Refusal(LOCKED, 401)
        const found = await logo(decodeURIComponent(url.pathname.slice('/api/logo/'.length)).toLowerCase())
        if (!found) return new Response(null, { status: 404, headers: { 'Cache-Control': 'private, max-age=86400' } })
        return new Response(found.data as Uint8Array<ArrayBuffer>, {
          headers: {
            'Content-Type': found.type,
            'X-Content-Type-Options': 'nosniff',
            'Cache-Control': 'private, max-age=604800',
          },
        })
      }, 'page'),
    },

    '/api/threads/act': {
      POST: api(async (request) => {
        const fields = await body(request)
        const action = ACTIONS.find((candidate) => candidate === fields.action)
        if (!action) throw new Refusal('Unknown action.', 400)
        const account = knownAccount(text(fields, 'account'))
        await moveThread(mailbox, account, threadId(fields), action)
        watchSoon()
        return json({ ok: true })
      }),
    },

    '/api/snooze': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const until = fields.until
        if (typeof until !== 'number' || !Number.isInteger(until) || until <= Date.now() || until > Date.now() + LONGEST_SNOOZE_MS) {
          throw new Refusal('Pick a time within the next year.', 400)
        }
        const thread = await mailbox.thread(account, threadId(fields))
        if (!thread) throw new Refusal('Thread not found.', 404)
        if (thread.messages.length === 0) throw new Refusal('A draft on its own cannot be snoozed.', 400)
        if (thread.inSpam) throw new Refusal('Mail in Spam cannot be snoozed.', 400)
        if (thread.inInbox) await mailbox.act(account, thread.id, 'archive')
        snooze(account, thread, until)
        watchSoon()
        return json({ ok: true })
      }),
    },

    '/api/snooze/cancel': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const id = threadId(fields)
        unsnooze(account, id)
        if (fields.inbox === true) await mailbox.act(account, id, 'inbox')
        watchSoon()
        return json({ ok: true })
      }),
    },

    '/api/send': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const to = addressField(fields, 'to', 'To')
        if (to === '') throw new Refusal('Add someone to send this to.', 400)
        const drafted = draftId(fields)
        const mail = {
          to,
          cc: addressField(fields, 'cc', 'Cc'),
          bcc: addressField(fields, 'bcc', 'Bcc'),
          subject: text(fields, 'subject'),
          body: signed(account, text(fields, 'body')),
          files: outgoingFiles(fields),
        }
        await held(fields, () => mailbox.send(account, mail))
        knownContacts = null
        await dropDraft(account, drafted)
        return json({ ok: true })
      }),
    },

    '/api/reply': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const drafted = draftId(fields)
        const id = threadId(fields)
        const signedBody = signed(account, text(fields, 'body'))
        const target = { messageId: text(fields, 'messageId'), recipients: text(fields, 'recipients') }
        const files = outgoingFiles(fields)
        const people = replyPeople(fields)
        const thread = await held(fields, () => mailbox.reply(account, id, signedBody, target, files, people))
        knownContacts = null
        if (!drafted) return json(forPage(thread))
        await dropDraft(account, drafted)
        return json(forPage((await mailbox.thread(account, thread.id)) ?? thread))
      }),
    },

    '/api/held': {
      POST: api(async (request) => {
        const fields = await body(request)
        const id = text(fields, 'id')
        const ending = text(fields, 'ending')
        if (!HOLD_ID.test(id) || (ending !== 'undo' && ending !== 'now')) throw new Refusal('Unknown hold.', 400)
        return json({ undone: endHold(id, ending as HoldEnding) })
      }),
    },

    '/api/drafts': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const thread = fields.threadId === undefined ? undefined : text(fields, 'threadId')
        if (thread !== undefined && !MAIL_ID.test(thread)) throw new Refusal('Unknown thread.', 400)
        const id = draftId(fields)
        const saved = await mailbox.saveDraft(account, {
          ...(id ? { id } : {}),
          ...(thread ? { threadId: thread } : {}),
          to: draftField(fields, 'to'),
          cc: draftField(fields, 'cc'),
          bcc: draftField(fields, 'bcc'),
          subject: draftField(fields, 'subject').replace(/[\r\n]+/g, ' '),
          body: text(fields, 'body'),
          files: outgoingFiles(fields),
        })
        return json(saved)
      }),
    },

    '/api/drafts/delete': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const id = draftId(fields)
        if (!id) throw new Refusal('Unknown draft.', 400)
        await mailbox.deleteDraft(account, id)
        return json({ ok: true })
      }),
    },

    '/api/unsubscribe': {
      POST: api(async (request) => {
        const fields = await body(atMost(request, 16 * 1024))
        const via = UNSUBSCRIBE_VIA.find((candidate) => candidate === fields.via)
        if (!via) throw new Refusal('Unknown way to unsubscribe.', 400)
        const account = knownAccount(text(fields, 'account'))
        const id = threadId(fields)
        const done = await mailbox.unsubscribe(account, id, { via, to: text(fields, 'to') })
        if (done.via !== 'web') {
          const thread = await mailbox.thread(account, id).catch(() => null)
          const address = thread && unsubscribedAddress(thread)
          if (address) rememberUnsubscribe(account, address, Date.now())
        }
        const open = done.via === 'web' && fields.quiet !== true ? openOutside : null
        open?.(done.to)
        const result: Unsubscribed = { ...done, opened: open !== null }
        return json(result)
      }),
    },

    '/api/subscriptions': {
      GET: api(async (_request, url) => {
        const filter = url.searchParams.get('account') ?? 'all'
        const wanted = accounts().filter((account) => filter === 'all' || account.id === filter)
        const { done, failed: unreached } = await fromEach(wanted, (account) => mailbox.subscriptionMail(account))
        const subscriptions = done
          .flatMap(({ account, value }) => subscriptionsOf(account.id, value, unsubscribedFrom(account.id)))
          .toSorted(bySubscription)
        const failed = unreached.map(({ account, reason }) => `${account.label}: ${reason}`)
        const answer: Subscriptions = { subscriptions, ...(failed.length > 0 ? { problem: failed.join(' ') } : {}) }
        return json(answer)
      }),
    },

    '/api/ai/summary': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const id = threadId(fields)
        const thread = await mailbox.thread(account, id)
        if (!thread) throw new Refusal('Thread not found.', 404)
        const input = (thread.tag ? `<tag>${thread.tag}</tag>\n\n` : '') + transcript(thread)
        const stamp = new Bun.CryptoHasher('sha256').update(SUMMARY_SYSTEM).update(input).digest('hex') + ':'
        const saved = aiRow(account, id)?.summary
        if (saved?.startsWith(stamp)) return json({ text: saved.slice(stamp.length) })
        const summary = await summarize(input)
        if (!accounts().some((item) => item.id === account)) throw new Refusal('Account was disconnected.', 409)
        saveSummary(account, id, stamp + summary)
        return json({ text: summary })
      }),
    },

    '/api/ai/draft': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const thread = await mailbox.thread(account, threadId(fields))
        if (!thread) throw new Refusal('Thread not found.', 404)
        const name = signatureOf(account) === '' ? mailbox.ownerName(account) : null
        return json({ text: await draft(transcript(thread), text(fields, 'notes'), name) })
      }),
    },

    '/api/ai/grammar': {
      POST: api(async (request) => {
        const written = text(await body(atMost(request, 4 * MOST_GRAMMAR_CHARS + 1024)), 'text').trim()
        if (written === '') throw new Refusal('Write something first.', 400)
        if (written.length > MOST_GRAMMAR_CHARS) throw new Refusal('That is too long to check in one go.', 413)
        return json({ text: await fixGrammar(written) })
      }),
    },

    '/api/accounts/signature': {
      POST: api(async (request) => {
        const fields = await body(request)
        const id = knownAccount(text(fields, 'id'))
        const signature = cleanPlain(text(fields, 'signature')).slice(0, 2000)
        saveSignature(id, signature)
        return json(await state())
      }),
    },

    '/api/accounts/rename': {
      POST: api(async (request) => {
        const fields = await body(request)
        const label = text(fields, 'label').trim().slice(0, 24)
        if (label !== '') db.run('UPDATE accounts SET label = ? WHERE id = ?', [label, text(fields, 'id')])
        return json(await state())
      }),
    },

    '/api/accounts/remove': {
      POST: api(async (request) => {
        const id = knownAccount(text(await body(request), 'id'))
        const revoked = !DEMO && await revoke(id)
        let credentialsRemoved = true
        try {
          if (!DEMO) forget(id)
        } catch {
          credentialsRemoved = false
        }
        db.transaction(() => {
          db.run('DELETE FROM accounts WHERE id = ?', [id])
          db.run('DELETE FROM threads WHERE account = ?', [id])
          db.run('DELETE FROM ai WHERE account = ?', [id])
          forgetSnoozes(id)
          forgetUnsubscribes(id)
          forgetSignature(id)
        })()
        knownContacts = null
        return json({ app: await state(), revoked, credentialsRemoved })
      }),
    },

    '/api/auth/google': {
      GET: api((_request, url) =>
        json({ url: signInUrl(LOOPBACK.has(url.hostname) ? `http://127.0.0.1${url.port ? `:${url.port}` : ''}` : url.origin) }),
      ),
    },

    '/api/auth/google/callback': {
      GET: api(async (_request, url) => {
        const started = url.searchParams.get('state') ?? ''
        if (!signInStarted(started)) {
          return new Response(
            '<!doctype html><meta charset="utf-8"><title>Minimail</title>' +
              '<p style="font:15px/1.5 system-ui,sans-serif;margin:3em auto;max-width:28em">' +
              'This sign-in is not under way any more. Start again from Minimail’s settings.</p>',
            { status: 400, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
          )
        }
        try {
          const denied = url.searchParams.get('error')
          if (denied) {
            cancelSignIn(started)
            throw new Error(`Google sign-in was cancelled${/^[a-z_]{1,40}$/.test(denied) ? ` (${denied})` : ''}.`)
          }
          await finishSignIn(started, url.searchParams.get('code') ?? '')
          authError = undefined
        } catch (error) {
          authError = error instanceof Error ? error.message : String(error)
        }
        const shownInApp = [...signInListeners].map((listener) => listener()).includes(true)
        if (shownInApp) {
          return new Response(
            '<!doctype html><meta charset="utf-8"><title>Minimail</title>' +
              '<p style="font:15px/1.5 system-ui,sans-serif;margin:3em auto;max-width:28em">' +
              'Back to Minimail: the result is shown in its settings. You can close this tab.</p>',
            { headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' } },
          )
        }
        return Response.redirect(`${url.origin}/#settings`, 302)
      }, 'anyone'),
    },
  },
})

export const server = listen(HOST, PORT)

const holdOtherLoopback = (): void => {
  if (HOST !== '127.0.0.1') return
  const port = server.port ?? PORT
  try {
    listen('::1', port)
  } catch (error) {
    if (DEMO || (error as { code?: unknown }).code !== 'EADDRINUSE') return
    void server.stop(true)
    throw new Error(
      `Port ${port} is in use at [::1], the other address "localhost" stands for, by another program. ` +
        'Minimail will not start beside it: that program would get every visit to ' +
        `http://localhost:${port}. Quit it, or start Minimail on another port.`,
    )
  }
}
holdOtherLoopback()

const ADAPTER = ['mcpStdio.js', 'mcpStdio.ts'].map((name) => join(import.meta.dir, name)).find((path) => existsSync(path))

const agentCommand = (socket: string): { command: string; args: string[] } => ({
  command: process.execPath,
  args: [ADAPTER ?? join(import.meta.dir, 'mcpStdio.ts'), '--socket', socket],
})

let agentSocket: string | null = null

const listenForAgents = (): void => {
  const path = join(HOME, `agents-${server.port ?? PORT}.sock`)
  try {
    rmSync(path, { force: true })
    Bun.serve({ unix: path, maxRequestBodySize: 1024 * 1024, fetch: mcp({ mailbox, accounts }) })
    chmodSync(path, 0o600)
    agentSocket = path
  } catch (error) {
    console.error(`Agents cannot connect: ${error instanceof Error ? error.message : String(error)}`)
  }
}
listenForAgents()

const WAKE_EVERY_MS = 60_000
const wake = async (): Promise<void> => {
  if (await wakeSnoozes(mailbox, accounts().map((account) => account.id))) watchSoon()
}
void wake()
setInterval(() => void wake(), WAKE_EVERY_MS).unref()

const CALLS_EVERY_MINUTES = 10
setInterval(() => {
  const summary = callSummary(takeCallCounts(), CALLS_EVERY_MINUTES)
  if (!summary) return
  console.log(summary)
  try {
    keepCallLog(join(HOME, 'gmail-calls.log'), summary, new Date())
  } catch (error) {
    console.error(`Gmail call log not written: ${error instanceof Error ? error.message : String(error)}`)
  }
}, CALLS_EVERY_MINUTES * 60_000).unref()

export { mailOnHold, openTicket, sendHeldNow }

const SIGNAL_EXIT_CODES = { SIGINT: 130, SIGTERM: 143, SIGHUP: 129 } as const

if (!IN_APP && process.env.NODE_ENV === 'production') {
  for (const [signal, code] of Object.entries(SIGNAL_EXIT_CODES)) {
    process.once(signal, () => {
      if (mailOnHold()) console.log('Sending the mail still waiting to go before stopping.')
      void sendHeldNow().finally(() => process.exit(code))
    })
  }
}

const firstTicket = openTicket(365 * 24 * 60 * 60 * 1000)
console.log(
  `Minimail is running at ${server.url}` +
    (firstTicket === null ? ' (demo mail)' : `\nOpen it with this link, which works once: ${server.url}#key=${firstTicket}`),
)
