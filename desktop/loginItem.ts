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
  <key>AssociatedBundleIdentifiers</key>
  <string>${LABEL}</string>
</dict>
</plist>
`

export const startsAtLogin = (): boolean => existsSync(AGENT)

export const setStartsAtLogin = (on: boolean, launcher: string): void => {
  if (!on) return rmSync(AGENT, { force: true })
  mkdirSync(dirname(AGENT), { recursive: true })
  writeFileSync(AGENT, plist(launcher), { mode: 0o644 })
}

export const keepLoginItemCurrent = (launcher: string): void => {
  if (!startsAtLogin()) return
  if (readFileSync(AGENT, 'utf8') !== plist(launcher)) setStartsAtLogin(true, launcher)
}

export const startedAtLogin = (): boolean => process.env.MINIMAIL_AT_LOGIN === '1'
