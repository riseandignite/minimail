import { useCallback, useEffect, useReducer, useRef, useState } from 'react'
import { MOST_LISTED, PAGE_SIZE, type AppState, type OutgoingFile, type Thread, type ThreadAction, type ThreadList as Listing, type Unsubscribed, type View } from '../shared/types'
import { api, ChangedReply, errorText, Locked, Undone, type Hold, type Recipients } from './api'
import { Compose } from './components/Compose'
import { Header, type HeaderProps } from './components/Header'
import { Help } from './components/Help'
import { Reader } from './components/Reader'
import { Settings } from './components/Settings'
import { SnoozeMenu } from './components/SnoozeMenu'
import { ThreadList } from './components/ThreadList'
import { defaultPeople, isBlank, signedBody, useDraftSaver, type HandedDraft, type Outgoing, type ReplyDraft, type SavedIn } from './drafts'
import { forgetContacts } from './contacts'
import { formatAhead, named } from './format'
import { emptyDraft, escapeStep, forwardDraft, isNewOutgoing, outgoingRows, withOutgoing, type Draft, indexOf, initialState, listKey, noMatchesText, reduce, savedDraft, searchLabel, withPending, type Fetching, type PendingAction, type Screen, type Toast } from './store'

const VIEWS: readonly View[] = ['inbox', 'snoozed', 'drafts', 'sent', 'spam']

const EMPTY: Readonly<Record<View, string>> = {
  inbox: 'Inbox is clear.',
  spam: 'No spam.',
  sent: 'Nothing sent yet.',
  drafts: 'No drafts.',
  snoozed: 'Nothing snoozed.',
}

const REFRESH_MS = 30_000
const UNDO_SEND_MS = 10_000
const TOAST_MS = 6_000
const MINUTE = 60_000
const REFRESH_WHILE_TAGGING_MS = 8_000
const SEARCH_DELAY_MS = 250

const DONE: ReadonlySet<ThreadAction> = new Set(['archive', 'spam', 'inbox'])

