import type { Thread } from '../shared/types'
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

export const answeredSince = (thread: Thread, last: string): boolean => {
  const at = thread.messages.findIndex((message) => message.id === last)
  return at !== -1 && thread.messages.slice(at + 1).some((message) => !message.mine)
}

export const wakeSnoozes = async (mailbox: Mailbox, accounts: readonly string[], now = Date.now()): Promise<number> => {
  let woken = 0
  for (const entry of due(now)) {
    if (!accounts.includes(entry.account)) {
      forgetSnoozes(entry.account)
      continue
    }
    try {
      const thread = await mailbox.thread(entry.account, entry.thread)
      if (thread && !answeredSince(thread, entry.last)) {
        await mailbox.act(entry.account, entry.thread, 'inbox')
        await mailbox.act(entry.account, entry.thread, 'unread')
        woken++
      }
      unsnooze(entry.account, entry.thread)
    } catch {
    }
  }
  return woken
}
