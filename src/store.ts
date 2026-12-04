import type { AppState, OutgoingFile, Thread, ThreadAction, ThreadList, View } from '../shared/types'

export type Screen =
  | { readonly kind: 'list' }
  | { readonly kind: 'thread'; readonly thread: Thread }
  | { readonly kind: 'compose' }
  | { readonly kind: 'settings' }
  | { readonly kind: 'help' }

export interface Draft {
  readonly account: string
  readonly to: string
  readonly cc: string
  readonly bcc: string
  readonly subject: string
  readonly body: string
  readonly files: readonly OutgoingFile[]
}

/** A blank message from this account. */
export const emptyDraft = (account: string): Draft => ({ account, to: '', cc: '', bcc: '', subject: '', body: '', files: [] })

export interface Toast {
  readonly text: string
  /** The action that reverses what was just done, when there is one. */
  readonly undo?: { readonly account: string; readonly id: string; readonly action: ThreadAction }
}

export interface State {
  /** Accounts and settings; null until the server has answered once. */
  readonly app: AppState | null
  readonly view: View
  /** An account id, or 'all'. */
  readonly account: string
  /** null when search is closed, a string (possibly empty) while it is open. */
  readonly query: string | null
  /** Threads on screen; null while the first load of a view is in flight. */
  readonly list: ThreadList | null
  /**
   * Unread inbox threads for the accounts shown. Every view's answer carries it, so it
   * is kept apart from the list and holds steady while another view loads.
   */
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
  /** `fresh` when the list comes from the server, not from memory. */
  | { type: 'list'; list: ThreadList | null; fresh: boolean }
  | { type: 'cursor'; delta: number; max: number }
  /** Put the cursor on this thread, wherever the list holds it once earlier actions are applied. */
  | { type: 'cursorOn'; account: string; id: string }
  | { type: 'screen'; screen: Screen }
  | { type: 'acted'; account: string; id: string; action: ThreadAction }
  | { type: 'draft'; draft: Draft }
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

/** The request that fills the list for this state; also its cache key. */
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
  if (view === 'inbox') return thread.inInbox
  if (view === 'spam') return thread.inSpam
  return true
}

/** One action applied to a list: the thread changes, leaves the view if it no longer belongs, and the count follows. */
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

/** Where a thread sits in a list, matched by account and id; -1 when it is not there. */
export const indexOf = (threads: readonly Thread[], account: string, id: string): number =>
  threads.findIndex((thread) => thread.account === account && thread.id === id)

/** Apply an action to the list straight away, before the server confirms it. */
const applyAction = (state: State, account: string, id: string, action: ThreadAction): ThreadList | null =>
  state.list && applyToList(state.list, state.view, state.query, account, id, action)

/** An action taken in the app whose effect a list from the server may not show yet. */
export interface PendingAction {
  readonly account: string
  readonly id: string
  readonly action: ThreadAction
}

/**
 * Lay actions over a list from the server that was asked for before the server
 * finished them. Without this, a list fetched after one quick click comes back
 * without the next click's change, and that row flips back until the next fetch.
 */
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
      // A list from memory may be older than the count already shown for these accounts.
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
      const index = indexOf(state.list?.threads ?? [], action.account, action.id)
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
    case 'toast':
      return { ...state, toast: action.toast }
  }
}
