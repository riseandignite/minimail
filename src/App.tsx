import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import type { AppState, OutgoingFile, Thread, ThreadAction, ThreadList as Listing, View } from '../shared/types'
import { api, ChangedReply, errorText, Locked } from './api'
import { Compose } from './components/Compose'
import { Header, type HeaderProps } from './components/Header'
import { Help } from './components/Help'
import { Reader } from './components/Reader'
import { Settings } from './components/Settings'
import { ThreadList } from './components/ThreadList'
import { emptyDraft, indexOf, initialState, listKey, reduce, withPending, type PendingAction, type Screen } from './store'

const VIEWS: readonly View[] = ['inbox', 'spam', 'sent']

const EMPTY: Readonly<Record<View, string>> = {
  inbox: 'Inbox is clear.',
  spam: 'No spam.',
  sent: 'Nothing sent yet.',
}

const REFRESH_MS = 30_000
// While Claude is still tagging what is on screen, check back sooner.
const REFRESH_WHILE_TAGGING_MS = 8_000
const SEARCH_DELAY_MS = 250

// Actions that finish with a thread. Taken in the reader, they go on to the
// thread below, as Superhuman does; read and unread go back to the list.
const DONE: ReadonlySet<ThreadAction> = new Set(['archive', 'spam', 'inbox'])

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement

