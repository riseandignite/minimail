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
    copy: { 'dist/server': 'server' },
    mac: {
      bundleCEF: false,
      bundleMode: 'expanded',
      createDmg: false,
      icons: 'desktop/icon.iconset',
    },
  },
  runtime: {
    exitOnLastWindowClosed: false,
  },
} satisfies ElectrobunConfig
