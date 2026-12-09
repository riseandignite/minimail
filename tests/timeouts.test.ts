import { expect, test } from 'bun:test'
import { CLAUDE_TIMEOUT_MS, IDLE_SECONDS, MOST_IDLE_SECONDS } from '../server/timeouts'

test('the server keeps a request open longer than Claude may take, and longer than Bun\'s 10 second default', () => {
  expect(IDLE_SECONDS * 1000).toBeGreaterThan(CLAUDE_TIMEOUT_MS)
  expect(IDLE_SECONDS).toBeGreaterThan(10)
  expect(IDLE_SECONDS).toBeLessThanOrEqual(MOST_IDLE_SECONDS)
})
