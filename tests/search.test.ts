// Matching for search as you type (server/search.ts).
//
//   bun test

import { expect, test } from 'bun:test'
import { isPlainQuery, matchesQuery } from '../server/search'

test('each word typed may be the start of a word in the mail', () => {
  expect(matchesQuery(['Security alert for your account'], 'secu')).toBe(true)
  expect(matchesQuery(['Security alert for your account'], 'alert secu')).toBe(true)
  expect(matchesQuery(['Security alert for your account'], 'secu lunch')).toBe(false)
  // The start of a word, not any part of it.
  expect(matchesQuery(['Insecure password'], 'secu')).toBe(false)
})

test('case is ignored in every alphabet', () => {
  expect(matchesQuery(['Безопасность аккаунта'], 'безоп')).toBe(true)
  expect(matchesQuery(['MÜNCHEN'], 'münch')).toBe(true)
})

test('an address matches by any of its parts', () => {
  expect(matchesQuery(['no-reply@accounts.google.com'], 'goog')).toBe(true)
})

test('Gmail search syntax is left to Gmail', () => {
  expect(isPlainQuery('secu')).toBe(true)
  expect(isPlainQuery('from:bank')).toBe(false)
  expect(isPlainQuery('"exact phrase"')).toBe(false)
  expect(isPlainQuery('invoice -paid')).toBe(false)
  expect(isPlainQuery('bank OR card')).toBe(false)
  expect(isPlainQuery('  ')).toBe(false)
})
