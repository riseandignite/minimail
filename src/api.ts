// Every call the interface makes to the Minimail server.

import { displayedReplyTarget } from '../shared/types'
import type { Draft } from './store'
import type { AccountRemoval, AppState, Attachment, OpenIn, OutgoingFile, Thread, ThreadAction, ThreadList, View } from '../shared/types'

export class ChangedReply extends Error {
  constructor(message: string, readonly thread: Thread) { super(message) }
}

/** The server would not answer: this browser does not hold the key (see server/lock.ts). */
export class Locked extends Error {}

// --- The key ---------------------------------------------------------------------

// The server answers only requests that carry its key. The page gets the key
// from the link that opened it ("/#key=<ticket>", a ticket that works once) and
// keeps it in the browser's storage for this address. Demo mail needs no key.
const KEY_STORE = 'minimail:key'
const STORES = [() => localStorage, () => sessionStorage]

const storedKey = (): string | null => {
  for (const store of STORES) {
    try {
      const found = store().getItem(KEY_STORE)
      if (found) return found
    } catch {
      // A private window may refuse storage; try the next place.
    }
  }
  return null
}

const storeKey = (value: string | null): void => {
  for (const store of STORES) {
    try {
      if (value === null) store().removeItem(KEY_STORE)
      else store().setItem(KEY_STORE, value)
    } catch {
      // Without storage the key lasts until the page closes.
    }
  }
}

let key = storedKey()

const withKey = (init: RequestInit = {}): RequestInit =>
  key === null ? init : { ...init, headers: { ...init.headers, 'X-Minimail-Key': key } }

/**
 * Take the ticket out of the page's address, if it has one, and trade it for
 * the key. The ticket leaves the address at once, used or not, so it is not
 * left in a bookmark, and "#settings&key=..." is "#settings" again. True when
 * this gave the page a key it did not have.
 */
export const unlock = async (): Promise<boolean> => {
  const parts = location.hash.slice(1).split('&')
  const ticket = parts.find((part) => part.startsWith('key='))?.slice('key='.length)
  if (ticket === undefined) return false
  const rest = parts.filter((part) => !part.startsWith('key=')).join('&')
  history.replaceState(history.state, '', location.pathname + location.search + (rest === '' ? '' : `#${rest}`))
  try {
    const response = await fetch('/api/unlock', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ticket }),
    })
    const data = (await response.json()) as { key?: string }
    if (response.ok && typeof data.key === 'string') {
      const fresh = data.key !== key
      key = data.key
      storeKey(key)
      return fresh
    }
  } catch {
    // A ticket that does not work leaves the key this browser already had, if any.
  }
  return false
}

const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(path, withKey(init))
  const data = (await response.json().catch(() => ({}))) as T & { error?: string; thread?: Thread }
  if (response.status === 401) throw new Locked(data.error ?? 'Minimail is locked in this browser.')
  if (response.status === 409 && data.thread) throw new ChangedReply(data.error ?? 'Review the changed recipients.', data.thread)
  if (!response.ok) throw new Error(data.error ?? `The server said ${response.status}.`)
  return data
}

const send = <T>(path: string, body: unknown, method = 'POST'): Promise<T> =>
  call<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export interface SettingsChange {
  readonly tagMail?: boolean
  readonly autoSpam?: boolean
  readonly agents?: boolean
  readonly openIn?: OpenIn
  readonly startAtLogin?: boolean
  readonly googleClientId?: string
  readonly googleClientSecret?: string
}

export const api = {
  state: () => call<AppState>('/api/state'),
  saveSettings: (change: SettingsChange) => send<AppState>('/api/settings', change, 'PUT'),
  threads: (view: View, account: string, query: string) =>
    call<ThreadList>(`/api/threads?${new URLSearchParams({ view, account, q: query })}`),
  act: (account: string, id: string, action: ThreadAction) =>
    send<{ ok: true }>('/api/threads/act', { account, id, action }),
  send: (mail: Draft) =>
    send<{ ok: true }>('/api/send', {
      account: mail.account,
      to: mail.to.trim(),
      cc: mail.cc.trim(),
      bcc: mail.bcc.trim(),
      subject: mail.subject.trim(),
      body: mail.body,
      files: mail.files,
    }),
  reply: (thread: Thread, body: string, files: readonly OutgoingFile[]) =>
    send<Thread>('/api/reply', { account: thread.account, id: thread.id, body, files, ...displayedReplyTarget(thread) }),
  summary: (account: string, id: string) => send<{ text: string }>('/api/ai/summary', { account, id }),
  /** Address of one message as its sender laid it out, for the frame in the reader. */
  /**
   * A frame's address cannot carry the key, so it carries the thread's pass.
   * `pictures` also lets the message load pictures it keeps elsewhere, which
   * tells its sender that it was opened.
   */
  originalUrl: (thread: Thread, message: string, pictures: boolean): string =>
    `/api/original?${new URLSearchParams({
      account: thread.account,
      id: thread.id,
      message,
      ...(thread.originalPass ? { pass: thread.originalPass } : {}),
      ...(pictures ? { pictures: '1' } : {}),
    })}`,
  /**
   * Address of a sender's logo, or undefined for a sender without one. Like a
   * frame's, a picture's address cannot carry the key, so it carries a pass.
   */
  logoUrl: (thread: Thread, site: string | undefined): string | undefined =>
    site === undefined
      ? undefined
      : `/api/logo/${site}${thread.logoPass ? `?${new URLSearchParams({ pass: thread.logoPass })}` : ''}`,
  /**
   * Trade this page's key for a new one. Every other browser and window that
   * held the old key is locked until Minimail is opened in it again.
   */
  renewKey: async (): Promise<void> => {
    const fresh = (await send<{ key: string | null }>('/api/key/renew', {})).key
    if (fresh === null) return
    key = fresh
    storeKey(key)
  },
  /** Where to send the browser to connect a Gmail account. */
  signInUrl: () => call<{ url: string }>('/api/auth/google'),
  /**
   * Save one attachment to the computer. It is fetched first, so a failure can
   * be shown here, then handed to the browser as a download, never opened as a page.
   */
  saveAttachment: async (account: string, id: string, message: string, attachment: Attachment): Promise<void> => {
    const response = await fetch(`/api/attachment?${new URLSearchParams({ account, id, message, part: attachment.part })}`, withKey())
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string }
      throw new Error(data.error ?? `The server said ${response.status}.`)
    }
    const url = URL.createObjectURL(await response.blob())
    const link = document.createElement('a')
    link.href = url
    link.download = attachment.name
    link.click()
    // Give the browser a moment to start the download before letting go of the bytes.
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  },
  draft: (account: string, id: string, notes: string) =>
    send<{ text: string }>('/api/ai/draft', { account, id, notes }),
  saveSignature: (id: string, signature: string) => send<AppState>('/api/accounts/signature', { id, signature }),
  renameAccount: (id: string, label: string) => send<AppState>('/api/accounts/rename', { id, label }),
  removeAccount: (id: string) => send<AccountRemoval>('/api/accounts/remove', { id }),
}

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
