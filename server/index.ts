// The Minimail server: serves the interface and a small JSON API under /api.
// It listens on this computer only. There is no login, so anyone who can reach
// the port can read and send mail: see "Security" in the README.

import app from '../index.html'
import { modelText } from '../shared/links'
import {
  MAX_SEND_BYTES,
  TAGS,
  type Account,
  type AppState,
  type OpenIn,
  type Thread,
  type ThreadAction,
  type ThreadList,
  type View,
} from '../shared/types'
import { claudeStatus, confirmJunk, draft, SUMMARY_SYSTEM, summarize, tagThreads, type TagInput } from './claude'
import {
  DEMO,
  accountRows,
  aiRow,
  autoSpamEnabled,
  db,
  forgetSignature,
  kv,
  saveSignature,
  saveSummary,
  saveTag,
  signatureOf,
  signed,
  tagMailEnabled,
  toAccount,
} from './db'
import { demoAccounts, demoMailbox } from './demo'
import { gmailbox, PART_ID } from './gmail'
import { logo } from './logos'
import { agentKey, agentsEnabled, mcp, setAgentsEnabled } from './mcp'
import { cancelSignIn, finishSignIn, forget, googleClient, revoke, signInStarted, signInUrl } from './google'
import { holdsKey, logoPass, logoPassFits, openTicket, originalPass, originalPassFits, redeem, renewKey } from './lock'
import { ReplyChanged, type FileToSend, type Mailbox } from './mailbox'
import { CLIENT_SECRET, moveOldSecrets, secrets } from './secrets'
import { cleanPlain, mediaType, quoted, recipients, savedName, withoutMeta } from './text'

const PORT = Number(process.env.PORT ?? 8787)
const HOST = process.env.MINIMAIL_HOST ?? '127.0.0.1'

// Minimail has no login. On any address but this computer's own, everyone on
// the network could read and send your mail, so that takes a second, explicit switch.
const LOOPBACK = new Set(['127.0.0.1', 'localhost', '::1'])
if (!LOOPBACK.has(HOST) && process.env.MINIMAIL_ALLOW_NETWORK !== '1') {
  console.error(
    `Minimail will not listen on ${HOST}: it has no login, so anyone who can reach that address could read and send your mail.\n` +
      'If the network is private to you (for example a VPN between your own devices), set MINIMAIL_ALLOW_NETWORK=1 as well.',
  )
  process.exit(1)
}

const mailbox: Mailbox = DEMO ? demoMailbox : gmailbox
const accounts = (): Account[] =>
  DEMO ? demoAccounts.map((account) => ({ ...account, signature: signatureOf(account.id) })) : accountRows().map(toAccount)

moveOldSecrets()

let authError: string | undefined
let aiError: string | undefined

/**
 * The Mac app (desktop/main.ts) runs this server in its own process. Google
 * will not sign in inside an app's web view, so the app sends the sign-in to
 * the default browser and listens here to bring its own window back after it.
 */
const signInListeners = new Set<() => boolean>()
/**
 * The listener returns true when it showed the result in the app's own window,
 * so the browser tab that carried the sign-in can say so. False lets the tab
 * show the result itself, as it does when Minimail opens in the browser.
 */
export const onSignInFinished = (listener: () => boolean): void => {
  signInListeners.add(listener)
}

/** Set by desktop/main.ts: only the Mac app can choose where Minimail opens. */
const IN_APP = process.env.MINIMAIL_APP === '1'

/** Where the Mac app shows Minimail: its own window, or a tab in the default browser. */
export const openIn = (): OpenIn => (kv.get('open_in') === 'browser' ? 'browser' : 'window')

const openInListeners = new Set<(place: OpenIn) => void>()
/** The setting can change from any page, so the app listens here to move Minimail there. */
export const onOpenInChanged = (listener: (place: OpenIn) => void): void => {
  openInListeners.add(listener)
}

/** What only the Mac app can change, handed to the server by desktop/main.ts. */
export interface AppControls {
  readonly startsAtLogin: () => boolean
  readonly setStartsAtLogin: (on: boolean) => void
}
let appControls: AppControls | null = null
export const connectApp = (controls: AppControls): void => {
  appControls = controls
}

// --- Requests ---------------------------------------------------------------

class Refusal extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message)
  }
}

