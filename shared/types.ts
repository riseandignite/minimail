// Types shared by the server and the interface.

export type View = 'inbox' | 'spam' | 'sent'

export interface Account {
  readonly id: string
  readonly email: string
  /** Short name shown in the interface, e.g. "Work". */
  readonly label: string
  /** Added below everything sent from this account. Empty for none. */
  readonly signature: string
}

export interface Message {
  readonly id: string
  /** The sender's name, as the sender wrote it. Anyone can claim any name. */
  readonly from: string
  /** The sender's address. Shown beside the name, which alone proves nothing. */
  readonly address?: string
  /** Gmail's DMARC verdict for the displayed From domain. */
  readonly authentication?: 'pass' | 'fail' | 'unknown'
  /**
   * The sender's site, e.g. "example.com", when Gmail confirmed the sender. The
   * interface shows that site's logo; unconfirmed senders get a plain letter,
   * so a borrowed name never comes with the real company's picture.
   */
  readonly logo?: string
  readonly partial?: boolean
  /** The sender wrote this message as a web page, which can be shown on request. */
  readonly html?: boolean
  readonly inInbox?: boolean
  readonly unread?: boolean
  readonly mine: boolean
  readonly at: number
  /** Plain text. Links are embedded with the markers described in shared/links.ts. */
  readonly body: string
  readonly attachments: readonly Attachment[]
}

/** A file to send, as the interface hands it to the server. */
export interface OutgoingFile {
  readonly name: string
  /** The type the browser gave the file, e.g. "application/pdf". May be empty. */
  readonly type: string
  readonly size: number
  /** The file's bytes, in base64. */
  readonly data: string
}

/** The most a message may carry in files, as Gmail allows. */
export const MAX_SEND_BYTES = 25_000_000

/** A file carried by a message. */
export interface Attachment {
  /** Where the file sits in the message, e.g. "1.2". Empty when it cannot be fetched. */
  readonly part: string
  /** The file's name, made safe to show (see fileName in server/text.ts). */
  readonly name: string
  /** Size in bytes, as Gmail reports it. */
  readonly size: number
}

export interface Thread {
  readonly id: string
  readonly account: string
  readonly subject: string
  /** The other person in the thread. */
  readonly who: string
  /** Every address a reply will be sent to. A sender may point it away from their own. */
  readonly replyTo?: string
  readonly replyMessageId?: string
  readonly unread: boolean
  readonly inInbox: boolean
  readonly inSpam: boolean
  /** What kind of mail the AI thinks this is, e.g. "Receipt". One of TAGS. */
  readonly tag?: string
  /** Lets the reader's frame ask for the original of this thread's messages (server/lock.ts). */
  readonly originalPass?: string
  /** Lets a picture ask for the logo of a sender in this thread (server/lock.ts). */
  readonly logoPass?: string
  readonly messages: readonly Message[]
}

export interface ReplyTarget {
  readonly messageId: string
  readonly recipients: string
}

export const displayedReplyTarget = (thread: Thread): ReplyTarget => ({
  messageId: thread.replyMessageId ?? '',
  recipients: thread.replyTo ?? '',
})

export interface ThreadList {
  readonly threads: readonly Thread[]
  /** Unread threads in the inbox, for the accounts being shown. */
  readonly unread: number
  /** Set when some accounts could not be reached. */
  readonly problem?: string
}

export type ThreadAction = 'archive' | 'spam' | 'inbox' | 'read' | 'unread'

/** Where the Mac app shows Minimail. Either way the app runs the server. */
export type OpenIn = 'window' | 'browser'

export interface Settings {
  /** True when the server is showing invented mail instead of Gmail. */
  readonly demo: boolean
  /** True once a Google OAuth client ID and secret are saved. */
  readonly googleReady: boolean
  readonly claude: { readonly found: boolean; readonly version?: string }
  /** Where sign-in secrets are kept: the macOS Keychain, or Minimail's own database file. */
  readonly secretsIn: 'keychain' | 'file' | 'mixed'
  /** Ask Claude for a tag on each new inbox thread. */
  readonly tagMail: boolean
  /** Move an individually confirmed unread incoming message into Spam. */
  readonly autoSpam: boolean
  /** Let agents such as Claude Code and Codex use the mail through /mcp (server/mcp.ts). */
  readonly agents: boolean
  /** The key agents must send, while `agents` is on. */
  readonly agentKey?: string
  /** Only in the Mac app: whether it shows Minimail in its own window or in the default browser. */
  readonly openIn?: OpenIn
  /** Only in the Mac app: whether it starts, quietly, when you log in. */
  readonly startAtLogin?: boolean
  /** Set when the last Gmail sign-in failed. */
  readonly authError?: string
  /** Set when the last background call to Claude failed. */
  readonly aiError?: string
}

export interface AccountRemoval {
  readonly app: AppState
  readonly revoked: boolean
  readonly credentialsRemoved: boolean
}

export interface AppState {
  readonly accounts: readonly Account[]
  readonly settings: Settings
}

/** Given to mail a person wrote to you directly. The list leaves it unlabelled. */
export const CONVERSATION = 'Conversation'

export const TAGS = [
  CONVERSATION,
  'Receipt',
  'Notification',
  'Newsletter',
  'Promotion',
  'Cold outreach',
  'Scam',
] as const

export type Tag = (typeof TAGS)[number]
