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

const withoutWww = (host: string): string => host.toLowerCase().replace(/^www\./, '')

// Something in a link's words that reads as a web address: "paypal.com/login".
const NAMED_SITE = /\b((?:[a-z0-9-]+\.)+[a-z]{2,})\b/i

/**
 * Where a link really goes, when its words name a different site; else null.
 * This is the oldest trick in phishing, so the reader spells it out.
 *
 *   disguisedHost('paypal.com/login', 'https://paypa1.example/x')  ->  'paypa1.example'
 *   disguisedHost('Confirm', 'https://x.test/c')                   ->  null
 */
export const disguisedHost = (label: string, href: string): string | null => {
  const url = parseUrl(href)
  if (!url || (url.protocol !== 'http:' && url.protocol !== 'https:')) return null
  const real = withoutWww(url.hostname)
  // "https://bank.example@other.example/" goes to other.example: the part
  // before the @ is a user name, put there only to be mistaken for the site.
  if (url.username !== '' || url.password !== '') return real
  const named = label.match(NAMED_SITE)?.[1]
  if (!named) return null
  const claimed = withoutWww(named)
  const related = real === claimed || real.endsWith(`.${claimed}`) || claimed.endsWith(`.${real}`)
  return related ? null : real
}

/** The body with link markers removed, for previews and for the AI. */
export const plainText = (body: string): string => body.replace(MARKED, '$1')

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
