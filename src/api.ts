// Every call the interface makes to the Minimail server.

import { displayedReplyTarget } from '../shared/types'
import type { AccountRemoval, AppState, Thread, ThreadAction, ThreadList, View } from '../shared/types'

export class ChangedReply extends Error {
  constructor(message: string, readonly thread: Thread) { super(message) }
}

const call = async <T>(path: string, init?: RequestInit): Promise<T> => {
  const response = await fetch(path, init)
  const data = (await response.json().catch(() => ({}))) as T & { error?: string; thread?: Thread }
  if (response.status === 409 && data.thread) throw new ChangedReply(data.error ?? 'Review the changed recipients.', data.thread)
  if (!response.ok) throw new Error(data.error ?? `The server said ${response.status}.`)
  return data
}

const send = <T>(path: string, body: unknown, method = 'POST'): Promise<T> =>
  call<T>(path, { method, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })

export interface SettingsChange {
  readonly tagMail?: boolean
  readonly autoSpam?: boolean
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
  send: (account: string, to: string, subject: string, body: string) =>
    send<{ ok: true }>('/api/send', { account, to, subject, body }),
  reply: (thread: Thread, body: string) =>
    send<Thread>('/api/reply', { account: thread.account, id: thread.id, body, ...displayedReplyTarget(thread) }),
  summary: (account: string, id: string) => send<{ text: string }>('/api/ai/summary', { account, id }),
  /** Address of one message as its sender laid it out, for the frame in the reader. */
  originalUrl: (account: string, id: string, message: string): string =>
    `/api/original?${new URLSearchParams({ account, id, message })}`,
  draft: (account: string, id: string, notes: string) =>
    send<{ text: string }>('/api/ai/draft', { account, id, notes }),
  renameAccount: (id: string, label: string) => send<AppState>('/api/accounts/rename', { id, label }),
  removeAccount: (id: string) => send<AccountRemoval>('/api/accounts/remove', { id }),
}

export const errorText = (error: unknown): string => (error instanceof Error ? error.message : String(error))
