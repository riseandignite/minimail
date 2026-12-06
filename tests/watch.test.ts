import { expect, test } from 'bun:test'
import type { Thread } from '../shared/types'
import { conversationWatcher, waitsForTag } from '../server/watch'

const thread = (id: string, change: Partial<Thread> = {}, last = `${id}-1`, mine = false): Thread => ({
  id,
  account: 'a',
  subject: `About ${id}`,
  who: `Person ${id}`,
  unread: true,
  inInbox: true,
  inSpam: false,
  tag: 'Conversation',
  messages: [{ id: last, from: `Person ${id}`, mine, at: 1, body: `Hello\n\nfrom   ${id}`, attachments: [] }],
  ...change,
})

test('mail already waiting when the app starts is counted but not announced', () => {
  const check = conversationWatcher()
  expect(check([thread('old'), thread('note', { tag: 'Notification' })], ['a'])).toEqual({ count: 1, arrivals: [] })
})

test('a new conversation is announced once, and again only when another message arrives in it', () => {
  const check = conversationWatcher()
  check([], ['a'])
  const first = check([thread('t')], ['a'])
  expect(first.arrivals).toEqual([{ account: 'a', id: 't', who: 'Person t', subject: 'About t', text: 'Hello from t' }])
  expect(check([thread('t')], ['a']).arrivals).toEqual([])
  expect(check([thread('t', {}, 't-2')], ['a']).arrivals.map((each) => each.id)).toEqual(['t'])
})

test('mail tagged later is announced when its tag arrives, unless it was there at start', () => {
  const check = conversationWatcher()
  check([thread('early', { tag: undefined })], ['a'])
  check([thread('early', { tag: undefined }), thread('late', { tag: undefined })], ['a'])
  const tagged = check([thread('early'), thread('late')], ['a'])
  expect(tagged).toEqual({ count: 2, arrivals: [expect.objectContaining({ id: 'late' })] })
})

test('a conversation you read and then mark unread is not announced', () => {
  const check = conversationWatcher()
  check([], ['a'])
  check([thread('t', { unread: false })], ['a'])
  expect(check([thread('t')], ['a'])).toEqual({ count: 1, arrivals: [] })
})

test('read, archived, sent or non-conversation mail is neither counted nor announced', () => {
  const check = conversationWatcher()
  check([], ['a'])
  const result = check(
    [
      thread('read', { unread: false }),
      thread('archived', { inInbox: false }),
      thread('mine', {}, 'mine-1', true),
      thread('receipt', { tag: 'Receipt' }),
    ],
    ['a'],
  )
  expect(result).toEqual({ count: 0, arrivals: [] })
})

test('an account that could not be listed, or was just connected, does not announce its old mail later', () => {
  const check = conversationWatcher()
  check([], ['a'])
  const other = thread('b-old', { account: 'b' })
  expect(check([other], ['a', 'b']).arrivals).toEqual([])
  expect(check([other, thread('b-new', { account: 'b' })], ['a', 'b']).arrivals.map((each) => each.id)).toEqual(['b-new'])
})

test('the watcher looks again soon while unread mail still waits for its tag', () => {
  expect(waitsForTag([thread('t', { tag: undefined })])).toBe(true)
  expect(waitsForTag([thread('t', { tag: undefined, unread: false }), thread('u')])).toBe(false)
})
