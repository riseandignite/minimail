import { expect, test } from 'bun:test'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Thread, ThreadAction } from '../shared/types'
import type { Mailbox } from '../server/mailbox'
import { formatShort } from '../src/format'
import { snoozeChoices } from '../src/snooze'

process.env.MINIMAIL_HOME ??= mkdtempSync(join(tmpdir(), 'minimail-snooze-'))
process.env.MINIMAIL_KEYCHAIN = '0'
const { snooze, snoozedUntil, snoozesOf, wakeSnoozes } = await import('../server/snooze')

const message = (id: string, mine: boolean) => ({ id, from: mine ? 'Me' : 'Ana', mine, at: 1, body: id, attachments: [] })

const thread = (id: string, messages = [message(`${id}-1`, true)]): Thread => ({
  id,
  account: 'snoozer',
  subject: id,
  who: 'Ana',
  unread: false,
  inInbox: false,
  inSpam: false,
  messages,
})

const mailboxOf = (threads: Map<string, Thread | Error>, acted: string[]): Mailbox =>
  ({
    thread: async (_account: string, id: string) => {
      const found = threads.get(id)
      if (found instanceof Error) throw found
      return found ?? null
    },
    act: async (_account: string, id: string, action: ThreadAction) => {
      acted.push(`${id}:${action}`)
    },
  }) as unknown as Mailbox

test('a snooze that comes due brings the thread back unread, unless someone wrote back first', async () => {
  const quiet = thread('quiet')
  const answered = thread('answered')
  const later = thread('later')
  const failing = thread('failing')
  for (const each of [quiet, answered, later, failing]) snooze('snoozer', each, each === later ? 5000 : 1000)
  const threads = new Map<string, Thread | Error>([
    ['quiet', quiet],
    ['answered', { ...answered, messages: [...answered.messages, message('answered-2', false)] }],
    ['later', later],
    ['failing', new Error('offline')],
  ])
  const acted: string[] = []
  expect(await wakeSnoozes(mailboxOf(threads, acted), ['snoozer'], 2000)).toBe(1)
  expect(acted).toEqual(['quiet:inbox', 'quiet:unread'])
  expect(snoozesOf('snoozer').map((entry) => entry.thread).toSorted()).toEqual(['failing', 'later'])
  expect(snoozedUntil('snoozer', 'later')).toBe(5000)
})

test('snoozes of an account that is gone are dropped without touching mail', async () => {
  snooze('gone', thread('left'), 1000)
  const acted: string[] = []
  await wakeSnoozes(mailboxOf(new Map(), acted), ['snoozer'], 2000)
  expect(acted).toEqual([])
  expect(snoozesOf('gone')).toEqual([])
})

const at = (text: string): Date => new Date(text)
const day = (time: number): string => new Date(time).toDateString()
const hour = (time: number): number => new Date(time).getHours()

test('snooze choices never repeat a time, and offer follow-up times after your own message', () => {
  const sunday = snoozeChoices(at('2026-12-06T15:00:00'), false)
  expect(sunday.map((choice) => choice.label)).toEqual(['In 3 hours', 'Tomorrow morning', 'Next week', 'In a month'])
  expect(day(sunday[1]!.until)).toBe(at('2026-12-07T12:00:00').toDateString())
  expect(day(sunday[2]!.until)).toBe(at('2026-12-14T12:00:00').toDateString())
  expect(hour(sunday[2]!.until)).toBe(8)
  expect(day(snoozeChoices(at('2026-12-07T09:00:00'), false)[2]!.until)).toBe(at('2026-12-14T12:00:00').toDateString())
  expect(day(snoozeChoices(at('2026-12-05T09:00:00'), false)[2]!.until)).toBe(at('2026-12-07T12:00:00').toDateString())
  expect(new Set(sunday.map((choice) => choice.until)).size).toBe(4)
  const waiting = snoozeChoices(at('2026-12-06T15:00:00'), true)
  expect(waiting.map((choice) => choice.label)).toEqual(['In 3 hours', 'Tomorrow morning', 'In 3 days', 'In a week'])
  expect(day(waiting[2]!.until)).toBe(at('2026-12-09T12:00:00').toDateString())
})

test('a list shows a return time tomorrow as Tomorrow', () => {
  const now = at('2026-12-06T15:00:00').getTime()
  expect(formatShort(at('2026-12-07T08:00:00').getTime(), now)).toBe('Tomorrow')
  expect(formatShort(at('2026-12-05T08:00:00').getTime(), now)).toBe('Yesterday')
})

test('a due snooze is dropped without touching mail already back in the inbox or in spam, and a bounce is no answer', async () => {
  const inbox = { ...thread('back'), inInbox: true }
  const spam = { ...thread('junk'), inSpam: true }
  const bounced = thread('bounced')
  for (const each of [inbox, spam, bounced]) snooze('snoozer', each, 1000)
  const bounce = { ...message('bounced-2', false), from: 'Mail Delivery Subsystem', address: 'mailer-daemon@googlemail.com' }
  const threads = new Map<string, Thread | Error>([
    ['back', inbox],
    ['junk', spam],
    ['bounced', { ...bounced, messages: [...bounced.messages, bounce] }],
  ])
  const acted: string[] = []
  expect(await wakeSnoozes(mailboxOf(threads, acted), ['snoozer'], 2000)).toBe(1)
  expect(acted).toEqual(['bounced:inbox', 'bounced:unread'])
  expect(snoozesOf('snoozer').map((entry) => entry.thread)).not.toContain('back')
  expect(snoozesOf('snoozer').map((entry) => entry.thread)).not.toContain('junk')
})

test('snoozing again while a snooze is being woken keeps the new time, and a second wake waits for the first', async () => {
  const again = thread('again')
  snooze('snoozer', again, 1000)
  let resnoozed = false
  const acted: string[] = []
  const mailbox = {
    ...mailboxOf(new Map(), acted),
    thread: async () => {
      if (!resnoozed) {
        resnoozed = true
        snooze('snoozer', again, 9000)
        expect(await wakeSnoozes(mailboxOf(new Map(), acted), ['snoozer'], 2000)).toBe(0)
      }
      return again
    },
  } as Mailbox
  expect(await wakeSnoozes(mailbox, ['snoozer'], 2000)).toBe(0)
  expect(acted).toEqual([])
  expect(snoozedUntil('snoozer', 'again')).toBe(9000)
})
