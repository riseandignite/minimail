import { displayedReplyTarget } from '../shared/types'
import { expect, mock, test } from 'bun:test'
import { batchThrough } from './fixtures/batch'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

process.env.MINIMAIL_HOME = mkdtempSync(join(tmpdir(), 'minimail-parts-'))
process.env.MINIMAIL_KEYCHAIN = '0'

interface Header { name: string; value: string }

interface Part {
  partId?: string
  mimeType: string
  filename?: string
  headers?: Header[]
  body?: { data?: string; attachmentId?: string; size?: number }
  parts?: Part[]
}

interface FakeMessage {
  id: string
  labelIds: string[]
  internalDate: string
  payload: Part
}

interface FakeThread {
  id: string
  historyId: string
  messages: FakeMessage[]
}

const base64 = (text: string): string => Buffer.from(text).toString('base64url')

const text = (mimeType: string, content: string, extra: Partial<Part> = {}): Part => ({
  mimeType,
  headers: [{ name: 'Content-Type', value: `${mimeType}; charset=utf-8` }],
  body: { data: base64(content), size: content.length },
  ...extra,
})

const file = (partId: string, mimeType: string, extra: Partial<Part> = {}): Part => ({
  partId,
  mimeType,
  filename: '',
  headers: [{ name: 'Content-Type', value: mimeType }],
  body: { attachmentId: `blob-${partId}`, size: 10 },
  ...extra,
})

const disposed = (headers: Header[] = []): Header[] => [...headers, { name: 'Content-Disposition', value: 'attachment' }]

const multipart = (mimeType: string, parts: Part[], headers: Header[] = []): Part => ({ mimeType, headers, parts })

const THREADS = new Map<string, FakeThread>()
let revision = 1

const message = (id: string, payload: Part, headers: Record<string, string>, labelIds = ['INBOX']): FakeMessage => ({
  id,
  labelIds,
  internalDate: String(1_700_000_000_000 + revision),
  payload: {
    ...payload,
    headers: [
      ...Object.entries({ From: 'Bob <bob@x.example>', 'Message-ID': `<${id}@x.example>`, ...headers }).map(([name, value]) => ({ name, value })),
      ...(payload.headers ?? []),
    ],
  },
})

const addThread = (id: string, messages: FakeMessage[]): void => {
  THREADS.set(id, { id, historyId: String(++revision), messages })
}

const delivered = (id: string, payload: Part, headers: Record<string, string> = { Subject: 'Plans' }): void =>
  addThread(id, [message(`${id}-1`, payload, headers)])

const parsedMessage = (raw: string): Part => {
  const split = raw.indexOf('\r\n\r\n')
  const headers = raw.slice(0, split).split('\r\n').map((line): Header => {
    const colon = line.indexOf(':')
    return { name: line.slice(0, colon), value: line.slice(colon + 1).trim() }
  })
  const data = Buffer.from(raw.slice(split + 4).replace(/\r\n/g, ''), 'base64').toString('base64url')
  return { mimeType: 'text/plain', headers, body: { data, size: data.length } }
}

const sent: string[] = []
const uploaded: string[] = []

class GmailError extends Error {
  constructor(readonly status: number, message: string) { super(message) }
}

const owner = (messageId: string): FakeThread | undefined =>
  [...THREADS.values()].find((candidate) => candidate.messages.some((each) => each.id === messageId))

mock.module('../server/google', () => {
  const google = {
  GmailError,
  gmailUpload: async (_account: string, path: string, metadata: { message?: { threadId?: string } }, body: Uint8Array) => {
    const raw = Buffer.from(body).toString()
    uploaded.push(raw)
    const threadId = metadata.message?.threadId
    const target = threadId ? THREADS.get(threadId) : undefined
    const id = `draft-${uploaded.length}`
    if (path.startsWith('/drafts') && target) {
      target.messages = [...target.messages.filter((each) => !each.labelIds.includes('DRAFT')), { id, labelIds: ['DRAFT'], internalDate: '1700000900000', payload: parsedMessage(raw) }]
      target.historyId = String(++revision)
    }
    return { id: `d-${id}`, message: { id } }
  },
  gmail: async (_account: string, path: string, init: { body?: string } = {}) => {
    if (path.startsWith('/threads?')) return { threads: [] }
    if (path.startsWith('/labels/')) return { threadsUnread: 0 }
    if (path.startsWith('/drafts?')) return { drafts: [] }
    if (path === '/messages/send') {
      sent.push(Buffer.from((JSON.parse(init.body ?? '{}') as { raw: string }).raw, 'base64url').toString())
      return {}
    }
    const id = decodeURIComponent(path.split('/')[2]?.split('?')[0] ?? '')
    if (path.includes('/attachments/')) return { data: base64(`bytes of ${decodeURIComponent(path.split('/').at(-1) ?? '')}`) }
    if (path.startsWith('/messages/')) {
      const found = owner(id)
      if (!found) throw new GmailError(404, 'Gmail said 404')
      return { ...found.messages.find((each) => each.id === id), threadId: found.id }
    }
    const found = THREADS.get(id)
    if (!found) throw new GmailError(404, 'Gmail said 404')
    return path.includes('format=minimal') ? { historyId: found.historyId } : structuredClone(found)
  },
  }
  return { ...google, gmailBatch: batchThrough(google.gmail) }
})

