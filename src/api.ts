// Every call the interface makes to the Minimail server.

import { displayedReplyTarget } from '../shared/types'
import type { Draft } from './store'
import type { AccountRemoval, AppState, Attachment, OpenIn, OutgoingFile, Thread, ThreadAction, ThreadList, View } from '../shared/types'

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
  originalUrl: (account: string, id: string, message: string): string =>
    `/api/original?${new URLSearchParams({ account, id, message })}`,
  /**
   * Save one attachment to the computer. It is fetched first, so a failure can
   * be shown here, then handed to the browser as a download, never opened as a page.
   */
  saveAttachment: async (account: string, id: string, message: string, attachment: Attachment): Promise<void> => {
    const response = await fetch(`/api/attachment?${new URLSearchParams({ account, id, message, part: attachment.part })}`)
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
