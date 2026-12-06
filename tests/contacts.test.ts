import { expect, test } from 'bun:test'
import { rankContacts, type Written } from '../server/contacts'
import { suggest, withChosen } from '../src/contacts'

const sent = (to: string, at: number, cc = ''): Written => ({ mine: true, name: 'John', email: 'john@me.test', to, cc, at })
const heard = (name: string, email: string, at: number): Written => ({ mine: false, name, email, to: 'john@me.test', cc: '', at })
const own = new Set(['john@me.test'])

test('only people you write to are suggested, ranked by how often, with the newest name they use', () => {
  const ranked = rankContacts(
    [
      [heard('Ana Ruiz', 'ana@x.test', 1), sent('Ana Ruiz <ana@x.test>', 2, 'Bo Kim <bo@x.test>')],
      [sent('"Ana R." <ANA@x.test>', 5)],
      [heard('Cy Lee', 'cy@x.test', 9), sent('cy@x.test', 3)],
      [heard('Stranger', 'stranger@x.test', 10)],
      [heard('Lurker', 'lurker@x.test', 11), sent('ana@x.test', 12)],
    ],
    own,
  )
  expect(ranked).toEqual([
    { name: 'Ana R.', email: 'ana@x.test' },
    { name: 'Cy Lee', email: 'cy@x.test' },
    { name: 'Bo Kim', email: 'bo@x.test' },
  ])
})

test('your own addresses, automated senders and unreadable addresses are never suggested', () => {
  const ranked = rankContacts(
    [[
      heard('Shop', 'no-reply@shop.test', 1),
      heard('Alerts', 'notifications@site.test', 1),
      heard('Bounce', 'mailer-daemon@mx.test', 1),
      sent('John <JOHN@me.test>, Undisclosed recipients:;, dee@x.test', 2),
    ]],
    own,
  )
  expect(ranked).toEqual([{ name: '', email: 'dee@x.test' }])
})

const people = [
  { name: 'Maya Chen', email: 'maya.chen@example.com' },
  { name: 'Tom Alvarez', email: 'tom@example.com' },
  { name: '', email: 'chen.li@example.com' },
]

test('suggestions match the start of a name, a word of the address, or the address, after the last comma', () => {
  expect(suggest(people, 'ch').map((person) => person.email)).toEqual(['maya.chen@example.com', 'chen.li@example.com'])
  expect(suggest(people, 'Maya C').map((person) => person.email)).toEqual(['maya.chen@example.com'])
  expect(suggest(people, 'maya.chen@example.com, al').map((person) => person.email)).toEqual(['tom@example.com'])
  expect(suggest(people, 'Maya Chen <maya.chen@example.com>, ch').map((person) => person.email)).toEqual(['chen.li@example.com'])
  expect(suggest(people, 'tom@example.com')).toEqual([])
  expect(suggest(people, 'tom@example.com, ')).toEqual([])
  expect(suggest(people, 'xyz')).toEqual([])
})

test('choosing a suggestion replaces only what is being typed', () => {
  expect(withChosen('ma', people[0]!)).toBe('maya.chen@example.com, ')
  expect(withChosen('tom@example.com,ma', people[0]!)).toBe('tom@example.com, maya.chen@example.com, ')
})
