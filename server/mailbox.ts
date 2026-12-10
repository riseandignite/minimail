import { displayedReplyTarget, type ReplyTarget } from '../shared/types'
import type { Written } from './contacts'
import type { Account, SavedDraft, Thread, ThreadAction, ThreadList, Unsubscribe, View } from '../shared/types'

export interface NewMail {
  readonly to: string
  readonly cc: string
  readonly bcc: string
  readonly subject: string
  readonly body: string
  readonly files: readonly FileToSend[]
}

export interface FileToSend {
  readonly name: string
  readonly type: string
  readonly data: Uint8Array
}

export interface DraftToSave {
  readonly fresh?: boolean
  readonly id?: string
  readonly threadId?: string
  readonly to: string
  readonly cc: string
  readonly bcc: string
  readonly subject: string
  readonly body: string
  readonly files: readonly FileToSend[]
}

export interface Recipients {
  readonly to: string
  readonly cc: string
}

export interface AttachmentFile {
  readonly name: string
  readonly type?: string
  readonly data: Uint8Array
}

export interface FromEach<T> {
  readonly done: readonly { readonly account: Account; readonly value: T }[]
  readonly failed: readonly { readonly account: Account; readonly reason: string }[]
}

export const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error))

export const fromEach = async <T>(accounts: readonly Account[], work: (account: string) => Promise<T>): Promise<FromEach<T>> => {
  const results = await Promise.allSettled(accounts.map((account) => work(account.id)))
  return {
    done: accounts.flatMap((account, index) => {
      const result = results[index]
      return result?.status === 'fulfilled' ? [{ account, value: result.value }] : []
    }),
    failed: accounts.flatMap((account, index) => {
      const result = results[index]
      return result?.status === 'rejected' ? [{ account, reason: reasonOf(result.reason) }] : []
    }),
  }
}

export class ReplyChanged extends Error {
  constructor(readonly thread: Thread) {
    super('The reply target changed. Review the current recipients before sending again.')
  }
}

export const checkReplyTarget = (thread: Thread, expected: ReplyTarget): void => {
  const current = displayedReplyTarget(thread)
  if (current.messageId !== expected.messageId || current.recipients !== expected.recipients) throw new ReplyChanged(thread)
}

export const checkUnsubscribe = (shown: Unsubscribe, expected: Unsubscribe): void => {
  if (shown.via !== expected.via || shown.to !== expected.to) {
    throw new Error('How this sender takes unsubscribes changed. Open the message again and check.')
  }
}

export interface Mailbox {
  list(account: string, view: View, query: string, limit?: number): Promise<ThreadList>
  thread(account: string, id: string): Promise<Thread | null>
  original(account: string, id: string, messageId: string): Promise<string | null>
  attachment(account: string, id: string, messageId: string, part: string): Promise<AttachmentFile | null>
  act(account: string, id: string, action: ThreadAction): Promise<void>
  fileJunk(account: string, id: string, messageId: string, allowed: () => boolean): Promise<void>
  send(account: string, mail: NewMail): Promise<void>
  reply(account: string, id: string, body: string, expected: ReplyTarget, files?: readonly FileToSend[], people?: Recipients): Promise<Thread>
  unsubscribe(account: string, id: string, expected: Unsubscribe): Promise<Unsubscribe>
  saveDraft(account: string, draft: DraftToSave): Promise<SavedDraft>
  deleteDraft(account: string, id: string): Promise<void>
  subscriptionMail(account: string): Promise<readonly Thread[]>
  ownerName(account: string): string | null
  correspondence(account: string): readonly (readonly Written[])[]
}
