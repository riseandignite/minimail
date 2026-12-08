import { useEffect, useRef } from 'react'
import type { OutgoingFile, Thread } from '../shared/types'
import { api, type Recipients } from './api'

export interface DraftFields {
  readonly account: string
  readonly threadId?: string
  readonly to: string
  readonly cc: string
  readonly bcc: string
  readonly subject: string
  readonly body: string
  readonly files: readonly OutgoingFile[]
}

export interface SavedIn {
  readonly id: string
  readonly account: string
}

export interface ReplyDraft {
  readonly body: string
  readonly people: Recipients
  readonly files: readonly OutgoingFile[]
  readonly saved: SavedIn | null
  readonly review?: boolean
  readonly note?: string
  readonly at?: number
  readonly savedAt?: number
  readonly unsaved?: boolean
}

export interface Outgoing {
  readonly id: string
  readonly account: string
  readonly replyingTo: Thread | null
  readonly to: string
  readonly subject: string
  readonly body: string
  readonly files: readonly OutgoingFile[]
  readonly at: number
  readonly phase: 'held' | 'sending' | 'sent' | 'failed'
  readonly problem?: string
  readonly sentAs?: Thread
  readonly sentAt?: number
}

export const signedBody = (body: string, signature: string): string => (signature === '' ? body : `${body}\n\n-- \n${signature}`)

export const defaultPeople = (thread: Thread): Recipients => ({ to: thread.replyTo ?? '', cc: thread.replyCc ?? '' })

export const isBlank = (draft: DraftFields): boolean =>
  draft.body.trim() === '' &&
  draft.files.length === 0 &&
  (draft.threadId !== undefined || [draft.to, draft.cc, draft.bcc, draft.subject].every((field) => field.trim() === ''))

export const contentKey = (draft: DraftFields): string =>
  JSON.stringify([
    draft.account,
    draft.threadId ?? '',
    draft.to,
    draft.cc,
    draft.bcc,
    draft.subject,
    draft.body,
    draft.files.map((file) => [file.name, file.size]),
  ])

export interface DraftSaver {
  readonly flush: () => Promise<SavedIn | null>
  readonly handOff: () => Promise<SavedIn | null>
  readonly stop: () => Promise<SavedIn | null>
  readonly restart: (saved: SavedIn | null, content: DraftFields | null) => void
}

const SAVE_AFTER_MS = 1500

export interface SaverOptions {
  readonly onSaved?: (saved: SavedIn | null) => void
  readonly onFailed?: (error: unknown) => void
  readonly paused?: boolean
}

export const useDraftSaver = (
  content: DraftFields | null,
  initial: { readonly saved: SavedIn | null; readonly content: DraftFields | null },
  options: SaverOptions = {},
): DraftSaver => {
  const latest = useRef(content)
  latest.current = content
  const reported = useRef(options.onSaved)
  reported.current = options.onSaved
  const failed = useRef(options.onFailed)
  failed.current = options.onFailed
  const paused = options.paused === true
  const pausedRef = useRef(paused)
  pausedRef.current = paused
  const saved = useRef<SavedIn | null>(initial.saved)
  const savedKey = useRef<string | null>(initial.content ? contentKey(initial.content) : null)
  const chain = useRef<Promise<void>>(Promise.resolve())
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const generation = useRef(0)

  const cancelTimer = (): boolean => {
    if (timer.current === null) return false
    clearTimeout(timer.current)
    timer.current = null
    return true
  }

  const run = (snapshot?: DraftFields | null): Promise<void> => {
    cancelTimer()
    const turn = generation.current
    chain.current = chain.current
      .then(async () => {
        const final = snapshot !== undefined
        const draft = final ? snapshot : latest.current
        if ((!final && turn !== generation.current) || !draft) return
        const key = contentKey(draft)
        if (key === savedKey.current) return
        const before = saved.current
        if (isBlank(draft)) {
          if (before) await api.deleteDraft(before.account, before.id)
          saved.current = null
        } else {
          const moving = before !== null && before.account !== draft.account
          const result = await api.saveDraft(draft, moving ? undefined : before?.id)
          if (moving) await api.deleteDraft(before.account, before.id).catch(() => undefined)
          saved.current = { id: result.id, account: draft.account }
        }
        savedKey.current = key
        reported.current?.(saved.current)
      })
      .catch((error: unknown) => failed.current?.(error))
    return chain.current
  }

  const key = content ? contentKey(content) : null
  useEffect(() => {
    if (paused || key === null || key === savedKey.current) return
    cancelTimer()
    timer.current = setTimeout(() => void run(), SAVE_AFTER_MS)
  }, [key, paused])

  useEffect(() => {
    const onHide = (event: Event) => {
      if ((event.type === 'pagehide' || document.visibilityState === 'hidden') && cancelTimer()) void run()
    }
    document.addEventListener('visibilitychange', onHide)
    window.addEventListener('pagehide', onHide)
    return () => {
      document.removeEventListener('visibilitychange', onHide)
      window.removeEventListener('pagehide', onHide)
      if (cancelTimer() && !pausedRef.current) void run()
    }
  }, [])

  return {
    flush: async () => {
      if (!pausedRef.current) await run()
      return saved.current
    },
    handOff: async () => {
      const final = run(latest.current)
      generation.current++
      await final
      const was = saved.current
      saved.current = null
      savedKey.current = null
      return was
    },
    stop: async () => {
      generation.current++
      cancelTimer()
      await chain.current
      const was = saved.current
      saved.current = null
      savedKey.current = null
      return was
    },
    restart: (next, current) => {
      generation.current++
      cancelTimer()
      saved.current = next
      savedKey.current = current ? contentKey(current) : null
    },
  }
}
