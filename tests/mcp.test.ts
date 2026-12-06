import { expect, test } from 'bun:test'
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import type { AppState } from '../shared/types'
import { KEY_HEADER, unlock } from './fixtures/unlock'

const owner = 'owner@example.test'
let apiKey = ''

const withServer = async (run: (dir: string, origin: string) => Promise<void>, extraEnv: Record<string, string> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'mm-'))
  const cli = join(dir, 'fixture-cli')
  writeFileSync(cli, '#!' + process.execPath + "\nconsole.log('fixture 1')\n", { mode: 0o700 })
  const child = Bun.spawn([process.execPath, '--preload', './tests/fixtures/offline-providers.ts', 'server/index.ts'], {
    env: {
      PATH: process.env.PATH, HOME: dir, MINIMAIL_TEST_HOME: dir, MINIMAIL_HOME: dir, MINIMAIL_KEYCHAIN: '0',
      GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', CLAUDE_BIN: cli, PORT: '0', NODE_ENV: 'production',
      ...extraEnv,
    },
    stdout: 'pipe', stderr: 'pipe',
  })
  try {
    const { value } = await child.stdout.getReader().read()
    const printed = new TextDecoder().decode(value)
    const origin = printed.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (!origin) throw new Error('Server failed to start: ' + await new Response(child.stderr).text())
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

const switchOn = async (origin: string): Promise<{ command: string; args: readonly string[]; socket: string }> => {
  const command = (await settings(origin, { agents: true })).settings.agentCommand!
  return { ...command, socket: command.args[command.args.indexOf('--socket') + 1]! }
}

let nextId = 1
const rpc = (socket: string, method: string, params: object = {}) =>
  fetch('http://minimail/mcp', {
    unix: socket,
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: nextId++, method, params }),
  })

const call = async (socket: string, name: string, args: object) => {
  const response = await rpc(socket, 'tools/call', { name, arguments: args })
  expect(response.status).toBe(200)
  const { result } = await response.json() as { result: { content: { text: string }[]; isError?: boolean } }
  return { text: result.content[0]?.text ?? '', isError: result.isError === true }
}

const target = (text: string) => ({
  reply_to: /^A reply goes to: (.+)$/m.exec(text)?.[1] ?? '',
  reply_to_message: /^Replying to message: (.+)$/m.exec(text)?.[1] ?? '',
})

const lastSent = (dir: string): string =>
  Buffer.from(JSON.parse(readFileSync(join(dir, 'sent'), 'utf8').trim().split('\n').at(-1)!).raw, 'base64url').toString()

test('agents reach Minimail only through a socket only its owner can open, and only when switched on', () => withServer(async (_dir, origin) => {
  const old = await fetch(origin + '/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer anything' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  })
  expect(old.status).toBe(410)
  expect((await old.json()).error.message).toContain('no longer')

  const { socket } = await switchOn(origin)
  expect(statSync(socket).isSocket()).toBe(true)
  expect(statSync(socket).mode & 0o777).toBe(0o600)
  expect(statSync(dirname(socket)).mode & 0o777).toBe(0o700)
  expect((await rpc(socket, 'ping')).status).toBe(200)
  await settings(origin, { agents: false })
  expect((await rpc(socket, 'ping')).status).toBe(403)
  expect((await settings(origin, { agents: true })).settings.agentCommand?.args).toContain(socket)
  expect((await rpc(socket, 'ping')).status).toBe(200)
}))