const { gmailbox } = await import('../server/gmail')
const { db } = await import('../server/db')

const ME = 'parts@x.example'
db.run("INSERT OR IGNORE INTO accounts (id, email, label, refresh_token, added_at) VALUES (?, ?, 'parts', '', 1)", [ME, ME])

const read = async (id: string) => {
  const thread = await gmailbox.thread(ME, id)
  if (!thread) throw new Error(`Thread ${id} did not load`)
  return thread
}

const shown = async (id: string, index = 0) => {
  const found = (await read(id)).messages[index]
  if (!found) throw new Error(`Thread ${id} has no message ${index}`)
  return found
}

const subjectOf = (raw: string | undefined): string =>
  (raw ?? '').split('\r\n\r\n')[0]?.split('\r\n').find((line) => line.startsWith('Subject:')) ?? ''

test('every inline text part of a mixed message is shown, in order', async () => {
  delivered('apple', multipart('multipart/mixed', [
    text('text/plain', 'Here is the view.'),
    file('2', 'image/jpeg', { filename: 'view.jpg', headers: [{ name: 'Content-Disposition', value: 'inline; filename="view.jpg"' }] }),
    text('text/plain', 'Lovely, right?'),
  ]))
  const found = await shown('apple')
  expect(found.body).toBe('Here is the view.\n\nLovely, right?')
  expect(found.attachments).toEqual([{ part: '2', name: 'view.jpg', size: 10 }])
})

test('a mailing-list footer after the body is kept', async () => {
  delivered('footer', multipart('multipart/mixed', [
    multipart('multipart/alternative', [text('text/plain', 'Plain body'), text('text/html', '<p>Rich body</p>')]),
    text('text/plain', 'You are subscribed to the list.'),
  ]))
  const found = await shown('footer')
  expect(found.body).toBe('Rich body\n\nYou are subscribed to the list.')
  expect(found.html).toBe(true)
})

test('an alternative still shows one representation', async () => {
  delivered('alternative', multipart('multipart/alternative', [text('text/plain', 'Plain body'), text('text/html', '<p>Rich body</p>')]))
  expect((await shown('alternative')).body).toBe('Rich body')
})

test('an alternative falls back to plain text when its page is empty', async () => {
  delivered('empty-page', multipart('multipart/alternative', [text('text/plain', 'Plain body'), text('text/html', '<br>')]))
  expect((await shown('empty-page')).body).toBe('Plain body')
})

test('an alternative whose chosen form holds several text parts shows them all, and the original is the first page', async () => {
  delivered('chosen-mixed', multipart('multipart/alternative', [
    text('text/plain', 'Plain everything'),
    multipart('multipart/mixed', [
      text('text/html', '<p>Before the picture</p>'),
      file('2.2', 'image/png', { filename: 'picture.png' }),
      text('text/html', '<p>After the picture</p>'),
    ]),
  ]))
  const found = await shown('chosen-mixed')
  expect(found.body).toBe('Before the picture\n\nAfter the picture')
  expect(found.html).toBe(true)
  expect(await gmailbox.original(ME, 'chosen-mixed', 'chosen-mixed-1')).toBe('<p>Before the picture</p>')
})

test('a related message shows only its root part', async () => {
  delivered('related', multipart('multipart/related', [text('text/html', '<p>Root page</p>'), text('text/html', '<p>Resource</p>')]))
  expect((await shown('related')).body).toBe('Root page')
})

test('many long parts together stay within the shown length', async () => {
  delivered('long', multipart('multipart/mixed', Array.from({ length: 3 }, () => text('text/plain', 'x'.repeat(60_000)))))
  const body = (await shown('long')).body
  expect(body.length).toBeLessThan(100_100)
  expect(body).toEndWith('(The rest of this message is too long to show.)')
})

