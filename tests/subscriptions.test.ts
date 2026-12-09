import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Message, Subscription, Subscriptions, Thread, Unsubscribed } from '../shared/types'
import { GRACE_MS, subscriptionsOf } from '../server/subscriptions'
import { leftInInbox, outcomeOf, pageOf, selectable, statusText, subscriptionKey, summaryText, type Outcome } from '../src/subscriptions'

const DAY = 24 * 60 * 60 * 1000

const message = (address: string, at: number, extra: Partial<Message> = {}): Message => ({
  id: `${address}-${at}`,
  from: address.split('@')[0] ?? address,
  address,
  authentication: 'pass',
  mine: false,
  at,
  body: '',
  attachments: [],
  ...extra,
})

const thread = (id: string, messages: readonly Message[], extra: Partial<Thread> = {}): Thread => ({
  id,
  account: 'a',
  subject: id,
  who: messages[0]?.from ?? '',
  unread: false,
  inInbox: false,
  inSpam: false,
  unsubscribe: { via: 'post', to: 'news.example' },
  messages,
  ...extra,
})

test('mail is grouped by sender, counted, and unsubscribed through their newest mail', () => {
  const found = subscriptionsOf('a', [
    thread('t1', [message('news@news.example', 1 * DAY)], { inInbox: true }),
    thread('t2', [message('News@News.example', 3 * DAY, { from: 'News, renamed' })], { unsubscribe: { via: 'mail', to: 'leave@news.example' } }),
    thread('t3', [message('deals@shop.example', 2 * DAY)], { inInbox: true }),
  ], new Map())
  expect(found.map((item) => item.address)).toEqual(['news@news.example', 'deals@shop.example'])
  expect(found[0]).toMatchObject({ sender: 'News, renamed', count: 2, last: 3 * DAY, thread: 't2', how: { via: 'mail', to: 'leave@news.example' }, inbox: ['t1'] })
})

test('spam, unverified senders, your own mail and mail without an unsubscribe are left out', () => {
  const found = subscriptionsOf('a', [
    thread('spam', [message('a@spam.example', DAY)], { inSpam: true }),
    thread('forged', [message('b@bank.example', DAY, { authentication: 'fail' })]),
    thread('mine', [message('me@a.example', DAY, { mine: true })]),
    thread('none', [message('c@friend.example', DAY)], { unsubscribe: undefined }),
    thread('other-account', [message('d@news.example', DAY)], { account: 'b' }),
  ], new Map())
  expect(found).toEqual([])
})

test('senders you left drop to the bottom, unless they keep writing after two days', () => {
  const now = 100 * DAY
  const found = subscriptionsOf('a', [
    thread('quiet', [message('quiet@a.example', now - 10 * DAY), message('quiet@a.example', now - 9 * DAY)]),
    thread('stubborn', [message('stubborn@b.example', now)]),
    thread('fresh', [message('fresh@c.example', now - DAY)]),
  ], new Map([['quiet@a.example', now - 5 * DAY], ['stubborn@b.example', now - GRACE_MS - DAY]]))
  expect(found.map((item) => [item.address, item.stillSending === true, item.unsubscribedAt !== undefined])).toEqual([
    ['stubborn@b.example', true, true],
    ['fresh@c.example', false, false],
    ['quiet@a.example', false, true],
  ])
})

const item = (extra: Partial<Subscription> = {}): Subscription => ({
  account: 'a',
  sender: 'News',
  address: 'news@news.example',
  count: 3,
  last: DAY,
  thread: 't1',
  how: { via: 'post', to: 'news.example' },
  inbox: ['t1', 't2'],
  ...extra,
})

test('only senders Minimail can unsubscribe from itself can be selected', () => {
  expect(selectable(item(), undefined)).toBe(true)
  expect(selectable(item({ how: { via: 'web', to: 'https://news.example/u' } }), undefined)).toBe(false)
  expect(selectable(item({ unsubscribedAt: DAY }), undefined)).toBe(false)
  expect(selectable(item({ unsubscribedAt: DAY, stillSending: true }), undefined)).toBe(true)
  expect(selectable(item(), { kind: 'done', via: 'post' })).toBe(false)
  expect(selectable(item(), { kind: 'failed', text: 'no' })).toBe(true)
})

test('a sender that needs its own page gets a link, never a silent failure', () => {
  const fellBack: Unsubscribed = { via: 'web', to: 'https://news.example/prefs', opened: false }
  expect(outcomeOf(fellBack)).toEqual({ kind: 'page', url: 'https://news.example/prefs' })
  expect(pageOf(item(), outcomeOf(fellBack))).toBe('https://news.example/prefs')
  expect(pageOf(item({ how: { via: 'web', to: 'https://news.example/u' } }), undefined)).toBe('https://news.example/u')
  expect(pageOf(item(), undefined)).toBeNull()
})

