import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createHash, createHmac } from 'node:crypto'
import { Database } from 'bun:sqlite'
import { displayedReplyTarget, type AccountRemoval, type AppState, type Thread, type ThreadList } from '../shared/types'
import { ORIGINAL_HEIGHT_SCRIPT } from '../server/original'
import { KEY_HEADER, printedTicket, redeem, unlock } from './fixtures/unlock'

const owner = 'owner@example.test'

const until = async (ready: () => boolean) => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (ready()) return
    await Bun.sleep(10)
  }
  throw new Error('Timed out waiting for fixture')
}

let key = ''

const pass = (account: string, id: string): string =>
  createHmac('sha256', key).update(JSON.stringify(['original', account, id])).digest('base64url')

const withServer = async (run: (dir: string, origin: string, printed: string) => Promise<void>, extraEnv: Record<string, string> = {}) => {
  const dir = mkdtempSync(join(tmpdir(), 'minimail-routes-'))
  const cli = join(dir, 'fixture-cli')
  writeFileSync(cli, '#!' + process.execPath + '\n' + [
    "import { appendFileSync, existsSync } from 'node:fs'",
    "if (process.argv.includes('--version')) { console.log('fixture 1'); process.exit(0) }",
    "const input = await Bun.stdin.text()",
    "appendFileSync('../calls', input + '\\n')",
    "while (!existsSync('../release')) await Bun.sleep(10)",
    "console.log(JSON.stringify({ result: '[]' }))",
  ].join('\n'), { mode: 0o700 })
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
    key = await unlock(origin, printed)
    await run(dir, origin, printed)
  } finally {
    writeFileSync(join(dir, 'release'), '')
    child.kill()
    await child.exited
    rmSync(dir, { recursive: true, force: true })
  }
}

const request = (origin: string, path: string, body?: object, method = 'POST') =>
  fetch(origin + '/api/' + path, body === undefined ? { headers: { [KEY_HEADER]: key } } : {
    method, headers: { 'content-type': 'application/json', [KEY_HEADER]: key }, body: JSON.stringify(body),
  })

test('the API answers only with the key, which the link that opens Minimail gives once', () => withServer(async (dir, origin, printed) => {
  for (const headers of [{}, { [KEY_HEADER]: 'x'.repeat(43) }] as Record<string, string>[]) {
    expect((await fetch(origin + '/api/state', { headers })).status).toBe(401)
    expect((await fetch(origin + '/api/threads', { headers })).status).toBe(401)
    expect((await fetch(origin + '/api/contacts', { headers })).status).toBe(401)
    expect((await fetch(origin + '/api/snooze', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: '{}' })).status).toBe(401)
    expect((await fetch(origin + '/api/attachment?' + new URLSearchParams({ account: owner, id: 't0', message: 't0-file', part: '1' }), { headers })).status).toBe(401)
    const sent = await fetch(origin + '/api/send', {
      method: 'POST', headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify({ account: owner, to: 'maya@example.test', subject: 'Hi', body: 'Hi' }),
    })
    expect(sent.status).toBe(401)
  }
  expect(existsSync(join(dir, 'sent'))).toBe(false)
  for (const given of ['', pass(owner, 't1')]) {
    const page = await fetch(origin + '/api/original?' + new URLSearchParams({ account: owner, id: 't0', message: 't0-page', pass: given }))
    expect(page.status).toBe(401)
    expect(await page.text()).not.toContain('Hello')
  }

  expect((await redeem(origin, printedTicket(printed))).status).toBe(403)
  expect((await redeem(origin, 'made-up')).status).toBe(403)
  expect((await redeem(origin, printedTicket(printed), { 'sec-fetch-site': 'cross-site' })).status).toBe(403)

  expect((await request(origin, 'state')).status).toBe(200)
  expect((await fetch(origin + '/api/state', { headers: { [KEY_HEADER]: key, 'sec-fetch-site': 'none' } })).status).toBe(403)
}))

