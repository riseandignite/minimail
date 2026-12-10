import { expect, test } from 'bun:test'
import type { Thread, ThreadList } from '../shared/types'
import { lastAt, listedUpTo, listInShares, type Shares } from '../server/merge'

const thread = (account: string, at: number): Thread => ({
  id: `${account}-${at}`, account, subject: '', who: '', unread: false, inInbox: true, inSpam: false,
  messages: [{ id: `${account}-${at}-m`, from: '', mine: false, at, body: '', attachments: [] }],
})

const mailboxes = (times: Readonly<Record<string, readonly number[]>>) => {
  const fetched = new Set<string>()
  const list = async (account: string, size: number): Promise<ThreadList> => {
    const all = (times[account] ?? []).toSorted((a, b) => b - a).map((at) => thread(account, at))
    const page = all.slice(0, size)
    for (const each of page) fetched.add(each.id)
    return { threads: page, unread: 0, ...(all.length > size ? { more: true } : {}) }
  }
  return { list, fetched }
}

const shown = (lists: readonly ThreadList[]): readonly string[] => {
  const cutoff = listedUpTo(lists)
  return lists.flatMap((list) => list.threads).filter((each) => lastAt(each) >= cutoff).toSorted((a, b) => lastAt(b) - lastAt(a)).map((each) => each.id)
}

const accounts = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => ({ id }))
const range = (from: number, count: number, step = 1): number[] => Array.from({ length: count }, (_, index) => from - index * step)

const compare = async (times: Readonly<Record<string, readonly number[]>>) => {
  const everyone = mailboxes(times)
  const shared = mailboxes(times)
  let shares: Shares | undefined
  for (const limit of [40, 80, 120]) {
    const naive = await Promise.all(accounts.map((account) => everyone.list(account.id, limit)))
    const result = await listInShares(accounts, limit, shares, shared.list)
    shares = result.shares
    const rows = shown([...result.done.values()])
    expect(rows.length).toBeGreaterThanOrEqual(limit)
    expect(rows).toEqual(shown(naive).slice(0, rows.length))
  }
  return { before: everyone.fetched.size, after: shared.fetched.size }
}

test('with one busy account, loading more fetches a fraction of what asking every account for a full page did', async () => {
  const times = Object.fromEntries(accounts.map(({ id }) => [id, id === 'a' ? range(100_000, 400) : range(1_000, 400)]))
  const { before, after } = await compare(times)
  expect(before).toBe(8 * 120)
  expect(after).toBeLessThanOrEqual(120 + 7 * 30)
})

test('with evenly busy accounts, the merged list is the same and fetches far less', async () => {
  const times = Object.fromEntries(accounts.map(({ id }, index) => [id, range(100_000 - index, 400, 8)]))
  const { before, after } = await compare(times)
  expect(after).toBeLessThanOrEqual(before / 3)
})

test('an account that fails is reported, and the others are still listed', async () => {
  const { list } = mailboxes({ a: range(100, 50), b: range(90, 50) })
  const failing = async (account: string, size: number) => {
    if (account === 'b') throw new Error('Gmail said 500')
    return list(account, size)
  }
  const result = await listInShares([{ id: 'a' }, { id: 'b' }], 40, undefined, failing)
  expect([...result.done.keys()].map((account) => account.id)).toEqual(['a'])
  expect([...result.failed.keys()].map((account) => account.id)).toEqual(['b'])
  expect(result.done.get([...result.done.keys()][0]!)?.threads.length).toBeGreaterThanOrEqual(10)
})
