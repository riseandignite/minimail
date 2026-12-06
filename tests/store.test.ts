import { expect, test } from 'bun:test'
import type { Thread, ThreadList } from '../shared/types'
import { forwardDraft, initialState, reduce, withPending, type State } from '../src/store'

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

test('a forward quotes the sender, keeps link addresses, and carries the attachments it can fetch', () => {
  const original: Thread = {
    ...thread('T', false),
    subject: 'Invoice 0031',
    messages: [
      {
        id: 'm1',
        from: 'Maya Chen',
        address: 'maya@x.example',
        mine: false,
        at: 0,
        body: 'Pay \u0001here\u0002https://pay.example/0031\u0003 by Friday.',
        attachments: [{ part: '2', name: 'invoice.pdf', size: 10 }, { part: '', name: 'unreadable.bin', size: 1 }],
      },
    ],
  }
  const { draft, fetching } = forwardDraft(original, original.messages[0]!, () => 'Jan 1')
  expect(draft.subject).toBe('Fwd: Invoice 0031')
  expect(draft.to).toBe('')
  expect(draft.files).toEqual([])
  expect(draft.body).toContain('From: Maya Chen <maya@x.example>\nDate: Jan 1\nSubject: Invoice 0031\n\nPay here <https://pay.example/0031> by Friday.')
  expect(fetching).toEqual({ account: 'a', id: 'T', messageId: 'm1', attachments: [{ part: '2', name: 'invoice.pdf', size: 10 }] })
  expect(forwardDraft({ ...original, subject: 'Fwd: x' }, original.messages[0]!, () => '').draft.subject).toBe('Fwd: x')
})
