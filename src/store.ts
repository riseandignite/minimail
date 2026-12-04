import type { AppState, Thread, ThreadAction, ThreadList, View } from '../shared/types'

export type Screen =
  | { readonly kind: 'list' }
  | { readonly kind: 'thread'; readonly thread: Thread }
  | { readonly kind: 'compose' }
  | { readonly kind: 'settings' }
  | { readonly kind: 'help' }

export interface Draft {
  readonly account: string
  readonly to: string
  readonly subject: string
  readonly body: string
}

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
  | { type: 'list'; list: ThreadList | null }
  | { type: 'cursor'; delta: number; max: number }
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
  cursor: 0,
  screen: { kind: 'list' },
  draft: { account: '', to: '', subject: '', body: '' },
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

/** Apply an action to the list straight away, before the server confirms it. */
const applyAction = (state: State, account: string, id: string, action: ThreadAction): ThreadList | null => {
  if (!state.list) return null
  const searching = (state.query?.trim() ?? '') !== ''
  const before = state.list.threads.find((thread) => thread.account === account && thread.id === id)
  const threads = state.list.threads
    .map((thread) => (thread === before ? { ...thread, ...FLAGS[action] } : thread))
    .filter((thread) => staysInView(thread, state.view, searching))
  const after: Thread | undefined = before && { ...before, ...FLAGS[action] }
  const counted = (thread: Thread | undefined): number => (thread?.inInbox && thread.unread ? 1 : 0)
  return { ...state.list, threads, unread: Math.max(0, state.list.unread - counted(before) + counted(after)) }
}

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
    case 'list':
      return { ...state, list: action.list }
    case 'cursor':
      return { ...state, cursor: Math.max(0, Math.min(action.max, state.cursor + action.delta)) }
    case 'screen':
      return { ...state, screen: action.screen }
    case 'acted':
      return { ...state, list: applyAction(state, action.account, action.id, action.action) }
    case 'draft':
      return { ...state, draft: action.draft }
    case 'toast':
      return { ...state, toast: action.toast }
  }
}
