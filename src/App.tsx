import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { MOST_LISTED, PAGE_SIZE, type AppState, type OutgoingFile, type Thread, type ThreadAction, type ThreadList as Listing, type Unsubscribed, type View } from '../shared/types'
import { api, ChangedReply, errorText, Locked, Undone, type Hold, type Recipients } from './api'
import { keyLabel, type Command } from './commands'
import { CommandMenu } from './components/CommandMenu'
import { Compose } from './components/Compose'
import { Header, type HeaderProps, type Tool } from './components/Header'
import { Help } from './components/Help'
import { Reader } from './components/Reader'
import { Settings } from './components/Settings'
import { SnoozeMenu } from './components/SnoozeMenu'
import { Subscriptions } from './components/Subscriptions'
import type { ThreadRef } from './subscriptions'
import { rowKey, ThreadList, type Picking } from './components/ThreadList'
import { defaultPeople, isBlank, signedBody, useDraftSaver, type HandedDraft, type Outgoing, type ReplyDraft, type SavedIn } from './drafts'
import { forgetContacts } from './contacts'
import { GRAMMAR_EVENT } from './grammar'
import { conversations, formatAhead, named } from './format'
import { isTyping, shortcutOf } from './keys'
import { singleKeyAllowed } from './shortcuts'
import { canUndo, emptyDraft, escapeStep, forwardDraft, isNewOutgoing, outgoingRows, withOutgoing, type Draft, indexOf, initialState, listKey, noMatchesText, reduce, savedDraft, searchLabel, withPending, type Fetching, type PendingAction, type Screen, type Toast } from './store'

const VIEWS: readonly View[] = ['inbox', 'snoozed', 'drafts', 'sent', 'spam']

const VIEW_LABEL: Readonly<Record<View, string>> = {
  inbox: 'Inbox',
  snoozed: 'Snoozed',
  drafts: 'Drafts',
  sent: 'Sent',
  spam: 'Spam',
}

const SCREEN_TITLE: Readonly<Record<'compose' | 'settings' | 'help' | 'subscriptions', string>> = {
  compose: 'Write',
  settings: 'Settings',
  help: 'Keyboard shortcuts',
  subscriptions: 'Subscriptions',
}

const focusMain = (): void => {
  const main = document.getElementById('main')
  if (!main || main.contains(document.activeElement)) return
  const target = main.querySelector<HTMLElement>('.row[aria-current="true"]') ?? main.querySelector<HTMLElement>('h1') ?? main
  target.focus({ preventScroll: true })
}

const skipToMain = (event: { preventDefault: () => void }): void => {
  event.preventDefault()
  const main = document.getElementById('main')
  const target = main?.querySelector<HTMLElement>('h1') ?? main
  target?.focus()
}

const EMPTY: Readonly<Record<View, string>> = {
  inbox: 'Inbox is clear.',
  spam: 'No spam.',
  sent: 'Nothing sent yet.',
  drafts: 'No drafts.',
  snoozed: 'Nothing snoozed.',
}

const REFRESH_MS = 30_000
const UNDO_SEND_MS = 10_000
const MINUTE = 60_000
const REFRESH_WHILE_TAGGING_MS = 8_000
const SEARCH_DELAY_MS = 250

const DONE: ReadonlySet<ThreadAction> = new Set(['archive', 'spam', 'inbox'])
const MOST_UNDOS = 20
const LIST: Screen = { kind: 'list' }

const depthOf = (entry: unknown): number =>
  typeof entry === 'object' && entry !== null && 'depth' in entry && typeof entry.depth === 'number' ? entry.depth : 0

const UNDONE_BY: Readonly<Record<ThreadAction, (subject: string) => string>> = {
  inbox: (subject) => `Moved ${named(subject)} back to the inbox`,
  spam: (subject) => `Moved ${named(subject)} back to Spam`,
  archive: (subject) => `Archived ${named(subject)} again`,
  read: (subject) => `Marked ${named(subject)} read again`,
  unread: (subject) => `Marked ${named(subject)} unread again`,
}

const ACTS_ON_ENTER = 'button, a[href], select, summary, [role="dialog"]'

const actsOnEnter = (target: EventTarget | null): boolean => target instanceof Element && target.closest(ACTS_ON_ENTER) !== null

