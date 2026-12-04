// The last step of `bun run app`: put the freshly built Minimail.app in
// /Applications (or ~/Applications when /Applications is not writable) and open it.
//
//   bun desktop/install.ts [--to <folder>] [--no-open]

import { accessSync, constants, existsSync, mkdirSync, rmSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

const BUNDLE_ID = 'app.minimail.desktop'
const ROOT = resolve(import.meta.dir, '..')

const run = (command: string[]): { ok: boolean; out: string } => {
  const result = Bun.spawnSync(command, { stdout: 'pipe', stderr: 'pipe' })
  return { ok: result.exitCode === 0, out: result.stdout.toString().trim() }
}

const fail = (message: string): never => {
  console.error(`install: ${message}`)
  process.exit(1)
}

const option = (name: string): string | undefined => {
  const index = process.argv.indexOf(name)
  return index === -1 ? undefined : process.argv[index + 1]
}

const isWritable = (folder: string): boolean => {
  try {
    accessSync(folder, constants.W_OK)
    return true
  } catch {
    return false
  }
}

const bundleId = (app: string): string | null => {
  const read = run(['/usr/bin/plutil', '-extract', 'CFBundleIdentifier', 'raw', join(app, 'Contents', 'Info.plist')])
  return read.ok ? read.out : null
}

const isRunning = (): boolean =>
  run(['/usr/bin/osascript', '-e', `application id "${BUNDLE_ID}" is running`]).out === 'true'

/** Asks a running Minimail to quit, as the Quit menu item would, and waits for it. */
const quitRunning = async (): Promise<void> => {
  if (!isRunning()) return
  console.log('Quitting the running Minimail…')
  run(['/usr/bin/osascript', '-e', `tell application id "${BUNDLE_ID}" to quit`])
  for (let waited = 0; waited < 10_000; waited += 250) {
    if (!isRunning()) return
    await Bun.sleep(250)
  }
  fail('Minimail is still running. Quit it, then run this again.')
}

// --- What to install, and where -----------------------------------------------

const arch = process.arch === 'arm64' ? 'arm64' : 'x64'
const built = join(ROOT, 'build', `stable-macos-${arch}`, 'Minimail.app')
if (process.platform !== 'darwin') fail('the Mac app installs only on a Mac.')
if (!existsSync(built)) fail(`nothing built at ${built}. Run "bun run app:build" first.`)

const chosen = option('--to')
const systemApps = '/Applications'
const folder = chosen ? resolve(chosen) : isWritable(systemApps) ? systemApps : join(homedir(), 'Applications')
mkdirSync(folder, { recursive: true })
const target = join(folder, 'Minimail.app')

// Only an earlier Minimail is replaced; anything else by that name is left alone.
if (existsSync(target)) {
  const found = bundleId(target)
  if (found !== BUNDLE_ID) fail(`${target} is not Minimail (bundle id ${found ?? 'unknown'}). Move it away first.`)
}

// --- Install -------------------------------------------------------------------

await quitRunning()
rmSync(target, { recursive: true, force: true })
// ditto copies an app bundle as the Finder does: links, permissions and extended attributes.
if (!run(['/usr/bin/ditto', built, target]).ok) fail(`could not copy the app to ${target}.`)
console.log(`Installed ${target}`)

if (!process.argv.includes('--no-open')) {
  run(['/usr/bin/open', target])
  console.log('Opened Minimail.')
}
