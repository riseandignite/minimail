// Builds Minimail.app: `bun run app` (see the README, "mac app").
import type { ElectrobunConfig } from 'electrobun'

export default {
  app: {
    name: 'Minimail',
    identifier: 'app.minimail.desktop',
    version: '0.0.1',
  },
  build: {
    mainProcess: 'bun',
    bun: { entrypoint: 'desktop/main.ts' },
    // The server and its interface, built by `bun run app:server` (see desktop/main.ts).
    copy: { 'dist/server': 'server' },
    mac: {
      // The Mac's own WebKit; no bundled Chromium.
      bundleCEF: false,
      // The app opens as it is, with no unpacking on first launch.
      bundleMode: 'expanded',
      createDmg: false,
      icons: 'desktop/icon.iconset',
    },
  },
  runtime: {
    // Closing the window keeps Minimail running; the Dock icon reopens it.
    exitOnLastWindowClosed: false,
  },
} satisfies ElectrobunConfig
