import type { Thread, ThreadList } from '../shared/types'

export const lastAt = (thread: Thread): number => thread.messages.at(-1)?.at ?? thread.draft?.at ?? 0

export const listedUpTo = (lists: readonly ThreadList[]): number =>
  Math.max(
    0,
    ...lists.filter((list) => list.more && list.threads.length > 0).map((list) => Math.min(...list.threads.map(lastAt))),
  )

const SMALLEST_SHARE = 10

const oldestOf = (list: ThreadList): number => Math.min(...list.threads.map(lastAt))

const shownDownTo = (lists: readonly ThreadList[], cutoff: number): number =>
  lists.reduce((count, list) => count + list.threads.filter((thread) => lastAt(thread) >= cutoff).length, 0)

export interface Shares {
  readonly limit: number
  readonly sizes: ReadonlyMap<string, number>
  readonly shown: ReadonlyMap<string, number>
}

const shareOf = (guess: number, limit: number): number => Math.min(limit, Math.max(SMALLEST_SHARE, Math.ceil(guess)))

export const firstShares = (accounts: readonly string[], limit: number, before: Shares | undefined): Map<string, number> =>
  new Map(
    accounts.map((account) => {
      const used = before?.limit === limit ? before.sizes.get(account) : undefined
      if (used !== undefined) return [account, used]
      const shown = before?.shown.get(account)
      return [account, shareOf(before && shown !== undefined ? (shown * limit) / before.limit : limit / accounts.length, limit)]
    }),
  )

export const listInShares = async <A extends { readonly id: string }>(
  accounts: readonly A[],
  limit: number,
  before: Shares | undefined,
  list: (account: string, size: number) => Promise<ThreadList>,
): Promise<{ readonly done: Map<A, ThreadList>; readonly failed: Map<A, unknown>; readonly shares: Shares }> => {
  const sizes = firstShares(accounts.map((account) => account.id), limit, before)
  const done = new Map<A, ThreadList>()
  const failed = new Map<A, unknown>()
  const ask = (asked: readonly A[]) =>
    Promise.all(
      asked.map((account) =>
        list(account.id, sizes.get(account.id) ?? limit).then(
          (value) => void done.set(account, value),
          (error: unknown) => {
            done.delete(account)
            failed.set(account, error)
          },
        ),
      ),
    )
  await ask(accounts)
  for (;;) {
    const lists = [...done.values()]
    const cutoff = listedUpTo(lists)
    if (cutoff === 0 || shownDownTo(lists, cutoff) >= limit) break
    const short = [...done].flatMap(([account, value]) =>
      value.more && value.threads.length > 0 && oldestOf(value) === cutoff && (sizes.get(account.id) ?? limit) < limit ? [account] : [],
    )
    if (short.length === 0) break
    for (const account of short) sizes.set(account.id, Math.min(limit, (sizes.get(account.id) ?? limit) * 2))
    await ask(short)
  }
  const cutoff = listedUpTo([...done.values()])
  const shown = new Map([...done].map(([account, value]) => [account.id, shownDownTo([value], cutoff)]))
  return { done, failed, shares: { limit, sizes, shown } }
}
