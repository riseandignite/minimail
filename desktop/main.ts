import { join } from 'node:path'
import Electrobun, { ApplicationMenu, BrowserWindow, Dock, PATHS, Utils, type ApplicationMenuItemConfig } from 'electrobun/main'
import type * as Server from '../server/index'
import { cleanHref } from '../shared/links'
import { keepLoginItemCurrent, setStartsAtLogin, startedAtLogin, startsAtLogin } from './loginItem'

const PORT = process.env.MINIMAIL_APP_PORT ?? '8790'
const ORIGIN = `http://127.0.0.1:${PORT}`

process.env.PORT = PORT
process.env.MINIMAIL_HOST = '127.0.0.1'
process.env.NODE_ENV = 'production'
process.env.MINIMAIL_APP = '1'

const SERVER_DIR = join(PATHS.VIEWS_FOLDER, '..', 'server')

let started: typeof Server
try {
  process.chdir(SERVER_DIR)
  started = (await import(join(SERVER_DIR, 'index.js'))) as typeof Server
} catch (error) {
  const reason = error instanceof Error ? error.message : String(error)
  await Utils.showMessageBox({
    type: 'error',
    title: 'Minimail could not start',
    message: 'Minimail could not start.',
    detail: /EADDRINUSE|in use/i.test(reason)
      ? `Another program is using port ${PORT}. Quit it, or start Minimail with MINIMAIL_APP_PORT set to a free port.`
      : reason,
    buttons: ['Quit'],
  })
  Utils.quit(1)
  throw error
}

const openOutside = (address: string): void => {
  const clean = cleanHref(address)
  if (clean) Utils.openExternal(clean)
}

const ownAddress = (path = '/'): string => {
  const ticket = started.openTicket()
  return ticket === null ? ORIGIN + path : `${ORIGIN}${path}${path.includes('#') ? '&' : '#'}key=${ticket}`
}

const isOurs = (address: string): boolean => URL.parse(address)?.origin === ORIGIN

const parseNavigation = (detail: string): { url: string; allowed: boolean } | null => {
  try {
    const parsed: unknown = JSON.parse(detail)
    if (typeof parsed !== 'object' || parsed === null) return null
    const { url, allowed } = parsed as Record<string, unknown>
    return typeof url === 'string' && typeof allowed === 'boolean' ? { url, allowed } : null
  } catch {
    return null
  }
}

let mainWindow: BrowserWindow | null = null

const showWindow = (path = '/'): BrowserWindow => {
  if (mainWindow) {
    if (path !== '/') mainWindow.webview.loadURL(ORIGIN + path)
    mainWindow.show()
    return mainWindow
  }

  const window = new BrowserWindow({
    title: 'Minimail',
    url: ownAddress(path),
    frame: { width: 1200, height: 800, x: 120, y: 80 },
    navigationRules: JSON.stringify(['^*', `${ORIGIN}/*`]),
    sandbox: true,
  })

  window.webview.on('will-navigate', (event) => {
    const detail = (event as { data: { detail: string } }).data.detail
    const navigation = parseNavigation(detail)
    if (navigation && !navigation.allowed && !isOurs(navigation.url)) openOutside(navigation.url)
  })
  window.webview.on('new-window-open' as 'will-navigate', (event) => {
    const detail = (event as { data: { detail: string | { url: string } } }).data.detail
    openOutside(typeof detail === 'string' ? detail : detail.url)
  })
  window.on('close', () => {
    mainWindow = null
  })

  mainWindow = window
  return window
}

const LAUNCHER = join(PATHS.RESOURCES_FOLDER, '..', 'MacOS', 'launcher')

started.connectBrowser(openOutside)

const INSTALLED = /\/Applications\/[^/]+\.app\//.test(LAUNCHER)

if (INSTALLED) {
  started.connectApp({
    startsAtLogin,
    setStartsAtLogin: (on) => setStartsAtLogin(on, LAUNCHER),
  })
  keepLoginItemCurrent(LAUNCHER)
}

const openInBrowser = (path = '/'): void => {
  Utils.openExternal(ownAddress(path))
}

