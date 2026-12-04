// Message bodies are plain text. A link that came from an HTML email keeps its
// address by being written as  \u0001label\u0002address\u0003  inside the text.
//
//   encodeLink('Confirm', 'https://x.test/c')  ->  '\u0001Confirm\u0002https://x.test/c\u0003'
//   plainText('Hi \u0001Confirm\u0002https://x.test/c\u0003')  ->  'Hi Confirm'

const START = '\u0001'
const MIDDLE = '\u0002'
const END = '\u0003'

const MARKED = /\u0001([^\u0002\u0003]*)\u0002([^\u0003]*)\u0003/g
const BARE_URL = /https?:\/\/[^\s<>"')\]]+/g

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

/**
 * True for addresses that mean "this computer". No honest email links there,
 * and Minimail itself lives there: a link to its own address would arrive as a
 * request from its own page, past the checks that stop other sites.
 */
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

/**
 * The address a link from an email is allowed to open, or null for none.
 *
 * Only web pages and mailto: pass; everything else (file:, smb:, app schemes)
 * has been used to make mail programs open files or leak passwords. The
 * address is rewritten the way the browser will read it, so what is shown on
 * hover is what opens. A mailto: link keeps its recipient, subject and body
 * and loses the rest: "attach=" has been used to make mail programs attach
 * private files, and "bcc=" to copy a stranger in.
 *
 *   cleanHref('HTTPS://X.test/a b')                           ->  'https://x.test/a%20b'
 *   cleanHref('mailto:a@x.test?subject=Hi&attach=~/.ssh/id')  ->  'mailto:a@x.test?subject=Hi'
 *   cleanHref('file:///etc/passwd')                           ->  null
 */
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

export const disguisedHost = (label: string, href: string): string | null => {
  const url = parseUrl(href)
  if (!url || !['http:', 'https:'].includes(url.protocol)) return null
  const real = url.hostname.replace(/\.$/, '')
  if (url.username || url.password) return real
  for (const [name] of label.matchAll(NAMED_SITE)) {
    const token = name.replace(/^[.\u3002\uff0e\uff61]+|[.\u3002\uff0e\uff61]+$/gu, '')
    if (/[.\u3002\uff0e\uff61]/u.test(token) && parseUrl('https://' + token)?.hostname !== real) return real
  }
  return null
}

/** Preserve the same destination warning in previews and model input. */
export const plainText = (body: string): string => body.replace(MARKED, (_match, label: string, href: string) => {
  const host = disguisedHost(label, href)
  return host ? label + ' (goes to ' + host + ')' : label
})

const linkifyBare = (text: string): Segment[] => {
  const segments: Segment[] = []
  let position = 0
  for (const match of text.matchAll(BARE_URL)) {
    const shown = match[0].replace(/[.,;:!?]+$/, '')
    const href = cleanHref(shown)
    if (!href) continue
    if (match.index > position) segments.push({ kind: 'text', text: text.slice(position, match.index) })
    segments.push({ kind: 'link', text: shown, href })
    position = match.index + shown.length
  }
  if (position < text.length) segments.push({ kind: 'text', text: text.slice(position) })
  return segments
}

/** Split a body into text and links, for rendering. */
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

/** Send destination evidence without sending link paths, user info or tracking parameters. */
export const modelText = (body: string): string => segments(body).map((segment) => {
  if (segment.kind === 'text') return publicLinkText(segment.text)
  const label = publicLinkText(segment.text)
  const warning = disguisedHost(segment.text, segment.href)
  const url = parseUrl(segment.href)
  if (!url || !['https:', 'http:'].includes(url.protocol)) return label
  const mentionsHost = [...label.matchAll(NAMED_SITE)].some(([name]) =>
    name.includes('.') && parseUrl('https://' + name)?.hostname === url.hostname)
  return warning || !mentionsHost ? label + ' (goes to ' + url.hostname + ')' : label
}).join('')