test('a sign-in callback that answers no sign-in changes nothing', () => withServer(async (_dir, origin) => {
  const settings = async () => ((await (await request(origin, 'state')).json()) as AppState).settings
  for (const query of ['', '?error=access_denied', '?state=made-up&code=x']) {
    const stray = await fetch(origin + '/api/auth/google/callback' + query, { headers: { 'sec-fetch-site': 'cross-site' }, redirect: 'manual' })
    expect(stray.status).toBe(400)
  }
  expect((await settings()).authError).toBeUndefined()

  const { url } = await (await request(origin, 'auth/google')).json() as { url: string }
  const state = new URL(url).searchParams.get('state') ?? ''
  const callback = origin + '/api/auth/google/callback?' + new URLSearchParams({ error: 'access_denied', state })
  expect((await fetch(callback, { redirect: 'manual' })).status).toBe(302)
  expect((await settings()).authError).toBe('Google sign-in was cancelled (access_denied).')
  expect((await fetch(callback, { redirect: 'manual' })).status).toBe(400)
}))

test('reply API returns the updated recipients without sending until reviewed', () => withServer(async (dir, origin) => {
  const listing: ThreadList = await (await request(origin, 'threads')).json()
  const thread = listing.threads.find((item) => item.id === 't0')!
  const draft = { account: owner, id: thread.id, body: 'Private reply' }
  writeFileSync(join(dir, 'new-recipient'), '')
  const stale = await request(origin, 'reply', { ...draft, ...displayedReplyTarget(thread) })
  expect(stale.status).toBe(409)
  expect(existsSync(join(dir, 'sent'))).toBe(false)
  const { thread: current } = await stale.json() as { thread: Thread }
  expect(current.replyTo).toBe('new@example.test')
  const sent = await request(origin, 'reply', { ...draft, ...displayedReplyTarget(current) })
  expect(sent.status).toBe(200)
  const envelope = JSON.parse(readFileSync(join(dir, 'sent'), 'utf8'))
  expect(Buffer.from(envelope.raw, 'base64url').toString()).toContain('To: new@example.test')
}))

test('first use is private and disabling tagging cancels work waiting for the CLI', () => withServer(async (dir, origin) => {
  const state: AppState = await (await request(origin, 'state')).json()
  expect(state.settings.tagMail).toBe(false)
  await request(origin, 'threads')
  expect(existsSync(join(dir, 'calls'))).toBe(false)
  await request(origin, 'settings', { tagMail: true }, 'PUT')
  await request(origin, 'threads')
  const calls = join(dir, 'calls')
  await until(() => existsSync(calls))
  expect(JSON.parse(readFileSync(calls, 'utf8'))).toHaveLength(10)
  await request(origin, 'settings', { tagMail: false }, 'PUT')
  writeFileSync(join(dir, 'barrier'), '')
  await request(origin, 'settings', { tagMail: true }, 'PUT')
  await request(origin, 'threads')
  writeFileSync(join(dir, 'release'), '')
  await until(() => readFileSync(calls, 'utf8').includes('Queue barrier'))
  const batches = readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(batches.map((batch) => batch.length)).toEqual([10, 1])
  expect(batches[1][0].subject).toBe('Queue barrier')
}))

test('pictures from the sender stay off until turned on, and the choice is kept', () => withServer(async (_dir, origin) => {
  const first: AppState = await (await request(origin, 'state')).json()
  expect(first.settings.pictures).toBe(false)
  const on: AppState = await (await request(origin, 'settings', { pictures: true }, 'PUT')).json()
  expect(on.settings.pictures).toBe(true)
  const kept: AppState = await (await request(origin, 'state')).json()
  expect(kept.settings.pictures).toBe(true)
  await request(origin, 'settings', { pictures: 'yes' }, 'PUT')
  const unchanged: AppState = await (await request(origin, 'state')).json()
  expect(unchanged.settings.pictures).toBe(true)
}))

test('an oversized Gmail response leaves a visible limited thread alongside readable mail', () => withServer(async (dir, origin) => {
  writeFileSync(join(dir, 'limited'), '')
  const listing: ThreadList = await (await request(origin, 'threads')).json()
  expect(listing.threads).toHaveLength(11)
  expect(listing.threads.find((item) => item.id === 't0')?.messages[0]?.partial).toBe(true)
  expect(listing.threads.find((item) => item.id === 't1')?.messages[0]?.body).toBe('Lunch on Friday?')
}))

for (const mode of ['ok', 'rejected', 'offline', 'locked']) {
  test('account removal reports remote and local results: ' + mode, () => withServer(async (dir, origin) => {
    writeFileSync(join(dir, 'revocation'), mode === 'locked' ? 'ok' : mode)
    if (mode === 'locked') writeFileSync(join(dir, 'locked'), '')
    const response = await request(origin, 'accounts/remove', { id: owner })
    expect(response.status).toBe(200)
    const result: AccountRemoval = await response.json()
    expect(result.app.accounts).toHaveLength(0)
    expect(result.revoked).toBe(mode === 'ok' || mode === 'locked')
    expect(result.credentialsRemoved).toBe(mode !== 'locked' || process.platform !== 'darwin')
  }))
}

