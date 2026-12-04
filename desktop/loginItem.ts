// Starting Minimail when you log in, so a browser tab or bookmark at its
// address works without opening the app first.
//
// This is a launchd agent: a small file in ~/Library/LaunchAgents that macOS
// reads at each login. It starts the app's launcher with MINIMAIL_AT_LOGIN set,
// which tells the app to run quietly, with no window and no new browser tab.
// A login item added in System Settings could not say that: the app would open
// a window, or a tab, at every login.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, join } from 'node:path'

const LABEL = 'app.minimail.desktop'
const AGENT = join(homedir(), 'Library', 'LaunchAgents', `${LABEL}.plist`)

const escapeXml = (text: string): string =>
  text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')

const plist = (launcher: string): string => `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
    <string>${escapeXml(launcher)}</string>
  </array>
  <!-- launchd starts programs in /; Electrobun finds its files from Contents/MacOS, as when you open the app. -->
  <key>WorkingDirectory</key>
  <string>${escapeXml(dirname(launcher))}</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>MINIMAIL_AT_LOGIN</key>
    <string>1</string>
  </dict>
  <key>RunAtLoad</key>
  <true/>
  <key>LimitLoadToSessionType</key>
  <string>Aqua</string>
  <key>ProcessType</key>
  <string>Interactive</string>
  <!-- Login Items in System Settings shows the agent under Minimail's name and icon. -->
  <key>AssociatedBundleIdentifiers</key>
  <string>${LABEL}</string>
</dict>
</plist>
`

/** Whether Minimail starts when you log in. */
export const startsAtLogin = (): boolean => existsSync(AGENT)

/**
 * Turn starting at login on or off. Only the file changes: launchd reads it at
 * the next login, so turning it on does not start a second copy now.
 */
export const setStartsAtLogin = (on: boolean, launcher: string): void => {
  if (!on) return rmSync(AGENT, { force: true })
  mkdirSync(dirname(AGENT), { recursive: true })
  writeFileSync(AGENT, plist(launcher), { mode: 0o644 })
}

/** If the app has moved since the agent was written, point the agent at where it is now. */
export const keepLoginItemCurrent = (launcher: string): void => {
  if (!startsAtLogin()) return
  if (readFileSync(AGENT, 'utf8') !== plist(launcher)) setStartsAtLogin(true, launcher)
}

/** True when launchd started this copy at login, rather than you. */
export const startedAtLogin = (): boolean => process.env.MINIMAIL_AT_LOGIN === '1'
