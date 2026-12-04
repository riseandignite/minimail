// Google sign-in for Gmail accounts, and the access tokens that come from it.
//
// Minimail signs in through the user's own desktop OAuth client.

import { createPace } from './gmailPace'
import { readMailJson } from './mailLimits'
import { accountRow, db, kv, type AccountRow } from './db'
import { CLIENT_SECRET, refreshTokenOf, secrets } from './secrets'

const AUTH_URL = 'https://accounts.google.com/o/oauth2/v2/auth'
const TOKEN_URL = 'https://oauth2.googleapis.com/token'
const REVOKE_URL = 'https://oauth2.googleapis.com/revoke'
// Read, send and label mail. It cannot permanently delete anything.
const SCOPE = 'https://www.googleapis.com/auth/gmail.modify'
const GMAIL = 'https://gmail.googleapis.com/gmail/v1/users/me'
const GMAIL_UPLOAD = 'https://gmail.googleapis.com/upload/gmail/v1/users/me'

interface Client {
  readonly id: string
  readonly secret: string
}

export const googleClient = (): Client | null => {
  const id = process.env.GOOGLE_CLIENT_ID ?? kv.get('google_client_id')
  const secret = process.env.GOOGLE_CLIENT_SECRET ?? secrets.get(CLIENT_SECRET)
  return id && secret ? { id, secret } : null
}

const requireClient = (): Client => {
  const client = googleClient()
  if (!client) throw new Error('Add your Google client ID and secret in Settings first.')
  return client
}

const base64Url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url')

// Sign-ins that have been started and not finished yet, by their state value.
const pending = new Map<string, { verifier: string; redirectUri: string; startedAt: number }>()
const SIGN_IN_MS = 10 * 60 * 1000
const MAX_PENDING = 20

/** Forget sign-ins that were abandoned, so the list cannot grow without end. */
const prune = (): void => {
  for (const [state, started] of pending) {
    if (Date.now() - started.startedAt > SIGN_IN_MS) pending.delete(state)
  }
  // A Map lists its keys oldest first.
  for (const state of pending.keys()) {
    if (pending.size < MAX_PENDING) break
    pending.delete(state)
  }
}

/** The Google page to send the browser to, to connect one more account. */
export const signInUrl = (origin: string): string => {
  const client = requireClient()
  const state = base64Url(crypto.getRandomValues(new Uint8Array(24)))
  const verifier = base64Url(crypto.getRandomValues(new Uint8Array(48)))
  const challenge = base64Url(new Uint8Array(new Bun.CryptoHasher('sha256').update(verifier).digest()))
  const redirectUri = `${origin}/api/auth/google/callback`
  prune()
  pending.set(state, { verifier, redirectUri, startedAt: Date.now() })

  const params = new URLSearchParams({
    client_id: client.id,
    redirect_uri: redirectUri,
    response_type: 'code',
    scope: SCOPE,
    access_type: 'offline',
    // Always show the account chooser and always return a refresh token.
    prompt: 'consent select_account',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
  })
  return `${AUTH_URL}?${params}`
}

interface TokenResponse {
  access_token?: string
  refresh_token?: string
  expires_in?: number
  error?: string
  error_description?: string
}

const requestToken = async (fields: Record<string, string>): Promise<TokenResponse> => {
  const client = requireClient()
  const response = await fetch(TOKEN_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ client_id: client.id, client_secret: client.secret, ...fields }),
  })
  const json = (await response.json()) as TokenResponse
  if (!response.ok || !json.access_token) {
    throw new Error(`Google sign-in failed: ${json.error_description ?? json.error ?? response.status}`)
  }
  return json
}

/** True for a sign-in this server started and that has not come back yet. */
export const signInStarted = (state: string): boolean => pending.has(state)

/** Forget a sign-in that Google reports as refused. */
export const cancelSignIn = (state: string): void => {
  pending.delete(state)
}