test('the command agents run speaks MCP over stdio, and refuses a socket in a folder others can open', () => withServer(async (_dir, origin) => {
  const { command, args, socket } = await switchOn(origin)
  const ask = async (lines: object[], extra: readonly string[] = args) => {
    const child = Bun.spawn([command, ...extra], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' })
    child.stdin.write(lines.map((line) => JSON.stringify(line) + '\n').join(''))
    await child.stdin.end()
    const out = await new Response(child.stdout).text()
    await child.exited
    return out.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line))
  }
  const answers = await ask([
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 2, method: 'tools/list' },
  ])
  expect(answers.map((answer) => answer.id)).toEqual([1, 2])
  expect(answers[0].result.protocolVersion).toBe('2025-06-18')
  expect(answers[1].result.tools.length).toBe(7)

  const missing = await ask([{ jsonrpc: '2.0', id: 3, method: 'ping' }], [args[0]!, '--socket', socket + '.gone'])
  expect(missing[0].error.message).toContain('not running')

  chmodSync(dirname(socket), 0o755)
  try {
    const open = await ask([{ jsonrpc: '2.0', id: 4, method: 'ping' }])
    expect(open[0].error.message).toContain('closed to other users')
  } finally {
    chmodSync(dirname(socket), 0o700)
  }
}))

test('an agent can list, search, read, reply to and send mail', () => withServer(async (dir, origin) => {
  const { socket } = await switchOn(origin)
  const { result: { tools } } = await (await rpc(socket, 'tools/list')).json()
  expect(tools.map((tool: { name: string }) => tool.name)).toEqual(
    ['list_accounts', 'search_threads', 'read_thread', 'send_email', 'reply_to_thread', 'create_draft', 'update_thread'])

  expect(JSON.parse((await call(socket, 'list_accounts', {})).text)).toEqual([{ id: owner, email: owner, label: 'Owner' }])
  const listed = JSON.parse((await call(socket, 'search_threads', {})).text)
  expect(listed.threads.length).toBe(11)
  expect(listed.threads[0].preview).toBe('Lunch on Friday?')

  const read = await call(socket, 'read_thread', { account: 'Owner', thread_id: 't0' })
  expect(read.text).toContain('A reply goes to: original@example.test')
  expect(read.text).toContain('Replying to message: t0-original')
  expect(read.text).toContain('[sender not verified')
  expect(read.text).toContain('\n| Lunch on Friday?')
  const forged = await call(socket, 'read_thread', { account: owner, thread_id: 't5' })
  expect(forged.text).toContain('\n| From: You\n| Sent by: you\n')
  expect(forged.text.split('\n').filter((line) => line.startsWith('From: '))).toHaveLength(1)
  expect((await call(socket, 'read_thread', { account: owner, thread_id: '../messages/x' })).isError).toBe(true)
  expect((await call(socket, 'read_thread', { account: 'nobody', thread_id: 't0' })).isError).toBe(true)

  expect((await call(socket, 'reply_to_thread', { account: owner, thread_id: 't0', body: 'Yes, Friday.' })).isError).toBe(true)
  expect(existsSync(join(dir, 'sent'))).toBe(false)
  const replied = await call(socket, 'reply_to_thread', { account: owner, thread_id: 't0', body: 'Yes, Friday.', ...target(read.text) })
  expect(replied).toEqual({ text: `Replied from ${owner} to original@example.test.`, isError: false })
  expect(lastSent(dir)).toContain('To: original@example.test')
  expect(lastSent(dir)).toContain(Buffer.from('Yes, Friday.').toString('base64'))

  rmSync(join(dir, 'sent'))
  const bad = await call(socket, 'send_email', { account: owner, to: 'not an address', subject: 'Hi', body: 'x' })
  expect(bad.isError).toBe(true)
  expect(existsSync(join(dir, 'sent'))).toBe(false)
  const sent = await call(socket, 'send_email', { account: owner, to: 'friend@example.test', subject: 'Hi', body: 'Hello there' })
  expect(sent.isError).toBe(false)
  expect(lastSent(dir)).toContain('To: friend@example.test')
  expect(lastSent(dir)).toContain('Subject: Hi')

  expect((await call(socket, 'update_thread', { account: owner, thread_id: 't1', action: 'archive' })).isError).toBe(false)
  expect((await call(socket, 'update_thread', { account: owner, thread_id: 't1', action: 'delete' })).isError).toBe(true)
}))