export const App = () => {
  const [state, dispatch] = useReducer(reduce, undefined, initialState)
  const listScroll = useRef(0)
  const cache = useRef(new Map<string, Listing>())
  const limits = useRef(new Map<string, number>())
  const [growing, setGrowing] = useState<string | null>(null)
  const latest = useRef(state)
  latest.current = state

  const { app, screen, view, query, list } = state
  const accounts = app?.accounts ?? []
  const searching = query !== null
  const key = listKey(state)
  const [outbound, setOutbound] = useState<readonly Outgoing[]>([])
  const afterFailure = useRef(new Map<string, { readonly edit: () => void; readonly retry: () => void }>())
  const changeOutbound = (id: string, change: Partial<Pick<Outgoing, 'phase' | 'problem' | 'sentAs' | 'sentAt'>>) =>
    setOutbound((shown) => shown.map((reply) => (reply.id === id ? { ...reply, ...change } : reply)))
  const dropOutbound = (id: string) => {
    afterFailure.current.delete(id)
    setOutbound((shown) => shown.filter((reply) => reply.id !== id))
  }
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(new Set())
  const notLeaving = (thread: Thread): Thread | null => {
    if (!thread.draft?.id || !leaving.has(thread.draft.id)) return thread
    if (thread.messages.length === 0) return null
    const { draft: _sent, ...rest } = thread
    return rest
  }
  const threads = withOutgoing((list?.threads ?? []).flatMap((thread) => notLeaving(thread) ?? []), state, outbound)
  const cursor = Math.min(state.cursor, Math.max(0, threads.length - 1))
  const cursorRow = useRef<string | null>(null)
  const shownRows = threads.map(rowKey).join('\n')
  useEffect(() => {
    const followed = threads.find((thread) => rowKey(thread) === cursorRow.current)
    if (followed && followed !== threads[cursor]) dispatch({ type: 'cursorOn', account: followed.account, id: followed.id, shown: threads })
  }, [shownRows])
  useEffect(() => {
    const at = threads[cursor]
    cursorRow.current = at ? rowKey(at) : null
  })
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const chosen = screen.kind === 'list' ? threads.filter((thread) => selected.has(rowKey(thread))) : []
  const anchor = useRef<string | null>(null)
  const [palette, setPalette] = useState(false)
  const searchBox = useRef<HTMLInputElement | null>(null)
  const focusSearch = useRef(false)
  const openThread = screen.kind === 'thread' ? screen.thread : undefined
  const labelOf = (id: string): string => accounts.find((account) => account.id === id)?.label ?? id
  const signatureOf = (id: string): string => accounts.find((account) => account.id === id)?.signature ?? ''

  const refreshAfterSave = () => {
    if (latest.current.screen.kind === 'list') void refreshRef.current()
  }
  const [attachingTo, setAttachingTo] = useState<string | null>(null)
  const attaching = attachingTo !== null && attachingTo === state.draft.key
  const composeSaver = useDraftSaver(
    state.draft,
    { saved: null, content: state.draft },
    {
      onSaved: refreshAfterSave,
      onFailed: (error) => dispatch({ type: 'toast', toast: { text: `Draft not saved: ${errorText(error)}` } }),
      paused: attaching,
    },
  )
  const replies = useRef(new Map<string, ReplyDraft>())
  const replyKey = (thread: Thread): string => `${thread.account}:${thread.id}`
  const [replyVersion, setReplyVersion] = useState(0)
  const outbox = useRef<{ readonly timer: ReturnType<typeof setTimeout>; readonly sendNow: () => void; readonly undo: () => Promise<void> } | null>(null)
  const [outgoing, setOutgoing] = useState(false)
  const hold = (saved: SavedIn | null) => {
    if (saved) setLeaving((ids) => new Set(ids).add(saved.id))
  }
  const release = (saved: SavedIn | null) => {
    if (!saved) return
    setLeaving((ids) => {
      const next = new Set(ids)
      next.delete(saved.id)
      return next
    })
  }

  const queueSend = (
    handed: HandedDraft,
    deliver: (hold: Hold) => Promise<'release' | 'keep'>,
    undo: () => void,
    sending: () => void,
  ) => {
    void handed.settled.then(hold)
    const done = () => void handed.settled.then(release)
    outbox.current?.sendNow()
    const holdId = crypto.randomUUID()
    const entry = {
      timer: setTimeout(() => {
        if (outbox.current === entry) {
          outbox.current = null
          setOutgoing(false)
        }
        sending()
      }, UNDO_SEND_MS),
      sendNow: () => {
        clearTimeout(entry.timer)
        sending()
        void api.endHold(holdId, 'now').catch(() => undefined)
      },
      undo: async () => {
        clearTimeout(entry.timer)
        const undone = await api.endHold(holdId, 'undo').then((answer) => answer.undone, () => false)
        if (!undone) {
          sending()
          dispatch({ type: 'toast', toast: { text: 'Too late to undo: it is already on its way.' } })
          return
        }
        done()
        undo()
      },
    }
    outbox.current = entry
    setOutgoing(true)
    void deliver({ id: holdId, ms: UNDO_SEND_MS })
      .catch(() => 'release' as const)
      .then((after) => {
        if (after === 'release') done()
      })
  }

  const undoSend = () => {
    const entry = outbox.current
    if (!entry) return
    outbox.current = null
    setOutgoing(false)
    void entry.undo()
  }

  const clock = useRef(0)
  const pending = useRef(new Map<string, PendingAction & { readonly done: number | null }>())
  const shownAt = useRef(0)

  const sendAction = async (
    account: string,
    id: string,
    action: ThreadAction,
    run: () => Promise<unknown> = () => api.act(account, id, action),
  ): Promise<void> => {
    const key = `${account}:${id}`
    const entry = { account, id, action, done: null }
    pending.current.set(key, entry)
    try {
      await run()
    } finally {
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
      const answer = await api.threads(asked.view, asked.account, asked.query?.trim() ?? '', limits.current.get(askedKey) ?? PAGE_SIZE)
      if (askedAt < shownAt.current) return
      const unseen = [...pending.current.values()].filter((step) => step.done === null || step.done > askedAt)
      result = withPending(answer, asked, unseen)
      cache.current.set(askedKey, result)
      for (const [key, step] of pending.current) if (step.done !== null && step.done < askedAt) pending.current.delete(key)
    } catch (error) {
      const shown = latest.current.list
      const count = latest.current.unread?.count ?? shown?.unread ?? 0
      result = { threads: shown?.threads ?? [], unread: count, problem: errorText(error) }
    }
    if (listKey(latest.current) === askedKey) {
      shownAt.current = askedAt
      dispatch({ type: 'list', list: result, fresh: true })
      if (!result.problem) setOutbound((shown) => shown.filter((mail) => mail.phase !== 'sent' || (mail.sentAt ?? 0) > askedAt))
    }
    if (asked.query === null) void prefetch(asked.account)
  }, [])

  const limit = limits.current.get(key) ?? PAGE_SIZE
  const canGrow = list?.more === true && limit < MOST_LISTED && growing !== key

  const loadMore = async () => {
    const at = listKey(latest.current)
    if (growing === at) return
    limits.current.set(at, Math.min((limits.current.get(at) ?? PAGE_SIZE) + PAGE_SIZE, MOST_LISTED))
    setGrowing(at)
    await refresh()
    setGrowing((still) => (still === at ? null : still))
  }

  const refreshRef = useRef(refresh)
  refreshRef.current = refresh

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
        }
        prefetching.current.delete(key)
      }),
    )
  }

  const setApp = useCallback((next: AppState) => dispatch({ type: 'app', app: next }), [])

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

  const screens = useRef<Screen[]>([LIST])

  useEffect(() => {
    void loadApp()
    if (location.hash === '#settings') {
      history.replaceState(null, '', location.pathname)
      screens.current = [LIST, { kind: 'settings' }]
      history.pushState({ depth: 1 }, '')
      dispatch({ type: 'screen', screen: { kind: 'settings' } })
    }
    const onHash = () => {
      if (location.hash !== '#settings') return
      if (latest.current.screen.kind === 'list') listScroll.current = window.scrollY
      if (latest.current.screen.kind !== 'settings') screens.current.push({ kind: 'settings' })
      history.replaceState({ depth: screens.current.length - 1 }, '', location.pathname)
      dispatch({ type: 'screen', screen: { kind: 'settings' } })
      window.scrollTo(0, 0)
      void loadApp()
    }
    window.addEventListener('hashchange', onHash)
    return () => window.removeEventListener('hashchange', onHash)
  }, [loadApp])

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

  const dismissToast = () => dispatch({ type: 'toast', toast: null })

  const show = (next: Screen) => {
    screens.current[screens.current.length - 1] = next
    dispatch({ type: 'screen', screen: next })
  }

  const go = (next: Screen) => {
    const now = latest.current.screen
    if (now.kind === next.kind) {
      show(next)
      window.scrollTo(0, 0)
      return
    }
    if (now.kind === 'list') listScroll.current = window.scrollY
    screens.current.push(next)
    history.pushState({ depth: screens.current.length - 1 }, '')
    dispatch({ type: 'screen', screen: next })
    window.scrollTo(0, 0)
  }
  const back = () => history.back()
  const home = () => {
    const depth = screens.current.length - 1
    if (depth > 0) history.go(-depth)
    else if (latest.current.screen.kind !== 'list') show(LIST)
  }

  useEffect(() => {
    const onPop = (event: PopStateEvent) => {
      if (latest.current.screen.kind === 'compose') void composeSaver.flush()
      const depth = depthOf(event.state)
      const kept = screens.current.slice(0, depth + 1)
      screens.current = kept.length === depth + 1 ? kept : [LIST]
      const shown = screens.current.at(-1) ?? LIST
      const listed = shown.kind === 'thread' ? latest.current.list?.threads.find((thread) => rowKey(thread) === rowKey(shown.thread)) : undefined
      dispatch({ type: 'screen', screen: listed ? { kind: 'thread', thread: listed } : shown })
      if (shown.kind === 'list') requestAnimationFrame(() => window.scrollTo(0, listScroll.current))
      else window.scrollTo(0, 0)
    }
    window.addEventListener('popstate', onPop)
    return () => window.removeEventListener('popstate', onPop)
  }, [])

  useEffect(() => {
    setSelected(new Set())
    anchor.current = null
  }, [key])

  const selectView = (next: View) => {
    if (screen.kind !== 'list') home()
    dispatch({ type: 'view', view: next })
  }

  const findMail = () => {
    focusSearch.current = true
    if (latest.current.screen.kind !== 'list') home()
    if (latest.current.query === null) dispatch({ type: 'query', query: '' })
    else if (searchBox.current) {
      focusSearch.current = false
      searchBox.current.focus()
      searchBox.current.select()
    }
  }

  const pick = (thread: Thread, how: Picking) => {
    const at = indexOf(threads, thread.account, thread.id)
    const from = anchor.current === null ? -1 : threads.findIndex((each) => rowKey(each) === anchor.current)
    anchor.current = rowKey(thread)
    setSelected((was) => {
      const next = new Set(was)
      if (how === 'run' && from !== -1 && at !== -1) {
        for (const each of threads.slice(Math.min(from, at), Math.max(from, at) + 1)) next.add(rowKey(each))
      } else if (next.has(rowKey(thread))) next.delete(rowKey(thread))
      else next.add(rowKey(thread))
      return next
    })
  }

  const stillSending = (thread: Thread): boolean => {
    if (!isNewOutgoing(thread, outbound)) return false
    dispatch({ type: 'toast', toast: { text: 'This email is still being sent.' } })
    return true
  }

  const act = async (thread: Thread, action: ThreadAction, done?: { text: string; undo: ThreadAction }) => {
    if (stillSending(thread)) return
    dispatch({ type: 'acted', account: thread.account, id: thread.id, action })
    if (done) {
      dispatch({
        type: 'toast',
        toast: { text: done.text, undo: { account: thread.account, id: thread.id, action: done.undo, subject: thread.subject } },
      })
    }
    try {
      await sendAction(thread.account, thread.id, action)
    } catch (error) {
      dispatch({ type: 'toast', toast: { text: `That did not work: ${errorText(error)}` } })
    }
    void refresh()
  }

  const undos = useRef<readonly Toast[]>([])
  useEffect(() => {
    const toast = state.toast
    if (canUndo(toast) && !undos.current.includes(toast)) undos.current = [...undos.current, toast].slice(-MOST_UNDOS)
  }, [state.toast])

  const undoLatest = () => {
    if (outbox.current) undoSend()
    else void undo(undos.current.at(-1))
  }

  const undo = async (toast: Toast | undefined) => {
    if (!toast) {
      dispatch({ type: 'toast', toast: { text: 'Nothing to undo.' } })
      return
    }
    undos.current = undos.current.filter((each) => each !== toast)
    const { undo: step, restore, revert } = toast
    const undone = (text: string) => dispatch({ type: 'toast', toast: { text } })
    const failed = (error: unknown) => dispatch({ type: 'toast', toast: { text: `Not undone: ${errorText(error)}` } })
    dispatch({ type: 'toast', toast: null })
    if (revert) {
      await revert().then(() => undone(toast.undone ?? 'Undone'), failed)
      void refresh()
      return
    }
    if (restore) {
      await composeSaver.flush()
      composeSaver.restart(null, null)
      dispatch({ type: 'draft', draft: { ...restore, key: crypto.randomUUID() } })
      go({ kind: 'compose' })
      return
    }
    if (!step) return
    await sendAction(step.account, step.id, step.action).then(() => undone(UNDONE_BY[step.action](step.subject)), failed)
    void refresh()
  }

  const fetchFiles = async (key: string, fetching: Fetching | null) => {
    if (!fetching || fetching.attachments.length === 0) return
    setAttachingTo(key)
    try {
      for (const attachment of fetching.attachments) {
        try {
          const file = await api.fetchAttachment(fetching.account, fetching.id, fetching.messageId, attachment)
          dispatch({ type: 'draftFiles', key, files: [file] })
        } catch (error) {
          dispatch({
            type: 'toast',
            toast: { text: `${attachment.name} could not be added, so saving or sending this draft leaves it out: ${errorText(error)}` },
          })
        }
      }
    } finally {
      setAttachingTo((current) => (current === key ? null : current))
    }
  }

  const openSaved = async (thread: Thread) => {
    if (thread.draft?.id && leaving.has(thread.draft.id)) {
      dispatch({ type: 'toast', toast: { text: 'This draft is being sent.' } })
      return
    }
    if (thread.draft?.partial) {
      dispatch({ type: 'toast', toast: { text: 'This draft is too long to open here. Finish it in Gmail.' } })
      return
    }
    if (thread.draft && !thread.draft.id) {
      dispatch({ type: 'toast', toast: { text: 'Still looking up this draft. Try again in a moment.' } })
      void refresh()
      return
    }
    const loaded = savedDraft(thread)
    if (!loaded) return
    await composeSaver.flush()
    composeSaver.restart(thread.draft?.id ? { id: thread.draft.id, account: thread.account } : null, loaded.draft)
    dispatch({ type: 'draft', draft: loaded.draft })
    go({ kind: 'compose' })
    void fetchFiles(loaded.draft.key, loaded.fetching)
  }

  const open = (thread: Thread) => {
    if (stillSending(thread)) return
    if (thread.messages.length === 0 && thread.draft) {
      void openSaved(thread)
      return
    }
    go({ kind: 'thread', thread })
    if (thread.unread) void act(thread, 'read')
  }

  const point = (thread: Thread) => dispatch({ type: 'cursorOn', account: thread.account, id: thread.id, shown: threads })

  const openRow = (thread: Thread) => {
    point(thread)
    open(thread)
  }

  const neighbor = (thread: Thread, offset: number): Thread | undefined => {
    const index = indexOf(threads, thread.account, thread.id)
    return index === -1 ? undefined : threads[index + offset]
  }

  const perform = (thread: Thread, action: ThreadAction, archived = `Archived ${named(thread.subject)}`) => {
    const next = screen.kind === 'thread' && DONE.has(action) ? neighbor(thread, 1) : undefined
    if (screen.kind === 'thread' && !next) back()
    if (action === 'archive') void act(thread, 'archive', { text: archived, undo: 'inbox' })
    else if (action === 'spam') void act(thread, 'spam', { text: `Moved ${named(thread.subject)} to Spam`, undo: 'inbox' })
    else if (action === 'inbox') {
      void act(thread, 'inbox', { text: `Moved ${named(thread.subject)} to the inbox`, undo: thread.inSpam ? 'spam' : 'archive' })
    } else void act(thread, action)
    if (next) openRow(next)
  }

  const [snoozing, setSnoozing] = useState<readonly Thread[] | null>(null)

  const settle = (requests: readonly Promise<unknown>[], failed: (missed: number, error: unknown) => string) => {
    void Promise.allSettled(requests)
      .then((results) => {
        const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected')
        if (failures[0]) dispatch({ type: 'toast', toast: { text: failed(failures.length, failures[0].reason) } })
      })
      .finally(() => void refresh())
  }

  const snoozeOne = (thread: Thread, until: number) => {
    dispatch({ type: 'acted', account: thread.account, id: thread.id, action: 'archive' })
    const request = sendAction(thread.account, thread.id, 'archive', () => api.snooze(thread.account, thread.id, until))
    const before = thread.snoozedUntil
    const revert = async () => {
      if (!(await request.then(() => true, () => false))) return
      if (before !== undefined && before > Date.now() + MINUTE) await api.snooze(thread.account, thread.id, before)
      else if (!thread.inInbox) await api.cancelSnooze(thread.account, thread.id, false)
      else {
        dispatch({ type: 'acted', account: thread.account, id: thread.id, action: 'inbox' })
        await sendAction(thread.account, thread.id, 'inbox', () => api.cancelSnooze(thread.account, thread.id, true))
      }
    }
    return { request, revert }
  }

  const snooze = (many: readonly Thread[], until: number) => {
    setSnoozing(null)
    setSelected(new Set())
    const only = many.length === 1 ? many[0] : undefined
    const next = screen.kind === 'thread' && only ? neighbor(only, 1) : undefined
    if (screen.kind === 'thread' && !next) back()
    const done = many.map((thread) => snoozeOne(thread, until))
    const what = only ? named(only.subject) : conversations(many.length)
    dispatch({
      type: 'toast',
      toast: {
        text: `Snoozed ${what} until ${formatAhead(until)}`,
        revert: async () => void (await Promise.all(done.map((each) => each.revert()))),
        undone: `Brought ${what} back`,
      },
    })
    settle(
      done.map((each) => each.request),
      (missed, error) => `Not snoozed${only ? '' : ` (${missed} of ${many.length})`}: ${errorText(error)}`,
    )
    if (next) openRow(next)
  }

  const actOnAll = (refs: readonly ThreadRef[], action: ThreadAction) => {
    if (refs.length === 0) return
    for (const ref of refs) dispatch({ type: 'acted', account: ref.account, id: ref.id, action })
    const requests = refs.map((ref) => sendAction(ref.account, ref.id, action))
    const what = conversations(refs.length)
    if (action === 'archive' || action === 'spam') {
      const moveBack = async () => {
        await Promise.allSettled(requests)
        await Promise.all(refs.map((ref) => sendAction(ref.account, ref.id, 'inbox')))
      }
      dispatch({
        type: 'toast',
        toast: { text: action === 'archive' ? `Archived ${what}` : `Moved ${what} to Spam`, revert: moveBack, undone: `Moved ${what} back to the inbox` },
      })
    }
    settle(requests, (missed, error) => `${missed} of ${refs.length} did not work: ${errorText(error)}`)
  }

  const performMany = (many: readonly Thread[], action: ThreadAction) => {
    const fits = (thread: Thread): boolean =>
      !isNewOutgoing(thread, outbound) && (action === 'archive' ? thread.inInbox : action === 'spam' ? !thread.inSpam : true)
    const acting = many.filter(fits)
    if (acting.length > 0 && DONE.has(action)) setSelected(new Set())
    actOnAll(acting, action)
  }

  const unsubscribed = (thread: Thread, done: Unsubscribed) => {
    const text =
      done.via === 'mail'
        ? `Unsubscribe sent to ${done.to}`
        : done.via === 'web'
          ? `Opened ${URL.parse(done.to)?.hostname ?? done.to} to finish unsubscribing`
          : `Unsubscribed from ${done.to}`
    const current = latest.current.screen
    const stillOpen = current.kind === 'thread' && current.thread.account === thread.account && current.thread.id === thread.id
    if (!thread.inInbox) dispatch({ type: 'toast', toast: { text } })
    else if (stillOpen) perform(thread, 'archive', `${text}, and archived`)
    else void act(thread, 'archive', { text: `${text}, and archived`, undo: 'inbox' })
  }

  const forward = async (thread: Thread) => {
    if (thread.messages.some((message) => message.partial)) {
      dispatch({ type: 'toast', toast: { text: 'This conversation is too long to forward from here. Forward it in Gmail.' } })
      return
    }
    const when = (time: number) => new Date(time).toLocaleString([], { dateStyle: 'medium', timeStyle: 'short' })
    const forwarded = forwardDraft(thread, accounts.find((account) => account.id === thread.account)?.email ?? 'me', when)
    if (!forwarded) return
    await composeSaver.flush()
    composeSaver.restart(null, null)
    dispatch({ type: 'draft', draft: forwarded.draft })
    go({ kind: 'compose' })
    void fetchFiles(forwarded.draft.key, forwarded.fetching)
  }

  const keepAside = async (mail: Draft, saved: SavedIn | null, why: string) => {
    const kept =
      saved ??
      (await api
        .saveDraft(mail)
        .then((result) => ({ id: result.id, account: mail.account }))
        .catch(() => null))
    dispatch({ type: 'toast', toast: kept ? { text: `${why} It is in Drafts.` } : { text: why, restore: mail } })
  }

  const restoreCompose = async (mail: Draft, saved: SavedIn | null, failure: string | null) => {
    if (!isBlank(latest.current.draft)) {
      await keepAside(mail, saved, failure ? `Not sent: ${failure}` : 'Not sent.')
      void refresh()
      return
    }
    await composeSaver.flush()
    composeSaver.restart(saved, null)
    dispatch({ type: 'draft', draft: { ...mail, key: crypto.randomUUID() } })
    if (latest.current.screen.kind !== 'compose') go({ kind: 'compose' })
    if (failure) dispatch({ type: 'toast', toast: { text: `Not sent: ${failure}` } })
  }

  const sendDraft = () => {
    const mail = state.draft
    const handed = composeSaver.handOff()
    const sentDraft = handed.now?.account === mail.account ? handed.now.id : undefined
    dispatch({ type: 'draft', draft: emptyDraft(mail.account) })
    back()
    const id = crypto.randomUUID()
    setOutbound((shown) => [
      ...shown,
      { id, account: mail.account, replyingTo: null, to: mail.to, subject: mail.subject, body: signedBody(mail.body, signatureOf(mail.account)), files: mail.files, at: Date.now(), phase: 'held' },
    ])
    queueSend(
      handed,
      async (hold) => {
        try {
          await api.send(mail, hold, sentDraft)
          const saved = await handed.settled
          if (saved && saved.id !== sentDraft) void api.deleteDraft(saved.account, saved.id).catch(() => undefined)
          changeOutbound(id, { phase: 'sent', sentAt: ++clock.current })
          forgetContacts()
          dispatch({ type: 'toast', toast: { text: 'Sent' } })
        } catch (error) {
          if (error instanceof Undone) return 'release'
          dropOutbound(id)
          await restoreCompose(mail, await handed.settled, errorText(error))
        }
        await refresh()
        return 'release'
      },
      () =>
        void handed.settled.then((saved) => {
          dropOutbound(id)
          return restoreCompose(mail, saved, null)
        }),
      () => changeOutbound(id, { phase: 'sending' }),
    )
  }

  const discardDraft = async () => {
    const mail = state.draft
    dispatch({ type: 'draft', draft: emptyDraft(mail.account) })
    back()
    const saved = await composeSaver.stop()
    if (saved) void api.deleteDraft(saved.account, saved.id).catch(() => undefined)
    if (!isBlank(mail)) dispatch({ type: 'toast', toast: { text: 'Draft discarded', restore: mail } })
    void refresh()
  }

  const sendReply = (thread: Thread, body: string, files: readonly OutgoingFile[], people: Recipients, handed: HandedDraft) => {
    const stillOpen = () => {
      const current = latest.current.screen
      return current.kind === 'thread' && current.thread.account === thread.account && current.thread.id === thread.id
    }
    const restore = (shown: Thread, draft: ReplyDraft) => {
      const key = replyKey(thread)
      const newer = replies.current.get(key)
      const writing = newer !== undefined && (newer.body.trim() !== '' || newer.files.length > 0)
      if (writing && newer.saved && draft.saved) void api.deleteDraft(draft.saved.account, draft.saved.id).catch(() => undefined)
      replies.current.set(
        key,
        writing
          ? {
              ...newer,
              body: `${draft.body.trimEnd()}\n\n${newer.body}`,
              files: [...draft.files, ...newer.files],
              saved: newer.saved ?? draft.saved,
              unsaved: true,
              ...(draft.note ? { note: draft.note } : {}),
            }
          : { ...draft, at: Date.now(), unsaved: true, ...(draft.saved ? { savedAt: Date.now() } : {}) },
      )
      setReplyVersion((version) => version + 1)
      if (stillOpen()) dispatch({ type: 'screen', screen: { kind: 'thread', thread: shown } })
      else go({ kind: 'thread', thread: shown })
    }
    const latestThread = (): Thread => {
      const current = latest.current.screen
      return current.kind === 'thread' && current.thread.account === thread.account && current.thread.id === thread.id ? current.thread : thread
    }
    const id = crypto.randomUUID()
    setOutbound((shown) => [
      ...shown,
      { id, account: thread.account, replyingTo: thread, to: people.to, subject: thread.subject, body: signedBody(body, signatureOf(thread.account)), files, at: Date.now(), phase: 'held' },
    ])
    const sentDraft = handed.now?.account === thread.account ? handed.now.id : undefined
    queueSend(
      handed,
      async (hold) => {
        try {
          const updated = await api.reply(thread, body, files, people, hold, sentDraft)
          const saved = await handed.settled
          if (saved && saved.id !== sentDraft) void api.deleteDraft(saved.account, saved.id).catch(() => undefined)
          if (stillOpen()) dispatch({ type: 'screen', screen: { kind: 'thread', thread: updated } })
          changeOutbound(id, { phase: 'sent', sentAs: updated, sentAt: ++clock.current })
          forgetContacts()
          dispatch({ type: 'toast', toast: { text: 'Sent' } })
        } catch (error) {
          if (error instanceof Undone) return 'release'
          const saved = await handed.settled
          const problem = `Not sent: ${errorText(error)}`
          if (error instanceof ChangedReply) {
            dropOutbound(id)
            restore(error.thread, { body, files, people: defaultPeople(error.thread), saved, review: true, note: problem })
            await refresh()
            return 'release'
          }
          afterFailure.current.set(id, {
            edit: () => {
              dropOutbound(id)
              release(saved)
              restore(latestThread(), { body, files, people, saved, note: problem })
            },
            retry: () => {
              dropOutbound(id)
              sendReply(latestThread(), body, files, people, { now: saved, settled: Promise.resolve(saved) })
            },
          })
          changeOutbound(id, { phase: 'failed', problem })
          if (!stillOpen()) go({ kind: 'thread', thread })
          await refresh()
          return 'keep'
        }
        await refresh()
        return 'release'
      },
      () =>
        void handed.settled.then((saved) => {
          dropOutbound(id)
          restore(latestThread(), { body, files, people, saved })
        }),
      () => changeOutbound(id, { phase: 'sending' }),
    )
  }

  const keyboardFocus = useRef<EventTarget | null>(null)
  useEffect(() => {
    const onFocusIn = (event: FocusEvent) => {
      keyboardFocus.current = event.target instanceof Element && event.target.matches(':focus-visible') ? event.target : null
    }
    const onFocusOut = () => {
      keyboardFocus.current = null
    }
    window.addEventListener('focusin', onFocusIn)
    window.addEventListener('focusout', onFocusOut)
    return () => {
      window.removeEventListener('focusin', onFocusIn)
      window.removeEventListener('focusout', onFocusOut)
    }
  }, [])

  const target = openThread ?? (screen.kind === 'list' ? threads[cursor] : undefined)
  const many = chosen.length > 0 ? chosen : null
  const onList = screen.kind === 'list'
  const browsing = onList || screen.kind === 'thread'

  const move = (offset: number) => {
    if (onList) dispatch({ type: 'cursor', delta: offset, max: threads.length - 1 })
    if (onList && offset > 0 && cursor === threads.length - 1 && canGrow) void loadMore()
    const next = openThread && neighbor(openThread, offset)
    if (next) openRow(next)
  }

  const extend = (offset: number) => {
    if (!onList || !target) return
    const next = threads[cursor + offset]
    setSelected((was) => {
      const grown = new Set(was).add(rowKey(target))
      return next ? grown.add(rowKey(next)) : grown
    })
    anchor.current = rowKey(next ?? target)
    move(offset)
  }

  const selectAll = () => {
    setSelected(new Set(threads.map(rowKey)))
    anchor.current = null
  }

  const snoozable = (thread: Thread): boolean => !thread.inSpam && thread.messages.length > 0 && !isNewOutgoing(thread, outbound)

  const replyTo = (thread: Thread) => {
    if (!openThread) openRow(thread)
    requestAnimationFrame(() => document.getElementById('reply')?.focus())
  }

  const toggleRead = (thread: Thread) => {
    if (onList && thread.unread) {
      perform(thread, 'read')
      dispatch({ type: 'cursor', delta: 1, max: threads.length - 1 })
    } else perform(thread, 'unread')
  }

  const anyUnread = many?.some((thread) => thread.unread) === true

  const forMany = (all: readonly Thread[]): Command[] => {
    const what = conversations(all.length)
    return [
      ...(all.some((thread) => thread.inInbox) ? [{ key: 'e', label: `Archive ${what}`, tool: 'Archive', run: () => performMany(all, 'archive') }] : []),
      ...(all.every(snoozable) ? [{ key: 'b', label: `Snooze ${what}`, tool: 'Snooze', run: () => setSnoozing(all) }] : []),
      ...(all.some((thread) => !thread.inSpam) ? [{ key: '!', label: `Mark ${what} as spam`, tool: 'Spam', run: () => performMany(all, 'spam') }] : []),
      anyUnread
        ? { key: 'u', label: `Mark ${what} read`, tool: 'Mark read', run: () => performMany(all, 'read') }
        : { key: 'u', label: `Mark ${what} unread`, tool: 'Mark unread', run: () => performMany(all, 'unread') },
      { key: 'Escape', label: 'Clear selection', tool: 'Clear', run: () => setSelected(new Set()) },
    ]
  }

  const forOne = (thread: Thread): Command[] => {
    const back = thread.inSpam ? 'Not spam' : 'Move to inbox'
    const snoozed = thread.snoozedUntil === undefined ? 'Snooze' : `Snoozed until ${formatAhead(thread.snoozedUntil)}`
    return [
      thread.inInbox
        ? { key: 'e', label: 'Archive', tool: 'Archive', run: () => perform(thread, 'archive') }
        : { key: null, label: back, tool: back, run: () => perform(thread, 'inbox') },
      ...(snoozable(thread)
        ? [{ key: 'b', label: thread.messages.at(-1)?.mine ? 'Bring back if no reply' : 'Snooze', tool: snoozed, run: () => !stillSending(thread) && setSnoozing([thread]) }]
        : []),
      ...(thread.inSpam ? [] : [{ key: '!', label: 'Mark as spam', tool: 'Spam', run: () => perform(thread, 'spam') }]),
      onList && thread.unread
        ? { key: 'u', label: 'Mark read', run: () => toggleRead(thread) }
        : { key: 'u', label: 'Mark unread', tool: 'Unread', run: () => toggleRead(thread) },
      ...(thread.inSpam ? [] : [{ key: 'r', label: 'Reply', run: () => replyTo(thread) }]),
      { key: 'f', label: 'Forward', run: () => void forward(thread) },
    ]
  }

  const toolsOf = (from: readonly Command[]): Tool[] =>
    from.flatMap((command) => (command.tool ? [{ label: command.tool, ...(command.key ? { keys: keyLabel(command.key) } : {}), onSelect: command.run }] : []))

  const commands: readonly Command[] = [
    ...(browsing
      ? [
          { key: 'j', label: 'Next conversation', run: () => move(1), unlisted: true },
          { key: 'k', label: 'Previous conversation', run: () => move(-1), unlisted: true },
        ]
      : []),
    ...(onList && target
      ? [
          { key: 'Enter', label: 'Open', run: () => openRow(target), unlisted: true },
          { key: 'J', label: 'Select and go down', run: () => extend(1), unlisted: true },
          { key: 'K', label: 'Select and go up', run: () => extend(-1), unlisted: true },
          { key: 'x', label: selected.has(rowKey(target)) ? 'Deselect' : 'Select', run: () => pick(target, 'one') },
        ]
      : []),
    ...(many ? forMany(many) : target ? forOne(target) : []),
    ...(onList && threads.length > 0 ? [{ key: null, label: 'Select all', run: selectAll }] : []),
    { key: 'z', label: 'Undo', run: undoLatest },
    { key: 'c', label: 'Write', run: () => go({ kind: 'compose' }) },
    ...(screen.kind === 'compose' || (openThread && !openThread.inSpam)
      ? [{ key: null, label: 'Fix grammar', run: () => window.dispatchEvent(new CustomEvent(GRAMMAR_EVENT)) }]
      : []),
    { key: '/', label: 'Search', run: findMail },
    { key: '1', label: 'Go to Inbox', run: () => selectView('inbox') },
    { key: '2', label: 'Go to Snoozed', run: () => selectView('snoozed') },
    { key: '3', label: 'Go to Drafts', run: () => selectView('drafts') },
    { key: '4', label: 'Go to Sent', run: () => selectView('sent') },
    { key: '5', label: 'Go to Spam', run: () => selectView('spam') },
    { key: null, label: 'Subscriptions, unsubscribe in bulk', run: () => go({ kind: 'subscriptions' }) },
    { key: null, label: 'Settings', run: () => go({ kind: 'settings' }) },
    { key: '?', label: 'Keyboard shortcuts', run: () => go({ kind: 'help' }) },
  ]

  const runCommand = (command: Command) => {
    setPalette(false)
    command.run()
  }

  useEffect(() => {
    const known = new Set(commands.flatMap((command) => (command.key ? [command.key] : [])))
    const onKey = (event: KeyboardEvent) => {
      if (snoozing || palette) return
      const typing = isTyping(event.target)
      const pressed = shortcutOf(event, known)
      if ((event.metaKey || event.ctrlKey) && !event.altKey && !event.shiftKey) {
        const step = pressed === 'k' ? () => setPalette(true) : typing ? null : pressed === 'z' ? undoLatest : pressed === 'a' && onList && threads.length > 0 ? selectAll : null
        if (!step) return
        event.preventDefault()
        step()
        return
      }
      if (event.key === 'Escape') {
        if (event.defaultPrevented) return
        const step = escapeStep({
          screen: screen.kind,
          searching,
          selected: chosen.length,
          typingIn: typing ? (event.target === searchBox.current ? 'search' : 'field') : null,
          blankQuery: (query ?? '').trim() === '',
        })
        if (typing) (event.target as HTMLElement).blur()
        if (step === 'back') back()
        else if (step === 'closeSearch') dispatch({ type: 'query', query: null })
        else if (step === 'clearSelection') setSelected(new Set())
        else if (step === 'nothing' && latest.current.toast) dismissToast()
        return
      }
      if (typing || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'Enter' && event.target === keyboardFocus.current && actsOnEnter(event.target)) return
      if (pressed === null || !singleKeyAllowed(pressed)) return
      const command = commands.find((each) => each.key === pressed)
      if (!command) return
      event.preventDefault()
      command.run()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  useEffect(() => {
    const onCommand = (event: Event) => {
      const asked = event instanceof CustomEvent ? event.detail : null
      if (asked === 'compose') go({ kind: 'compose' })
      else if (asked === 'search') findMail()
      else if (asked === 'settings') go({ kind: 'settings' })
      else if (asked === 'help') go({ kind: 'help' })
      else if (asked === 'commands') setPalette(true)
    }
    window.addEventListener('minimail-command', onCommand)
    return () => window.removeEventListener('minimail-command', onCommand)
  })

  const header: HeaderProps = {
    current: (screen.kind === 'list' || screen.kind === 'thread') && !searching ? view : null,
    unread: state.unread?.count ?? 0,
    onView: selectView,
  }

  const unreadCount = state.unread?.count ?? 0
  const titled =
    screen.kind === 'thread'
      ? openThread?.subject ?? ''
      : screen.kind === 'list'
        ? searching
          ? 'Search'
          : `${VIEW_LABEL[view]}${view === 'inbox' && unreadCount > 0 ? ` (${unreadCount} unread)` : ''}`
        : SCREEN_TITLE[screen.kind]
  useEffect(() => {
    document.title = titled.trim() === '' ? 'Minimail' : `${titled} – Minimail`
  }, [titled])

  const shownScreen = useRef(screen.kind)
  useEffect(() => {
    if (shownScreen.current === screen.kind) return
    shownScreen.current = screen.kind
    requestAnimationFrame(focusMain)
  }, [screen.kind])

  const mixed = state.account === 'all' && accounts.length > 1
  const scope = state.account === 'all' ? null : labelOf(state.account)
  const emptyText = searching && query.trim() !== '' ? noMatchesText(query.trim(), scope) : EMPTY[view]

  if (locked) {
    return (
      <main className="page">
        <h1 className="visually-hidden">Minimail</h1>
        <p className="empty">{locked}</p>
      </main>
    )
  }
  if (!app) return <div className="page" aria-busy="true" />

  return (
    <div className="page">
      <a className="skip-link" href="#main" onClick={skipToMain}>
        Skip to content
      </a>
      {screen.kind === 'list' && (
        <>
          <Header
            {...header}
            tools={many ? toolsOf(forMany(many)) : [
              searching
                ? { label: 'Close search', keys: 'Esc', onSelect: () => dispatch({ type: 'query', query: null }) }
                : { label: 'Search', keys: '/', onSelect: findMail },
              { label: 'Write', keys: 'C', onSelect: () => go({ kind: 'compose' }) },
              { label: 'Settings', keys: '⌘K', title: 'Settings (⌘K finds every command)', onSelect: () => go({ kind: 'settings' }) },
            ]}
          />
          <main id="main" tabIndex={-1}>
          <h1 className="visually-hidden" tabIndex={-1}>
            {searching ? 'Search results' : VIEW_LABEL[view]}
          </h1>
          {(searching || accounts.length > 1 || many) && (
            <div className="sub">
              {searching && (
                <div role="search" className="search-box">
                <input
                  ref={(input) => {
                    searchBox.current = input
                    if (!input || !focusSearch.current) return
                    focusSearch.current = false
                    input.focus()
                    input.select()
                  }}
                  className="search"
                  type="search"
                  placeholder={searchLabel(scope)}
                  aria-label={searchLabel(scope)}
                  value={query}
                  onChange={(event) => dispatch({ type: 'query', query: event.target.value })}
                  onKeyDown={(event) => {
                    if (event.nativeEvent.isComposing) return
                    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
                    const hit = threads[cursor]
                    if (step !== 0) dispatch({ type: 'cursor', delta: step, max: threads.length - 1 })
                    else if (event.key === 'Enter' && hit) openRow(hit)
                    else return
                    event.preventDefault()
                  }}
                />
                </div>
              )}
              {many ? (
                <span className="picked-count" role="status">
                  {many.length} selected
                </span>
              ) : searching ? null : (
                <div className="account-filter" role="group" aria-labelledby="account-filter-label">
                  <span id="account-filter-label" className="faint">
                    Accounts
                  </span>
                  {[{ id: 'all', label: 'All' }, ...accounts].map(({ id, label }) => (
                    <button
                      key={id}
                      type="button"
                      aria-pressed={state.account === id}
                      onClick={() => dispatch({ type: 'account', account: id })}
                    >
                      {label}
                    </button>
                  ))}
                </div>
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
                  selected={selected}
                  onPick={pick}
                  accountLabels={mixed ? new Map(accounts.map((account) => [account.id, account.label])) : null}
                  onOpen={openRow}
                  onPoint={point}
                  drafts={view === 'drafts' && !searching}
                  snoozed={view === 'snoozed' && !searching}
                  outgoing={outgoingRows(outbound)}
                  onToggleRead={(thread) => void act(thread, thread.unread ? 'read' : 'unread')}
                  more={list.more === true && limit < MOST_LISTED ? { loading: growing === key, onMore: () => void loadMore() } : null}
                />
              )}
            </>
          )}
          </main>
        </>
      )}

      {screen.kind === 'thread' && openThread && (
        <Reader
          key={`${openThread.account}:${openThread.id}:${replyVersion}`}
          thread={notLeaving(openThread) ?? openThread}
          accountLabel={labelOf(openThread.account)}
          signature={signatureOf(openThread.account)}
          pictures={app.settings.pictures}
          header={header}
          tools={toolsOf(forOne(openThread))}
          onReply={(body, files, people, saved) => sendReply(openThread, body, files, people, saved)}
          outgoing={outbound.filter(
            (mail) => mail.phase !== 'sent' && mail.account === openThread.account && mail.replyingTo?.id === openThread.id,
          )}
          onUndo={undoSend}
          onEdit={(id) => afterFailure.current.get(id)?.edit()}
          onRetry={(id) => afterFailure.current.get(id)?.retry()}
          stored={replies.current.get(replyKey(openThread))}
          onDraft={(draft) => {
            if (draft) replies.current.set(replyKey(openThread), draft)
            else replies.current.delete(replyKey(openThread))
            refreshAfterSave()
          }}
          onUnsubscribed={(done) => unsubscribed(openThread, done)}
          onForward={() => void forward(openThread)}
        />
      )}

      {screen.kind === 'compose' && (
        <Compose
          draft={state.draft}
          accounts={accounts}
          header={header}
          onChange={(draft) => dispatch({ type: 'draft', draft })}
          attaching={attaching}
          onSend={sendDraft}
          onDiscard={() => void discardDraft()}
        />
      )}

      {screen.kind === 'settings' && <Settings app={app} header={header} onApp={setApp} onClose={back} onShortcuts={() => go({ kind: 'help' })} />}

      {screen.kind === 'help' && <Help header={header} onClose={back} />}

      {screen.kind === 'subscriptions' && (
        <Subscriptions
          header={header}
          account={state.account}
          accountLabels={mixed ? new Map(accounts.map((account) => [account.id, account.label])) : null}
          onClose={back}
          onArchive={(refs) => actOnAll(refs, 'archive')}
          onToast={(text) => dispatch({ type: 'toast', toast: { text } })}
        />
      )}

      {snoozing && <SnoozeMenu threads={snoozing} onChoose={(until) => snooze(snoozing, until)} onClose={() => setSnoozing(null)} />}

      {palette && <CommandMenu commands={commands} onRun={runCommand} onClose={() => setPalette(false)} />}

      <div
          className="toasts"
          role="status"
        >
          {outgoing && (
            <p className="toast">
              Sending…
              <button type="button" title="Undo (Z)" onClick={undoSend}>
                Undo
              </button>
            </p>
          )}
          {state.toast && (
            <p className="toast">
              {state.toast.text}
              <span className="toast-actions">
                {(state.toast.undo || state.toast.restore || state.toast.revert) && (
                  <button type="button" title="Undo (Z)" onClick={() => void undo(state.toast ?? undefined)}>
                    Undo
                  </button>
                )}
                <button type="button" className="toast-close" title="Dismiss (Esc)" onClick={dismissToast}>
                  <span aria-hidden="true">×</span>
                  <span className="visually-hidden">Dismiss</span>
                </button>
              </span>
            </p>
          )}
      </div>
    </div>
  )
}