/** Finish a sign-in: trade the code for tokens and save the account. Returns its email. */
export const finishSignIn = async (state: string, code: string): Promise<string> => {
  const started = pending.get(state)
  pending.delete(state)
  if (!started || Date.now() - started.startedAt > SIGN_IN_MS) {
    throw new Error('That sign-in expired. Start again from Settings.')
  }
  const token = await requestToken({
    grant_type: 'authorization_code',
    code,
    code_verifier: started.verifier,
    redirect_uri: started.redirectUri,
  })
  if (!token.refresh_token) throw new Error('Google did not return a refresh token. Try connecting again.')

  const profileResponse = await fetch(`${GMAIL}/profile`, {
    headers: { Authorization: `Bearer ${token.access_token}` },
  })
  const profile = (await profileResponse.json()) as { emailAddress?: string; error?: { message?: string } }
  if (!profile.emailAddress) {
    throw new Error(`Could not read the Gmail profile: ${profile.error?.message ?? profileResponse.status}`)
  }

  const email = profile.emailAddress
  secrets.set(refreshTokenOf(email), token.refresh_token)
  const label = email.split('@')[0] ?? email
  // The account row holds no secret: the refresh token goes to the secret
  // store, and the short-lived access token is only ever kept in memory.
  db.run(
    `INSERT INTO accounts (id, email, label, refresh_token, added_at) VALUES (?, ?, ?, '', ?)
     ON CONFLICT (id) DO NOTHING`,
    [email, email, label, Date.now()],
  )
  remember(email, token)
  return email
}

// Access tokens by account. They last about an hour, so they are not saved.
const live = new Map<string, { token: string; expiresAt: number }>()

const remember = (account: string, token: TokenResponse): string => {
  const value = token.access_token ?? ''
  live.set(account, { token: value, expiresAt: Date.now() + (token.expires_in ?? 0) * 1000 })
  return value
}

/** Forget an account's secrets here. `revoke` is what cancels them at Google. */
export const forget = (account: string): void => {
  live.delete(account)
  secrets.remove(refreshTokenOf(account))
}

/**
 * Tell Google to cancel an account's sign-in. Best effort: the account is
 * removed here whether or not Google can be reached.
 */
export const revoke = async (account: string): Promise<boolean> => {
  try {
    const token = secrets.get(refreshTokenOf(account))
    if (!token) return false
    const response = await fetch(REVOKE_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal: AbortSignal.timeout(8000),
    })
    return response.ok
  } catch {
    return false
  }
}

const refresh = async (row: AccountRow): Promise<string> => {
  const refreshToken = secrets.get(refreshTokenOf(row.id))
  if (!refreshToken) throw new Error(`The sign-in for ${row.email} is missing. Connect the account again in Settings.`)
  return remember(row.id, await requestToken({ grant_type: 'refresh_token', refresh_token: refreshToken }))
}

const accessToken = async (account: string, force = false): Promise<string> => {
  const row = accountRow(account)
  if (!row) throw new Error(`No connected account ${account}`)
  const held = live.get(account)
  if (!force && held && held.token !== '' && held.expiresAt - Date.now() > 60_000) return held.token
  return refresh(row)
}

/**
 * Send a whole message to Gmail's upload address, which takes up to 35 MB where
 * the ordinary one takes far less. `path` is '/messages/send'; `metadata` holds
 * what the ordinary call would carry beside the message, such as its thread.
 */
export const gmailUpload = async <T>(account: string, path: string, metadata: object, message: Uint8Array): Promise<T> => {
  const boundary = `minimail-upload-${crypto.randomUUID()}`
  const body = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(metadata)}\r\n` +
        `--${boundary}\r\nContent-Type: message/rfc822\r\n\r\n`,
    ),
    message,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ])
  return gmail<T>(account, `${path}?uploadType=multipart`, {
    method: 'POST',
    headers: { 'Content-Type': `multipart/related; boundary=${boundary}` },
    body,
  }, undefined, undefined, GMAIL_UPLOAD)
}

// Every Gmail call goes through this, so one account's calls share its limit.
const pace = createPace()

/**
 * Call the Gmail API as one account. `path` starts with a slash, e.g. '/threads'.
 * `limit` caps the answer's size in bytes; only attachments need more than the default.
 */
export const gmail = async <T>(
  account: string,
  path: string,
  init: RequestInit = {},
  allowed?: () => boolean,
  limit?: number,
  base = GMAIL,
): Promise<T> => {
  const call = async (token: string): Promise<Response> => {
    if (allowed && !allowed()) throw new DOMException('Mail action cancelled.', 'AbortError')
    return fetch(`${base}${path}`, {
      ...init,
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...init.headers },
    })
  }
  const attempt = (force: boolean) => async () => call(await accessToken(account, force))
  let response = await pace(account, attempt(false))
  if (response.status === 401) response = await pace(account, attempt(true))
  if (!response.ok) {
    const detail = (await readMailJson(response, 64 * 1024).catch(() => null)) as { error?: { message?: string } } | null
    throw new Error(`Gmail said ${response.status}: ${detail?.error?.message ?? response.statusText}`)
  }
  return readMailJson<T>(response, limit)
}
