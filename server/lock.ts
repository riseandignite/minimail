import { createHmac, timingSafeEqual } from 'node:crypto'
import { DEMO } from './db'

export const KEY_HEADER = 'x-minimail-key'

const random = (bytes: number): string => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url')

let known: string | null = DEMO ? null : random(32)

export const apiKey = (): string | null => known

const same = (given: string, expected: string): boolean => {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export const renewKey = (): string | null => {
  if (DEMO) return null
  return (known = random(32))
}

export const holdsKey = (request: Request): boolean => {
  const key = apiKey()
  return key === null || same(request.headers.get(KEY_HEADER) ?? '', key)
}

const tickets = new Map<string, number>()
const TICKET_MS = 2 * 60 * 1000
const MAX_TICKETS = 50

export const openTicket = (lasts = TICKET_MS): string | null => {
  if (DEMO) return null
  for (const [ticket, until] of tickets) if (until < Date.now()) tickets.delete(ticket)
  for (const ticket of tickets.keys()) {
    if (tickets.size < MAX_TICKETS) break
    tickets.delete(ticket)
  }
  const ticket = random(24)
  tickets.set(ticket, Date.now() + lasts)
  return ticket
}

export const redeem = (ticket: string): string | null => {
  const until = tickets.get(ticket)
  tickets.delete(ticket)
  return until !== undefined && until >= Date.now() ? apiKey() : null
}

const pass = (key: string, ...what: string[]): string =>
  createHmac('sha256', key).update(JSON.stringify(what)).digest('base64url')

const passFor = (...what: string[]): string | undefined => {
  const key = apiKey()
  return key === null ? undefined : pass(key, ...what)
}

const fits = (given: string, ...what: string[]): boolean => {
  const key = apiKey()
  return key === null || same(given, pass(key, ...what))
}

export const originalPass = (account: string, thread: string): string | undefined => passFor('original', account, thread)

export const originalPassFits = (given: string, account: string, thread: string): boolean =>
  fits(given, 'original', account, thread)

export const logoPass = (): string | undefined => passFor('logos')

export const logoPassFits = (given: string): boolean => fits(given, 'logos')
