import { modelText } from '../shared/links'
import { CONVERSATION, type Thread } from '../shared/types'

export interface Arrival {
  readonly account: string
  readonly id: string
  readonly who: string
  readonly subject: string
  readonly text: string
}

export interface Waiting {
  readonly count: number
  readonly arrivals: readonly Arrival[]
}

const REMEMBERED = 5000
const NEW_FOR_MS = 60 * 60_000

const unread = (thread: Thread): boolean => {
  const last = thread.messages.at(-1)
  return thread.inInbox && thread.unread && last !== undefined && !last.mine
}

const waiting = (thread: Thread): boolean => unread(thread) && thread.tag === CONVERSATION

const keyOf = (thread: Thread): string => `${thread.account}:${thread.id}:${thread.messages.at(-1)?.id ?? ''}`

const arrival = (thread: Thread): Arrival => ({
  account: thread.account,
  id: thread.id,
  who: thread.who,
  subject: thread.subject,
  text: modelText(thread.messages.at(-1)?.body ?? '').replace(/\s+/g, ' ').trim().slice(0, 200),
})

export type Watcher = (threads: readonly Thread[], listed: readonly string[], now?: number) => Waiting

export const conversationWatcher = (): Watcher => {
  const known = new Set<string>()
  const watchedSince = new Map<string, number>()
  return (threads, listed, now = Date.now()) => {
    const fresh = listed.filter((account) => !watchedSince.has(account))
    for (const thread of threads) if (fresh.includes(thread.account) || !unread(thread)) known.add(keyOf(thread))
    for (const account of fresh) watchedSince.set(account, now)
    const current = threads.filter(waiting)
    const arrived = current.filter((thread) => !known.has(keyOf(thread)))
    for (const thread of arrived) known.add(keyOf(thread))
    for (const old of known) {
      if (known.size <= REMEMBERED) break
      known.delete(old)
    }
    const isNew = (thread: Thread): boolean => {
      const at = thread.messages.at(-1)?.at ?? 0
      return at > (watchedSince.get(thread.account) ?? now) && now - at < NEW_FOR_MS
    }
    return { count: current.length, arrivals: arrived.filter(isNew).map(arrival) }
  }
}

export const waitsForTag = (threads: readonly Thread[]): boolean =>
  threads.some((thread) => {
    const last = thread.messages.at(-1)
    return unread(thread) && !thread.tag && last?.inInbox !== false && !last?.partial
  })
