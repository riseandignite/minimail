import { expect, test } from 'bun:test'
import type { Thread, ThreadList } from '../shared/types'
import { withPending } from '../src/store'

const thread = (id: string, unread: boolean): Thread => ({
  id,
  account: 'a',
  subject: id,
  who: id,
  unread,
  inInbox: true,
  inSpam: false,
  messages: [],
})

const inbox = { view: 'inbox', query: null } as const

test('a list fetched before an action finished still shows that action', () => {
  // The server answered with B still read: it was asked for before B's change landed.
  const stale: ThreadList = { threads: [thread('A', true), thread('B', false)], unread: 1 }
  const shown = withPending(stale, inbox, [{ account: 'a', id: 'B', action: 'unread' }])
  expect(shown.threads.map((t) => [t.id, t.unread])).toEqual([['A', true], ['B', true]])
  expect(shown.unread).toBe(2)
})

test('a pending archive keeps the thread out of the inbox and the count', () => {
  const stale: ThreadList = { threads: [thread('A', true), thread('B', false)], unread: 1 }
  const shown = withPending(stale, inbox, [{ account: 'a', id: 'A', action: 'archive' }])
  expect(shown.threads.map((t) => t.id)).toEqual(['B'])
  expect(shown.unread).toBe(0)
})

test('nothing pending leaves the server list as it is', () => {
  const list: ThreadList = { threads: [thread('A', true)], unread: 1 }
  expect(withPending(list, inbox, [])).toBe(list)
})
