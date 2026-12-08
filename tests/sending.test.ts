import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Thread } from '../shared/types'
import { Reader } from '../src/components/Reader'
import { signedBody, type Outgoing } from '../src/drafts'
import { isNewOutgoing, outgoingRows, withOutgoing } from '../src/store'

const noop = () => {}

const thread = (id: string, at: number, change: Partial<Thread> = {}): Thread => ({
  id,
  account: 'me',
  subject: `About ${id}`,
  who: 'Lena Fischer',
  replyTo: 'lena@example.com',
  unread: false,
  inInbox: true,
  inSpam: false,
  messages: [{ id: `${id}-1`, from: 'Lena Fischer', address: 'lena@example.com', mine: false, at, body: 'Are you around?', attachments: [] }],
  ...change,
})

const dinner = thread('dinner', 1)

const reply = (change: Partial<Outgoing> = {}): Outgoing => ({
  id: 'r1',
  account: 'me',
  replyingTo: dinner,
  to: 'lena@example.com',
  subject: dinner.subject,
  body: signedBody('Count me in.', 'John'),
  files: [{ name: 'map.png', type: 'image/png', size: 2048, data: '' }],
  at: 100,
  phase: 'held',
  ...change,
})

const newMail = (change: Partial<Outgoing> = {}): Outgoing => ({
  ...reply(),
  id: 'n1',
  replyingTo: null,
  to: '"Hugo Ana" <hugo@example.com>, ana@example.com',
  subject: 'Saturday plan',
  body: 'Table for four at 7:30.',
  files: [],
  ...change,
})

const render = (outgoing: readonly Outgoing[]): string =>
  renderToStaticMarkup(
    createElement(Reader, {
      thread: dinner, accountLabel: 'Me', signature: 'John', pictures: false,
      header: { current: 'inbox', unread: 0, onView: noop }, onAct: noop, onReply: noop,
      outgoing, onUndo: noop, onEdit: noop, onRetry: noop,
      onUnsubscribed: noop, onForward: noop, onSnooze: noop, onDraft: noop,
    }),
  )

const card = (page: string): string => page.match(/<section class="msg outgoing[^"]*"[^>]*>(.*?)<\/section>/s)?.[1] ?? ''

const inbox = { view: 'inbox', account: 'all', query: null } as const
const sent = { view: 'sent', account: 'all', query: null } as const

test('a reply waiting to go shows in the thread as it will be sent, with Undo', () => {
  const shown = card(render([reply()]))
  expect(shown).toContain('Sending…')
  expect(shown).toContain('Count me in.\n\n-- \nJohn')
  expect(shown).toContain('map.png')
  expect(shown).toContain('>Undo</button>')
  expect(shown).not.toContain('Retry')
})

test('a reply already on its way can no longer be undone', () => {
  const shown = card(render([reply({ phase: 'sending' })]))
  expect(shown).toContain('Sending…')
  expect(shown).not.toContain('Undo')
})

test('a reply that failed stays in the thread with the reason, Edit and Retry', () => {
  const shown = card(render([reply({ phase: 'failed', problem: 'Not sent: Gmail is unreachable.' })]))
  expect(shown).toContain('Not sent')
  expect(shown).toContain('Not sent: Gmail is unreachable.')
  expect(shown).toContain('>Edit</button>')
  expect(shown).toContain('>Retry</button>')
  expect(shown).not.toContain('Undo')
})

test('a thread with nothing being sent shows no sending card', () => {
  expect(render([])).not.toContain('outgoing')
})

test('a reply being sent rises to the top of the inbox with your words as its latest message', () => {
  const listed = [thread('newer', 50), dinner]
  const shown = withOutgoing(listed, inbox, [reply()])
  expect(shown.map((each) => each.id)).toEqual(['dinner', 'newer'])
  expect(shown[0]?.messages.at(-1)).toMatchObject({ mine: true, at: 100, body: 'Count me in.\n\n-- \nJohn' })
  expect(outgoingRows([reply()]).get('me:dinner')).toBe('Sending…')
  expect(outgoingRows([reply({ phase: 'failed' })]).get('me:dinner')).toBe('Not sent')
})

test('a reply to a thread outside the inbox does not pull it into the inbox, but shows in Sent', () => {
  expect(withOutgoing([thread('other', 50)], inbox, [reply()]).map((each) => each.id)).toEqual(['other'])
  expect(withOutgoing([thread('other', 50)], sent, [reply()]).map((each) => each.id)).toEqual(['dinner', 'other'])
})

test('a reply that has gone through shows as sent, once, even before the list catches up', () => {
  const sentAs = { ...dinner, messages: [...dinner.messages, { id: 'real', from: 'You', mine: true, at: 110, body: 'Count me in.', attachments: [] }] }
  const done = reply({ phase: 'sent', sentAs })
  expect(withOutgoing([dinner], inbox, [done])[0]?.messages.map((message) => message.id)).toEqual(['dinner-1', 'real'])
  expect(withOutgoing([sentAs], inbox, [done])[0]?.messages.map((message) => message.id)).toEqual(['dinner-1', 'real'])
  expect(outgoingRows([done]).size).toBe(0)
})

test('a new email being sent heads Sent, named for its first recipient, and is not openable yet', () => {
  const mail = newMail()
  const shown = withOutgoing([thread('older', 50)], sent, [mail])
  expect(shown[0]).toMatchObject({ subject: 'Saturday plan', who: 'Hugo Ana', inInbox: false })
  expect(isNewOutgoing(shown[0]!, [mail])).toBe(true)
  expect(isNewOutgoing(shown[1]!, [mail])).toBe(false)
  expect(outgoingRows([mail]).get(`me:${shown[0]?.id}`)).toBe('Sending…')
  expect(withOutgoing([], inbox, [mail])).toEqual([])
})

test('mail being sent stays out of other mailboxes, searches and other accounts', () => {
  const listed = [dinner]
  expect(withOutgoing(listed, { view: 'drafts', account: 'all', query: null }, [reply()])).toBe(listed)
  expect(withOutgoing(listed, { ...inbox, query: 'lena' }, [reply()])).toBe(listed)
  expect(withOutgoing(listed, { ...sent, account: 'work' }, [newMail()])).toEqual(listed)
})
