import { useEffect, useState } from 'react'
import type { Contact } from '../shared/types'
import { api } from './api'

const SHOWN = 6
const FRESH_FOR_MS = 5 * 60_000

const lastPart = (value: string): string => value.slice(value.lastIndexOf(',') + 1).trim().toLowerCase()

const typedAddresses = (value: string): Set<string> =>
  new Set(
    value
      .split(',')
      .slice(0, -1)
      .map((part) => (/<([^<>]+)>/.exec(part)?.[1] ?? part).trim().toLowerCase()),
  )

const wordsOf = (contact: Contact): string[] => [
  contact.email.toLowerCase(),
  ...contact.name.toLowerCase().split(/\s+/),
  ...contact.email.toLowerCase().split('@')[0]!.split(/[._+-]/),
]

export const suggest = (contacts: readonly Contact[], value: string): Contact[] => {
  const typed = lastPart(value)
  if (typed === '') return []
  const taken = typedAddresses(value)
  return contacts
    .filter(
      (contact) =>
        !taken.has(contact.email.toLowerCase()) &&
        contact.email.toLowerCase() !== typed &&
        (contact.name.toLowerCase().startsWith(typed) || wordsOf(contact).some((word) => word.startsWith(typed))),
    )
    .slice(0, SHOWN)
}

export const withChosen = (value: string, contact: Contact): string => {
  const cut = value.lastIndexOf(',')
  const before = cut === -1 ? '' : `${value.slice(0, cut + 1).trimEnd()} `
  return `${before}${contact.email}, `
}

let known: { readonly at: number; readonly list: Promise<readonly Contact[]> } | null = null

const load = (): Promise<readonly Contact[]> => {
  if (!known || Date.now() - known.at > FRESH_FOR_MS) {
    known = {
      at: Date.now(),
      list: api.contacts().then(
        (result) => result.contacts,
        () => {
          known = null
          return []
        },
      ),
    }
  }
  return known.list
}

export const forgetContacts = (): void => {
  known = null
}

export const useContacts = (): readonly Contact[] => {
  const [contacts, setContacts] = useState<readonly Contact[]>([])
  useEffect(() => {
    let live = true
    void load().then((list) => {
      if (live) setContacts(list)
    })
    return () => {
      live = false
    }
  }, [])
  return contacts
}
