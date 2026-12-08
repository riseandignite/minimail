import { expect, test } from 'bun:test'
import { addressProblem } from '../shared/addresses'
import { parseAddresses } from '../server/text'
import { placeMenu } from '../src/components/SnoozeMenu'
import { named } from '../src/format'

test('addresses the server would send to pass the check before Send', () => {
  for (const raw of ['ana@example.com', '"Hugo, Ana" <hugo@example.com>, ana@example.com', 'Lena <lena@example.com>', '']) {
    expect(addressProblem(raw, 'To')).toBeNull()
    expect(parseAddresses(raw).every((address) => address.email !== '')).toBe(true)
  }
})

test('anything the server would refuse is named before Send', () => {
  expect(addressProblem('maya@example.com, not-an-address', 'To')).toBe('To holds something that is not an address: not-an-address')
  expect(addressProblem('Lena <lena at example.com>', 'Cc')).toBe('Cc holds something that is not an address: Lena <lena at example.com>')
  expect(parseAddresses('maya@example.com, not-an-address').map((address) => address.email)).toEqual(['maya@example.com', ''])
})

const menu = { width: 320, height: 160 }
const view = { width: 1024, height: 768 }
const box = (top: number, left = 100, height = 18): DOMRect => ({ top, bottom: top + height, left, right: left + 60, height, width: 60, x: left, y: top, toJSON: () => ({}) })

test('the snooze menu opens below what it snoozes', () => {
  expect(placeMenu(box(100), menu, view)).toEqual({ top: 124, left: 100, marginLeft: 0 })
})

test('the snooze menu opens above a button at the bottom of the window', () => {
  expect(placeMenu(box(740), menu, view).top).toBe(740 - 6 - 160)
})

test('the snooze menu stays inside the window when nothing it belongs to is in view', () => {
  const placed = placeMenu(null, menu, { width: 375, height: 200 })
  expect(placed.top).toBeGreaterThanOrEqual(8)
  expect(Number(placed.top) + menu.height).toBeLessThanOrEqual(200 - 8)
  expect(placed.left).toBe((375 - 320) / 2)
})

test('the snooze menu never runs off the right edge', () => {
  expect(placeMenu(box(100, 900), menu, view).left).toBe(1024 - 320 - 8)
})

test('toasts name the conversation, shortened at a word', () => {
  expect(named('Lease renewal')).toBe('“Lease renewal”')
  expect(named('Lease renewal, signed copy attached, plus the insurance certificate')).toBe('“Lease renewal, signed copy attached…”')
  expect(named('   ')).toBe('it')
})