test('the original of a message is served as a foreign page that runs only its own height report', () => withServer(async (_dir, origin) => {
  const address = 'original?' + new URLSearchParams({ account: owner, id: 't0', message: 't0-page', pass: pass(owner, 't0') })
  const page = await fetch(origin + '/api/' + address)
  expect(page.status).toBe(200)
  expect(page.headers.get('content-type')).toStartWith('text/html')
  const rules = page.headers.get('content-security-policy') ?? ''
  expect(rules).toStartWith('sandbox allow-scripts allow-popups allow-popups-to-escape-sandbox;')
  expect(rules).not.toContain('allow-same-origin')
  const scriptRule = rules.split('; ').find((rule) => rule.startsWith('script-src ')) ?? ''
  const heightHash = createHash('sha256').update(ORIGINAL_HEIGHT_SCRIPT).digest('base64')
  expect(scriptRule).toBe(`script-src 'sha256-${heightHash}'`)
  expect(rules).toContain("default-src 'none'")
  expect(rules).toContain('img-src data:;')
  const withPictures = await fetch(origin + '/api/' + address + '&pictures=1')
  expect(withPictures.headers.get('content-security-policy')).toContain('img-src data: https:;')
  expect(page.headers.get('referrer-policy')).toBe('no-referrer')
  const html = await page.text()
  expect(html).toContain('<p>Hello</p>')
  expect(html).not.toContain('http-equiv')

  const foreign = await fetch(origin + '/api/' + address, { headers: { 'sec-fetch-site': 'cross-site' } })
  expect(foreign.status).toBe(403)
  expect(foreign.headers.get('content-security-policy')).toStartWith('sandbox')
  expect(await foreign.text()).not.toContain('Hello')

  expect((await request(origin, 'original?' + new URLSearchParams({ account: 'x@example.test', id: 't0', message: 't0-page', pass: pass('x@example.test', 't0') }))).status).toBe(400)
  expect((await request(origin, 'original?' + new URLSearchParams({ account: owner, id: 't0', message: '../t0', pass: pass(owner, 't0') }))).status).toBe(400)
}))

test('an attachment is only ever a download, never a page of Minimail', () => withServer(async (_dir, origin) => {
  const address = 'attachment?' + new URLSearchParams({ account: owner, id: 't0', message: 't0-file', part: '1' })
  const file = await request(origin, address)
  expect(file.status).toBe(200)
  expect(file.headers.get('content-type')).toBe('application/octet-stream')
  expect(file.headers.get('x-content-type-options')).toBe('nosniff')
  expect(file.headers.get('content-security-policy')).toStartWith('sandbox')
  expect(file.headers.get('content-disposition')).toBe(
    `attachment; filename="r_sum_ _final_.html"; filename*=UTF-8''r%C3%A9sum%C3%A9%20_final_.html`,
  )
  expect(await file.text()).toBe('<script>steal()</script>')

  const foreign = await fetch(origin + '/api/' + address, { headers: { 'sec-fetch-site': 'cross-site' } })
  expect(foreign.status).toBe(403)
  for (const part of ['../1', '1;x', '']) {
    expect((await request(origin, 'attachment?' + new URLSearchParams({ account: owner, id: 't0', message: 't0-file', part }))).status).toBe(400)
  }
  expect((await request(origin, 'attachment?' + new URLSearchParams({ account: owner, id: 't1', message: 't0-file', part: '1' }))).status).toBe(404)
}))