const isTyping = (target: EventTarget | null): boolean =>
  target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement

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
  const [heldToast, setHeldToast] = useState<Toast | null>(null)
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

  useEffect(() => {
    void loadApp()
    if (location.hash === '#settings') {
      history.replaceState(null, '', location.pathname)
      history.pushState(null, '')
      dispatch({ type: 'screen', screen: { kind: 'settings' } })
    }
    const onHash = () => {
      if (location.hash !== '#settings') return
      history.replaceState(null, '', location.pathname)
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

  useEffect(() => {
    if (!state.toast || state.toast === heldToast) return
    const timer = setTimeout(() => dispatch({ type: 'toast', toast: null }), TOAST_MS)
    return () => clearTimeout(timer)
  }, [state.toast, heldToast])

  const go = (next: Screen) => {
    if (latest.current.screen.kind === 'list') {
      listScroll.current = window.scrollY
      history.pushState(null, '')
    }
    dispatch({ type: 'screen', screen: next })
    window.scrollTo(0, 0)
  }
  const back = () => history.back()

  useEffect(() => {
    const onPop = () => {
      if (latest.current.screen.kind === 'compose') void composeSaver.flush()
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
    const restore = state.toast?.restore
    const revert = state.toast?.revert
    dispatch({ type: 'toast', toast: null })
    if (revert) {
      await revert().catch((error: unknown) => dispatch({ type: 'toast', toast: { text: `Not undone: ${errorText(error)}` } }))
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
    await sendAction(step.account, step.id, step.action).catch(() => undefined)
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

  const point = (thread: Thread) => dispatch({ type: 'cursorOn', account: thread.account, id: thread.id })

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

  const [snoozing, setSnoozing] = useState<Thread | null>(null)

  const snooze = (thread: Thread, until: number) => {
    setSnoozing(null)
    const next = screen.kind === 'thread' ? neighbor(thread, 1) : undefined
    if (screen.kind === 'thread' && !next) back()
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
    dispatch({ type: 'toast', toast: { text: `Snoozed ${named(thread.subject)} until ${formatAhead(until)}`, revert } })
    void request
      .catch((error: unknown) => dispatch({ type: 'toast', toast: { text: `Not snoozed: ${errorText(error)}` } }))
      .finally(() => void refresh())
    if (next) openRow(next)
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

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (snoozing) return
      if (event.key === 'Escape') {
        if (isTyping(event.target)) (event.target as HTMLElement).blur()
        const step = escapeStep(screen.kind, searching)
        if (step === 'back') back()
        else if (step === 'closeSearch') dispatch({ type: 'query', query: null })
        return
      }
      if (isTyping(event.target) || event.metaKey || event.ctrlKey || event.altKey) return
      if (event.key === 'Enter' && event.target === keyboardFocus.current && actsOnEnter(event.target)) return

      const target = openThread ?? (screen.kind === 'list' ? threads[cursor] : undefined)
      const move = (offset: number) => {
        if (screen.kind === 'list') dispatch({ type: 'cursor', delta: offset, max: threads.length - 1 })
        if (screen.kind === 'list' && offset > 0 && cursor === threads.length - 1 && canGrow) void loadMore()
        const next = openThread && neighbor(openThread, offset)
        if (next) openRow(next)
      }
      const handlers: Record<string, () => void> = {
        j: () => move(1),
        k: () => move(-1),
        Enter: () => screen.kind === 'list' && target && openRow(target),
        e: () => target?.inInbox && perform(target, 'archive'),
        '!': () => target && !target.inSpam && perform(target, 'spam'),
        u: () => {
          if (!target) return
          if (screen.kind === 'list' && target.unread) {
            perform(target, 'read')
            dispatch({ type: 'cursor', delta: 1, max: threads.length - 1 })
          } else perform(target, 'unread')
        },
        r: () => document.getElementById('reply')?.focus(),
        f: () => openThread && void forward(openThread),
        c: () => go({ kind: 'compose' }),
        '/': () => {
          if (screen.kind !== 'list') back()
          dispatch({ type: 'query', query: '' })
        },
        '?': () => go({ kind: 'help' }),
        '1': () => selectView('inbox'),
        '2': () => selectView('snoozed'),
        '3': () => selectView('drafts'),
        '4': () => selectView('sent'),
        '5': () => selectView('spam'),
        b: () => target && !target.inSpam && target.messages.length > 0 && !stillSending(target) && setSnoozing(target),
      }
      const handler = handlers[event.key]
      if (!handler) return
      event.preventDefault()
      handler()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  })

  const header: HeaderProps = {
    current: (screen.kind === 'list' || screen.kind === 'thread') && !searching ? view : null,
    unread: state.unread?.count ?? 0,
    onView: selectView,
  }

  const mixed = state.account === 'all' && accounts.length > 1
  const scope = state.account === 'all' ? null : labelOf(state.account)
  const emptyText = searching && query.trim() !== '' ? noMatchesText(query.trim(), scope) : EMPTY[view]

  if (locked) {
    return (
      <div className="page">
        <p className="empty">{locked}</p>
      </div>
    )
  }
  if (!app) return <div className="page" />

  return (
    <div className="page">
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
                  placeholder={searchLabel(scope)}
                  aria-label={searchLabel(scope)}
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
          onAct={(action) => perform(openThread, action)}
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
          onSnooze={() => setSnoozing(openThread)}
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

      {screen.kind === 'settings' && <Settings app={app} header={header} onApp={setApp} />}

      {screen.kind === 'help' && <Help header={header} />}

      {snoozing && <SnoozeMenu thread={snoozing} onChoose={(until) => snooze(snoozing, until)} onClose={() => setSnoozing(null)} />}

      {(outgoing || state.toast) && (
        <div
          className="toasts"
          onPointerEnter={() => setHeldToast(state.toast)}
          onPointerLeave={() => setHeldToast(null)}
          onFocus={() => setHeldToast(state.toast)}
          onBlur={(event) => {
            if (!event.currentTarget.contains(event.relatedTarget)) setHeldToast(null)
          }}
        >
          {outgoing && (
            <p className="toast" role="status">
              Sending…
              <button type="button" onClick={undoSend}>
                Undo
              </button>
            </p>
          )}
          {state.toast && (
            <p className="toast" role="status">
              {state.toast.text}
              {(state.toast.undo || state.toast.restore || state.toast.revert) && (
                <button type="button" onClick={() => void undo()}>
                  Undo
                </button>
              )}
            </p>
          )}
        </div>
      )}
    </div>
  )
}
