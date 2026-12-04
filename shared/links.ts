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

const safeHref = (href: string): boolean => /^(https?:|mailto:)/i.test(href.trim())

export const encodeLink = (label: string, href: string): string =>
  safeHref(href) && label.trim() !== '' ? `${START}${label}${MIDDLE}${href.trim()}${END}` : label

const parseUrl = (href: string): URL | null => {
  try {
    return new URL(href.trim())
  } catch {
    return null
  }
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
  const named = label.match(NAMED_SITE)?.[1]
  if (!named) return null
  const real = withoutWww(url.hostname)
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
    const href = match[0].replace(/[.,;:!?]+$/, '')
    if (match.index > position) segments.push({ kind: 'text', text: text.slice(position, match.index) })
    segments.push({ kind: 'link', text: href, href })
    position = match.index + href.length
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
    const [, text = '', href = ''] = match
    result.push(safeHref(href) ? { kind: 'link', text, href } : { kind: 'text', text })
    position = match.index + match[0].length
  }
  result.push(...linkifyBare(body.slice(position)))
  return result
}
