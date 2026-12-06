import { expect, test } from 'bun:test'
import type { Thread } from '../shared/types'
import { listedUpTo } from '../server/merge'
import { conversationWatcher, waitsForTag } from '../server/watch'

const START = 1_000_000
const LATER = START + 60_000

const watcher = () => {
  const check = conversationWatcher()
  let calls = 0
  return (threads: readonly Thread[], listed: readonly string[]) => check(threads, listed, START + 60_000 * calls++)
}

const arrivedAt = (time: number): Partial<Thread> => ({
  messages: [{ id: `m${time}`, from: 'Ana', mine: false, at: time, body: 'Hi', attachments: [] }],
})

const thread = (id: string, change: Partial<Thread> = {}, last = `${id}-1`, mine = false): Thread => ({
  id,
  account: 'a',
  subject: `About ${id}`,
  who: `Person ${id}`,
  unread: true,
  inInbox: true,
  inSpam: false,
  tag: 'Conversation',
  messages: [{ id: last, from: `Person ${id}`, mine, at: START + 1000, body: `Hello\n\nfrom   ${id}`, attachments: [] }],
  ...change,
})

test('mail already waiting when the app starts is counted but not announced', () => {
  const check = watcher()
  expect(check([thread('old'), thread('note', { tag: 'Notification' })], ['a'])).toEqual({ count: 1, arrivals: [] })
})

test('a new conversation is announced once, and again only when another message arrives in it', () => {
  const check = watcher()
  check([], ['a'])
  const first = check([thread('t')], ['a'])
  expect(first.arrivals).toEqual([{ account: 'a', id: 't', who: 'Person t', subject: 'About t', text: 'Hello from t' }])
  expect(check([thread('t')], ['a']).arrivals).toEqual([])
  expect(check([thread('t', {}, 't-2')], ['a']).arrivals.map((each) => each.id)).toEqual(['t'])
})

test('mail tagged later is announced when its tag arrives, unless it was there at start', () => {
  const check = watcher()
  check([thread('early', { tag: undefined })], ['a'])
  check([thread('early', { tag: undefined }), thread('late', { tag: undefined })], ['a'])
  const tagged = check([thread('early'), thread('late')], ['a'])
  expect(tagged).toEqual({ count: 2, arrivals: [expect.objectContaining({ id: 'late' })] })
})

test('a conversation you read and then mark unread is not announced', () => {
  const check = watcher()
  check([], ['a'])
  check([thread('t', { unread: false })], ['a'])
  expect(check([thread('t')], ['a'])).toEqual({ count: 1, arrivals: [] })
})

test('read, archived, sent or non-conversation mail is neither counted nor announced', () => {
  const check = watcher()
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
  const check = watcher()
  check([], ['a'])
  const other = thread('b-old', { account: 'b' })
  expect(check([other], ['a', 'b']).arrivals).toEqual([])
  const fresh = thread('b-new', { account: 'b', ...arrivedAt(START + 90_000) })
  expect(check([other, fresh], ['a', 'b']).arrivals.map((each) => each.id)).toEqual(['b-new'])
})

test('mail that only now came back to the inbox, or arrived over an hour ago, is counted but not announced', () => {
  const check = watcher()
  check([], ['a'])
  const result = check([thread('woken', arrivedAt(START - 5000)), thread('fresh', arrivedAt(LATER - 1000))], ['a'])
  expect(result.count).toBe(2)
  expect(result.arrivals.map((each) => each.id)).toEqual(['fresh'])
  const late = conversationWatcher()
  late([], ['a'], START)
  expect(late([thread('stale', arrivedAt(START + 1000))], ['a'], START + 2 * 60 * 60_000).arrivals).toEqual([])
})

test('a merged list stops where the account with the most left to load stops', () => {
  const list = (ats: number[], more: boolean) => ({
    unread: 0,
    ...(more ? { more } : {}),
    threads: ats.map((at, index) => ({ ...thread(`${at}-${index}`), messages: [{ id: 'm', from: 'A', mine: false, at, body: '', attachments: [] }] })),
  })
  expect(listedUpTo([list([900, 800], true), list([700, 100], true)])).toBe(800)
  expect(listedUpTo([list([900, 800], true), list([700, 100], false)])).toBe(800)
  expect(listedUpTo([list([900, 800], false), list([700, 100], false)])).toBe(0)
  expect(listedUpTo([list([], true), list([700, 100], false)])).toBe(0)
})

test('the watcher looks again soon while unread mail still waits for its tag', () => {
  expect(waitsForTag([thread('t', { tag: undefined })])).toBe(true)
  expect(waitsForTag([thread('t', { tag: undefined, unread: false }), thread('u')])).toBe(false)
  const cut = thread('cut', { tag: undefined })
  expect(waitsForTag([{ ...cut, messages: cut.messages.map((message) => ({ ...message, partial: true })) }])).toBe(false)
})
