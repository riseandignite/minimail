import { homedir } from 'node:os'
import { join } from 'node:path'
import { DEMO, HOME, db, kv } from './db'

const SECURITY = '/usr/bin/security'
const SERVICE = HOME === join(homedir(), '.minimail') ? 'Minimail' : `Minimail ${HOME}`

const preferKeychain = process.platform === 'darwin' && !DEMO && process.env.MINIMAIL_KEYCHAIN !== '0'

const item = (name: string): string =>
  /^[A-Za-z0-9@._+ -]{1,200}$/.test(name) ? name : `hex ${Buffer.from(name).toString('hex')}`

const encode = (value: string): string => `b64:${Buffer.from(value, 'utf8').toString('base64url')}`
const decode = (stored: string): string | null =>
  stored.startsWith('b64:') ? Buffer.from(stored.slice(4), 'base64url').toString('utf8') : null

const keychainGet = (name: string): string | null => {
  const found = Bun.spawnSync([SECURITY, 'find-generic-password', '-s', SERVICE, '-a', item(name), '-w'], {
    stdout: 'pipe',
    stderr: 'ignore',
  })
  if (found.exitCode === 44) return null
  if (found.exitCode !== 0) throw new Error('Cannot read the Mac Keychain. Unlock it and try again.')
  return decode(found.stdout.toString().trim())
}

const keychainSet = (name: string, value: string): boolean => {
  const command = `add-generic-password -U -s "${SERVICE}" -a "${item(name)}" -w "${encode(value)}"\n`
  Bun.spawnSync([SECURITY, '-i'], { stdin: Buffer.from(command), stdout: 'ignore', stderr: 'ignore' })
  return keychainGet(name) === value
}

const keychainRemove = (name: string): void => {
  const result = Bun.spawnSync([SECURITY, 'delete-generic-password', '-s', SERVICE, '-a', item(name)], {
    stdout: 'ignore',
    stderr: 'ignore',
  })
  if (result.exitCode !== 0 && result.exitCode !== 44) throw new Error('The Keychain item could not be removed.')
}

const fileKey = (name: string): string => `secret:${name}`

interface KeychainStore {
  get(name: string): string | null
  set(name: string, value: string): boolean
  remove(name: string): void
}

export const createSecretStore = (keychain: KeychainStore | null, useKeychain: boolean) => {
  const known = new Map<string, string>()
  const removeFile = (name: string) => db.run('DELETE FROM kv WHERE key = ?', [fileKey(name)])
  return {
    get(name: string): string | null {
      const saved = kv.get(fileKey(name))
      if (saved !== null || !useKeychain || !keychain) return saved
      const value = known.get(name) ?? keychain.get(name)
      if (value !== null) known.set(name, value)
      return value
    },
    set(name: string, value: string): void {
      if (useKeychain && keychain) {
        if (!keychain.set(name, value)) throw new Error('Cannot save to the Mac Keychain. Unlock it and try again.')
        removeFile(name)
        known.set(name, value)
      } else {
        kv.set(fileKey(name), value)
      }
    },
    remove(name: string): void {
      known.delete(name)
      removeFile(name)
      keychain?.remove(name)
    },
    place(): 'keychain' | 'file' | 'mixed' {
      if (!useKeychain) return 'file'
      return db.query("SELECT 1 FROM kv WHERE key LIKE 'secret:%' LIMIT 1").get() ? 'mixed' : 'keychain'
    },
  }
}

const nativeKeychain = process.platform === 'darwin' && !DEMO
  ? { get: keychainGet, set: keychainSet, remove: keychainRemove } : null
export const secrets = createSecretStore(nativeKeychain, preferKeychain)

export const CLIENT_SECRET = 'google-client-secret'
export const refreshTokenOf = (account: string): string => `gmail ${account}`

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
  if (moved > 0) db.exec('VACUUM')
}

export const retireOldKeys = (): void => {
  if (DEMO || kv.flag('old_keys_retired', false)) return
  try {
    secrets.remove('api-key')
    secrets.remove('mcp-key')
    kv.set('old_keys_retired', '1')
  } catch (error) {
    console.error(`Could not remove the keys older versions saved: ${error instanceof Error ? error.message : String(error)}`)
  }
}
