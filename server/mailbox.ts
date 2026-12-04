// What the rest of the server needs from a mail source. Gmail implements it
// for real accounts (gmail.ts); demo.ts implements it with invented mail.

import { displayedReplyTarget, type ReplyTarget } from '../shared/types'
import type { Thread, ThreadAction, ThreadList, View } from '../shared/types'

export interface NewMail {
  /** Each a list of plain addresses, checked by `recipients` in text.ts. Cc and Bcc may be empty. */
  readonly to: string
  readonly cc: string
  readonly bcc: string
  readonly subject: string
  readonly body: string
  readonly files: readonly FileToSend[]
}

/** A file to attach, checked by `outgoingFiles` in index.ts. */
export interface FileToSend {
  /** Safe to put in a header (see savedName in text.ts). */
  readonly name: string
  /** A plain media type such as "application/pdf". */
  readonly type: string
  readonly data: Uint8Array
}

/** An attachment's bytes, ready to hand to the browser as a download. */
export interface AttachmentFile {
  /** The name as the sender wrote it, made safe to save under (see savedName in text.ts). */
  readonly name: string
  readonly data: Uint8Array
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
  /** One attachment of a message in this thread, by its part. Null when there is no such file. */
  attachment(account: string, id: string, messageId: string, part: string): Promise<AttachmentFile | null>
  act(account: string, id: string, action: ThreadAction): Promise<void>
  fileJunk(account: string, id: string, messageId: string, allowed: () => boolean): Promise<void>
  send(account: string, mail: NewMail): Promise<void>
  /** Reply to the last person in the thread. Returns the thread with the reply added. */
  reply(account: string, id: string, body: string, expected: ReplyTarget, files?: readonly FileToSend[]): Promise<Thread>
  /** The account owner's first name, when it can be worked out, for signing drafts. */
  ownerName(account: string): string | null
}