export const App = () => {
  const [state, dispatch] = useReducer(reduce, undefined, initialState)
  // The row cursor only shows once the keyboard is in use, so it never
  // appears on a phone or while pointing with a mouse.
  const [keys, setKeys] = useState(false)
  const [sending, setSending] = useState(false)
  const listScroll = useRef(0)
  const cache = useRef(new Map<string, Listing>())
  // Async work reads the newest state through this, not a stale closure.
  const latest = useRef(state)
  latest.current = state

  const { app, screen, view, query, list } = state
  const accounts = app?.accounts ?? []
  const searching = query !== null
  const key = listKey(state)
  const threads = list?.threads ?? []
  const cursor = Math.min(state.cursor, Math.max(0, threads.length - 1))
  const openThread = screen.kind === 'thread' ? screen.thread : undefined
  const labelOf = (id: string): string => accounts.find((account) => account.id === id)?.label ?? id

  // --- Loading --------------------------------------------------------------

  // Orders thread actions against list fetches. Each action is kept, by thread,
  // with the tick at which the server finished it (null while in flight). A list
  // asked for before that tick cannot show it, so the action is laid over it.
  const clock = useRef(0)
  const pending = useRef(new Map<string, PendingAction & { readonly done: number | null }>())
  // Tick of the newest list put on screen; an older answer arriving late is dropped.
  const shownAt = useRef(0)

  /** Tell the server about an action, keeping it visible until a list fetched after it lands. */
  const sendAction = async (account: string, id: string, action: ThreadAction): Promise<void> => {
    const key = `${account}:${id}`
    const entry = { account, id, action, done: null }
    pending.current.set(key, entry)
    try {
      await api.act(account, id, action)
    } finally {
      // A newer action on the same thread replaces this one; leave that alone.
      if (pending.current.get(key) === entry) pending.current.set(key, { ...entry, done: ++clock.current })
    }
  }

  const refresh = useCallback(async () => {
    const asked = latest.current
    if (!asked.app || asked.app.accounts.length === 0) return
    const askedKey = listKey(asked)
    const askedAt = ++clock.current
    let result: Listing
    try {
      const answer = await api.threads(asked.view, asked.account, asked.query?.trim() ?? '')
      if (askedAt < shownAt.current) return
      const unseen = [...pending.current.values()].filter((step) => step.done === null || step.done > askedAt)
      result = withPending(answer, asked, unseen)
      cache.current.set(askedKey, result)
      // Actions finished before this list was asked for are in it now.
      for (const [key, step] of pending.current) if (step.done !== null && step.done < askedAt) pending.current.delete(key)
    } catch (error) {
      const shown = latest.current.list
      const count = latest.current.unread?.count ?? shown?.unread ?? 0
      result = { threads: shown?.threads ?? [], unread: count, problem: errorText(error) }
    }
    // Ignore the answer if the user has moved to another view meanwhile.
    if (listKey(latest.current) === askedKey) {
      shownAt.current = askedAt
      dispatch({ type: 'list', list: result, fresh: true })
    }
    if (asked.query === null) void prefetch(asked.account)
  }, [])

  // Load the other views once in the background, so switching to them shows mail at once.
  const prefetching = useRef(new Set<string>())
  const prefetch = async (account: string) => {
    const missing = VIEWS.map((view) => ({ view, key: listKey({ view, account, query: null }) })).filter(
      ({ key }) => !cache.current.has(key) && !prefetching.current.has(key),
    )
    await Promise.all(
      missing.map(async ({ view, key }) => {
        prefetching.current.add(key)
        try {
          const result = await api.threads(view, account, '')
          if (!result.problem && !cache.current.has(key)) cache.current.set(key, result)
        } catch {
          // The view loads as usual when it is opened.
        }
        prefetching.current.delete(key)
      }),
    )
  }

  const setApp = useCallback((next: AppState) => dispatch({ type: 'app', app: next }), [])

  // Set when the server refuses this browser for want of the key; says how to get in.
  const [locked, setLocked] = useState<string | null>(null)
  const loadApp = useCallback(
    () =>
      api.state().then(
        (next) => {
          setLocked(null)
          setApp(next)
        },
        (error: unknown) => {
          if (error instanceof Locked) setLocked(error.message)
        },
      ),
    [setApp],
  )

  useEffect(() => {
    void loadApp()
    // Google sends the browser back to /#settings after a sign-in.
    if (location.hash === '#settings') {
      history.replaceState(null, '', location.pathname)
      history.pushState(null, '')
      dispatch({ type: 'screen', screen: { kind: 'settings' } })
    }
    // The Mac app sends its open window to /#settings instead. Only the part
    // after # changes, so the page does not reload: without this the new
    // account would not show until the next reload.
    const onHash = () => {
      if (location.hash !== '#settings') return
      // The jump already added a history entry; it becomes the settings screen's.
      history.replaceState(null, '', location.pathname)
      dispatch({ type: 'screen', screen: { kind: 'settings' } })
      window.scrollTo(0, 0)
      void loadApp()
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [loadApp])

  // Show a view from memory at once, then ask the server for the current one.
  useEffect(() => {
    dispatch({ type: 'list', list: cache.current.get(key) ?? null, fresh: false })
    const timer = setTimeout(() => void refresh(), key.endsWith('|') ? 0 : SEARCH_DELAY_MS)
    return () => clearTimeout(timer)
  }, [key, accounts.length, refresh])

  const awaitingTags =
    app?.settings.tagMail === true &&
    app.settings.claude.found &&
    !app.settings.aiError &&
    view === 'inbox' &&
    !searching &&
    threads.some((thread) => !thread.tag)

  useEffect(() => {
    const tick = () => {
      if (document.visibilityState !== 'visible') return
      void refresh()
      void loadApp()
    }
    const timer = setInterval(tick, awaitingTags ? REFRESH_WHILE_TAGGING_MS : REFRESH_MS)
    window.addEventListener('focus', tick)
    return () => {
      clearInterval(timer)
      window.removeEventListener('focus', tick)
    }
  }, [awaitingTags, refresh, loadApp])

  useEffect(() => {
    if (!state.toast) return
    const timer = setTimeout(() => dispatch({ type: 'toast', toast: null }), 6000)
    return () => clearTimeout(timer)
  }, [state.toast])

  // --- Navigation -----------------------------------------------------------

  // Screens other than the list sit on one browser history entry, so the
  // browser's back button and the phone's back swipe return to the list.
  const go = (next: Screen) => {
    if (screen.kind === 'list') {
      listScroll.current = window.scrollY
      history.pushState(null, '')
    }
    dispatch({ type: 'screen', screen: next })
    window.scrollTo(0, 0)
  }
  const back = () => history.back()

  useEffect(() => {
    const onPop = () => {
      dispatch({ type: 'screen', screen: { kind: 'list' } })
      requestAnimationFrame(() => window.scrollTo(0, listScroll.current))
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  const selectView = (next: View) => {
    if (screen.kind !== 'list') back()
    dispatch({ type: 'view', view: next })
  }

  // --- Actions --------------------------------------------------------------

  const act = async (thread: Thread, action: ThreadAction, done?: { text: string; undo: ThreadAction }) => {
    dispatch({ type: 'acted', account: thread.account, id: thread.id, action })
    if (done) {
      dispatch({
        type: 'toast',
        toast: { text: done.text, undo: { account: thread.account, id: thread.id, action: done.undo } },
      })
    }
    try {
      await sendAction(thread.account, thread.id, action)
    } catch (error) {
      dispatch({ type: 'toast', toast: { text: `That did not work: ${errorText(error)}` } })
    }
    void refresh()
  }

  const undo = async () => {
    const step = state.toast?.undo
    dispatch({ type: 'toast', toast: null })
    if (!step) return
    await sendAction(step.account, step.id, step.action).catch(() => undefined)
    void refresh()
  }

  const open = (thread: Thread) => {
    go({ kind: 'thread', thread })
    if (thread.unread) void act(thread, 'read')
  }

  /** The thread `offset` rows from this one in the list, if the list holds both. */
  const neighbor = (thread: Thread, offset: number): Thread | undefined => {
    const index = indexOf(threads, thread.account, thread.id)
    return index === -1 ? undefined : threads[index + offset]
  }

  /** Open a thread from inside another, keeping the list cursor on it for when you go back. */
  const openFromReader = (thread: Thread) => {
    open(thread)
    dispatch({ type: 'cursorOn', account: thread.account, id: thread.id })
  }

  /** The named actions a person takes on a thread, from a key or a word in the reader. */
  const perform = (thread: Thread, action: ThreadAction) => {
    // Picked before acting: the action may take this thread out of the list.
    const next = screen.kind === 'thread' && DONE.has(action) ? neighbor(thread, 1) : undefined
    if (screen.kind === 'thread' && !next) back()
    if (action === 'archive') void act(thread, 'archive', { text: 'Archived', undo: 'inbox' })
    else if (action === 'spam') void act(thread, 'spam', { text: 'Moved to Spam', undo: 'inbox' })
    else if (action === 'inbox') {
      void act(thread, 'inbox', { text: 'Moved to inbox', undo: thread.inSpam ? 'spam' : 'archive' })
    } else void act(thread, action)
    if (next) openFromReader(next)
  }

  const sendDraft = async () => {
    setSending(true)
    try {
      const { account } = state.draft
      await api.send(state.draft)
      dispatch({ type: 'draft', draft: emptyDraft(account) })
      dispatch({ type: 'toast', toast: { text: 'Sent' } })
      back()
      void refresh()
    } catch (error) {
      dispatch({ type: 'toast', toast: { text: `Not sent: ${errorText(error)}` } })
    }
    setSending(false)
  }

  const sendReply = async (thread: Thread, body: string, files: readonly OutgoingFile[]) => {
    const stillOpen = () => {
      const current = latest.current.screen
      return current.kind === 'thread' && current.thread.account === thread.account && current.thread.id === thread.id
    }
    let updated: Thread
    try {
      updated = await api.reply(thread, body, files)
    } catch (error) {
      if (error instanceof ChangedReply && stillOpen()) dispatch({ type: 'screen', screen: { kind: 'thread', thread: error.thread } })
      throw error
    }
    if (stillOpen()) dispatch({ type: 'screen', screen: { kind: 'thread', thread: updated } })
    dispatch({ type: 'toast', toast: { text: 'Sent' } })
    void refresh()
  }

  // --- Keyboard -------------------------------------------------------------

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (isTyping(event.target)) (event.target as HTMLElement).blur()
        if (searching) dispatch({ type: 'query', query: null })
        else if (screen.kind !== 'list') back()
        return
      }
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return

      const target = openThread ?? (screen.kind === 'list' ? threads[cursor] : undefined)
      // In the list J and K move the cursor; in a thread they open the next or previous one.
      const move = (offset: number) => {
        if (screen.kind === 'list') dispatch({ type: 'cursor', delta: offset, max: threads.length - 1 })
        const next = openThread && neighbor(openThread, offset)
        if (next) openFromReader(next)
      }
      const handlers: Record<string, () => void> = {
        j: () => move(1),
        k: () => move(-1),
        Enter: () => screen.kind === 'list' && target && open(target),
        e: () => target?.inInbox && perform(target, 'archive'),
        '!': () => target && !target.inSpam && perform(target, 'spam'),
        u: () => {
          if (!target) return
          // In the list, marking read moves on to the next thread, so J is not needed between them.
          if (screen.kind === 'list' && target.unread) {
            perform(target, 'read')
            dispatch({ type: 'cursor', delta: 1, max: threads.length - 1 })
          } else perform(target, 'unread')
        },
        r: () => document.getElementById('reply')?.focus(),
        c: () => go({ kind: 'compose' }),
        '/': () => {
          if (screen.kind !== 'list') back()
          dispatch({ type: 'query', query: '' })
        },
        '?': () => go({ kind: 'help' }),
        '1': () => selectView('inbox'),
        '2': () => selectView('spam'),
        '3': () => selectView('sent'),
      }
      const handler = handlers[event.key]
      if (!handler) return
      event.preventDefault()
      setKeys(true)
      handler()
    }
    const onPointer = () => setKeys(false)
    window.addEventListener('keydown', onKey)
    window.addEventListener('pointerdown', onPointer)
    return () => {
      window.removeEventListener('keydown', onKey)
      window.removeEventListener('pointerdown', onPointer)
    }
  })

  // --- Screens --------------------------------------------------------------

  const header: HeaderProps = {
    current: (screen.kind === 'list' || screen.kind === 'thread') && !searching ? view : null,
    unread: state.unread?.count ?? 0,
    onView: selectView,
  }

  const mixed = state.account === 'all' && accounts.length > 1
  const emptyText = searching && query.trim() !== '' ? `No mail matches “${query.trim()}”.` : EMPTY[view]

  if (locked) {
    return (
      <div className="page">
        <p className="empty">{locked}</p>
      </div>
    )
  }
  if (!app) return <div className="page" />

  return (
    <div className="page" data-keys={keys}>
      {screen.kind === 'list' && (
        <>
          <Header
            {...header}
            tools={[
              {
                label: searching ? 'Close search' : 'Search',
                onSelect: () => dispatch({ type: 'query', query: searching ? null : '' }),
              },
              { label: 'Write', onSelect: () => go({ kind: 'compose' }) },
              { label: 'Settings', onSelect: () => go({ kind: 'settings' }) },
            ]}
          />
          {(searching || accounts.length > 1) && (
            <div className="sub">
              {searching ? (
                <input
                  autoFocus
                  className="search"
                  type="search"
                  placeholder="Search all mail"
                  aria-label="Search all mail"
                  value={query}
                  onChange={(event) => dispatch({ type: 'query', query: event.target.value })}
                />
              ) : (
                [{ id: 'all', label: 'All' }, ...accounts].map(({ id, label }) => (
                  <button
                    key={id}
                    type="button"
                    aria-pressed={state.account === id}
                    onClick={() => dispatch({ type: 'account', account: id })}
                  >
                    {label}
                  </button>
                ))
              )}
            </div>
          )}

          {accounts.length === 0 ? (
            <p className="empty">
              No mail accounts yet.{' '}
              <button type="button" className="link" onClick={() => go({ kind: 'settings' })}>
                Connect Gmail
              </button>
            </p>
          ) : (
            <>
              {list?.problem && <p className="problem">{list.problem}</p>}
              {list === null ? (
                <p className="empty">Loading</p>
              ) : threads.length === 0 ? (
                !list.problem && <p className="empty">{emptyText}</p>
              ) : (
                <ThreadList
                  threads={threads}
                  cursor={cursor}
                  accountLabels={mixed ? new Map(accounts.map((account) => [account.id, account.label])) : null}
                  onOpen={open}
                  onToggleRead={(thread) => void act(thread, thread.unread ? 'read' : 'unread')}
                />
              )}
            </>
          )}
        </>
      )}

      {screen.kind === 'thread' && openThread && (
        <Reader
          key={`${openThread.account}:${openThread.id}`}
          thread={openThread}
          accountLabel={labelOf(openThread.account)}
          signature={accounts.find((account) => account.id === openThread.account)?.signature ?? ''}
          header={header}
          onAct={(action) => perform(openThread, action)}
          onReply={(body, files) => sendReply(openThread, body, files)}
        />
      )}

      {screen.kind === 'compose' && (
        <Compose
          draft={state.draft}
          accounts={accounts}
          sending={sending}
          header={header}
          onChange={(draft) => dispatch({ type: 'draft', draft })}
          onSend={() => void sendDraft()}
          onDiscard={() => {
            dispatch({ type: 'draft', draft: emptyDraft(state.draft.account) })
            back()
          }}
        />
      )}

      {screen.kind === 'settings' && <Settings app={app} header={header} onApp={setApp} />}

      {screen.kind === 'help' && <Help header={header} />}

      {state.toast && (
        <p className="toast" role="status">
          {state.toast.text}
          {state.toast.undo && (
            <button type="button" onClick={() => void undo()}>
              Undo
            </button>
          )}
        </p>
      )}
    </div>
  )
}
