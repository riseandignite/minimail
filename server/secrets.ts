// Where sign-in secrets live: the Google client secret and one refresh token
// per Gmail account. A refresh token is a standing key to that account's mail,
// so it does not belong in a plain file.
//
// On a Mac they go in the login Keychain (service "Minimail"), which is
// encrypted and stays out of plain-text backups. Elsewhere, or when the
// Keychain cannot be used, they stay in Minimail's own database file.
//
//   secrets.set('gmail maya@x.test', token)
//   secrets.get('gmail maya@x.test')   // -> token, or null

import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEMO, HOME, db, kv } from './db'

const SECURITY = '/usr/bin/security'
// A copy of Minimail pointed at another folder (MINIMAIL_HOME) keeps its own set.
const SERVICE = HOME === join(homedir(), '.minimail') ? 'Minimail' : `Minimail ${HOME}`

let keychain = process.platform === 'darwin' && !DEMO && process.env.MINIMAIL_KEYCHAIN !== '0'

/** Keychain item names are passed on a command line, so anything unusual is hex-encoded. */
const item = (name: string): string =>
  /^[A-Za-z0-9@._+ -]{1,200}$/.test(name) ? name : `hex ${Buffer.from(name).toString('hex')}`

// Values are stored base64url-encoded, so that no character in a token can be
// read as part of the command.
const encode = (value: string): string => `b64:${Buffer.from(value, 'utf8').toString('base64url')}`
const decode = (stored: string): string | null =>
  stored.startsWith('b64:') ? Buffer.from(stored.slice(4), 'base64url').toString('utf8') : null

const keychainGet = (name: string): string | null => {
  const found = Bun.spawnSync([SECURITY, 'find-generic-password', '-s', SERVICE, '-a', item(name), '-w'], {
    stdout: 'pipe',
    stderr: 'ignore',
  })
  return found.exitCode === 0 ? decode(found.stdout.toString().trim()) : null
}

const keychainSet = (name: string, value: string): boolean => {
  // The command is sent on standard input (`security -i`), not as arguments,
  // so the secret never shows up in the list of running processes.
  const command = `add-generic-password -U -s "${SERVICE}" -a "${item(name)}" -w "${encode(value)}"\n`
  Bun.spawnSync([SECURITY, '-i'], { stdin: Buffer.from(command), stdout: 'ignore', stderr: 'ignore' })
  // `security -i` does not report failure reliably; reading the value back does.
  return keychainGet(name) === value
}

const keychainRemove = (name: string): void => {
  Bun.spawnSync([SECURITY, 'delete-generic-password', '-s', SERVICE, '-a', item(name)], {
    stdout: 'ignore',
    stderr: 'ignore',
  })
}

const fileKey = (name: string): string => `secret:${name}`

// Reading the Keychain starts a program each time, so answers are remembered
// for as long as the server runs.
const known = new Map<string, string | null>()

export const secrets = {
  get: (name: string): string | null => {
    if (!keychain) return kv.get(fileKey(name))
    if (!known.has(name)) known.set(name, keychainGet(name))
    return known.get(name) ?? null
  },

  set: (name: string, value: string): void => {
    if (keychain && !keychainSet(name, value)) {
      console.warn('Minimail could not use the Keychain; sign-in secrets will be kept in its database file instead.')
      keychain = false
    }
    if (keychain) known.set(name, value)
    else kv.set(fileKey(name), value)
  },

  remove: (name: string): void => {
    if (keychain) keychainRemove(name)
    known.delete(name)
    db.run('DELETE FROM kv WHERE key = ?', [fileKey(name)])
  },

  /** Where secrets are being kept, for the Settings screen. */
  place: (): 'keychain' | 'file' => (keychain ? 'keychain' : 'file'),
}

export const CLIENT_SECRET = 'google-client-secret'
export const refreshTokenOf = (account: string): string => `gmail ${account}`

/**
 * Move secrets saved by earlier versions (in plain database columns) to where
 * they belong now, then scrub the old copies out of the file.
 */
export const moveOldSecrets = (): void => {
  if (DEMO) return
  let moved = 0
  const oldClientSecret = kv.get('google_client_secret')
  if (oldClientSecret !== null) {
    secrets.set(CLIENT_SECRET, oldClientSecret)
    db.run('DELETE FROM kv WHERE key = ?', ['google_client_secret'])
    moved++
  }
  const rows = db
    .query<{ id: string; refresh_token: string }, []>("SELECT id, refresh_token FROM accounts WHERE refresh_token != ''")
    .all()
  for (const row of rows) {
    secrets.set(refreshTokenOf(row.id), row.refresh_token)
    db.run("UPDATE accounts SET refresh_token = '', access_token = NULL, expires_at = 0 WHERE id = ?", [row.id])
    moved++
  }
  // Deleting a row leaves its bytes in the file until the file is rebuilt.
  if (moved > 0) db.exec('VACUUM')
}
