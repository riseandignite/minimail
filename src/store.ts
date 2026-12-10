import { forwardText } from '../shared/links'
import type { AppState, Attachment, Message, OutgoingFile, Thread, ThreadAction, ThreadList, View } from '../shared/types'
import type { Outgoing } from './drafts'

export type Screen =
  | { readonly kind: 'list' }
  | { readonly kind: 'thread'; readonly thread: Thread }
  | { readonly kind: 'compose' }
  | { readonly kind: 'settings' }
  | { readonly kind: 'help' }
  | { readonly kind: 'subscriptions' }

export interface Draft {
  readonly key: string
  readonly account: string
  readonly to: string
  readonly cc: string
  readonly bcc: string
  readonly subject: string
  readonly body: string
  readonly files: readonly OutgoingFile[]
}

export const emptyDraft = (account: string): Draft => ({
  key: crypto.randomUUID(),
  account,
  to: '',
  cc: '',
  bcc: '',
  subject: '',
  body: '',
  files: [],
})

export interface Fetching {
  readonly account: string
  readonly id: string
  readonly messageId: string
  readonly attachments: readonly Attachment[]
}

export const savedDraft = (thread: Thread): { readonly draft: Draft; readonly fetching: Fetching | null } | null => {
  const saved = thread.draft
  if (!saved) return null
  const attachments = saved.attachments.filter((attachment) => attachment.part !== '')
  return {
    draft: {
      ...emptyDraft(thread.account),
      to: saved.to,
      cc: saved.cc,
      bcc: saved.bcc,
      subject: saved.subject,
      body: forwardText(saved.body),
    },
    fetching: attachments.length > 0 ? { account: thread.account, id: thread.id, messageId: saved.messageId, attachments } : null,
  }
}

const forwardedFrom = (message: Message, own: string): string => {
  if (message.mine) return own
  return !message.address || message.address === message.from ? message.from : `${message.from} <${message.address}>`
}

const forwardedBlock = (thread: Thread, message: Message, own: string, when: (time: number) => string): string =>
  [
    '---------- Forwarded message ----------',
    `From: ${forwardedFrom(message, own)}`,
    `Date: ${when(message.at)}`,
    `Subject: ${thread.subject}`,
    '',
    forwardText(message.body),
  ].join('\n')

export const forwardDraft = (
  thread: Thread,
  own: string,
  when: (time: number) => string,
): { readonly draft: Draft; readonly fetching: Fetching } | null => {
  const latest = thread.messages.at(-1)
  if (!latest) return null
  return {
    draft: {
      ...emptyDraft(thread.account),
      subject: /^fwd?:/i.test(thread.subject) ? thread.subject : `Fwd: ${thread.subject}`,
      body: ['', '', thread.messages.toReversed().map((message) => forwardedBlock(thread, message, own, when)).join('\n\n')].join('\n'),
    },
    fetching: {
      account: thread.account,
      id: thread.id,
      messageId: latest.id,
      attachments: latest.attachments.filter((attachment) => attachment.part !== ''),
    },
  }
}

export interface Toast {
  readonly text: string
  readonly undo?: { readonly account: string; readonly id: string; readonly action: ThreadAction; readonly subject: string }
  readonly restore?: Draft
  readonly revert?: () => Promise<void>
  readonly undone?: string
}

export const canUndo = (toast: Toast | null): toast is Toast => toast !== null && (toast.undo !== undefined || toast.restore !== undefined || toast.revert !== undefined)

export interface State {
  readonly app: AppState | null
  readonly view: View
  readonly account: string
  readonly query: string | null
  readonly list: ThreadList | null
  readonly unread: { readonly account: string; readonly count: number } | null
  readonly cursor: number
  readonly screen: Screen
  readonly draft: Draft
  readonly toast: Toast | null
}

export type Action =
  | { type: 'app'; app: AppState }
  | { type: 'view'; view: View }
  | { type: 'account'; account: string }
  | { type: 'query'; query: string | null }
  | { type: 'list'; list: ThreadList | null; fresh: boolean }
  | { type: 'cursor'; delta: number; max: number }
  | { type: 'cursorOn'; account: string; id: string; shown: readonly Thread[] }
  | { type: 'screen'; screen: Screen }
  | { type: 'acted'; account: string; id: string; action: ThreadAction }
  | { type: 'draft'; draft: Draft }
  | { type: 'draftFiles'; key: string; files: readonly OutgoingFile[] }
  | { type: 'toast'; toast: Toast | null }

