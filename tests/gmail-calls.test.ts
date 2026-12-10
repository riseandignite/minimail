import { expect, test } from 'bun:test'
import { callSummary, countCall, routeOf, takeCallCounts, unitsOf } from '../server/gmailCalls'

test('a Gmail path is counted by its shape, not its ids', () => {
  expect(routeOf('GET', '/threads/18c2f?format=full')).toBe('GET /threads/:id')
  expect(routeOf('post', '/threads/18c2f/modify')).toBe('POST /threads/:id/modify')
  expect(routeOf('GET', '/messages/m1/attachments/a1')).toBe('GET /messages/:id/attachments/:id')
  expect(routeOf('POST', '/messages/send')).toBe('POST /messages/send')
  expect(routeOf('GET', '/threads?labelIds=INBOX&maxResults=50')).toBe('GET /threads')
})

test('calls are summed by route with their quota cost, then start again from nothing', () => {
  takeCallCounts()
  countCall('GET', '/threads?labelIds=INBOX')
  countCall('GET', '/threads?labelIds=INBOX')
  countCall('GET', '/labels/INBOX')
  const counts = takeCallCounts()
  expect(counts).toEqual([
    { route: 'GET /threads', calls: 2, units: 2 * unitsOf('GET /threads') },
    { route: 'GET /labels/:id', calls: 1, units: unitsOf('GET /labels/:id') },
  ])
  expect(callSummary(counts, 10)).toBe('Gmail in the last 10 minutes: 3 calls, about 21 quota units (GET /threads 2, GET /labels/:id 1)')
  expect(takeCallCounts()).toEqual([])
  expect(callSummary([], 10)).toBeNull()
})