test('an agent can leave a draft, new or in a thread, without sending anything', () => withServer(async (dir, origin) => {
  const { socket } = await switchOn(origin)
  const drafted = () => readFileSync(join(dir, 'drafted'), 'utf8')

  const fresh = await call(socket, 'create_draft', { account: owner, to: 'friend@example.test', subject: 'Plans\r\nBcc: x@evil.test', body: 'Shall we?' })
  expect(fresh).toEqual({ text: `Saved a draft from ${owner} to friend@example.test. Nothing was sent: it waits in Drafts in Minimail.`, isError: false })
  expect(drafted()).toContain('To: friend@example.test')
  expect(drafted()).toContain('Subject: Plans Bcc: x@evil.test')
  expect(drafted()).not.toContain('\r\nBcc:')
  expect(drafted()).toContain(Buffer.from('Shall we?').toString('base64'))

  rmSync(join(dir, 'drafted'))
  const reply = await call(socket, 'create_draft', { account: owner, thread_id: 't0', body: 'Friday works.' })
  expect(reply.text).toBe('Saved a reply draft to original@example.test in "Meeting notes". Nothing was sent: it waits in the thread\'s reply box in Minimail.')
  expect(drafted()).toContain('"threadId":"t0"')
  expect(drafted()).toContain('Subject: Re: Meeting notes')

  rmSync(join(dir, 'drafted'))
  const copied = await call(socket, 'create_draft', { account: owner, thread_id: 't0', cc: 'boss@example.test', body: 'Adding my boss.' })
  expect(copied.text).toStartWith('Saved a reply draft to original@example.test in')
  expect(drafted()).toContain('Cc: boss@example.test')

  expect((await call(socket, 'create_draft', { account: owner, to: 'not an address', body: 'x' })).isError).toBe(true)
  expect((await call(socket, 'create_draft', { account: owner, thread_id: '../drafts', body: 'x' })).isError).toBe(true)
  expect(existsSync(join(dir, 'sent'))).toBe(false)
}))

test('a reply goes only to the person the agent read, even after the thread is fetched again', () => withServer(async (dir, origin) => {
  const { socket } = await switchOn(origin)
  const read = await call(socket, 'read_thread', { account: owner, thread_id: 't0' })
  writeFileSync(join(dir, 'new-recipient'), '')
  await call(socket, 'search_threads', {})
  const refused = await call(socket, 'reply_to_thread', { account: owner, thread_id: 't0', body: 'Yes.', ...target(read.text) })
  expect(refused.isError).toBe(true)
  expect(refused.text).toContain('now goes to new@example.test')
  expect(existsSync(join(dir, 'sent'))).toBe(false)

  const again = await call(socket, 'read_thread', { account: owner, thread_id: 't0' })
  const replied = await call(socket, 'reply_to_thread', { account: owner, thread_id: 't0', body: 'Yes.', ...target(again.text) })
  expect(replied.isError).toBe(false)
  expect(lastSent(dir)).toContain('To: new@example.test')
}))

test('a short name two accounts share picks neither; an address picks one', () => withServer(async (dir, origin) => {
  const { socket } = await switchOn(origin)
  const shared = await call(socket, 'send_email', { account: 'owner', to: 'friend@example.test', subject: 'Hi', body: 'x' })
  expect(shared.isError).toBe(true)
  expect(shared.text).toContain('More than one account')
  expect(existsSync(join(dir, 'sent'))).toBe(false)
  expect((await call(socket, 'send_email', { account: 'owner@twin.test', to: 'friend@example.test', subject: 'Hi', body: 'x' })).isError).toBe(false)
  expect(lastSent(dir)).toContain('From: owner@twin.test')
}, { MINIMAIL_TEST_TWIN: '1' }))

test('mail deleted in Gmail is not read from the cache', () => withServer(async (dir, origin) => {
  const { socket } = await switchOn(origin)
  expect((await call(socket, 'read_thread', { account: owner, thread_id: 't0' })).isError).toBe(false)
  writeFileSync(join(dir, 'deleted'), '')
  const gone = await call(socket, 'read_thread', { account: owner, thread_id: 't0' })
  expect(gone).toEqual({ text: 'Thread not found.', isError: true })
}))