test('a reply drops its own top-posted quote but keeps a later part', async () => {
  addThread('reply-parts', [
    message('reply-parts-1', text('text/plain', 'Are we on for Monday?'), { Subject: 'Monday' }),
    message('reply-parts-2', multipart('multipart/mixed', [
      text('text/plain', 'Yes, see you then.\n\nOn Mon, Bob wrote:\n> Are we on for Monday?'),
      text('text/plain', 'Sent through the team list.'),
    ]), { Subject: 'Re: Monday' }),
  ])
  const body = (await shown('reply-parts', 1)).body
  expect(body).toContain('Yes, see you then.')
  expect(body).toContain('Sent through the team list.')
  expect(body).not.toContain('Are we on for Monday?')
})

test('a delivered reply still loses a top-posted quote', async () => {
  addThread('reply-plain', [
    message('reply-plain-1', text('text/plain', 'Lunch?'), { Subject: 'Lunch' }),
    message('reply-plain-2', text('text/plain', 'Sure.\n\nOn Mon, Bob wrote:\n> Lunch?'), { Subject: 'Re: Lunch' }),
  ])
  expect((await shown('reply-plain', 1)).body).toBe('Sure.')
})

test('attachments without a file name are listed with a name from their type and can be downloaded', async () => {
  delivered('unnamed', multipart('multipart/mixed', [
    text('text/plain', 'Papers attached.'),
    file('2', 'application/pdf', { headers: disposed([{ name: 'Content-Type', value: 'application/pdf' }]) }),
    file('3', 'message/rfc822'),
    file('4', 'text/calendar', { headers: disposed([{ name: 'Content-Type', value: 'text/calendar; method=REQUEST' }]) }),
    file('5', 'application/x-unheard-of'),
    file('6', 'constructor'),
  ]))
  const found = await shown('unnamed')
  expect(found.body).toBe('Papers attached.')
  expect(found.attachments).toEqual([
    { part: '2', name: 'attachment.pdf', size: 10 },
    { part: '3', name: 'message.eml', size: 10 },
    { part: '4', name: 'invite.ics', size: 10 },
    { part: '5', name: 'attachment', size: 10 },
    { part: '6', name: 'attachment', size: 10 },
  ])
  const pdf = await gmailbox.attachment(ME, 'unnamed', 'unnamed-1', '2')
  expect(pdf?.name).toBe('attachment.pdf')
  expect(pdf?.type).toBe('application/pdf')
  expect(Buffer.from(pdf?.data ?? []).toString()).toBe('bytes of blob-2')
  expect((await gmailbox.attachment(ME, 'unnamed', 'unnamed-1', '3'))?.name).toBe('message.eml')
  expect((await gmailbox.attachment(ME, 'unnamed', 'unnamed-1', '4'))?.name).toBe('invite.ics')
  expect((await gmailbox.attachment(ME, 'unnamed', 'unnamed-1', '6'))?.type).toBe('application/octet-stream')
})

test('a text part marked as attachment is listed, not shown as the body', async () => {
  delivered('text-file', multipart('multipart/mixed', [
    text('text/plain', 'See the notes.'),
    text('text/plain', 'Secret notes', { partId: '2', headers: disposed([{ name: 'Content-Type', value: 'text/plain' }]) }),
  ]))
  const found = await shown('text-file')
  expect(found.body).toBe('See the notes.')
  expect(found.attachments.map((each) => each.name)).toEqual(['attachment.txt'])
})

test('pictures a page embeds and the body text parts are not attachments', async () => {
  delivered('embedded', multipart('multipart/related', [
    text('text/html', '<p>Logo: <img src="cid:logo@x"></p>', { partId: '1' }),
    file('2', 'image/png', { headers: [{ name: 'Content-Type', value: 'image/png' }, { name: 'Content-ID', value: '<logo@x>' }] }),
  ]))
  const found = await shown('embedded')
  expect(found.attachments).toEqual([])
  expect(await gmailbox.attachment(ME, 'embedded', 'embedded-1', '2')).toBeNull()
  expect(await gmailbox.attachment(ME, 'embedded', 'embedded-1', '1')).toBeNull()
})

