import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// The agent goes in ~/Library/LaunchAgents. Bun reads the home folder once, as
// it starts, so the checks run in a child process that starts with its own HOME.
const checks = `
import { existsSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { keepLoginItemCurrent, setStartsAtLogin, startsAtLogin } from './desktop/loginItem'

const agent = join(homedir(), 'Library', 'LaunchAgents', 'app.minimail.desktop.plist')
const launcher = '/Applications/Minimail.app/Contents/MacOS/launcher'
const seen = {}
seen.before = startsAtLogin()
keepLoginItemCurrent(launcher)
seen.keptWithoutAgent = existsSync(agent)
setStartsAtLogin(true, launcher)
seen.on = startsAtLogin()
seen.written = readFileSync(agent, 'utf8')
keepLoginItemCurrent('/Users/me/Apps & <Mail>/Minimail.app/Contents/MacOS/launcher')
seen.moved = readFileSync(agent, 'utf8')
setStartsAtLogin(false, launcher)
seen.off = startsAtLogin()
console.log(JSON.stringify({ home: homedir(), ...seen }))
`

test('start at login writes, follows and removes a launchd agent', async () => {
  const home = mkdtempSync(join(tmpdir(), 'minimail-login-'))
  try {
    const child = Bun.spawn([process.execPath, '-e', checks], { env: { PATH: process.env.PATH, HOME: home }, stderr: 'pipe' })
    const output = await new Response(child.stdout).text()
    expect(await child.exited, await new Response(child.stderr).text()).toBe(0)
    const seen = JSON.parse(output)
    expect(seen.home).toBe(home)
    expect(seen.before).toBe(false)
    expect(seen.keptWithoutAgent).toBe(false)
    expect(seen.on).toBe(true)
    expect(seen.written).toContain('<string>/Applications/Minimail.app/Contents/MacOS/launcher</string>')
    expect(seen.written).toContain('<key>MINIMAIL_AT_LOGIN</key>')
    // A path with markup in it stays a path.
    expect(seen.moved).toContain('<string>/Users/me/Apps &amp; &lt;Mail&gt;/Minimail.app/Contents/MacOS/launcher</string>')
    expect(seen.off).toBe(false)
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
})
