import { Database } from 'bun:sqlite'
import { chmodSync, mkdirSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { Account } from '../shared/types'

export const DEMO = process.env.MINIMAIL_DEMO === '1'

export const HOME = process.env.MINIMAIL_HOME ?? join(homedir(), '.minimail')
mkdirSync(HOME, { recursive: true, mode: 0o700 })
chmodSync(HOME, 0o700)

const open = (): Database => {
  if (DEMO) return new Database(':memory:')
  const path = join(HOME, 'minimail.db')
  const database = new Database(path)
  chmodSync(path, 0o600)
  return database
}

export const db = open()

db.exec('PRAGMA secure_delete = ON')

db.exec(`
  CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS accounts (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    label TEXT NOT NULL,
    name TEXT,
    refresh_token TEXT NOT NULL,
    access_token TEXT,
    expires_at INTEGER NOT NULL DEFAULT 0,
    added_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS threads (
    account TEXT NOT NULL,
    id TEXT NOT NULL,
    history_id TEXT NOT NULL,
    json TEXT NOT NULL,
    PRIMARY KEY (account, id)
  );
  CREATE TABLE IF NOT EXISTS ai (
    account TEXT NOT NULL,
    thread TEXT NOT NULL,
    tag TEXT,
    junk INTEGER,
    summary TEXT,
    PRIMARY KEY (account, thread)
  );
  CREATE TABLE IF NOT EXISTS unsubscribes (
    account TEXT NOT NULL,
    address TEXT NOT NULL,
    at INTEGER NOT NULL,
    PRIMARY KEY (account, address)
  );
  CREATE TABLE IF NOT EXISTS snoozes (
    account TEXT NOT NULL,
    thread TEXT NOT NULL,
    until INTEGER NOT NULL,
    last TEXT NOT NULL,
    PRIMARY KEY (account, thread)
  );
  -- Senders' logos (logos.ts). A row without data records that a site has none.
  CREATE TABLE IF NOT EXISTS logos (
    domain TEXT PRIMARY KEY,
    type TEXT,
    data BLOB,
    fetched_at INTEGER NOT NULL
  );
`)

export const kv = {
  get: (key: string): string | null =>
    db.query<{ value: string }, [string]>('SELECT value FROM kv WHERE key = ?').get(key)?.value ?? null,
  set: (key: string, value: string): void => {
    db.run('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT (key) DO UPDATE SET value = excluded.value', [
      key,
      value,
    ])
  },
  flag: (key: string, fallback: boolean): boolean => {
    const value = kv.get(key)
    return value === null ? fallback : value === '1'
  },
}

const PARSER_VERSION = '5'
export const upgradeMailCache = db.transaction(() => {
  if (kv.get('mail_parser_version') === PARSER_VERSION) return
  db.exec('DELETE FROM threads; DELETE FROM ai')
  kv.set('mail_parser_version', PARSER_VERSION)
})
upgradeMailCache()

export const tagMailEnabled = (): boolean => kv.flag('tag_mail', false)
export const autoSpamEnabled = (): boolean => tagMailEnabled() && kv.flag('auto_spam', false)

export interface AccountRow {
  id: string
  email: string
  label: string
  name: string | null
  refresh_token: string
  access_token: string | null
  expires_at: number
}

export const accountRows = (): AccountRow[] =>
  db.query<AccountRow, []>('SELECT * FROM accounts ORDER BY added_at').all()

export const accountRow = (id: string): AccountRow | null =>
  db.query<AccountRow, [string]>('SELECT * FROM accounts WHERE id = ?').get(id)

const signatureKey = (account: string): string => `signature:${account}`

export const signatureOf = (account: string): string => kv.get(signatureKey(account)) ?? ''

export const saveSignature = (account: string, signature: string): void => kv.set(signatureKey(account), signature)

export const forgetSignature = (account: string): void => {
  db.run('DELETE FROM kv WHERE key = ?', [signatureKey(account)])
}

export const signed = (account: string, body: string): string => {
  const signature = signatureOf(account)
  return signature === '' ? body : `${body}\n\n-- \n${signature}`
}

export const rememberUnsubscribe = (account: string, address: string, at: number): void => {
  db.run(
    'INSERT INTO unsubscribes (account, address, at) VALUES (?, ?, ?) ON CONFLICT (account, address) DO UPDATE SET at = excluded.at',
    [account, address.toLowerCase(), at],
  )
}

export const unsubscribedFrom = (account: string): ReadonlyMap<string, number> =>
  new Map(
    db
      .query<{ address: string; at: number }, [string]>('SELECT address, at FROM unsubscribes WHERE account = ?')
      .all(account)
      .map((row) => [row.address, row.at]),
  )

export const forgetUnsubscribes = (account: string): void => {
  db.run('DELETE FROM unsubscribes WHERE account = ?', [account])
}

export const toAccount = (row: AccountRow): Account => ({
  id: row.id,
  email: row.email,
  label: row.label,
  signature: signatureOf(row.id),
})

export interface AiRow {
  tag: string | null
  junk: number | null
  summary: string | null
}

export const aiRow = (account: string, thread: string): AiRow | null =>
  db
    .query<AiRow, [string, string]>('SELECT tag, junk, summary FROM ai WHERE account = ? AND thread = ?')
    .get(account, thread)

export const saveTag = (account: string, thread: string, tag: string, junk: boolean): void => {
  db.run(
    `INSERT INTO ai (account, thread, tag, junk) VALUES (?, ?, ?, ?)
     ON CONFLICT (account, thread) DO UPDATE SET tag = excluded.tag, junk = excluded.junk`,
    [account, thread, tag, junk ? 1 : 0],
  )
}

export const saveSummary = (account: string, thread: string, summary: string): void => {
  db.run(
    `INSERT INTO ai (account, thread, summary) VALUES (?, ?, ?)
     ON CONFLICT (account, thread) DO UPDATE SET summary = excluded.summary`,
    [account, thread, summary],
  )
}