test('named attachments behave as before', async () => {
  delivered('named', multipart('multipart/mixed', [
    text('text/plain', 'Invoice inside.'),
    file('2', 'application/pdf', { filename: 'invoice.pdf', body: { attachmentId: 'blob-2', size: 2048 } }),
  ]))
  expect((await shown('named')).attachments).toEqual([{ part: '2', name: 'invoice.pdf', size: 2048 }])
  const download = await gmailbox.attachment(ME, 'named', 'named-1', '2')
  expect(download?.name).toBe('invoice.pdf')
  expect(download?.type).toBe('application/pdf')
})

test('a reply to a mail without a subject goes out as "Re:" while the thread shows "No subject"', async () => {
  delivered('untitled', text('text/plain', 'Quick question'), { Subject: '' })
  const thread = await read('untitled')
  expect(thread.subject).toBe('No subject')
  await gmailbox.reply(ME, 'untitled', 'Quick answer', displayedReplyTarget(thread))
  expect(subjectOf(sent.at(-1))).toBe('Subject: Re:')
  await gmailbox.saveDraft(ME, { threadId: 'untitled', to: 'bob@x.example', cc: '', bcc: '', subject: '', body: 'Later answer', files: [], fresh: true })
  expect(subjectOf(uploaded.at(-1))).toBe('Subject: Re:')
})

test('a thread with no subject header is still found by "No subject"', async () => {
  delivered('headerless', text('text/plain', 'Nothing on top'), {})
  await read('headerless')
  const found = await gmailbox.list(ME, 'inbox', 'no subject')
  expect(found.threads.map((thread) => thread.id)).toContain('headerless')
})

test('a real subject of "No subject" is answered as "Re: No subject"', async () => {
  delivered('literal', text('text/plain', 'Odd title'), { Subject: 'No subject' })
  const thread = await read('literal')
  expect(thread.subject).toBe('No subject')
  await gmailbox.reply(ME, 'literal', 'Answer', displayedReplyTarget(thread))
  expect(subjectOf(sent.at(-1))).toBe('Subject: Re: No subject')
})

test('a draft written in Minimail reopens with exactly the text that was saved', async () => {
  delivered('round-trip', text('text/plain', 'Write back'), { Subject: 'Spacing' })
  const written = [
    '',
    '',
    '    indented four',
    '\ttabbed\tcolumns\t',
    'trailing spaces   ',
    '',
    '',
    '',
    '',
    'after four blank lines',
    'zero​width and Grüße, 日本語, 🎉',
    'windows line\r',
    'bell\u0007gone',
    '',
    '',
  ].join('\n')
  await gmailbox.saveDraft(ME, { threadId: 'round-trip', to: 'bob@x.example', cc: '', bcc: '', subject: '', body: written, files: [], fresh: true })
  const draft = (await read('round-trip')).draft
  expect(draft?.body).toBe(written.replace(/\r\n/g, '\n').replace('\u0007', ''))
  expect(draft?.partial).toBeUndefined()
})

test('a reply draft keeps the quote its writer left in it', async () => {
  const draftText = 'My answer.\n\nOn Mon, Bob wrote:\n> old\n> text'
  addThread('quoted-draft', [
    message('quoted-draft-1', text('text/plain', 'old\ntext'), { Subject: 'Question' }),
    { id: 'quoted-draft-2', labelIds: ['DRAFT'], internalDate: '1700000900000', payload: text('text/plain', draftText) },
  ])
  expect((await read('quoted-draft')).draft?.body).toBe(draftText)
})

test('a reply draft written in Gmail keeps its quote too', async () => {
  const page = '<div dir="ltr">My answer.</div><br><div class="gmail_quote"><div class="gmail_attr">On Mon, Bob wrote:</div><blockquote class="gmail_quote">old text</blockquote></div>'
  addThread('html-draft', [
    message('html-draft-1', text('text/plain', 'old text'), { Subject: 'Question' }),
    { id: 'html-draft-2', labelIds: ['DRAFT'], internalDate: '1700000900000', payload: multipart('multipart/alternative', [text('text/plain', 'My answer.'), text('text/html', page)]) },
  ])
  const body = (await read('html-draft')).draft?.body ?? ''
  expect(body).toContain('My answer.')
  expect(body).toContain('On Mon, Bob wrote:')
  expect(body).toContain('old text')
})

test('a draft too large to read is marked partial', async () => {
  addThread('huge-draft', [
    message('huge-draft-1', text('text/plain', 'Hi'), { Subject: 'Big' }),
    { id: 'huge-draft-2', labelIds: ['DRAFT'], internalDate: '1700000900000', payload: text('text/plain', 'y'.repeat(2_100_000)) },
  ])
  expect((await read('huge-draft')).draft?.partial).toBe(true)
})