export const initialState = (): State => ({
  app: null,
  view: 'inbox',
  account: 'all',
  query: null,
  list: null,
  unread: null,
  cursor: 0,
  screen: { kind: 'list' },
  draft: emptyDraft(''),
  toast: null,
})

export type EscapeStep = 'back' | 'closeSearch' | 'clearSelection' | 'leaveField' | 'nothing'

export interface EscapeFrom {
  readonly screen: Screen['kind']
  readonly searching: boolean
  readonly selected: number
  readonly typingIn: 'search' | 'field' | null
  readonly blankQuery: boolean
}

export const escapeStep = ({ screen, searching, selected, typingIn, blankQuery }: EscapeFrom): EscapeStep => {
  if (typingIn === 'search') return blankQuery ? 'closeSearch' : 'leaveField'
  if (typingIn === 'field' && screen !== 'compose') return 'leaveField'
  if (screen !== 'list') return 'back'
  if (selected > 0) return 'clearSelection'
  return searching ? 'closeSearch' : 'nothing'
}

export const searchLabel = (scope: string | null): string => (scope === null ? 'Search all mail' : `Search ${scope}`)

export const noMatchesText = (query: string, scope: string | null): string =>
  scope === null ? `No mail matches “${query}”.` : `No mail in ${scope} matches “${query}”.`

export const listKey = (state: Pick<State, 'view' | 'account' | 'query'>): string =>
  `${state.view}|${state.account}|${state.query?.trim() ?? ''}`

const FLAGS: Readonly<Record<ThreadAction, Partial<Thread>>> = {
  archive: { inInbox: false },
  spam: { inInbox: false, inSpam: true },
  inbox: { inInbox: true, inSpam: false },
  read: { unread: false },
  unread: { unread: true },
}

const staysInView = (thread: Thread, view: View, searching: boolean): boolean => {
  if (searching) return !thread.inSpam
  if (view === 'drafts') return true
  if (view === 'inbox') return thread.inInbox
  if (view === 'spam') return thread.inSpam
  if (view === 'snoozed') return !thread.inInbox && !thread.inSpam
  return true
}

const applyToList = (
  list: ThreadList,
  view: View,
  query: string | null,
  account: string,
  id: string,
  action: ThreadAction,
): ThreadList => {
  const searching = (query?.trim() ?? '') !== ''
  const before = list.threads.find((thread) => thread.account === account && thread.id === id)
  const threads = list.threads
    .map((thread) => (thread === before ? { ...thread, ...FLAGS[action] } : thread))
    .filter((thread) => staysInView(thread, view, searching))
  const after: Thread | undefined = before && { ...before, ...FLAGS[action] }
  const counted = (thread: Thread | undefined): number => (thread?.inInbox && thread.unread ? 1 : 0)
  return { ...list, threads, unread: Math.max(0, list.unread - counted(before) + counted(after)) }
}

export const indexOf = (threads: readonly Thread[], account: string, id: string): number =>
  threads.findIndex((thread) => thread.account === account && thread.id === id)

const applyAction = (state: State, account: string, id: string, action: ThreadAction): ThreadList | null =>
  state.list && applyToList(state.list, state.view, state.query, account, id, action)

const outgoingId = (mail: Outgoing): string => `outgoing:${mail.id}`

export const isNewOutgoing = (thread: Thread, outgoing: readonly Outgoing[]): boolean =>
  outgoing.some((mail) => mail.replyingTo === null && mail.account === thread.account && outgoingId(mail) === thread.id)

const firstRecipient = (to: string): string => {
  const first = to.split(',')[0]?.trim() ?? ''
  const named = /^"?([^"<]*?)"?\s*<([^>]+)>$/.exec(first)
  return named?.[1]?.trim() || named?.[2]?.trim() || first || 'No recipient'
}

const asMessage = (mail: Outgoing): Message => ({
  id: outgoingId(mail),
  from: 'You',
  mine: true,
  at: mail.at,
  body: mail.body,
  attachments: mail.files.map((file) => ({ part: '', name: file.name, size: file.size })),
})

