import type { Message, Subscription, Thread } from '../shared/types'

export const GRACE_MS = 2 * 24 * 60 * 60 * 1000

export const SUBSCRIPTION_QUERY = 'unsubscribe newer_than:180d'
export const SUBSCRIPTION_THREADS = 100

const verifiedSender = (thread: Thread): Message | undefined => {
  const latest = thread.messages.findLast((message) => !message.mine)
  return latest?.authentication === 'pass' && latest.address ? latest : undefined
}

const lastFrom = (thread: Thread, address: string): number =>
  thread.messages.reduce((last, message) => (!message.mine && message.address?.toLowerCase() === address ? Math.max(last, message.at) : last), 0)

const countFrom = (thread: Thread, address: string): number =>
  thread.messages.filter((message) => !message.mine && message.address?.toLowerCase() === address).length

interface Group {
  readonly address: string
  sender: string
  count: number
  last: number
  thread: Thread
  readonly inbox: string[]
}

const rank = (item: Subscription): number => (item.stillSending ? 0 : item.unsubscribedAt === undefined ? 1 : 2)

export const bySubscription = (a: Subscription, b: Subscription): number =>
  rank(a) - rank(b) ||
  (rank(a) === 2 ? (b.unsubscribedAt ?? 0) - (a.unsubscribedAt ?? 0) : b.count - a.count || b.last - a.last) ||
  a.sender.localeCompare(b.sender)

export const subscriptionsOf = (
  account: string,
  threads: readonly Thread[],
  unsubscribed: ReadonlyMap<string, number>,
): Subscription[] => {
  const groups = new Map<string, Group>()
  for (const thread of threads) {
    if (thread.inSpam || thread.account !== account || !thread.unsubscribe) continue
    const sender = verifiedSender(thread)
    if (!sender?.address) continue
    const address = sender.address.toLowerCase()
    const last = lastFrom(thread, address)
    const group = groups.get(address)
    if (!group) {
      groups.set(address, { address, sender: sender.from, count: countFrom(thread, address), last, thread, inbox: thread.inInbox ? [thread.id] : [] })
      continue
    }
    group.count += countFrom(thread, address)
    if (thread.inInbox) group.inbox.push(thread.id)
    if (last > group.last) {
      group.last = last
      group.sender = sender.from
      group.thread = thread
    }
  }
  return [...groups.values()]
    .flatMap((group): Subscription[] => {
      const how = group.thread.unsubscribe
      if (!how) return []
      const at = unsubscribed.get(group.address)
      return [{
        account,
        sender: group.sender,
        address: group.address,
        count: group.count,
        last: group.last,
        thread: group.thread.id,
        how,
        inbox: group.inbox,
        ...(at === undefined ? {} : { unsubscribedAt: at, ...(group.last > at + GRACE_MS ? { stillSending: true } : {}) }),
      }]
    })
    .toSorted(bySubscription)
}

export const unsubscribedAddress = (thread: Thread): string | null => verifiedSender(thread)?.address?.toLowerCase() ?? null
