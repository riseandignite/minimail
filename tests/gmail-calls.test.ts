import { expect, test } from 'bun:test'
import { mkdtempSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { batchAnswers } from '../server/batch'
import { callSummary, countCall, keepCallLog, routeOf, takeCallCounts, unitsOf } from '../server/gmailCalls'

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

test('each summary is kept with its time, and only the latest lines are kept', () => {
  const file = join(mkdtempSync(join(tmpdir(), 'minimail-calls-')), 'gmail-calls.log')
  keepCallLog(file, 'first', new Date('2026-12-10T10:00:00Z'), 2)
  keepCallLog(file, 'second', new Date('2026-12-10T10:10:00Z'), 2)
  keepCallLog(file, 'third', new Date('2026-12-10T10:20:00Z'), 2)
  expect(readFileSync(file, 'utf8')).toBe('2026-12-10T10:10:00.000Z second\n2026-12-10T10:20:00.000Z third\n')
})

test('a batch answer is matched to what was asked by its part, whatever order Gmail sends them in', () => {
  const part = (index: number, status: string, body: string) =>
    `--batch_X\r\nContent-Type: application/http\r\nContent-ID: <response-item${index}>\r\n\r\nHTTP/1.1 ${status}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${body}\r\n`
  const text = part(1, '404 Not Found', '{"error":{}}') + part(0, '200 OK', '{"id":"a"}') + '--batch_X--\r\n'
  expect(batchAnswers(text, 'multipart/mixed; boundary=batch_X', 3)).toEqual([
    { status: 200, body: '{"id":"a"}' },
    { status: 404, body: '{"error":{}}' },
    null,
  ])
  expect(batchAnswers(text, 'text/plain', 1)).toEqual([null])
})
