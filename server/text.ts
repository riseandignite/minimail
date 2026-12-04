// Turning raw email into plain text, and plain text back into raw email.

import { randomBytes } from 'node:crypto'
import { domainToASCII } from 'node:url'
import { encodeLink } from '../shared/links'

const ENTITIES: Readonly<Record<string, string>> = {
  nbsp: ' ',
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  rsquo: '’',
  lsquo: '‘',
  rdquo: '”',
  ldquo: '“',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  copy: '©',
  reg: '®',
  trade: '™',
  bull: '•',
  middot: '·',
  euro: '€',
  pound: '£',
  zwnj: '',
  zwj: '',
  shy: '',
}

// Mail is written by strangers, so nothing here may throw or run slowly on
// odd input: a single message that did either would block the whole inbox.

/** The most HTML or text read from one message, and the most text kept. */
const MAX_INPUT = 2_000_000
const MAX_OUTPUT = 100_000

const codePoint = (value: number): string =>
  Number.isInteger(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : ' '

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z]{1,10});/gi, (whole, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) return codePoint(parseInt(name.slice(2), 16))
    if (name.startsWith('#')) return codePoint(parseInt(name.slice(1), 10))
    // Object.hasOwn, so that a name like "constructor" finds nothing.
    const key = name.toLowerCase()
    return Object.hasOwn(ENTITIES, key) ? (ENTITIES[key] ?? whole) : whole
  })

/**
 * A regular-expression character class from code point ranges. The characters
 * below are invisible, so they are written as numbers: a source file with the
 * characters themselves in it could not be read or reviewed.
 */
const charClass = (ranges: readonly (readonly [number, number?])[]): string =>
  `[${ranges
    .map(([from, to]) => {
      const hex = (code: number): string => `\\u{${code.toString(16)}}`
      return to === undefined ? hex(from) : `${hex(from)}-${hex(to)}`
    })
    .join('')}]`

// Control characters have no place in mail text. Three of them are the link
// markers of shared/links.ts, which a message must not be able to write itself.
const CONTROL = new RegExp(charClass([[0x00, 0x08], [0x0b, 0x1f], [0x7f]]), 'gu')

// Characters that take up no space on screen. Marketing mail pads previews
// with them; direction overrides disguise names (an "exe.fdp" file can be made
// to read "fdp.exe"); and the tag and variation-selector ranges can carry a
// whole hidden message that a person cannot see but a language model reads
// perfectly well. What Claude is shown must be exactly what you are shown, so
// all of them go.
const INVISIBLE = new RegExp(
  charClass([
    [0x00ad], // soft hyphen
    [0x034f], // combining grapheme joiner
    [0x061c], // Arabic letter mark
    [0x115f, 0x1160], // Hangul fillers
    [0x17b4, 0x17b5], // Khmer inherent vowels, drawn as nothing
    [0x180b, 0x180f], // Mongolian variation selectors
    [0x200b, 0x200f], // zero-width spaces and joiners, direction marks
    [0x202a, 0x202e], // direction embeddings and overrides
    [0x2060, 0x206f], // word joiner, invisible operators, direction isolates
    [0x3164], // Hangul filler
    [0xfe00, 0xfe0e], // variation selectors (not FE0F: emoji need it)
    [0xfeff], // byte order mark
    [0xffa0], // halfwidth Hangul filler
    [0xe0000, 0xe0fff], // tag characters and more variation selectors
  ]),
  'gu',
)

const SPACES = new RegExp(`${charClass([[0x20], [0x09], [0xa0]])}+`, 'gu')

