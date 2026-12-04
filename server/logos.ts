import type { Message } from '../shared/types'
import { DEMO, db } from './db'

const SOURCE = 'https://www.google.com/s2/favicons'
const KEEP_MS = 30 * 24 * 60 * 60 * 1000
const RETRY_MISSING_MS = 7 * 24 * 60 * 60 * 1000
const MAX_BYTES = 200_000
const TYPES = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/x-icon', 'image/vnd.microsoft.icon'])

const PERSONAL = new Set([
  'gmail.com', 'googlemail.com', 'outlook.com', 'hotmail.com', 'live.com', 'msn.com', 'yahoo.com', 'ymail.com',
  'icloud.com', 'me.com', 'mac.com', 'aol.com', 'proton.me', 'protonmail.com', 'pm.me', 'gmx.com', 'gmx.de',
  'gmx.net', 'web.de', 'mail.com', 'yandex.ru', 'yandex.com', 'mail.ru', 'hey.com', 'fastmail.com', 'zoho.com',
  'qq.com', '163.com',
])

const SHARED_SECOND_LEVEL = new Set(['co', 'com', 'org', 'net', 'ac', 'gov', 'edu', 'ne', 'or', 'go'])

const SITE = /^[a-z0-9-]{1,63}(\.[a-z0-9-]{1,63}){1,6}$/

const siteOf = (domain: string): string => {
  const labels = domain.split('.')
  const ending = labels.at(-1) ?? ''
  const shared = labels.length >= 3 && ending.length === 2 && SHARED_SECOND_LEVEL.has(labels.at(-2) ?? '')
  return labels.slice(shared ? -3 : -2).join('.')
}

export const logoDomain = (address: string, authentication: Message['authentication']): string | null => {
  if (authentication !== 'pass') return null
  const domain = address.toLowerCase().split('@')[1] ?? ''
  if (!SITE.test(domain) || domain.includes('xn--')) return null
  const site = siteOf(domain)
  return PERSONAL.has(site) ? null : site
}

export interface Logo {
  readonly type: string
  readonly data: Uint8Array
}

interface Row {
  type: string | null
  data: Uint8Array | null
  fetched_at: number
}

const download = async (site: string): Promise<Logo | null> => {
  const response = await fetch(`${SOURCE}?${new URLSearchParams({ domain: site, sz: '64' })}`, {
    signal: AbortSignal.timeout(6000),
  })
  const type = (response.headers.get('content-type') ?? '').split(';')[0]?.trim().toLowerCase() ?? ''
  if (!response.ok || !TYPES.has(type) || Number(response.headers.get('content-length')) > MAX_BYTES) return null
  const data = new Uint8Array(await response.arrayBuffer())
  return data.length > 0 && data.length <= MAX_BYTES ? { type, data } : null
}

const pending = new Map<string, Promise<Logo | null>>()

export const logo = async (site: string): Promise<Logo | null> => {
  if (DEMO || !SITE.test(site) || siteOf(site) !== site || PERSONAL.has(site)) return null
  const row = db.query<Row, [string]>('SELECT type, data, fetched_at FROM logos WHERE domain = ?').get(site)
  const age = Date.now() - (row?.fetched_at ?? 0)
  if (row?.type && row.data && age < KEEP_MS) return { type: row.type, data: row.data }
  if (row && !row.data && age < RETRY_MISSING_MS) return null

  const waiting = pending.get(site)
  if (waiting) return waiting
  const task = download(site)
    .then((found) => {
      db.run(
        `INSERT INTO logos (domain, type, data, fetched_at) VALUES (?, ?, ?, ?)
         ON CONFLICT (domain) DO UPDATE SET type = excluded.type, data = excluded.data, fetched_at = excluded.fetched_at`,
        [site, found?.type ?? null, found?.data ?? null, Date.now()],
      )
      return found
    })
    .catch(() => (row?.type && row.data ? { type: row.type, data: row.data } : null))
    .finally(() => pending.delete(site))
  pending.set(site, task)
  return task
}
