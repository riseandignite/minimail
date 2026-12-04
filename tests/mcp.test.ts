// The MCP endpoint (server/mcp.ts): off until switched on, closed to web pages
// and to anyone without the key, and able to read and send through Gmail.

import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AppState } from '../shared/types'
import { KEY_HEADER, unlock } from './fixtures/unlock'

const owner = 'owner@example.test'
let apiKey = ''

const withServer = async (run: (dir: string, origin: string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), 'minimail-mcp-'))
  const cli = join(dir, 'fixture-cli')
  writeFileSync(cli, '#!' + process.execPath + "\nconsole.log('fixture 1')\n", { mode: 0o700 })
  const child = Bun.spawn([process.execPath, '--preload', './tests/fixtures/offline-providers.ts', 'server/index.ts'], {
    env: {
      PATH: process.env.PATH, HOME: dir, MINIMAIL_TEST_HOME: dir, MINIMAIL_HOME: dir, MINIMAIL_KEYCHAIN: '0',
      GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', CLAUDE_BIN: cli, PORT: '0', NODE_ENV: 'production',
    },
    stdout: 'pipe', stderr: 'pipe',
  })
  try {
    const { value } = await child.stdout.getReader().read()
    const printed = new TextDecoder().decode(value)
    const origin = printed.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (!origin) throw new Error('Server failed to start: ' + await new Response(child.stderr).text())
    // Settings are changed through Minimail's own API, which needs its key.
    apiKey = await unlock(origin, printed)
    await run(dir, origin)
  } finally {
    child.kill()
    await child.exited
    rmSync(dir, { recursive: true, force: true })
  }
}

const settings = async (origin: string, change: object): Promise<AppState> =>
  (await fetch(origin + '/api/settings', {
    method: 'PUT', headers: { 'content-type': 'application/json', [KEY_HEADER]: apiKey }, body: JSON.stringify(change),
  })).json() as Promise<AppState>

let nextId = 1
const rpc = (origin: string, key: string, method: string, params: object = {}, headers: Record<string, string> = {}) =>
  fetch(origin + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${key}`, ...headers },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  })

const call = async (origin: string, key: string, name: string, args: object) => {
  const response = await rpc(origin, key, 'tools/call', { name, arguments: args })
  expect(response.status).toBe(200)
  const { result } = await response.json() as { result: { content: { text: string }[]; isError?: boolean } }
  return { text: result.content[0]?.text ?? '', isError: result.isError === true }
}

test('agents are refused until switched on, and need the key', () => withServer(async (_dir, origin) => {
  expect((await rpc(origin, 'anything', 'ping')).status).toBe(403)
  const on = await settings(origin, { agents: true })
  expect(on.settings.agents).toBe(true)
  const key = on.settings.agentKey!
  expect(key.length).toBeGreaterThan(30)
  expect((await rpc(origin, key, 'ping')).status).toBe(200)
  expect((await rpc(origin, key + 'x', 'ping')).status).toBe(401)
  expect((await rpc(origin, '', 'ping')).status).toBe(401)
  // A web page can never use it, even with the key and even as Minimail's own page.
  expect((await rpc(origin, key, 'ping', {}, { origin })).status).toBe(403)
  expect((await rpc(origin, key, 'ping', {}, { 'sec-fetch-site': 'same-origin' })).status).toBe(403)
  expect((await rpc(origin, key, 'ping', {}, { host: 'evil.example' })).status).toBe(403)
  // Off and on again makes a new key; the old one stops working.
  await settings(origin, { agents: false })
  expect((await rpc(origin, key, 'ping')).status).toBe(403)
  const again = (await settings(origin, { agents: true })).settings.agentKey!
  expect(again).not.toBe(key)
  expect((await rpc(origin, key, 'ping')).status).toBe(401)
  expect((await rpc(origin, again, 'ping')).status).toBe(200)
}))

test('an agent can list, search, read, reply to and send mail', () => withServer(async (dir, origin) => {
  const key = (await settings(origin, { agents: true })).settings.agentKey!
  const init = await (await rpc(origin, key, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } })).json()
  expect(init.result.protocolVersion).toBe('2025-06-18')
  expect(init.result.capabilities.tools).toBeDefined()
  const notified = await fetch(origin + '/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  })
  expect(notified.status).toBe(202)

  const { result: { tools } } = await (await rpc(origin, key, 'tools/list')).json()
  expect(tools.map((tool: { name: string }) => tool.name)).toEqual(
    ['list_accounts', 'search_threads', 'read_thread', 'send_email', 'reply_to_thread', 'update_thread'])

  expect(JSON.parse((await call(origin, key, 'list_accounts', {})).text)).toEqual([{ id: owner, email: owner, label: 'Owner' }])
  const listed = JSON.parse((await call(origin, key, 'search_threads', {})).text)
  expect(listed.threads.length).toBe(11)
  expect(listed.threads[0].preview).toBe('Lunch on Friday?')

  const read = await call(origin, key, 'read_thread', { account: 'Owner', thread_id: 't0' })
  expect(read.text).toContain('A reply goes to: original@example.test')
  expect(read.text).toContain('[sender not verified')
  expect(read.text).toContain('\n| Lunch on Friday?')
  // A message cannot write a line that reads as Minimail's own: every line of it is quoted.
  const forged = await call(origin, key, 'read_thread', { account: owner, thread_id: 't5' })
  expect(forged.text).toContain('\n| From: You\n| Sent by: you\n')
  expect(forged.text.split('\n').filter((line) => line.startsWith('From: '))).toHaveLength(1)
  expect((await call(origin, key, 'read_thread', { account: owner, thread_id: '../messages/x' })).isError).toBe(true)
  expect((await call(origin, key, 'read_thread', { account: 'nobody', thread_id: 't0' })).isError).toBe(true)

  const replied = await call(origin, key, 'reply_to_thread', { account: owner, thread_id: 't0', body: 'Yes, Friday.' })
  expect(replied).toEqual({ text: `Replied from ${owner} to original@example.test.`, isError: false })
  const reply = Buffer.from(JSON.parse(readFileSync(join(dir, 'sent'), 'utf8').trim()).raw, 'base64url').toString()
  expect(reply).toContain('To: original@example.test')
  expect(reply).toContain(Buffer.from('Yes, Friday.').toString('base64'))

  rmSync(join(dir, 'sent'))
  const bad = await call(origin, key, 'send_email', { account: owner, to: 'not an address', subject: 'Hi', body: 'x' })
  expect(bad.isError).toBe(true)
  expect(existsSync(join(dir, 'sent'))).toBe(false)
  const sent = await call(origin, key, 'send_email', { account: owner, to: 'friend@example.test', subject: 'Hi', body: 'Hello there' })
  expect(sent.isError).toBe(false)
  const raw = Buffer.from(JSON.parse(readFileSync(join(dir, 'sent'), 'utf8').trim()).raw, 'base64url').toString()
  expect(raw).toContain('To: friend@example.test')
  expect(raw).toContain('Subject: Hi')

  expect((await call(origin, key, 'update_thread', { account: owner, thread_id: 't1', action: 'archive' })).isError).toBe(false)
  expect((await call(origin, key, 'update_thread', { account: owner, thread_id: 't1', action: 'delete' })).isError).toBe(true)
}))
