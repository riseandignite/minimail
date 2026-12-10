import type { Thread, ThreadAction } from '../shared/types'
import { db } from './db'
import type { Mailbox } from './mailbox'

export interface Snooze {
  readonly account: string
  readonly thread: string
  readonly until: number
  readonly last: string
}

export const LONGEST_SNOOZE_MS = 366 * 24 * 60 * 60_000

export const snooze = (account: string, thread: Thread, until: number): void => {
  db.run(
    `INSERT INTO snoozes (account, thread, until, last) VALUES (?, ?, ?, ?)
     ON CONFLICT (account, thread) DO UPDATE SET until = excluded.until, last = excluded.last`,
    [account, thread.id, until, thread.messages.at(-1)?.id ?? ''],
  )
}

export const unsnooze = (account: string, thread: string): void => {
  db.run('DELETE FROM snoozes WHERE account = ? AND thread = ?', [account, thread])
}

export const moveThread = async (mailbox: Mailbox, account: string, thread: string, action: ThreadAction): Promise<void> => {
  await mailbox.act(account, thread, action)
  if (action === 'inbox' || action === 'spam') unsnooze(account, thread)
}

export const forgetSnoozes = (account: string): void => {
  db.run('DELETE FROM snoozes WHERE account = ?', [account])
}

export const snoozedUntil = (account: string, thread: string): number | undefined =>
  db.query<{ until: number }, [string, string]>('SELECT until FROM snoozes WHERE account = ? AND thread = ?').get(account, thread)
    ?.until

export const snoozesOf = (account: string): Snooze[] =>
  db.query<Snooze, [string]>('SELECT account, thread, until, last FROM snoozes WHERE account = ? ORDER BY until').all(account)

const due = (now: number): Snooze[] =>
  db.query<Snooze, [number]>('SELECT account, thread, until, last FROM snoozes WHERE until <= ?').all(now)

const BOUNCE = /^(mailer-daemon|postmaster)@/i
const LEASE_MS = 5 * 60_000

export const answeredSince = (thread: Thread, last: string): boolean => {
  const at = thread.messages.findIndex((message) => message.id === last)
  return at !== -1 && thread.messages.slice(at + 1).some((message) => !message.mine && !BOUNCE.test(message.address ?? ''))
}

const claim = (entry: Snooze, lease: number): boolean =>
  db.run('UPDATE snoozes SET until = ? WHERE account = ? AND thread = ? AND until = ?', [lease, entry.account, entry.thread, entry.until])
    .changes === 1

const release = (entry: Snooze, lease: number): void => {
  db.run('DELETE FROM snoozes WHERE account = ? AND thread = ? AND until = ?', [entry.account, entry.thread, lease])
}

let waking = false

export const wakeSnoozes = async (mailbox: Mailbox, accounts: readonly string[], now = Date.now()): Promise<number> => {
  if (waking) return 0
  waking = true
  try {
    let woken = 0
    for (const entry of due(now)) {
      if (!accounts.includes(entry.account)) {
        forgetSnoozes(entry.account)
        continue
      }
      const lease = now + LEASE_MS
      if (!claim(entry, lease)) continue
      try {
        const thread = await mailbox.thread(entry.account, entry.thread)
        const stillMine = snoozedUntil(entry.account, entry.thread) === lease
        if (stillMine && thread && !thread.inInbox && !thread.inSpam && !answeredSince(thread, entry.last)) {
          await mailbox.act(entry.account, entry.thread, 'inbox')
          await mailbox.act(entry.account, entry.thread, 'unread')
          woken++
        }
        release(entry, lease)
      } catch {
      }
    }
    return woken
  } finally {
    waking = false
  }
}
