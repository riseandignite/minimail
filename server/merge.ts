import type { Thread, ThreadList } from '../shared/types'

export const lastAt = (thread: Thread): number => thread.messages.at(-1)?.at ?? thread.draft?.at ?? 0

export const listedUpTo = (lists: readonly ThreadList[]): number =>
  Math.max(
    0,
    ...lists.filter((list) => list.more && list.threads.length > 0).map((list) => Math.min(...list.threads.map(lastAt))),
  )
