import { expect, test } from 'bun:test'
import { formatAhead, formatFull, formatShort } from '../src/format'

const at = (local: string): number => new Date(local).getTime()
const now = at('2026-12-06T15:00:00')

test('old mail shows its year', () => {
  expect(formatShort(at('2023-12-06T09:00:00'), now)).toContain('2023')
  expect(formatShort(at('2025-12-30T09:00:00'), now)).toContain('2025')
  expect(formatFull(at('2023-12-06T09:00:00'), now)).toContain('2023')
})

test('mail from this year shows no year', () => {
  expect(formatShort(at('2026-03-01T09:00:00'), now)).not.toContain('2026')
  expect(formatFull(at('2026-03-01T09:00:00'), now)).not.toContain('2026')
  expect(formatShort(at('2026-03-01T09:00:00'), now)).toBe(new Date(at('2026-03-01T09:00:00')).toLocaleDateString([], { month: 'short', day: 'numeric' }))
})

test('recent days keep their short names across the new year', () => {
  const newYear = at('2027-01-02T10:00:00')
  expect(formatShort(at('2027-01-01T09:00:00'), newYear)).toBe('Yesterday')
  expect(formatShort(at('2026-12-30T09:00:00'), newYear)).toBe(new Date(at('2026-12-30T09:00:00')).toLocaleDateString([], { weekday: 'short' }))
  expect(formatAhead(at('2027-01-01T09:00:00'), at('2026-12-31T20:00:00'))).toStartWith('tomorrow, ')
})

test('a time ahead in a later year shows its year', () => {
  expect(formatAhead(at('2027-02-01T09:00:00'), now)).toContain('2027')
  expect(formatAhead(at('2026-12-20T09:00:00'), now)).not.toContain('2026')
})
