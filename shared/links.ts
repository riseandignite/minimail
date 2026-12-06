const START = '\u0001'
const MIDDLE = '\u0002'
const END = '\u0003'

const MARKED = /\u0001([^\u0002\u0003]*)\u0002([^\u0003]*)\u0003/g
const BARE_URL = /https?:\/\/[^\s<>"'\]]+/g

export type Segment =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'link'; readonly text: string; readonly href: string }

const parseUrl = (href: string): URL | null => {
  try {
    return new URL(href.trim())
  } catch {
    return null
  }
}

const MAX_HREF = 4000

const isThisComputer = (hostname: string): boolean => {
  const host = hostname.toLowerCase().replace(/\.$/, '')
  return (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host === '0.0.0.0' ||
    host === '[::1]' ||
    host === '[::]' ||
    /^127\.\d+\.\d+\.\d+$/.test(host) ||
    host.startsWith('[::ffff:')
  )
}

export const cleanHref = (href: string): string | null => {
  if (href.length > MAX_HREF) return null
  const url = parseUrl(href)
  if (!url) return null
  if (url.protocol === 'http:' || url.protocol === 'https:') return isThisComputer(url.hostname) ? null : url.href
  if (url.protocol !== 'mailto:') return null
  const kept = ['subject', 'body'].flatMap((name) => {
    const value = url.searchParams.get(name)
    return value ? [`${name}=${encodeURIComponent(value.slice(0, 1000))}`] : []
  })
  return `mailto:${url.pathname}${kept.length > 0 ? `?${kept.join('&')}` : ''}`
}

export const encodeLink = (label: string, href: string): string => {
  const clean = cleanHref(href)
  return clean && label.trim() !== '' ? `${START}${label}${MIDDLE}${clean}${END}` : label
}

const NAMED_SITE = /[\p{L}\p{M}\p{N}.\u3002\uff0e\uff61-]+/gu
const DOT = /[.\u3002\uff0e\uff61]/u
const EDGE_DOTS = /^[.\u3002\uff0e\uff61]+|[.\u3002\uff0e\uff61]+$/gu
const WORD_ENDING = /^(?:\p{L}[\p{L}\p{M}\p{N}-]+|xn--[a-z\d-]+)$/iu
const ADDRESS_PART = /^(?:0x[\da-f]+|\d+)$/i

const looksLikeSite = (token: string): boolean => {
  const parts = token.split(DOT)
  if (parts.length < 2) return false
  return WORD_ENDING.test(parts.at(-1) ?? '') || (parts.length === 4 && parts.every((part) => ADDRESS_PART.test(part)))
}

const sameSite = (host: string): string => host.replace(/\.$/, '').replace(/^www\./, '')

const namedSites = (label: string): (string | null)[] =>
  [...label.matchAll(NAMED_SITE)]
    .map(([name]) => name.replace(EDGE_DOTS, ''))
    .filter(looksLikeSite)
    .map((token) => {
      const host = parseUrl('https://' + token)?.hostname
      return host ? sameSite(host) : null
    })

export const disguisedHost = (label: string, href: string): string | null => {
  const url = parseUrl(href)
  if (!url || !['http:', 'https:'].includes(url.protocol)) return null
  const real = url.hostname.replace(/\.$/, '')
  if (url.username || url.password) return real
  return namedSites(label).some((site) => site !== sameSite(real)) ? real : null
}

export const plainText = (body: string): string => body.replace(MARKED, (_match, label: string, href: string) => {
  const host = disguisedHost(label, href)
  return host ? label + ' (goes to ' + host + ')' : label
})

export const forwardText = (body: string): string =>
  body.replace(MARKED, (_match, label: string, href: string) => (label.trim() === href ? href : `${label} <${href}>`))

const TRAILING_PUNCTUATION = '.,;:!?'

const count = (text: string, char: string): number => text.split(char).length - 1

const withoutTrailing = (url: string): string => {
  let end = url.length
  let unclosed = count(url, '(') - count(url, ')')
  while (end > 0) {
    const last = url[end - 1] ?? ''
    if (last === ')' && unclosed < 0) unclosed += 1
    else if (!TRAILING_PUNCTUATION.includes(last)) break
    end -= 1
  }
  return url.slice(0, end)
}

const linkifyBare = (text: string): Segment[] => {
  const segments: Segment[] = []
  let position = 0
  for (const match of text.matchAll(BARE_URL)) {
    const shown = withoutTrailing(match[0])
    const href = cleanHref(shown)
    if (!href) continue
    if (match.index > position) segments.push({ kind: 'text', text: text.slice(position, match.index) })
    segments.push({ kind: 'link', text: shown, href })
    position = match.index + shown.length
  }
  if (position < text.length) segments.push({ kind: 'text', text: text.slice(position) })
  return segments
}

export const segments = (body: string): Segment[] => {
  const result: Segment[] = []
  let position = 0
  for (const match of body.matchAll(MARKED)) {
    result.push(...linkifyBare(body.slice(position, match.index)))
    const [, text = '', marked = ''] = match
    const href = cleanHref(marked)
    result.push(href ? { kind: 'link', text, href } : { kind: 'text', text })
    position = match.index + match[0].length
  }
  result.push(...linkifyBare(body.slice(position)))
  return result
}

const publicLinkText = (text: string): string =>
  text.replace(/[^\s<>"']+/gu, (word) => {
    if (!/[/?#]/.test(word)) return word
    const hasScheme = /^https?:\/\//i.test(word)
    if (!hasScheme && !/^[\p{L}\p{N}.-]+\.[\p{L}\p{N}-]+[/?#]/u.test(word)) return word
    return parseUrl(hasScheme ? word : 'https://' + word)?.hostname || word
  })

export const modelText = (body: string): string => segments(body).map((segment) => {
  if (segment.kind === 'text') return publicLinkText(segment.text)
  const label = publicLinkText(segment.text)
  const warning = disguisedHost(segment.text, segment.href)
  const url = parseUrl(segment.href)
  if (!url || !['https:', 'http:'].includes(url.protocol)) return label
  const mentionsHost = namedSites(label).includes(sameSite(url.hostname))
  return warning || !mentionsHost ? label + ' (goes to ' + url.hostname + ')' : label
}).join('')
