// What the rest of the server needs from a mail source. Gmail implements it
// for real accounts (gmail.ts); demo.ts implements it with invented mail.

import { displayedReplyTarget, type ReplyTarget } from '../shared/types'
import type { Thread, ThreadAction, ThreadList, View } from '../shared/types'

export interface NewMail {
  readonly to: string
  readonly subject: string
  readonly body: string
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

export interface Mailbox {
  /** Threads for one account in one view, or matching a search when `query` is set. */
  list(account: string, view: View, query: string): Promise<ThreadList>
  thread(account: string, id: string): Promise<Thread | null>
  /**
   * One message as its sender wrote it, as HTML, with the pictures it carries
   * put in place. Null when the message was sent as plain text or is too large.
   */
  original(account: string, id: string, messageId: string): Promise<string | null>
  act(account: string, id: string, action: ThreadAction): Promise<void>
  fileJunk(account: string, id: string, messageId: string, allowed: () => boolean): Promise<void>
  send(account: string, mail: NewMail): Promise<void>
  /** Reply to the last person in the thread. Returns the thread with the reply added. */
  reply(account: string, id: string, body: string, expected: ReplyTarget): Promise<Thread>
  /** The account owner's first name, when it can be worked out, for signing drafts. */
  ownerName(account: string): string | null
}
