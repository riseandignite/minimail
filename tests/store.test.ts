import { expect, test } from 'bun:test'
import type { Thread, ThreadList } from '../shared/types'
import { escapeStep, forwardDraft, initialState, noMatchesText, reduce, searchLabel, withOutgoing, withPending, type State } from '../src/store'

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
  state = reduce(state, { type: 'cursorOn', account: 'a', id: 'C', shown: state.list?.threads ?? [] })
  expect(state.cursor).toBe(1)
  expect(state.list?.threads[state.cursor]?.id).toBe('C')
})

test('the cursor lands on the row shown, even when a reply being sent moved that row to the top', () => {
  const list: ThreadList = { threads: [thread('A', false), thread('B', false), thread('C', false)], unread: 0 }
  const sending = {
    id: 'o1', account: 'a', replyingTo: thread('C', false), to: 'c@example.com', subject: 'C', body: 'Works for me.', files: [], at: 1, phase: 'held',
  } as const
  const shown = withOutgoing(list.threads, { view: 'inbox', account: 'all', query: null }, [sending])
  const state = reduce({ ...initialState(), list }, { type: 'cursorOn', account: 'a', id: 'C', shown })
  expect(shown[state.cursor]?.id).toBe('C')
})

test('the cursor stays put when the thread is not in the list', () => {
  const list: ThreadList = { threads: [thread('A', false), thread('B', false)], unread: 0 }
  const state = reduce({ ...initialState(), list, cursor: 1 }, { type: 'cursorOn', account: 'a', id: 'Z', shown: list.threads })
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
  const { draft, fetching } = forwardDraft(original, 'me@x.example', () => 'Jan 1')!
  expect(draft.subject).toBe('Fwd: Invoice 0031')
  expect(draft.to).toBe('')
  expect(draft.files).toEqual([])
  expect(draft.body).toContain('From: Maya Chen <maya@x.example>\nDate: Jan 1\nSubject: Invoice 0031\n\nPay here <https://pay.example/0031> by Friday.')
  expect(fetching).toEqual({ account: 'a', id: 'T', messageId: 'm1', attachments: [{ part: '2', name: 'invoice.pdf', size: 10 }] })
  expect(forwardDraft({ ...original, subject: 'Fwd: x' }, 'me@x.example', () => '')!.draft.subject).toBe('Fwd: x')
  expect(forwardDraft({ ...original, messages: [] }, 'me@x.example', () => '')).toBeNull()
})

test('a forward carries the whole conversation, newest first, and the latest message\'s files', () => {
  const message = (id: string, from: string, at: number) => ({ id, from, mine: false, at, body: `${id} text`, attachments: [{ part: '1', name: `${id}.pdf`, size: 1 }] })
  const conversation: Thread = {
    ...thread('T', false),
    subject: 'Plans',
    messages: [message('first', 'Ana', 1), { ...message('mine', 'You', 2), mine: true }, message('second', 'Bo', 3)],
  }
  const { draft, fetching } = forwardDraft(conversation, 'me@x.example', (time) => `day ${time}`)!
  expect(draft.body).toContain('From: me@x.example\nDate: day 2')
  expect(draft.body.indexOf('From: Bo')).toBeLessThan(draft.body.indexOf('From: Ana'))
  expect(draft.body).toContain('Date: day 1\nSubject: Plans\n\nfirst text')
  expect(fetching.messageId).toBe('second')
  expect(fetching.attachments.map((file) => file.name)).toEqual(['second.pdf'])
})

const escapeFrom = (screen: 'list' | 'thread' | 'compose', change: Partial<Parameters<typeof escapeStep>[0]> = {}) =>
  escapeStep({ screen, searching: false, selected: 0, typingIn: null, blankQuery: true, ...change })

test('Escape leaves an open screen before it closes the search', () => {
  expect(escapeFrom('thread', { searching: true })).toBe('back')
  expect(escapeFrom('thread')).toBe('back')
  expect(escapeFrom('compose', { searching: true })).toBe('back')
  expect(escapeFrom('list', { searching: true })).toBe('closeSearch')
  expect(escapeFrom('list')).toBe('nothing')
})

test('Escape in a reply only leaves the reply, and in Compose closes it', () => {
  expect(escapeFrom('thread', { typingIn: 'field' })).toBe('leaveField')
  expect(escapeFrom('compose', { typingIn: 'field' })).toBe('back')
})

test('Escape in the search box keeps the results until the box is empty', () => {
  expect(escapeFrom('list', { searching: true, typingIn: 'search', blankQuery: false })).toBe('leaveField')
  expect(escapeFrom('list', { searching: true, typingIn: 'search', blankQuery: true })).toBe('closeSearch')
})

test('Escape clears a selection before it closes the search', () => {
  expect(escapeFrom('list', { searching: true, selected: 3 })).toBe('clearSelection')
})

test('search names the account it is limited to', () => {
  expect(searchLabel(null)).toBe('Search all mail')
  expect(searchLabel('john.doe')).toBe('Search john.doe')
  expect(noMatchesText('dinner', null)).toBe('No mail matches “dinner”.')
  expect(noMatchesText('dinner', 'john.doe')).toBe('No mail in john.doe matches “dinner”.')
})
