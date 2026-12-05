import type { Unsubscribe } from '../shared/types'
import { cleanHref, segments } from '../shared/links'
import { parseAddress } from './text'

export type StoredUnsubscribe =
  | { readonly via: 'post'; readonly url: string }
  | { readonly via: 'mail'; readonly to: string; readonly subject: string; readonly body: string }
  | { readonly via: 'web'; readonly url: string }

const MAX_HEADER = 4000
const MAX_TARGETS = 8
const ONE_CLICK = /^\s*List-Unsubscribe\s*=\s*One-Click\s*$/i
const POST_TIMEOUT_MS = 15_000

const publicHttps = (raw: string): string | null => {
  const href = cleanHref(raw)
  const url = href === null ? null : URL.parse(href)
  if (!url || url.protocol !== 'https:' || url.username !== '' || url.password !== '' || url.port !== '') return null
  const host = url.hostname.toLowerCase()
  const ipLiteral = host.startsWith('[') || /^[\d.]+$/.test(host)
  const local = /(?:^|\.)(?:localhost|local|internal|home|lan|arpa)$/.test(host)
  return !ipLiteral && !local && host.includes('.') ? url.href : null
}

const mailTarget = (raw: string): StoredUnsubscribe | null => {
  const url = URL.parse(raw)
  if (!url || url.protocol !== 'mailto:') return null
  let address: string
  try {
    address = decodeURIComponent(url.pathname)
  } catch {
    return null
  }
  const parsed = parseAddress(address)
  if (parsed.email === '') return null
  const field = (name: string, fallback: string, max: number): string =>
    (url.searchParams.get(name) ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) || fallback
  return { via: 'mail', to: parsed.email, subject: field('subject', 'Unsubscribe', 200), body: field('body', 'Unsubscribe', 1000) }
}

export const parseUnsubscribe = (listUnsubscribe: string, listUnsubscribePost: string): StoredUnsubscribe | null => {
  if (listUnsubscribe.length > MAX_HEADER) return null
  const targets = [...listUnsubscribe.matchAll(/<([^<>]*)>/g)]
    .slice(0, MAX_TARGETS)
    .map((match) => (match[1] ?? '').replace(/\s+/g, ''))
  const web = targets.map(publicHttps).find((url) => url !== null) ?? null
  if (web !== null && ONE_CLICK.test(listUnsubscribePost)) return { via: 'post', url: web }
  const mail = targets.map(mailTarget).find((target) => target !== null)
  if (mail) return mail
  return web === null ? null : { via: 'web', url: web }
}

const UNSUBSCRIBE_WORDS = [
  'unsubscribe',
  'opt out',
  'opt-out',
  'wypisz',
  'rezygnuj',
  'zrezygnuj',
  'abmelden',
  'abbestellen',
  'désinscri',
  'désabonne',
  'darse de baja',
  'darte de baja',
  'cancelar suscripción',
  'disiscriviti',
  'uitschrijven',
  'отписаться',
  'відписатися',
]

const MAIL_SETTINGS =
  /\b(?:e-?mail|notification|newsletter|subscription|mailing|communication)s?\s+(?:preferences|settings)\b|preferencje\s+e-?mail|ustawienia\s+(?:powiadomień|e-?mail)|настройки\s+(?:рассылки|уведомлений|почты)/u

const linkWords = (label: string): string => label.toLowerCase().replace(/\s+/g, ' ').trim()

const saysUnsubscribe = (label: string): boolean => {
  const words = linkWords(label)
  return words.length <= 80 && UNSUBSCRIBE_WORDS.some((word) => words.includes(word))
}

const saysMailSettings = (label: string): boolean => {
  const words = linkWords(label)
  return words.length <= 80 && MAIL_SETTINGS.test(words)
}

const webPage = (href: string): string | null => {
  const url = URL.parse(href)
  return url && (url.protocol === 'https:' || url.protocol === 'http:') && url.username === '' && url.password === '' ? url.href : null
}

const lastLinkSaying = (body: string, says: (label: string) => boolean): string | null => {
  const found = segments(body).findLast((segment) => segment.kind === 'link' && says(segment.text))
  return found?.kind === 'link' ? webPage(found.href) : null
}

export const unsubscribeLink = (body: string): StoredUnsubscribe | null => {
  const url = lastLinkSaying(body, saysUnsubscribe) ?? lastLinkSaying(body, saysMailSettings)
  return url === null ? null : { via: 'web', url }
}

export const shownUnsubscribe = (stored: StoredUnsubscribe, body = ''): Unsubscribe => {
  if (stored.via === 'web') return { via: 'web', to: stored.url }
  const to = stored.via === 'mail' ? stored.to : new URL(stored.url).hostname
  const page = unsubscribeLink(body)
  return page?.via === 'web' ? { via: stored.via, to, page: page.url } : { via: stored.via, to }
}

export class UnsubscribeFailed extends Error {}

export const postOneClick = async (url: string): Promise<void> => {
  const checked = publicHttps(url)
  if (checked === null) throw new UnsubscribeFailed('That unsubscribe address is not one Minimail will contact.')
  let response: Response
  try {
    response = await fetch(checked, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: 'List-Unsubscribe=One-Click',
      redirect: 'manual',
      credentials: 'omit',
      referrerPolicy: 'no-referrer',
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    })
  } catch {
    throw new UnsubscribeFailed(`${new URL(checked).hostname} did not answer. Try again later.`)
  }
  await response.body?.cancel().catch(() => undefined)
  if (response.status >= 400) {
    throw new UnsubscribeFailed(`${new URL(checked).hostname} refused the unsubscribe (${response.status}).`)
  }
}