const clip = (text: string): string =>
  text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n\n(The rest of this message is too long to show.)` : text

const tidy = (text: string): string =>
  clip(
    text
      .replace(INVISIBLE, '')
      .split('\n')
      .map((line) => line.replace(SPACES, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  )

/** A header value (name, subject, file name) made safe to show on one line. */
export const displayText = (value: string, max = 500): string =>
  value.replace(CONTROL, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim().slice(0, max)

const SKIPPED = ['style', 'script', 'head', 'title', 'svg'] as const
const CLOSING: ReadonlyMap<string, RegExp> = new Map(
  SKIPPED.map((name) => [name, new RegExp(`</${name}\\s*>`, 'gi')]),
)
const BREAK_AFTER = new Set(['p', 'div', 'tr', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'table', 'blockquote', 'ul', 'ol'])
const BREAK_BEFORE = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])

const hrefOf = (tag: string): string => {
  const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag)
  return decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '').replace(CONTROL, '')
}

const startsQuote = (name: string, tag: string): boolean =>
  ((name === 'div' || name === 'blockquote') && tag.toLowerCase().includes('gmail_quote')) ||
  (name === 'blockquote' && /\btype\s*=\s*["']?cite/i.test(tag))

/**
 * HTML email as readable plain text. Layout, images and styling are dropped;
 * links keep their address (see shared/links.ts). `dropQuoted` also drops the
 * copy of earlier messages that a reply carries.
 *
 *   htmlToText('<p>Hi <a href="https://x.test">there</a></p>')
 *   // 'Hi \u0001there\u0002https://x.test\u0003'
 *
 * This reads the HTML once from left to right, so the time it takes grows in
 * step with the size of the message however the message is built.
 */
export const htmlToText = (html: string, dropQuoted = false): string => {
  const source = html.slice(0, MAX_INPUT).replace(/[\r\n\t]+/g, ' ')
  const pieces: string[] = []
  // The link being read: its address, and where its label starts in `pieces`.
  let link: { href: string; from: number } | null = null
  // Closing tags already searched for and not found, so they are not searched for twice.
  const missing = new Set<string>()

  const closeLink = (): void => {
    if (!link) return
    const label = pieces.splice(link.from).join('').replace(/\s+/g, ' ').trim()
    pieces.push(encodeLink(label, link.href))
    link = null
  }

  let at = 0
  while (at < source.length) {
    const open = source.indexOf('<', at)
    const textEnd = open === -1 ? source.length : open
    if (textEnd > at) pieces.push(decodeEntities(source.slice(at, textEnd)).replace(CONTROL, ''))
    if (open === -1) break

    // A "<" that does not start a tag is ordinary text: "1 < 2".
    if (!/[a-zA-Z/!?]/.test(source[open + 1] ?? '')) {
      pieces.push('<')
      at = open + 1
      continue
    }

    if (source.startsWith('<!--', open) && !missing.has('-->')) {
      const end = source.indexOf('-->', open + 4)
      if (end !== -1) {
        at = end + 3
        continue
      }
      missing.add('-->')
    }

    const close = source.indexOf('>', open + 1)
    if (close === -1) break // An unfinished tag at the very end.
    const tag = source.slice(open + 1, close)
    at = close + 1

    const parsed = /^(\/?)([a-zA-Z][a-zA-Z0-9]*)/.exec(tag)
    if (!parsed) continue
    const closing = parsed[1] === '/'
    const name = (parsed[2] ?? '').toLowerCase()

    if (closing) {
      if (name === 'a') closeLink()
      else if (BREAK_AFTER.has(name)) pieces.push('\n')
      else if (name === 'td' || name === 'th') pieces.push(' ')
      continue
    }

    if (dropQuoted && startsQuote(name, tag)) break

    const closer = CLOSING.get(name)
    if (closer && !missing.has(name)) {
      closer.lastIndex = at
      if (closer.test(source)) {
        at = closer.lastIndex
        continue
      }
      missing.add(name)
    }

    if (name === 'a') {
      closeLink()
      link = { href: hrefOf(tag), from: pieces.length }
    } else if (name === 'br') pieces.push('\n')
    else if (BREAK_BEFORE.has(name)) pieces.push('\n')
    else if (name === 'li') pieces.push('- ')
  }
  closeLink()
  return tidy(pieces.join(''))
}

/**
 * A stranger's page with its <meta> tags taken out, so it brings no rules of
 * its own (go somewhere else at once, another encoding). Read once from left
 * to right, like htmlToText: a page of "<meta" with no ">" costs no more than
 * any other. A tag left unfinished at the end goes with all that follows it,
 * or whatever is written after the page would finish it.
 *
 *   withoutMeta('<meta http-equiv="refresh" content="0"><p>Hi</p>')  ->  '<p>Hi</p>'
 *   withoutMeta('<p>Hi</p><meta http-equiv=refresh content=0')       ->  '<p>Hi</p>'
 */
export const withoutMeta = (html: string): string => {
  const opening = /<meta\b/gi
  const kept: string[] = []
  let at = 0
  for (let found = opening.exec(html); found !== null; found = opening.exec(html)) {
    kept.push(html.slice(at, found.index))
    const end = html.indexOf('>', opening.lastIndex)
    if (end === -1) return kept.join('')
    at = end + 1
    opening.lastIndex = at
  }
  kept.push(html.slice(at))
  return kept.join('')
}

// Every way a line can end, Unicode's own included: a model reads those as line ends too.
const LINE_ENDS = new RegExp(`\\n|${charClass([[0x85], [0x2028, 0x2029]])}`, 'u')

/**
 * Mail text as a model or an agent is given it: every line behind a "|".
 * Around the text Minimail writes lines of its own ("From:", "Sent by: you",
 * a divider between messages). Quoted, no line a sender writes can pass for
 * one of those.
 *
 *   quoted('Hi\n\n---\nSent by: you')  ->  '| Hi\n|\n| ---\n| Sent by: you'
 */
export const quoted = (text: string): string =>
  text.split(LINE_ENDS).map((line) => (line === '' ? '|' : `| ${line}`)).join('\n')

/** Remove the copy of earlier messages that mail programs append to a reply. */
export const stripQuoted = (text: string): string => {
  const lines = text.slice(0, MAX_INPUT).replace(/\r\n/g, '\n').replace(CONTROL, '').split('\n')
  const trimmed = lines.map((line) => line.trim())

  // "On Tue, Maya wrote:" only starts a quote when quoted lines (">") follow it.
  // Both lookups below are prepared once, so each line is then checked in one step.
  const lastQuoted = lines.findLastIndex((line) => line.startsWith('>'))
  const nextFilled = new Array<number>(lines.length + 1).fill(lines.length)
  for (let index = lines.length - 1; index >= 0; index--) {
    nextFilled[index] = trimmed[index] !== '' ? index : (nextFilled[index + 1] ?? lines.length)
  }

  const isHeader = (index: number): boolean => {
    const line = trimmed[index] ?? ''
    if (!line.startsWith('On') || line.length > 500) return false
    return /^On\b.+\bwrote:$/.test(line) || (/^On\b.+/.test(line) && (trimmed[index + 1] ?? '').endsWith('wrote:'))
  }

  const start = lines.findIndex((_line, index) => {
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(trimmed[index] ?? '')) return true
    // Quoted lines must come after the first filled line that follows the header.
    return isHeader(index) && lastQuoted > (nextFilled[index + 1] ?? lines.length)
  })
  const kept = start === -1 ? lines : lines.slice(0, start)
  while (kept.length > 0 && /^(>.*|\s*)$/.test(kept[kept.length - 1] ?? '')) kept.pop()
  return tidy(kept.join('\n'))
}

export const cleanPlain = (text: string): string =>
  tidy(text.slice(0, MAX_INPUT).replace(/\r\n/g, '\n').replace(CONTROL, ''))

/** Decode RFC 2047 words such as =?UTF-8?B?0J/RgNC40LLQtdGC?= in a header. */
export const decodeHeader = (value: string): string =>
  value
    .replace(/(\?=)\s+(=\?)/g, '$1$2')
    .replace(/=\?([^?]+)\?([bq])\?([^?]*)\?=/gi, (whole, charset: string, kind: string, data: string) => {
      try {
        const bytes =
          kind.toLowerCase() === 'b'
            ? Buffer.from(data, 'base64')
            : Buffer.from(
                data.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_m, hex: string) =>
                  String.fromCharCode(parseInt(hex, 16)),
                ),
                'latin1',
              )
        return new TextDecoder(charset).decode(bytes)
      } catch {
        return whole
      }
    })

export interface Address {
  /** What to show for the sender. For a header that could not be parsed, the whole header. */
  readonly name: string
  /** The address, or '' when the header did not hold exactly one plain address. */
  readonly email: string
}

/**
 * An address with a lookalike domain shown for what it is. Letters from other
 * alphabets can imitate Latin ones (a Cyrillic "a" in "apple.com"), so a domain
 * that is not plain ASCII is shown in its encoded form: "xn--pple-43d.com".
 */
const honestDomain = (email: string): string => {
  const at = email.lastIndexOf('@')
  if (at === -1 || /^[\x20-\x7e]*$/.test(email)) return email
  const ascii = domainToASCII(email.slice(at + 1))
  return ascii === '' ? email : `${email.slice(0, at + 1)}${ascii}`
}

/**
 * Split a header holding several addresses at its top-level commas: commas
 * inside quotes, angle brackets or comments do not count.
 *
 *   splitAddresses('"Chen, Maya" <m@x.test>, j@y.test')  ->  ['"Chen, Maya" <m@x.test>', ' j@y.test']
 */
const splitAddresses = (raw: string): string[] => {
  const parts: string[] = []
  let from = 0
  let quoted = false
  let depth = 0
  for (let index = 0; index < raw.length; index++) {
    const char = raw[index]
    if (char === '\\') index++
    else if (char === '"') quoted = !quoted
    else if (quoted) continue
    else if (char === '<' || char === '(') depth++
    else if ((char === '>' || char === ')') && depth > 0) depth--
    else if (char === ',' && depth === 0) {
      parts.push(raw.slice(from, index))
      from = index + 1
    }
  }
  parts.push(raw.slice(from))
  return parts.filter((part) => part.trim() !== '')
}

const NAME_MAX = 100

/**
 * 'Maya Chen <maya@x.test>' -> { name: 'Maya Chen', email: 'maya@x.test' }
 *
 * The address is found in the header as it was sent, before any encoded words
 * (=?UTF-8?B?...?=) are decoded. Decoding first would let a sender hide a made-up
 * "<ceo@bank.test>" inside an encoded word and have it shown as the address.
 * Anything that is not a plain "name <address>" or a bare address is shown whole,
 * as one name with no address, so nothing in it is taken on trust.
 */
export const parseAddress = (raw: string): Address => {
  const value = raw.slice(0, 2000).trim()
  const hasEncoded = (text: string): boolean => text.includes('=?')
  const angled = /^([^<>]*)<([^<>\s]+@[^<>\s]+)>$/.exec(value)
  if (angled && /^[^\s<>()",;:@]+@[^\s<>()",;:@]+$/u.test(angled[2] ?? '') && !hasEncoded(angled[2] ?? '')) {
    const email = honestDomain(displayText(angled[2] ?? ''))
    const name = displayText(decodeHeader(angled[1] ?? ''), NAME_MAX).replace(/^"(.*)"$/, '$1').trim()
    return { name: name || email, email }
  }
  if (/^[^\s<>()",;:@]+@[^\s<>()",;:@]+$/.test(value) && !hasEncoded(value)) {
    const email = honestDomain(displayText(value))
    return { name: email, email }
  }
  // A sender is never shown as nothing at all.
  return { name: displayText(decodeHeader(value), NAME_MAX * 2) || '(no sender)', email: '' }
}

/**
 * An attachment's name for display. A long name keeps both ends, because the
 * end is where ".pdf" turns out to be ".pdf.exe".
 */
export const fileName = (raw: string): string => {
  const name = displayText(raw, 5000)
  return name.length <= 120 ? name : `${name.slice(0, 80)} ... ${name.slice(-30)}`
}

/**
 * An attachment's name to save it under. Unlike fileName it is never shortened
 * in the middle, but it loses what a file system would read as a folder, and
 * anything that would hide the file ("..", a leading dot).
 *
 *   savedName('../../.ssh/config')  ->  'ssh_config'
 */
export const savedName = (raw: string): string => {
  const name = displayText(raw, 5000)
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^[._\s]+/, '')
  // Keep the end, where the extension is, if the name must be cut.
  const kept = name.length <= 200 ? name : `${name.slice(0, 150)}${name.slice(-50)}`
  return kept === '' ? 'attachment' : kept
}

/** Every address in a To, Cc or Reply-To header. */
export const parseAddresses = (raw: string): Address[] => splitAddresses(raw.slice(0, 20_000)).map(parseAddress)

/**
 * Addresses typed into To, Cc or Bcc, as one header value of plain addresses.
 * Throws, naming the field, when any entry is not one plain address: mail is
 * only sent to addresses that can be shown exactly as they will be used.
 *
 *   recipients('a@x.test, Maya <m@y.test>', 'To')  ->  'a@x.test, m@y.test'
 *   recipients('a@x.test; b@y.test', 'Cc')          ->  throws
 */
export const recipients = (raw: string, field: string): string => {
  if (raw.length > 20_000) throw new Error(`${field} is too long.`)
  const parsed = parseAddresses(raw)
  const unreadable = parsed.find((address) => address.email === '')
  if (unreadable) throw new Error(`${field} holds something that is not an address: ${unreadable.name}`)
  if (parsed.length > 100) throw new Error(`${field} holds more than 100 addresses.`)
  return parsed.map((address) => address.email).join(', ')
}

const isAscii = (text: string): boolean => /^[\x20-\x7e]*$/.test(text)

const encodeHeader = (text: string): string =>
  isAscii(text) ? text : `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`

// A header value must stay on one line, or it could smuggle in extra headers.
// Control characters and Unicode's own line breaks go too: some mail servers
// treat those as line ends even though the standard does not.
const LINE_BREAKS = new RegExp(`${charClass([[0x00, 0x1f], [0x7f], [0x85], [0x2028, 0x2029]])}+`, 'gu')
const oneLine = (text: string): string => text.replace(LINE_BREAKS, ' ').trim()

/**
 * Message ids taken from someone else's mail, for the In-Reply-To and
 * References headers of a reply. Only things shaped like ids are kept.
 *
 *   messageIds('Bcc: x@y.test <a@b.test> junk <c@d.test>')  ->  '<a@b.test> <c@d.test>'
 */
export const messageIds = (value: string): string =>
  (value.slice(0, 20_000).match(/<[^<>\s]{1,250}>/g) ?? []).slice(-30).join(' ')

export interface Outgoing {
  readonly from: string
  readonly files?: readonly { readonly name: string; readonly type: string; readonly data: Uint8Array }[]
  readonly to: string
  readonly cc?: string
  readonly bcc?: string
  readonly subject: string
  readonly body: string
  readonly inReplyTo?: string
  readonly references?: string
}

/** Bytes as base64 in lines of 76, as mail wants. */
const base64Lines = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('base64').replace(/(.{76})/g, '$1\r\n')

/**
 * The name parameters of an attached file. Plain ASCII names are written as
 * they are; any other name is written twice, as RFC 2231 says and as older
 * programs (Outlook among them) still expect.
 */
const fileParameter = (parameter: 'name' | 'filename', name: string): string => {
  const clean = oneLine(name).replace(/["\\]/g, '_')
  if (isAscii(clean)) return `${parameter}="${clean}"`
  const percent = encodeURIComponent(clean).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${parameter}="${encodeHeader(clean)}"; ${parameter}*=UTF-8''${percent}`
}