// Answers hold mail. `no-store` keeps the browser from writing them to its disk
// cache, and `nosniff` from ever treating one as a page or a script.
const json = (body: unknown, status = 200): Response =>
  Response.json(body, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } })

const ALLOWED_HOSTS = new Set([
  'localhost',
  '127.0.0.1',
  '[::1]',
  ...(process.env.MINIMAIL_HOSTS?.split(',').map((host) => host.trim()) ?? []),
])

/**
 * Other pages open in the same browser must not be able to read mail from, or
 * send mail through, this server. That includes pages served by other programs
 * on this computer (another port of localhost is "same-site", not same-origin).
 * Four checks keep them out: the Host header must be one we serve (stops DNS
 * rebinding); the browser must say the request comes from Minimail's own page
 * (not another page, and not the address bar: a link opened from another
 * program arrives as the address bar, and so does wherever it redirects); an
 * Origin header, when sent, must be our own; and anything that changes state
 * must be JSON (which browsers refuse to send to another origin without
 * permission).
 *
 * Programs that are not browsers send none of those headers, so a fifth check
 * is for them: the request must carry the key (see lock.ts).
 *
 * `access` says who may ask: 'key' is the rule; 'page' is for the few things
 * Minimail's own page needs before it has the key, or cannot send it with;
 * 'anyone' is the one address Google sends the browser back to.
 */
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
  // The type itself must be JSON, not merely mention it: a browser will send
  // "text/plain; x=application/json" to another origin without asking first.
  const type = (request.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase()
  if (request.method !== 'GET' && type !== 'application/json') throw new Refusal('Send JSON.', 415)
}

/**
 * A thread as the interface gets it: with the passes its frame and its
 * pictures need, to show the original of a message and a sender's logo (see
 * lock.ts).
 */
