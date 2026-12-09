import { displayedReplyTarget, PAGE_SIZE } from '../shared/types'
import type { DraftFields } from './drafts'
import type { AccountRemoval, AppState, Attachment, Contact, OpenIn, OutgoingFile, SavedDraft, Subscriptions, Thread, ThreadAction, ThreadList, Unsubscribe, Unsubscribed, View } from '../shared/types'

export interface Recipients {
  readonly to: string
  readonly cc: string
}

export class ChangedReply extends Error {
  constructor(message: string, readonly thread: Thread) { super(message) }
}

export class Locked extends Error {}

export class Undone extends Error {}

export interface Hold {
  readonly id: string
  readonly ms: number
}

const KEY_STORE = 'minimail:key'
const STORES = [() => localStorage, () => sessionStorage]

const storedKey = (): string | null => {
  for (const store of STORES) {
    try {
      const found = store().getItem(KEY_STORE)
      if (found) return found
    } catch {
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
    }
  }
}

let key = storedKey()

const withKey = (init: RequestInit = {}): RequestInit =>
  key === null ? init : { ...init, headers: { ...init.headers, 'X-Minimail-Key': key } }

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
  }
  return false
}

const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(path, withKey(init))
  const data = (await response.json().catch(() => ({}))) as T & { error?: string; thread?: Thread }
  if (response.status === 401) throw new Locked(data.error ?? 'Minimail is locked in this browser.')
  if (response.status === 409 && data.thread) throw new ChangedReply(data.error ?? 'Review the changed recipients.', data.thread)
  if (response.status === 410) throw new Undone(data.error ?? 'Not sent.')
  if (!response.ok) throw new Error(data.error ?? `The server said ${response.status}.`)
  return data
}

const send = <T>(path: string, body: unknown, method = 'POST'): Promise<T> =>
  call<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export interface SettingsChange {
  readonly tagMail?: boolean
  readonly autoSpam?: boolean
  readonly pictures?: boolean
  readonly agents?: boolean
  readonly openIn?: OpenIn
  readonly startAtLogin?: boolean
  readonly googleClientId?: string
  readonly googleClientSecret?: string
}

export const api = {
  state: () => call<AppState>('/api/state'),
  saveSettings: (change: SettingsChange) => send<AppState>('/api/settings', change, 'PUT'),
  threads: (view: View, account: string, query: string, limit = PAGE_SIZE) =>
    call<ThreadList>(`/api/threads?${new URLSearchParams({ view, account, q: query, limit: String(limit) })}`),
  contacts: () => call<{ contacts: Contact[] }>('/api/contacts'),
  snooze: (account: string, id: string, until: number) => send<{ ok: true }>('/api/snooze', { account, id, until }),
  cancelSnooze: (account: string, id: string, inbox: boolean) => send<{ ok: true }>('/api/snooze/cancel', { account, id, inbox }),
  act: (account: string, id: string, action: ThreadAction) =>
    send<{ ok: true }>('/api/threads/act', { account, id, action }),
  send: (mail: DraftFields, hold: Hold, draftId?: string) =>
    send<{ ok: true }>('/api/send', {
      hold,
      account: mail.account,
      to: mail.to.trim(),
      cc: mail.cc.trim(),
      bcc: mail.bcc.trim(),
      subject: mail.subject.trim(),
      body: mail.body,
      files: mail.files,
      ...(draftId ? { draftId } : {}),
    }),
  reply: (thread: Thread, body: string, files: readonly OutgoingFile[], people: Recipients, hold: Hold, draftId?: string) =>
    send<Thread>('/api/reply', {
      hold,
      account: thread.account,
      id: thread.id,
      body,
      files,
      to: people.to.trim(),
      cc: people.cc.trim(),
      ...(draftId ? { draftId } : {}),
      ...displayedReplyTarget(thread),
    }),
  endHold: (id: string, ending: 'undo' | 'now') => send<{ undone: boolean }>('/api/held', { id, ending }),
  saveDraft: (draft: DraftFields, draftId?: string) =>
    send<SavedDraft>('/api/drafts', {
      account: draft.account,
      ...(draft.threadId ? { threadId: draft.threadId } : {}),
      ...(draftId ? { draftId } : {}),
      to: draft.to,
      cc: draft.cc,
      bcc: draft.bcc,
      subject: draft.subject,
      body: draft.body,
      files: draft.files,
    }),
  deleteDraft: (account: string, draftId: string) => send<{ ok: true }>('/api/drafts/delete', { account, draftId }),
  fetchAttachment: async (account: string, id: string, message: string, attachment: Attachment): Promise<OutgoingFile> => {
    const response = await fetch(`/api/attachment?${new URLSearchParams({ account, id, message, part: attachment.part })}`, withKey())
    if (!response.ok) {
      const data = (await response.json().catch(() => ({}))) as { error?: string }
      throw new Error(data.error ?? `The server said ${response.status}.`)
    }
    const bytes = new Uint8Array(await response.arrayBuffer())
    let binary = ''
    for (let start = 0; start < bytes.length; start += 0x8000) binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000))
    const named = response.headers.get('X-Minimail-Name')
    return {
      name: named ? decodeURIComponent(named) : attachment.name,
      type: response.headers.get('X-Minimail-Type') ?? 'application/octet-stream',
      size: bytes.length,
      data: btoa(binary),
    }
  },
  unsubscribe: (thread: Pick<Thread, 'account' | 'id'>, how: Unsubscribe, quiet = false) =>
    send<Unsubscribed>('/api/unsubscribe', { account: thread.account, id: thread.id, via: how.via, to: how.to, ...(quiet ? { quiet: true } : {}) }),
  subscriptions: (account: string) => call<Subscriptions>(`/api/subscriptions?${new URLSearchParams({ account })}`),
  summary: (account: string, id: string) => send<{ text: string }>('/api/ai/summary', { account, id }),
  originalUrl: (thread: Thread, message: string, pictures: boolean): string =>
    `/api/original?${new URLSearchParams({
      account: thread.account,
      id: thread.id,
      message,
      ...(thread.originalPass ? { pass: thread.originalPass } : {}),
      ...(pictures ? { pictures: '1' } : {}),
    })}`,
  logoUrl: (thread: Thread, site: string | undefined): string | undefined =>
    site === undefined
      ? undefined
      : `/api/logo/${site}${thread.logoPass ? `?${new URLSearchParams({ pass: thread.logoPass })}` : ''}`,
  signInUrl: () => call<{ url: string }>('/api/auth/google'),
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
    setTimeout(() => URL.revokeObjectURL(url), 60_000)
  },
  draft: (account: string, id: string, notes: string) =>
    send<{ text: string }>('/api/ai/draft', { account, id, notes }),
  grammar: (text: string) => send<{ text: string }>('/api/ai/grammar', { text }),
  saveSignature: (id: string, signature: string) => send<AppState>('/api/accounts/signature', { id, signature }),
  renameAccount: (id: string, label: string) => send<AppState>('/api/accounts/rename', { id, label }),
  removeAccount: (id: string) => send<AccountRemoval>('/api/accounts/remove', { id }),
}

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
