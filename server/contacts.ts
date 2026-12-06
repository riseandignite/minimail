import type { Contact } from '../shared/types'
import { parseAddresses } from './text'

export interface Written {
  readonly mine: boolean
  readonly name: string
  readonly email: string
  readonly to: string
  readonly cc: string
  readonly at: number
}

interface Tally {
  readonly name: string
  readonly email: string
  readonly score: number
  readonly at: number
}

const SENT_TO = 3
const HEARD_FROM = 1
const LIMIT = 500
const AUTOMATED = /^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?)([+._-]|@)/i

const realName = (name: string, email: string): string =>
  name.trim() !== '' && name.trim().toLowerCase() !== email.toLowerCase() ? name.trim() : ''

export const rankContacts = (threads: readonly (readonly Written[])[], own: ReadonlySet<string>): Contact[] => {
  const tallies = new Map<string, Tally>()
  const count = (name: string, email: string, weight: number, at: number): void => {
    const key = email.trim().toLowerCase()
    if (key === '' || own.has(key) || AUTOMATED.test(key)) return
    const seen = tallies.get(key)
    const named = realName(name, email)
    tallies.set(key, {
      email: seen?.email ?? email.trim(),
      name: (named !== '' && (seen?.name === '' || at >= (seen?.at ?? 0)) ? named : seen?.name) ?? named,
      score: (seen?.score ?? 0) + weight,
      at: Math.max(seen?.at ?? 0, at),
    })
  }
  const written = threads.filter((messages) => messages.some((message) => message.mine))
  for (const message of written.flat()) {
    if (!message.mine) continue
    for (const address of parseAddresses(`${message.to}, ${message.cc}`)) count(address.name, address.email, SENT_TO, message.at)
  }
  for (const message of written.flat()) {
    if (!message.mine && tallies.has(message.email.trim().toLowerCase())) count(message.name, message.email, HEARD_FROM, message.at)
  }
  return [...tallies.values()]
    .toSorted((a, b) => b.score - a.score || b.at - a.at)
    .slice(0, LIMIT)
    .map(({ name, email }) => ({ name, email }))
}
