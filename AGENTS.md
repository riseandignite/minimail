# Minimail: working on it

Use `bun`, never npm. The README says what Minimail is and where things live;
this file is how to change it.

**No comments.** Not in TypeScript, CSS, HTML, JSON or generated files: no
`//`, `/* */`, `/** */`, `{/* */}` or `<!-- -->`. Say it with names, types and
tests instead; anything that must be written down goes in the README or here.

## Two copies

- `/Applications/Minimail.app` is the one the user lives in. It changes only
  when `bun run app` runs.
- This folder is the code. Editing it does not touch the installed app.

## Fixing a bug

1. **Reproduce it in the browser, not the app.** The app is the same server and
   interface in a native window, so a bug in mail, the list, the reader, sending,
   tags or settings shows the same at `bun dev` (http://localhost:8787, reloads
   on save). Prefer demo mail (`bun run demo`, preview config `minimail-demo`):
   invented mail in an in-memory database, nothing sent anywhere. Use real mail
   only when the bug needs it.
   With real mail the API needs a key (`server/lock.ts`), so the plain address
   shows "Minimail is locked". The server prints a link that works once, each
   time it starts or reloads (`... /#key=<ticket>`): open that link, at the
   host the preview uses. Demo mail has no key. Tests get the key the same way
   (`tests/fixtures/unlock.ts`).
2. **Real mail: the installed app must not be running.** The app and `bun dev`
   share `~/.minimail/minimail.db`, which is not set up for two writers. Ask the
   user to quit Minimail first, or quit it with
   `osascript -e 'tell application id "app.minimail.desktop" to quit'` after
   saying so (an unsent draft in the app is lost).
3. **Fix, and add a test** when the bug is in mail handling or the server
   (`tests/`, which push hostile mail through the Gmail layer).
4. **Check:** `bun test` and `bun run typecheck` (covers `desktop/` too) must
   pass. For interface changes, look at the result in the browser.
5. **Install only when the user asks** ("install it", "update my app"):
   `bun run app`. It builds (about 45 s), quits the running app, replaces
   `/Applications/Minimail.app` and reopens it. Then say so.
6. **Do not commit unless asked.** End with what changed, so the user can commit;
   each installed version should match a commit.

## The Mac app (`desktop/`, `electrobun.config.ts`)

Only bugs in the window, menus, links leaving the app, the Google sign-in
hand-off, or Dock and quit behaviour need the app itself. Run it with
`bun run app:dev` (logs in the terminal) or, to keep real mail out of it,
launch the built app in demo mode:

```bash
MINIMAIL_DEMO=1 MINIMAIL_HOME=/tmp/minimail-demo build/stable-macos-arm64/Minimail.app/Contents/MacOS/launcher
```

Things that are not obvious:

- It is **Electrobun 2**, not Electron. Its API is not on npm: `bunx electrobun
  prepare` puts it in `.hutch/devkit/api/sdks/main`. Read the types there
  instead of guessing; `desktop/tsconfig.json` points at them.
- Electrobun's bundler cannot read the server's `import app from '../index.html'`.
  `bun run app:server` builds the server with Bun's bundler into `dist/server`,
  and the config copies that into the app. `desktop/main.ts` imports it at run
  time and must stay in that folder: Bun reads the built files relative to the
  working directory on every request.
- `will-navigate` reports JSON, `{"url", "allowed"}`, not a bare URL. Navigation
  rules allow only the app's own origin; anything refused goes to the default
  browser, and only `http`, `https` and `mailto` links may.
- The app listens on 127.0.0.1:8790, `bun dev` on 8787, so both can run.
- `bun run app:build` only builds, into `build/stable-macos-arm64/` (`-x64` on
  Intel); `bun run app` builds and installs.
- The icon is drawn in `desktop/icon.svg`. After changing it, remake the
  iconset with `rsvg-convert` at 16, 32, 128, 256 and 512 px, each also at 2x.