const withReply = (thread: Thread, mail: Outgoing): Thread => {
  if (!mail.sentAs) return { ...thread, messages: [...thread.messages, asMessage(mail)] }
  return thread.messages.length >= mail.sentAs.messages.length ? thread : { ...thread, messages: mail.sentAs.messages }
}

const newThread = (mail: Outgoing): Thread => ({
  id: outgoingId(mail),
  account: mail.account,
  subject: mail.subject.trim() || 'No subject',
  who: firstRecipient(mail.to),
  unread: false,
  inInbox: false,
  inSpam: false,
  messages: [asMessage(mail)],
})

export const withOutgoing = (
  threads: readonly Thread[],
  where: Pick<State, 'view' | 'account' | 'query'>,
  outgoing: readonly Outgoing[],
): readonly Thread[] => {
  if ((where.view !== 'inbox' && where.view !== 'sent') || (where.query?.trim() ?? '') !== '') return threads
  return outgoing
    .filter((mail) => where.account === 'all' || mail.account === where.account)
    .reduce<readonly Thread[]>((shown, mail) => {
      const at = mail.replyingTo ? indexOf(shown, mail.account, mail.replyingTo.id) : -1
      const listed = shown[at]
      const changed = listed
        ? withReply(listed, mail)
        : where.view !== 'sent'
          ? null
          : mail.replyingTo
            ? withReply(mail.sentAs ?? mail.replyingTo, mail)
            : newThread(mail)
      return changed ? [changed, ...shown.filter((thread) => thread !== listed)] : shown
    }, threads)
}

export type RowStatus = 'Sending…' | 'Not sent'

export const outgoingRows = (outgoing: readonly Outgoing[]): ReadonlyMap<string, RowStatus> =>
  new Map(
    outgoing
      .filter((mail) => mail.phase !== 'sent')
      .map((mail) => [`${mail.account}:${mail.replyingTo?.id ?? outgoingId(mail)}`, mail.phase === 'failed' ? 'Not sent' : 'Sending…']),
  )

export interface PendingAction {
  readonly account: string
  readonly id: string
  readonly action: ThreadAction
}

export const withPending = (
  list: ThreadList,
  where: Pick<State, 'view' | 'query'>,
  pending: readonly PendingAction[],
): ThreadList =>
  pending.reduce((shown, step) => applyToList(shown, where.view, where.query, step.account, step.id, step.action), list)

export const reduce = (state: State, action: Action): State => {
  switch (action.type) {
    case 'app': {
      const first = action.app.accounts[0]?.id ?? ''
      const known = (id: string): boolean => action.app.accounts.some((account) => account.id === id)
      return {
        ...state,
        app: action.app,
        account: state.account === 'all' || known(state.account) ? state.account : 'all',
        draft: known(state.draft.account) ? state.draft : { ...state.draft, account: first },
      }
    }
    case 'view':
      return { ...state, view: action.view, query: null, cursor: 0 }
    case 'account':
      return { ...state, account: action.account, cursor: 0 }
    case 'query':
      return { ...state, query: action.query, cursor: 0 }
    case 'list': {
      const known = state.unread?.account === state.account
      const keep = known && (!action.fresh || action.list === null)
      return {
        ...state,
        list: action.list,
        unread: keep ? state.unread : action.list && { account: state.account, count: action.list.unread },
      }
    }
    case 'cursor':
      return { ...state, cursor: Math.max(0, Math.min(action.max, state.cursor + action.delta)) }
    case 'cursorOn': {
      const index = indexOf(action.shown, action.account, action.id)
      return index === -1 ? state : { ...state, cursor: index }
    }
    case 'screen':
      return { ...state, screen: action.screen }
    case 'acted': {
      const list = applyAction(state, action.account, action.id, action.action)
      const change = list && state.list ? list.unread - state.list.unread : 0
      const unread = state.unread && { ...state.unread, count: Math.max(0, state.unread.count + change) }
      return { ...state, list, unread }
    }
    case 'draft':
      return { ...state, draft: action.draft }
    case 'draftFiles':
      return state.draft.key === action.key ? { ...state, draft: { ...state.draft, files: [...state.draft.files, ...action.files] } } : state
    case 'toast':
      return { ...state, toast: action.toast }
  }
}
