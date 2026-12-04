// Minimail as a Mac app. This is the app's main process: it runs the same
// server as `bun start`, inside the app, and shows it in a native window.
// Nothing listens anywhere but 127.0.0.1, as with the server on its own.

import { join } from 'node:path'
import Electrobun, { ApplicationMenu, BrowserWindow, PATHS, Utils, type ApplicationMenuItemConfig } from 'electrobun/main'
import type * as Server from '../server/index'
import { cleanHref } from '../shared/links'
import { keepLoginItemCurrent, setStartsAtLogin, startedAtLogin, startsAtLogin } from './loginItem'

// The app keeps its own port so it can run beside `bun dev` (8787).
const PORT = process.env.MINIMAIL_APP_PORT ?? '8790'
const ORIGIN = `http://127.0.0.1:${PORT}`

// Set before the server module is loaded: it reads them once, as it starts.
process.env.PORT = PORT
process.env.MINIMAIL_HOST = '127.0.0.1'
process.env.NODE_ENV = 'production'
// Lets the server offer the app's own settings, such as opening in the browser.
process.env.MINIMAIL_APP = '1'

/**
 * The server is not bundled with this file: it imports the interface as
 * `index.html`, which only Bun's own bundler understands. `bun run app` builds
 * it first (dist/server) and electrobun.config.ts copies that into the app.
 * Bun looks up the built interface files relative to the working directory,
 * on every request, so the app works from the server's folder from here on.
 * (Electrobun finds its own files by the executable's path, not this folder.)
 */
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

// --- Links -------------------------------------------------------------------

/**
 * Only web and mail links leave the app, under the same rules as a link in a
 * message shown as text (cleanHref): nothing that opens apps or files, nothing
 * on this computer, and a mailto: link keeps only its recipient, subject and
 * body. The original of a message is the sender's own page, so its links meet
 * those rules here, on their way out.
 */
const openOutside = (address: string): void => {
  const clean = cleanHref(address)
  if (clean) Utils.openExternal(clean)
}

/**
 * Minimail's own address with a ticket for the key, for a window or tab that
 * is about to open (see server/lock.ts). Demo mail needs no key.
 *
 *   ownAddress('/#settings')  ->  'http://127.0.0.1:8790/#settings&key=<ticket>'
 */
const ownAddress = (path = '/'): string => {
  const ticket = started.openTicket()
  return ticket === null ? ORIGIN + path : `${ORIGIN}${path}${path.includes('#') ? '&' : '#'}key=${ticket}`
}

const isOurs = (address: string): boolean => URL.parse(address)?.origin === ORIGIN

/** Electrobun reports each navigation as JSON: where it goes and whether the rules let it. */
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

// --- The window --------------------------------------------------------------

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
    // Only Minimail's own pages load in the window. Native code checks these
    // rules before every navigation: deny everything, then allow our origin.
    navigationRules: JSON.stringify(['^*', `${ORIGIN}/*`]),
    // The page talks to the server over HTTP, as in a browser; it needs no bridge to the app.
    sandbox: true,
  })

  // A navigation the rules refused (a link, or the redirect to Google's
  // sign-in, which Google refuses to show inside apps) goes to the default browser.
  window.webview.on('will-navigate', (event) => {
    const detail = (event as { data: { detail: string } }).data.detail
    const navigation = parseNavigation(detail)
    if (navigation && !navigation.allowed && !isOurs(navigation.url)) openOutside(navigation.url)
  })
  // Links that ask for a new tab (every link in a message does).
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

// --- Starting at login -----------------------------------------------------

/** The executable macOS starts the app with, inside the .app bundle. */
const LAUNCHER = join(PATHS.RESOURCES_FOLDER, '..', 'MacOS', 'launcher')

/**
 * Only the installed copy (in /Applications or ~/Applications, where `bun run
 * app` puts it) offers starting at login or touches the login agent: a build
 * run from build/ must not point your login at itself.
 */
const INSTALLED = /\/Applications\/[^/]+\.app\//.test(LAUNCHER)

if (INSTALLED) {
  started.connectApp({
    startsAtLogin,
    setStartsAtLogin: (on) => setStartsAtLogin(on, LAUNCHER),
  })
  keepLoginItemCurrent(LAUNCHER)
}

// --- Where Minimail opens --------------------------------------------------

/** A tab in the default browser. The app still runs the server, so there is one writer to the mail. */
const openInBrowser = (path = '/'): void => {
  Utils.openExternal(ownAddress(path))
}

/** Show Minimail where the user chose: the app's window, or the browser. */
const present = (): void => {
  if (started.openIn() === 'browser') openInBrowser()
  else showWindow()
}

// In browser mode the sign-in tab is Minimail itself, so it shows the result there.
started.onSignInFinished(() => {
  if (started.openIn() === 'browser') return false
  showWindow('/#settings')
  return true
})

started.onOpenInChanged((place) => {
  if (place === 'window') return void showWindow()
  // The setting was changed from settings, so land there, where it can be changed back.
  openInBrowser('/#settings')
  mainWindow?.close()
})

// Closing the window keeps Minimail running, as Mac apps do; the Dock icon
// brings it back, or opens a new browser tab in browser mode.
Electrobun.events.on('reopen', present)

// --- Menus -------------------------------------------------------------------

const menu: ApplicationMenuItemConfig[] = [
  {
    label: 'Minimail',
    submenu: [
      { role: 'about' },
      { type: 'divider' },
      { role: 'hide', accelerator: 'h' },
      { role: 'hideOthers' },
      { role: 'showAll' },
      { type: 'divider' },
      { role: 'quit', accelerator: 'q' },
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
]

ApplicationMenu.setApplicationMenu(menu)
ApplicationMenu.on('application-menu-clicked', (event) => {
  const action = (event as { data: { action: string } }).data.action
  if (action === 'reload') mainWindow?.webview.executeJavascript('location.reload()')
  if (action === 'show') showWindow()
  if (action === 'browser') openInBrowser()
})

// Started at login, Minimail only runs the server, so a browser tab or bookmark
// works; it opens a window or tab when you open the app or click its Dock icon.
if (!startedAtLogin()) present()
