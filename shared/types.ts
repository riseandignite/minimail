export type View = 'inbox' | 'spam' | 'sent' | 'drafts' | 'snoozed'

export interface Account {
  readonly id: string
  readonly email: string
  readonly label: string
  readonly signature: string
}

export interface Message {
  readonly id: string
  readonly from: string
  readonly address?: string
  readonly authentication?: 'pass' | 'fail' | 'unknown'
  readonly logo?: string
  readonly partial?: boolean
  readonly html?: boolean
  readonly inInbox?: boolean
  readonly unread?: boolean
  readonly mine: boolean
  readonly at: number
  readonly body: string
  readonly attachments: readonly Attachment[]
}

export interface Contact {
  readonly name: string
  readonly email: string
}

export interface OutgoingFile {
  readonly name: string
  readonly type: string
  readonly size: number
  readonly data: string
}

export const MAX_SEND_BYTES = 25_000_000
export const PAGE_SIZE = 40
export const MOST_LISTED = 500

export interface Attachment {
  readonly part: string
  readonly name: string
  readonly size: number
}

export interface DraftContent {
  readonly id?: string
  readonly messageId: string
  readonly to: string
  readonly cc: string
  readonly bcc: string
  readonly subject: string
  readonly body: string
  readonly attachments: readonly Attachment[]
  readonly at: number
  readonly partial?: boolean
}

export interface SavedDraft {
  readonly id: string
}

export interface Unsubscribe {
  readonly via: 'post' | 'mail' | 'web'
  readonly to: string
}

export interface Unsubscribed extends Unsubscribe {
  readonly opened: boolean
}

export interface Subscription {
  readonly account: string
  readonly sender: string
  readonly address: string
  readonly count: number
  readonly last: number
  readonly thread: string
  readonly how: Unsubscribe
  readonly inbox: readonly string[]
  readonly unsubscribedAt?: number
  readonly stillSending?: boolean
}

export interface Subscriptions {
  readonly subscriptions: readonly Subscription[]
  readonly looked: number
  readonly problem?: string
}

export interface Thread {
  readonly id: string
  readonly account: string
  readonly subject: string
  readonly who: string
  readonly replyTo?: string
  readonly replyCc?: string
  readonly replyMessageId?: string
  readonly unread: boolean
  readonly inInbox: boolean
  readonly inSpam: boolean
  readonly tag?: string
  readonly draft?: DraftContent
  readonly snoozedUntil?: number
  readonly unsubscribe?: Unsubscribe
  readonly originalPass?: string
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
  readonly unread: number
  readonly more?: boolean
  readonly problem?: string
}

export type ThreadAction = 'archive' | 'spam' | 'inbox' | 'read' | 'unread'

export type OpenIn = 'window' | 'browser'

export interface Settings {
  readonly demo: boolean
  readonly googleReady: boolean
  readonly claude: { readonly found: boolean }
  readonly secretsIn: 'keychain' | 'file' | 'mixed'
  readonly tagMail: boolean
  readonly autoSpam: boolean
  readonly pictures: boolean
  readonly agents: boolean
  readonly agentCommand?: { readonly command: string; readonly args: readonly string[] }
  readonly openIn?: OpenIn
  readonly startAtLogin?: boolean
  readonly authError?: string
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