test('a new message is sent to checked addresses, signed, and with its files', () => withServer(async (dir, origin) => {
  const signed: AppState = await (await request(origin, 'accounts/signature', { id: owner, signature: 'John\u202e\n\n\n\nminimail.example' })).json()
  expect(signed.accounts[0]?.signature).toBe('John\n\nminimail.example')

  const mail = {
    account: owner, to: 'Maya <maya@example.test>, jo@example.test', cc: 'sam@example.test', bcc: '', subject: 'Plans',
    body: 'See attached.', files: [{ name: '../notes.txt', type: 'text/plain', data: Buffer.from('notes').toString('base64') }],
  }
  const refused: [string, string][] = [['to', 'maya@example.test; jo@example.test'], ['cc', '"x" <a@b> c@d'], ['bcc', 'not an address'], ['to', '']]
  for (const [field, value] of refused) {
    expect((await request(origin, 'send', { ...mail, [field]: value })).status).toBe(400)
  }
  expect((await request(origin, 'send', { ...mail, files: [{ name: 'x', type: '', data: 'not base64!' }] })).status).toBe(400)
  expect(existsSync(join(dir, 'uploaded'))).toBe(false)

  expect((await request(origin, 'send', mail)).status).toBe(200)
  const upload = readFileSync(join(dir, 'uploaded'), 'utf8')
  expect(upload).toStartWith('?uploadType=multipart ')
  expect(upload).toContain('\r\nTo: maya@example.test, jo@example.test\r\nCc: sam@example.test\r\nSubject: Plans\r\n')
  expect(upload).not.toContain('Bcc:')
  expect(upload).toContain('filename="notes.txt"')
  const text = /charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([A-Za-z0-9+/=\r\n]+?)\r\n--/.exec(upload)?.[1] ?? ''
  expect(Buffer.from(text, 'base64').toString()).toBe('See attached.\r\n\r\n-- \r\nJohn\r\n\r\nminimail.example')
}))

test('a logo is fetched only with the pass for logos, and never for a name that is not a plain site', () => withServer(async (dir, origin) => {
  const logos = createHmac('sha256', key).update(JSON.stringify(['logos'])).digest('base64url')
  for (const given of ['', 'made-up', pass(owner, 't0')]) {
    expect((await fetch(origin + '/api/logo/shop.example?' + new URLSearchParams({ pass: given }))).status).toBe(401)
  }
  expect(new Database(join(dir, 'minimail.db'), { readonly: true }).query('SELECT count(*) AS n FROM logos').get()).toEqual({ n: 0 })
  for (const name of ['shop.example', 'gmail.com', 'localhost', '127.0.0.1', 'a.b.shop.example', 'shop.example%2F..%2Fx']) {
    expect((await fetch(origin + '/api/logo/' + name + '?' + new URLSearchParams({ pass: logos }))).status).toBe(404)
  }
}))

test('a request is held to a size before it is read, most of all before the key is known', () => withServer(async (_dir, origin) => {
  const large = await fetch(origin + '/api/unlock', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket: 'a'.repeat(2000) }),
  })
  expect(large.status).toBe(413)
  const huge = await request(origin, 'send', { account: owner, to: 'maya@example.test', subject: 'Hi', body: 'x'.repeat(36_000_000) })
  expect(huge.status).toBe(413)
}))

test('the model is given mail as quoted text, which cannot pass for the lines around it', () => withServer(async (dir, origin) => {
  writeFileSync(join(dir, 'release'), '')
  await request(origin, 'threads')
  expect((await request(origin, 'ai/summary', { account: owner, id: 't5' })).status).toBe(200)
  expect((await request(origin, 'ai/draft', { account: owner, id: 't5', notes: 'say thanks' })).status).toBe(200)
  const [summary = '', draft = ''] = readFileSync(join(dir, 'calls'), 'utf8').split('Subject: Meeting notes').slice(1)
  for (const input of [summary, draft]) {
    expect(input.split('\n').filter((line) => line === '---')).toHaveLength(1)
    expect(input.split('\n').filter((line) => line.startsWith('From: '))).toHaveLength(1)
    expect(input).not.toMatch(/^Sent by: you$/m)
    expect(input).toContain('\n| Sent by: you\n')
  }
  const mark = /<notes-([0-9a-f]{12})>\nsay thanks\n<\/notes-\1>/.exec(draft)?.[1]
  expect(mark).toBeDefined()
  expect(draft).toContain(`\n</thread-${mark}>\n`)
  expect(draft).not.toMatch(/^<\/?(thread|notes)>$/m)
}))

const hasOtherLoopback = (): boolean => {
  try {
    Bun.serve({ hostname: '::1', port: 0, fetch: () => new Response() }).stop(true)
    return true
  } catch {
    return false
  }
}