test('each row and the summary say what happened', () => {
  const when = () => 'Dec 3'
  expect(statusText(item(), undefined, when)).toBe('One click')
  expect(statusText(item({ how: { via: 'mail', to: 'x@y.example' } }), undefined, when)).toBe('By email')
  expect(statusText(item({ unsubscribedAt: DAY }), undefined, when)).toBe('Unsubscribed Dec 3')
  expect(statusText(item({ unsubscribedAt: DAY, stillSending: true }), undefined, when)).toBe('Still sending')
  expect(statusText(item(), { kind: 'done', via: 'mail' }, when)).toBe('Email sent')
  const outcomes: Outcome[] = [{ kind: 'done', via: 'post' }, { kind: 'done', via: 'mail' }, { kind: 'page', url: 'u' }, { kind: 'failed', text: 'news.example did not answer.' }]
  expect(summaryText(outcomes)).toBe('Unsubscribed from 2 senders. 1 sender needs their page. 1 failed: news.example did not answer.')
  expect(summaryText([])).toBe('Nothing was unsubscribed.')
})

test('only senders you left are offered for archiving, once', () => {
  const left = item()
  const kept = item({ address: 'kept@x.example', inbox: ['t9'] })
  const outcomes = new Map<string, Outcome>([[subscriptionKey(left), { kind: 'done', via: 'post' }], [subscriptionKey(kept), { kind: 'failed', text: 'no' }]])
  expect(leftInInbox([left, kept], outcomes, new Set())).toEqual([{ account: 'a', id: 't1' }, { account: 'a', id: 't2' }])
  expect(leftInInbox([left, kept], outcomes, new Set([subscriptionKey(left)]))).toEqual([])
})

const withDemoServer = async (run: (origin: string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), 'minimail-subscriptions-'))
  const child = Bun.spawn([process.execPath, 'server/index.ts'], {
    env: { PATH: process.env.PATH, HOME: dir, MINIMAIL_HOME: dir, MINIMAIL_DEMO: '1', MINIMAIL_KEYCHAIN: '0', PORT: '0', NODE_ENV: 'production' },
    stdout: 'pipe',
    stderr: 'pipe',
  })
  try {
    const { value } = await child.stdout.getReader().read()
    const origin = new TextDecoder().decode(value).match(/http:\/\/(?:127\.0\.0\.1|localhost):\d+/)?.[0]
    if (!origin) throw new Error('Server failed to start: ' + (await new Response(child.stderr).text()))
    await run(origin)
  } finally {
    child.kill()
    await child.exited
    rmSync(dir, { recursive: true, force: true })
  }
}

const post = (origin: string, path: string, body: object) =>
  fetch(origin + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })

test('demo mail: list subscriptions, unsubscribe without opening anything, and remember it', async () => {
  await withDemoServer(async (origin) => {
    const first = (await (await fetch(`${origin}/api/subscriptions?account=all`)).json()) as Subscriptions
    const fieldnotes = first.subscriptions.find((each) => each.sender === 'Fieldnotes Weekly')
    expect(fieldnotes).toMatchObject({ account: 'personal', count: 3, how: { via: 'post', to: 'fieldnotes.example' }, inbox: ['s3'] })
    expect(first.subscriptions.some((each) => each.how.via === 'web')).toBe(true)
    if (!fieldnotes) return

    const done = await post(origin, '/api/unsubscribe', { account: fieldnotes.account, id: fieldnotes.thread, ...fieldnotes.how, quiet: true })
    expect(await done.json()).toEqual({ via: 'post', to: 'fieldnotes.example', opened: false })

    const second = (await (await fetch(`${origin}/api/subscriptions?account=personal`)).json()) as Subscriptions
    const after = second.subscriptions.find((each) => each.sender === 'Fieldnotes Weekly')
    expect(after?.unsubscribedAt).toBeNumber()
    expect(second.subscriptions.at(-1)?.sender).toBe('Fieldnotes Weekly')
  })
})

test('demo mail: grammar is fixed through the server, and empty or huge text is refused', async () => {
  await withDemoServer(async (origin) => {
    const fixed = await post(origin, '/api/ai/grammar', { text: 'i dont know' })
    expect(await fixed.json()).toEqual({ text: "I don't know" })
    expect((await post(origin, '/api/ai/grammar', { text: '   ' })).status).toBe(400)
    expect((await post(origin, '/api/ai/grammar', { text: 'a'.repeat(20_001) })).status).toBe(413)
  })
})
