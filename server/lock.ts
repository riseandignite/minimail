// The lock on Minimail's own API.
//
// The server listens on this computer only, but so can every other program and
// every other user of this computer reach it. So the API answers only requests
// that carry a key, made once per install and kept with the other secrets.
//
// The interface gets the key through a link that works once:
//
//   http://127.0.0.1:8787/#key=<ticket>
//
// The page trades the ticket for the key (POST /api/unlock) and keeps the key in
// the browser's storage for this address, which other ports of this computer
// cannot read (a cookie would be sent to all of them). The Mac app makes such a
// link each time it opens a window or a tab; started from a terminal, the server
// prints one. Demo mode has no key: its mail is invented and goes nowhere.

import { createHmac, timingSafeEqual } from 'node:crypto'
import { DEMO } from './db'
import { secrets } from './secrets'

const KEY = 'api-key'

/** The header the interface sends the key in. A page of another site cannot set it. */
export const KEY_HEADER = 'x-minimail-key'

const random = (bytes: number): string => Buffer.from(crypto.getRandomValues(new Uint8Array(bytes))).toString('base64url')

let known: string | null = null

/** The key every API request must carry, or null in demo mode, which has none. */
export const apiKey = (): string | null => {
  if (DEMO) return null
  if (known !== null) return known
  const saved = secrets.get(KEY)
  if (saved) return (known = saved)
  const made = random(32)
  secrets.set(KEY, made)
  return (known = made)
}

const same = (given: string, expected: string): boolean => {
  const a = Buffer.from(given)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

/**
 * Make a new key. The old one stops working at once, in every browser and
 * window that holds it, and so does every pass made with it. For a key that
 * something it was not meant for may have read. Null in demo mode.
 */
export const renewKey = (): string | null => {
  if (DEMO) return null
  const made = random(32)
  secrets.set(KEY, made)
  return (known = made)
}

/** True when the request carries the key, or there is none to carry. */
export const holdsKey = (request: Request): boolean => {
  const key = apiKey()
  return key === null || same(request.headers.get(KEY_HEADER) ?? '', key)
}

// --- Links that open Minimail --------------------------------------------------

// Tickets not used yet, with the time each stops working.
const tickets = new Map<string, number>()
const TICKET_MS = 2 * 60 * 1000
const MAX_TICKETS = 50

/**
 * A ticket for one link that opens Minimail: good for one use, and for two
 * minutes unless `lasts` says otherwise. Null in demo mode, which needs none.
 */
export const openTicket = (lasts = TICKET_MS): string | null => {
  if (DEMO) return null
  for (const [ticket, until] of tickets) if (until < Date.now()) tickets.delete(ticket)
  // A Map lists its keys oldest first.
  for (const ticket of tickets.keys()) {
    if (tickets.size < MAX_TICKETS) break
    tickets.delete(ticket)
  }
  const ticket = random(24)
  tickets.set(ticket, Date.now() + lasts)
  return ticket
}

/** Trade a ticket for the key. A ticket works once; null when it is unknown, used or too old. */
export const redeem = (ticket: string): string | null => {
  const until = tickets.get(ticket)
  tickets.delete(ticket)
  return until !== undefined && until >= Date.now() ? apiKey() : null
}

// --- Passes -----------------------------------------------------------------------

// A frame's address and a picture's address cannot carry a header. So the
// interface is handed passes to put in those addresses instead: each opens one
// thing and nothing else, and only someone holding the key can make one.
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

/** The pass for the originals of one thread's messages, or undefined in demo mode. */
export const originalPass = (account: string, thread: string): string | undefined => passFor('original', account, thread)

export const originalPassFits = (given: string, account: string, thread: string): boolean =>
  fits(given, 'original', account, thread)

/** The pass for senders' logos, or undefined in demo mode. One for all of them: a logo is not mail. */
export const logoPass = (): string | undefined => passFor('logos')

export const logoPassFits = (given: string): boolean => fits(given, 'logos')