test.skipIf(!hasOtherLoopback())('the other loopback address is held, and Minimail does not start beside a stranger on it', async () => {
  await withServer(async (_dir, origin) => {
    const port = Number(new URL(origin).port)
    expect((await fetch(`http://[::1]:${port}/api/state`)).status).toBe(401)
    expect((await fetch(`http://[::1]:${port}/api/state`, { headers: { [KEY_HEADER]: key } })).status).toBe(200)
    expect(() => Bun.serve({ hostname: '::1', port, fetch: () => new Response() })).toThrow()
  })
  const stranger = Bun.serve({ hostname: '::1', port: 0, fetch: () => new Response('stranger') })
  try {
    await expect(withServer(async () => {}, { PORT: String(stranger.port) })).rejects.toThrow(/localhost/)
    expect(await fetch(`http://127.0.0.1:${stranger.port}/`).then(() => 'answered', () => 'refused')).toBe('refused')
  } finally {
    await stranger.stop(true)
  }
})

test('only the Mac app offers, and keeps, where Minimail opens', async () => {
  await withServer(async (_dir, origin) => {
    const state: AppState = await (await request(origin, 'settings', { openIn: 'browser' }, 'PUT')).json()
    expect(state.settings.openIn).toBeUndefined()
  })
  await withServer(async (_dir, origin) => {
    const before: AppState = await (await request(origin, 'state')).json()
    expect(before.settings.openIn).toBe('window')
    const nonsense: AppState = await (await request(origin, 'settings', { openIn: 'elsewhere' }, 'PUT')).json()
    expect(nonsense.settings.openIn).toBe('window')
    const after: AppState = await (await request(origin, 'settings', { openIn: 'browser' }, 'PUT')).json()
    expect(after.settings.openIn).toBe('browser')
    const read: AppState = await (await request(origin, 'state')).json()
    expect(read.settings.openIn).toBe('browser')
  }, { MINIMAIL_APP: '1' })
})

const start = async (dir: string, extraEnv: Record<string, string> = {}) => {
  const child = Bun.spawn([process.execPath, '--preload', './tests/fixtures/offline-providers.ts', 'server/index.ts'], {
    env: {
      PATH: process.env.PATH, HOME: dir, MINIMAIL_TEST_HOME: dir, MINIMAIL_HOME: dir, MINIMAIL_KEYCHAIN: '0',
      GOOGLE_CLIENT_ID: 'fixture', GOOGLE_CLIENT_SECRET: 'fixture', CLAUDE_BIN: join(dir, 'fixture-cli'), PORT: '0',
      NODE_ENV: 'production', ...extraEnv,
    },
    stdout: 'pipe', stderr: 'pipe',
  })
  const { value } = await child.stdout.getReader().read()
  const printed = new TextDecoder().decode(value)
  const origin = printed.match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
  if (!origin) throw new Error('Server failed to start: ' + await new Response(child.stderr).text())
  return { child, origin, printed }
}

