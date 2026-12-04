import { expect, test } from 'bun:test'
import type { Thread, ThreadList } from '../shared/types'
import { initialState, reduce, withPending, type State } from '../src/store'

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

test('the cursor follows a thread after an archive takes the one above it out', () => {
  // Reading B at row 1, archive it and open C: C moves up to row 1, and the cursor goes with it.
  const list: ThreadList = { threads: [thread('A', false), thread('B', false), thread('C', true)], unread: 1 }
  let state: State = { ...initialState(), list, cursor: 1 }
  state = reduce(state, { type: 'acted', account: 'a', id: 'B', action: 'archive' })
  state = reduce(state, { type: 'cursorOn', account: 'a', id: 'C' })
  expect(state.cursor).toBe(1)
  expect(state.list?.threads[state.cursor]?.id).toBe('C')
})

test('the cursor stays put when the thread is not in the list', () => {
  const list: ThreadList = { threads: [thread('A', false), thread('B', false)], unread: 0 }
  const state = reduce({ ...initialState(), list, cursor: 1 }, { type: 'cursorOn', account: 'a', id: 'Z' })
  expect(state.cursor).toBe(1)
})
