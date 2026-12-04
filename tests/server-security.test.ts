import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { displayedReplyTarget, type AccountRemoval, type AppState, type Thread, type ThreadList } from '../shared/types'

const owner = 'owner@example.test'

const until = async (ready: () => boolean) => {
  for (let attempt = 0; attempt < 300; attempt++) {
    if (ready()) return
    await Bun.sleep(10)
  }
  throw new Error('Timed out waiting for fixture')
}

const withServer = async (run: (dir: string, origin: string) => Promise<void>, extraEnv: Record<string, string> = {}) => {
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
    const origin = new TextDecoder().decode(value).match(/http:\/\/127\.0\.0\.1:\d+/)?.[0]
    if (!origin) throw new Error('Server failed to start: ' + await new Response(child.stderr).text())
    await run(dir, origin)
  } finally {
    writeFileSync(join(dir, 'release'), '')
    child.kill()
    await child.exited
    rmSync(dir, { recursive: true, force: true })
  }
}

const request = (origin: string, path: string, body?: object, method = 'POST') =>
  fetch(origin + '/api/' + path, body === undefined ? {} : {
    method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  })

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
  // Re-enable and put a distinct message behind the old batch in the same CLI
  // queue. Seeing it proves the queue advanced past the cancelled work.
  writeFileSync(join(dir, 'barrier'), '')
  await request(origin, 'settings', { tagMail: true }, 'PUT')
  await request(origin, 'threads')
  writeFileSync(join(dir, 'release'), '')
  await until(() => readFileSync(calls, 'utf8').includes('Queue barrier'))
  const batches = readFileSync(calls, 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  expect(batches.map((batch) => batch.length)).toEqual([10, 1])
  expect(batches[1][0].subject).toBe('Queue barrier')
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

test('the original of a message is served as a foreign page that can run nothing', () => withServer(async (_dir, origin) => {
  const address = 'original?' + new URLSearchParams({ account: owner, id: 't0', message: 't0-page' })
  const page = await request(origin, address)
  expect(page.status).toBe(200)
  expect(page.headers.get('content-type')).toStartWith('text/html')
  const rules = page.headers.get('content-security-policy') ?? ''
  expect(rules).toStartWith('sandbox allow-popups allow-popups-to-escape-sandbox;')
  expect(rules).not.toContain('allow-scripts')
  expect(rules).not.toContain('allow-same-origin')
  expect(rules).toContain("default-src 'none'")
  // Pictures load over https only.
  expect(rules).toContain('img-src data: https:;')
  expect(page.headers.get('referrer-policy')).toBe('no-referrer')
  const html = await page.text()
  expect(html).toContain('<p>Hello</p>')
  // The page's own <meta> rules (here: go somewhere else at once) are taken out.
  expect(html).not.toContain('http-equiv')

  // Another site cannot ask for it, and even a refusal is served under the same rules.
  const foreign = await fetch(origin + '/api/' + address, { headers: { 'sec-fetch-site': 'cross-site' } })
  expect(foreign.status).toBe(403)
  expect(foreign.headers.get('content-security-policy')).toStartWith('sandbox')
  expect(await foreign.text()).not.toContain('Hello')

  expect((await request(origin, 'original?' + new URLSearchParams({ account: 'x@example.test', id: 't0', message: 't0-page' }))).status).toBe(400)
  expect((await request(origin, 'original?' + new URLSearchParams({ account: owner, id: 't0', message: '../t0' }))).status).toBe(400)
}))

test('an attachment is only ever a download, never a page of Minimail', () => withServer(async (_dir, origin) => {
  const address = 'attachment?' + new URLSearchParams({ account: owner, id: 't0', message: 't0-file', part: '1' })
  const file = await request(origin, address)
  expect(file.status).toBe(200)
  // An HTML file from a stranger must not run as a page of this site.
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
  // The right message, asked for under another thread, is not found.
  expect((await request(origin, 'attachment?' + new URLSearchParams({ account: owner, id: 't1', message: 't0-file', part: '1' }))).status).toBe(404)
}))

test('a new message is sent to checked addresses, signed, and with its files', () => withServer(async (dir, origin) => {
  const signed: AppState = await (await request(origin, 'accounts/signature', { id: owner, signature: 'John\u202e\n\n\n\nminimail.example' })).json()
  // Hidden characters and runs of blank lines do not survive into a signature.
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

test('a logo is never fetched for a name that is not a plain site', () => withServer(async (_dir, origin) => {
  // The fixture refuses every network destination but Gmail, so a 404 here also means nothing was fetched.
  for (const name of ['shop.example', 'gmail.com', 'localhost', '127.0.0.1', 'a.b.shop.example', 'shop.example%2F..%2Fx']) {
    expect((await request(origin, 'logo/' + name)).status).toBe(404)
  }
}))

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