test('a key works only until the server stops, and keys older versions saved are removed', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'minimail-restart-'))
  const saved = new Database(join(dir, 'minimail.db'))
  saved.run('CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL)')
  saved.run("INSERT INTO kv VALUES ('secret:api-key', 'old-browser-key'), ('secret:mcp-key', 'old-agent-key')")
  saved.close()
  try {
    const first = await start(dir)
    const old = await unlock(first.origin, first.printed)
    expect((await fetch(first.origin + '/api/state', { headers: { [KEY_HEADER]: 'old-browser-key' } })).status).toBe(401)
    expect((await fetch(first.origin + '/api/state', { headers: { [KEY_HEADER]: old } })).status).toBe(200)
    first.child.kill()
    await first.child.exited
    const rows = new Database(join(dir, 'minimail.db'), { readonly: true })
      .query("SELECT key FROM kv WHERE key IN ('secret:api-key', 'secret:mcp-key')").all()
    expect(rows).toEqual([])

    const second = await start(dir)
    try {
      expect((await fetch(second.origin + '/api/state', { headers: { [KEY_HEADER]: old } })).status).toBe(401)
      const fresh = await unlock(second.origin, second.printed)
      expect(fresh).not.toBe(old)
      expect((await fetch(second.origin + '/api/state', { headers: { [KEY_HEADER]: fresh } })).status).toBe(200)
    } finally {
      second.child.kill()
      await second.child.exited
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('demo mail never reaches the Claude login on this Mac', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'minimail-demo-'))
  writeFileSync(join(dir, 'fixture-cli'), '#!/bin/sh\necho called >> "$(dirname "$0")/calls"\necho fixture 1\n', { mode: 0o700 })
  const demo = await start(dir, { MINIMAIL_DEMO: '1' })
  try {
    const post = (path: string, body: object) => fetch(demo.origin + '/api/' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const state = await (await fetch(demo.origin + '/api/state')).json() as AppState
    const account = state.accounts[0]!.id
    const listed = await (await fetch(demo.origin + '/api/threads?' + new URLSearchParams({ view: 'inbox', account, q: '' }))).json() as ThreadList
    const id = listed.threads[0]!.id
    const summary = await post('ai/summary', { account, id })
    expect(summary.status).toBe(200)
    expect((await summary.json() as { text: string }).text).toContain('demo mail')
    const draft = await post('ai/draft', { account, id, notes: 'Say yes to Friday.' })
    expect((await draft.json() as { text: string }).text).toContain('Say yes to Friday.')
    expect(existsSync(join(dir, 'calls'))).toBe(false)
  } finally {
    demo.child.kill()
    await demo.child.exited
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a list for an account or mailbox that does not exist is refused, not shown empty', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'minimail-demo-'))
  const demo = await start(dir, { MINIMAIL_DEMO: '1' })
  try {
    const list = (view: string, account: string) => fetch(demo.origin + '/api/threads?' + new URLSearchParams({ view, account, q: '' }))
    expect((await list('inbox', 'nobody@example.com')).status).toBe(400)
    expect((await list('archive', 'all')).status).toBe(400)
    expect((await list('spam', 'all')).status).toBe(200)
  } finally {
    demo.child.kill()
    await demo.child.exited
    rmSync(dir, { recursive: true, force: true })
  }
})

test('demo accounts can be renamed and removed like real ones', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'minimail-demo-'))
  const demo = await start(dir, { MINIMAIL_DEMO: '1' })
  try {
    const post = (path: string, body: object) => fetch(demo.origin + '/api/' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const before = await (await fetch(demo.origin + '/api/state')).json() as AppState
    const [first, second] = before.accounts
    const renamed = await (await post('accounts/rename', { id: first!.id, label: 'home' })).json() as AppState
    expect(renamed.accounts.find((account) => account.id === first!.id)?.label).toBe('home')
    const removed = await (await post('accounts/remove', { id: second!.id })).json() as { app: AppState }
    expect(removed.app.accounts.map((account) => account.id)).not.toContain(second!.id)
    expect(removed.app.accounts).toHaveLength(before.accounts.length - 1)
  } finally {
    demo.child.kill()
    await demo.child.exited
    rmSync(dir, { recursive: true, force: true })
  }
})

test('sent mail waits out the undo time on the server, so closing the page does not lose it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'minimail-held-'))
  const demo = await start(dir, { MINIMAIL_DEMO: '1' })
  try {
    const post = (path: string, body: object) => fetch(demo.origin + '/api/' + path, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    const state = await (await fetch(demo.origin + '/api/state')).json() as AppState
    const account = state.accounts[0]!.id
    const sent = async (): Promise<string[]> =>
      ((await (await fetch(demo.origin + '/api/threads?' + new URLSearchParams({ view: 'sent', account, q: '' }))).json()) as ThreadList)
        .threads.map((thread) => thread.subject)
    const mail = (subject: string, to = 'ana@example.com') => ({ account, to, cc: '', bcc: '', subject, body: 'Table for four.', files: [] })

    const started = Date.now()
    const refused = await post('send', { ...mail('Wrong address', 'ana@example.com, not-an-address'), hold: { id: crypto.randomUUID(), ms: 10_000 } })
    expect(refused.status).toBe(400)
    expect(Date.now() - started).toBeLessThan(5_000)

    const undoneId = crypto.randomUUID()
    const undone = post('send', { ...mail('Undone dinner'), hold: { id: undoneId, ms: 10_000 } })
    await Bun.sleep(50)
    expect(await (await post('held', { id: undoneId, ending: 'undo' })).json()).toEqual({ undone: true })
    expect((await undone).status).toBe(410)

    const keptId = crypto.randomUUID()
    const kept = post('send', { ...mail('Kept dinner'), hold: { id: keptId, ms: 10_000 } })
    await Bun.sleep(50)
    expect(await sent()).not.toContain('Kept dinner')
    expect(await (await post('held', { id: keptId, ending: 'now' })).json()).toEqual({ undone: false })
    expect((await kept).status).toBe(200)
    expect(await sent()).toContain('Kept dinner')
    expect(await sent()).not.toContain('Undone dinner')
  } finally {
    demo.child.kill()
    await demo.child.exited
    rmSync(dir, { recursive: true, force: true })
  }
})