// A media type the way a header needs it: "type/subtype" and nothing after.
const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i

/** A media type safe to write into a header; anything else is sent as plain bytes. */
export const mediaType = (type: string): string => (MEDIA_TYPE.test(type) ? type.toLowerCase() : 'application/octet-stream')

/**
 * A complete email as bytes: plain text, and with files a multipart/mixed
 * message whose first part is that text.
 */
export const buildMessage = (mail: Outgoing): Buffer => {
  const text = Buffer.from(mail.body.replace(/\r?\n/g, '\r\n'), 'utf8')
  const files = mail.files ?? []
  // Only base64 lines follow, which can never hold a "-", so the boundary cannot appear in a part.
  const boundary = `minimail-${randomBytes(12).toString('hex')}`
  const content =
    files.length === 0
      ? ['Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64']
      : [`Content-Type: multipart/mixed; boundary="${boundary}"`]
  const headers = [
    `From: ${oneLine(mail.from)}`,
    `To: ${oneLine(mail.to)}`,
    ...(mail.cc ? [`Cc: ${oneLine(mail.cc)}`] : []),
    // Gmail sends to these and takes the header out of every copy it delivers.
    ...(mail.bcc ? [`Bcc: ${oneLine(mail.bcc)}`] : []),
    `Subject: ${encodeHeader(oneLine(mail.subject))}`,
    ...(mail.inReplyTo ? [`In-Reply-To: ${oneLine(mail.inReplyTo)}`] : []),
    ...(mail.references ? [`References: ${oneLine(mail.references)}`] : []),
    'MIME-Version: 1.0',
    ...content,
  ]
  if (files.length === 0) return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${base64Lines(text)}`, 'utf8')
  const parts = [
    ['Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64', '', base64Lines(text)],
    ...files.map((file) => [
      `Content-Type: ${mediaType(file.type)}; ${fileParameter('name', file.name)}`,
      `Content-Disposition: attachment; ${fileParameter('filename', file.name)}`,
      'Content-Transfer-Encoding: base64',
      '',
      base64Lines(file.data),
    ]),
  ]
  const body = parts.map((part) => `--${boundary}\r\n${part.join('\r\n')}\r\n`).join('') + `--${boundary}--\r\n`
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}`, 'utf8')
}

/** A complete email, encoded the way Gmail's send endpoint wants it. */
export const buildRaw = (mail: Outgoing): string => buildMessage(mail).toString('base64url')