const forPage = (thread: Thread): Thread => {
  const original = thread.messages.some((message) => message.html) ? originalPass(thread.account, thread.id) : undefined
  const logos = thread.messages.some((message) => message.logo) ? logoPass() : undefined
  return { ...thread, ...(original ? { originalPass: original } : {}), ...(logos ? { logoPass: logos } : {}) }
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

/**
 * The most one request may carry: a message with all the files Gmail will
 * send, in base64 (a third larger than the files), and the JSON around them.
 */
const MAX_BODY_BYTES = Math.ceil((MAX_SEND_BYTES * 4) / 3) + 1024 * 1024

/**
 * Refuse a body that says it is larger than `most`, or does not say. For the
 * one body that is read before the key is checked, which anyone on this
 * computer can send.
 */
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

/**
 * Thread ids are placed in Gmail API addresses, so they must look like ids:
 * "../messages/abc/trash?" would otherwise reach a different Gmail endpoint.
 */
const threadId = (fields: Record<string, unknown>): string => {
  const id = text(fields, 'id')
  if (!MAIL_ID.test(id)) throw new Refusal('Unknown thread.', 400)
  return id
}

const MAIL_ID = /^[A-Za-z0-9_-]{1,64}$/

const MAX_FILES = 50

/**
 * Files to attach, from the `files` field: a name, a type and the bytes in
 * base64 for each. Names and types are made safe to put in a header, and the
 * whole is held to what Gmail will send.
 */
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

// --- The original of a message ------------------------------------------------

/**
 * Mail is shown as plain text. On request, one message can be shown the way
 * its sender laid it out, and that is a web page written by a stranger. These
 * rules are sent with it, so they hold wherever it is opened: no scripts, no
 * forms, no access to Minimail (it is treated as a foreign site), and no fonts
 * or styles from the network. Pictures the message carries inside itself are
 * shown. Pictures kept elsewhere load, over https, only when `pictures` is
 * asked for: fetching one tells the sender that, when and from where the
 * message was opened.
 */
const originalRules = (pictures: boolean): string =>
  [
    'sandbox allow-popups allow-popups-to-escape-sandbox',
    "default-src 'none'",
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
      // Links open in a new tab; the frame itself never leaves Minimail.
      '<base target="_blank">' +
      '<style>html{background:#fff;color:#000;font:14px/1.5 system-ui,sans-serif}' +
      'body{margin:0;overflow-wrap:anywhere}img{max-width:100%;height:auto}</style></head><body>' +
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

/**
 * A Content-Disposition that saves a file under its own name. The plain
 * `filename` is for browsers that only read ASCII; `filename*` carries the
 * real name, percent-encoded so nothing in it can end the header early.
 */
const downloadAs = (name: string): string => {
  const ascii = name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_')
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)}`
}

const knownAccount = (id: string): string => {
  if (!accounts().some((account) => account.id === id)) throw new Refusal('Unknown account.', 400)
  return id
}

// --- AI ---------------------------------------------------------------------

/**
 * A sender as the model should see them: the name they chose, the address they
 * wrote from, and whether Gmail could confirm it. A name alone ("Your Bank")
 * would fool a model as easily as a person.
 */
const sender = (message: Thread['messages'][number]): string =>
  [
    message.from,
    message.address && message.address !== message.from ? `<${message.address}>` : '',
    !message.mine && message.authentication !== 'pass' ? '(sender authentication: ' + (message.authentication ?? 'unknown') + ')' : '',
  ]
    .filter((part) => part !== '')
    .join(' ')

/** A thread as plain text, for the model to read. */
const transcript = (thread: Thread): string =>
  [
    `Subject: ${thread.subject}`,
    ...thread.messages.map(
      (message) =>
        // "Sent by: you" sits on its own line, not in the From name, so a
        // stranger cannot claim it by choosing a display name.
        // The text itself is quoted (see `quoted`), so nothing written in it can
        // pass for one of these lines, or for the start of another message.
        `From: ${sender(message).replace(/[\r\n]+/g, ' ')}${message.mine ? '\nSent by: you' : ''}\nDate: ${new Date(message.at).toISOString()}\n\n${quoted(modelText(message.body))}`,
    ),
  ].join('\n\n---\n\n')

const BATCH = 10
const RETRY_AFTER_MS = 5 * 60 * 1000
const tagging = new Set<string>()
let pausedUntil = 0
let taggingGeneration = 0

/**
 * Ask Claude to tag inbox threads that have no tag yet. Runs in the
 * background; the interface picks the tags up the next time it refreshes.
 */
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
            // Short ids are cheaper and harder for the model to mangle.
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
          // Only ever auto-file mail you have not opened yet. The batch verdict is
          // not enough to move mail: one message in a batch could be written to
          // talk the model into calling another one junk. So each candidate is
          // judged again on its own, where no other message can speak.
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

// --- Routes -----------------------------------------------------------------

const VIEWS: readonly View[] = ['inbox', 'spam', 'sent']
const ACTIONS: readonly ThreadAction[] = ['archive', 'spam', 'inbox', 'read', 'unread']

const lastAt = (thread: Thread): number => thread.messages[thread.messages.length - 1]?.at ?? 0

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
      agents: agentsEnabled(),
      ...(agentsEnabled() ? { agentKey: agentKey() ?? '' } : {}),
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
  maxRequestBodySize: MAX_BODY_BYTES,
  routes: {
    '/': app,

    '/api/state': { GET: api(async () => json(await state())) },

    // The page trades the ticket from the link that opened it for the key (see lock.ts).
    '/api/unlock': {
      POST: api(async (request) => {
        // A ticket is 32 characters. Nothing longer is read from someone who has no key yet.
        const key = redeem(text(await body(atMost(request, 1024)), 'ticket'))
        if (key === null) throw new Refusal('This link was used already, or is too old.', 403)
        return json({ key })
      }, 'page'),
    },

    // A new key, for the page that asks; every other browser and window is locked (see lock.ts).
    '/api/key/renew': { POST: api(() => json({ key: renewKey() })) },

    // For Claude Code, Codex and other agents on this Mac. See mcp.ts.
    '/mcp': mcp({ mailbox, accounts, knownHost: (host) => ALLOWED_HOSTS.has(host) }),

    '/api/settings': {
      PUT: api(async (request) => {
        const fields = await body(request)
        if (typeof fields.tagMail === 'boolean' && fields.tagMail !== tagMailEnabled()) taggingGeneration++
        if (typeof fields.autoSpam === 'boolean' && fields.autoSpam !== kv.flag('auto_spam', false)) taggingGeneration++
        if (typeof fields.tagMail === 'boolean') kv.set('tag_mail', fields.tagMail ? '1' : '0')
        if (typeof fields.autoSpam === 'boolean') kv.set('auto_spam', fields.autoSpam ? '1' : '0')
        if (typeof fields.agents === 'boolean') setAgentsEnabled(fields.agents)
        if (appControls && typeof fields.startAtLogin === 'boolean') appControls.setStartsAtLogin(fields.startAtLogin)
        const place = fields.openIn
        if (IN_APP && (place === 'window' || place === 'browser') && place !== openIn()) {
          kv.set('open_in', place)
          // After the answer goes out, so the page that asked hears back before its window may close.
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
        const view = VIEWS.find((candidate) => candidate === url.searchParams.get('view')) ?? 'inbox'
        const filter = url.searchParams.get('account') ?? 'all'
        const query = (url.searchParams.get('q') ?? '').trim()
        const wanted = accounts().filter((account) => filter === 'all' || account.id === filter)
        const results = await Promise.allSettled(wanted.map((account) => mailbox.list(account.id, view, query)))

        const loaded = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []))
        const failed = results.flatMap((result, index) =>
          result.status === 'rejected'
            ? [`${wanted[index]?.label}: ${result.reason instanceof Error ? result.reason.message : result.reason}`]
            : [],
        )
        // A list can load and still report that some of its threads could not be read.
        failed.push(...loaded.flatMap((list) => (list.problem ? [list.problem] : [])))
        const threads = loaded.flatMap((list) => list.threads).toSorted((a, b) => lastAt(b) - lastAt(a))
        if (view === 'inbox' && query === '') tagInBackground(threads)

        const list: ThreadList = {
          threads: threads.map(forPage),
          unread: loaded.reduce((sum, each) => sum + each.unread, 0),
          ...(failed.length > 0 ? { problem: failed.join(' ') } : {}),
        }
        return json(list)
      }),
    },

    // One message as its sender laid it out, for the frame in the reader. A
    // frame's address cannot carry the key, so it carries the thread's pass.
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
          // A page may carry its own rules in <meta> tags (refresh, encoding). Ours are the only ones.
          return originalPage(withoutMeta(html), url.searchParams.get('pictures') === '1')
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return originalPage(`<p>The original could not be loaded. ${escapeHtml(message)}</p>`, false, error instanceof Refusal ? error.status : 500)
        }
      },
    },

    // One attachment, as a download. The file was written by a stranger and is
    // served from Minimail's own address, so the browser must never show it as
    // a page: a web page attachment shown here could call this API. It is always
    // a download of unknown type, and the sandbox rule holds even if it is opened.
    '/api/attachment': {
      GET: api(async (_request, url) => {
        const account = knownAccount(url.searchParams.get('account') ?? '')
        const id = url.searchParams.get('id') ?? ''
        const message = url.searchParams.get('message') ?? ''
        const part = url.searchParams.get('part') ?? ''
        if (!MAIL_ID.test(id) || !MAIL_ID.test(message) || !PART_ID.test(part)) throw new Refusal('Unknown attachment.', 400)
        const file = await mailbox.attachment(account, id, message, part)
        if (!file) throw new Refusal('This attachment could not be found.', 404)
        // The cast only narrows the buffer type; the bytes are sent as they are.
        return new Response(file.data as Uint8Array<ArrayBuffer>, {
          headers: {
            'Content-Type': 'application/octet-stream',
            'Content-Disposition': downloadAs(file.name),
            'Content-Security-Policy': "sandbox; default-src 'none'",
            'X-Content-Type-Options': 'nosniff',
            'Referrer-Policy': 'no-referrer',
            'Cache-Control': 'no-store',
          },
        })
      }),
    },

    // A sender's logo, by site name. See logos.ts for when one is shown. A
    // picture's address cannot carry the key, so it carries the pass for logos:
    // without it, any program on this computer could have this server fetch and
    // keep a picture for every site name it can think of.
    '/api/logo/:site': {
      GET: api(async (_request, url) => {
        if (!logoPassFits(url.searchParams.get('pass') ?? '')) throw new Refusal(LOCKED, 401)
        const found = await logo(decodeURIComponent(url.pathname.slice('/api/logo/'.length)).toLowerCase())
        if (!found) return new Response(null, { status: 404, headers: { 'Cache-Control': 'private, max-age=86400' } })
        // The cast only narrows the buffer type; the bytes are sent as they are.
        return new Response(found.data as Uint8Array<ArrayBuffer>, {
          headers: {
            'Content-Type': found.type,
            'X-Content-Type-Options': 'nosniff',
            // A logo is not mail: the browser may keep it.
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
        await mailbox.act(knownAccount(text(fields, 'account')), threadId(fields), action)
        return json({ ok: true })
      }),
    },

    '/api/send': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const optional = (name: string): string => (fields[name] === undefined ? '' : text(fields, name))
        const field = (name: string, label: string): string => {
          try {
            return recipients(optional(name), label)
          } catch (error) {
            throw new Refusal(error instanceof Error ? error.message : String(error), 400)
          }
        }
        const to = field('to', 'To')
        if (to === '') throw new Refusal('Add someone to send this to.', 400)
        await mailbox.send(account, {
          to,
          cc: field('cc', 'Cc'),
          bcc: field('bcc', 'Bcc'),
          subject: text(fields, 'subject'),
          body: signed(account, text(fields, 'body')),
          files: outgoingFiles(fields),
        })
        return json({ ok: true })
      }),
    },

    '/api/reply': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const thread = await mailbox.reply(
          account,
          threadId(fields),
          signed(account, text(fields, 'body')),
          { messageId: text(fields, 'messageId'), recipients: text(fields, 'recipients') },
          outgoingFiles(fields),
        )
        return json(forPage(thread))
      }),
    },

    '/api/ai/summary': {
      POST: api(async (request) => {
        const fields = await body(request)
        const account = knownAccount(text(fields, 'account'))
        const id = threadId(fields)
        const thread = await mailbox.thread(account, id)
        if (!thread) throw new Refusal('Thread not found.', 404)
        // The tag goes in as a hint for which shape to use (newsletter or not).
        // Tagging can be off, so the prompt also works without it.
        const input = (thread.tag ? `<tag>${thread.tag}</tag>\n\n` : '') + transcript(thread)
        // The prompt is part of the stamp, so changing it retires old summaries.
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
        // With a signature, the draft is not signed again by name.
        const name = signatureOf(account) === '' ? mailbox.ownerName(account) : null
        return json({ text: await draft(transcript(thread), text(fields, 'notes'), name) })
      }),
    },

    '/api/accounts/signature': {
      POST: api(async (request) => {
        const fields = await body(request)
        const id = knownAccount(text(fields, 'id'))
        // Lines and words only: no control characters, nothing that could hide.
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
          forgetSignature(id)
        })()
        return json({ app: await state(), revoked, credentialsRemoved })
      }),
    },

    '/api/auth/google': {
      // Google is asked to come back to 127.0.0.1 by number, as the rules for
      // desktop apps advise (RFC 8252): the name "localhost" can be made to
      // point somewhere else, the number cannot. The page asks for the address
      // and goes there itself: a plain link to this route could not carry the key.
      GET: api((_request, url) =>
        json({ url: signInUrl(LOOPBACK.has(url.hostname) ? `http://127.0.0.1${url.port ? `:${url.port}` : ''}` : url.origin) }),
      ),
    },

    // Google sends the browser back here, so this one request is cross-site by
    // design. The random `state` value proves the sign-in was started by us.
    '/api/auth/google/callback': {
      GET: api(async (_request, url) => {
        // Any page can send a browser here. Without the state of a sign-in that
        // is under way, nothing changes: no error in Settings, no window brought
        // forward.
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
          // Anyone can open this address with any text in it, so only a plain
          // error code from Google is ever repeated on screen.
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
        // Every listener runs; any one of them may have shown the result.
        const shownInApp = [...signInListeners].map((listener) => listener()).includes(true)
        if (shownInApp) {
          // The browser tab only carried the sign-in; the result shows in the app.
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

/**
 * "localhost" names two addresses, 127.0.0.1 and ::1, and browsers try ::1
 * first. Minimail listens at 127.0.0.1. Left free, ::1 on the same port could
 * be taken by another program, even another user's, and every visit to
 * http://localhost:<port> would go to it: the link with the ticket, and with
 * it the key. So Minimail listens there too.
 *
 * If another program already has it, Minimail does not start beside it with
 * real mail. Where the computer has no ::1 at all, nobody else can listen
 * there either, and demo mail has no key to lose.
 */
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

/** The Mac app asks for a ticket each time it opens Minimail in a window or a tab. */
export { openTicket }

// Started from a terminal, this link is how the browser gets the key. It works
// once, and until then for as long as the server runs.
const firstTicket = openTicket(365 * 24 * 60 * 60 * 1000)
console.log(
  `Minimail is running at ${server.url}` +
    (firstTicket === null ? ' (demo mail)' : `\nOpen it with this link, which works once: ${server.url}#key=${firstTicket}`),
)