const present = (): void => {
  if (started.openIn() === 'browser') openInBrowser()
  else showWindow()
}

started.onSignInFinished(() => {
  if (started.openIn() === 'browser') return false
  showWindow('/#settings')
  return true
})

started.onOpenInChanged((place) => {
  if (place === 'window') return void showWindow()
  openInBrowser('/#settings')
  mainWindow?.close()
})

Electrobun.events.on('reopen', present)

Electrobun.events.on('before-quit', (event) => {
  if (!started.mailOnHold()) return
  event.response = { allow: false }
  void started.sendHeldNow().finally(() => Utils.quit())
})

const NOTIFIED_AT_ONCE = 3

const notify = (note: Parameters<typeof Utils.showNotification>[0]): void => {
  try {
    Utils.showNotification(note)
  } catch (error) {
    console.error('Notification not shown:', error)
  }
}

started.watchConversations(({ count, arrivals }) => {
  Dock.setBadge(count > 0 ? String(count) : '')
  for (const arrival of arrivals.slice(0, NOTIFIED_AT_ONCE)) {
    notify({ title: arrival.who, subtitle: arrival.subject, body: arrival.text, showWhenFocused: false })
  }
  const rest = arrivals.length - NOTIFIED_AT_ONCE
  if (rest > 0) notify({ title: `${rest} more ${rest === 1 ? 'conversation' : 'conversations'}`, showWhenFocused: false })
})

Utils.onNotificationClick(() => present())

const menu: ApplicationMenuItemConfig[] = [
  {
    label: 'Minimail',
    submenu: [
      { role: 'about' },
      { type: 'divider' },
      { label: 'Settings…', action: 'settings', accelerator: ',' },
      { type: 'divider' },
      { role: 'hide', accelerator: 'h' },
      { role: 'hideOthers' },
      { role: 'showAll' },
      { type: 'divider' },
      { role: 'quit', accelerator: 'q' },
    ],
  },
  {
    label: 'Mail',
    submenu: [
      { label: 'New Message', action: 'compose', accelerator: 'n' },
      { label: 'Search', action: 'search', accelerator: 'f' },
      { label: 'Commands…', action: 'commands', accelerator: 'k' },
    ],
  },
  {
    label: 'Edit',
    submenu: [
      { role: 'undo' },
      { role: 'redo' },
      { type: 'divider' },
      { role: 'cut' },
      { role: 'copy' },
      { role: 'paste' },
      { role: 'pasteAndMatchStyle' },
      { role: 'selectAll' },
    ],
  },
  {
    label: 'View',
    submenu: [
      { label: 'Reload', action: 'reload', accelerator: 'r' },
      { label: 'Open in Browser', action: 'browser' },
      { type: 'divider' },
      { role: 'toggleFullScreen' },
    ],
  },
  {
    label: 'Window',
    submenu: [
      { label: 'Minimail', action: 'show', accelerator: '0' },
      { type: 'divider' },
      { role: 'minimize', accelerator: 'm' },
      { role: 'zoom' },
      { role: 'close', accelerator: 'w' },
      { type: 'divider' },
      { role: 'bringAllToFront' },
    ],
  },
  {
    label: 'Help',
    submenu: [{ label: 'Keyboard Shortcuts', action: 'help', accelerator: '/' }],
  },
]

const PAGE_COMMANDS: ReadonlySet<string> = new Set(['compose', 'search', 'commands', 'settings', 'help'])

const askPage = (command: string): void => {
  if (!mainWindow) return present()
  mainWindow.show()
  mainWindow.webview.executeJavascript(`window.dispatchEvent(new CustomEvent('minimail-command', { detail: ${JSON.stringify(command)} }))`)
}

ApplicationMenu.setApplicationMenu(menu)
ApplicationMenu.on('application-menu-clicked', (event) => {
  const action = (event as { data: { action: string } }).data.action
  if (action === 'reload') mainWindow?.webview.executeJavascript('location.reload()')
  if (action === 'show') showWindow()
  if (action === 'browser') openInBrowser()
  if (PAGE_COMMANDS.has(action)) askPage(action)
})

if (!startedAtLogin()) present()
