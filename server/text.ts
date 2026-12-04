// Turning raw email into plain text, and plain text back into raw email.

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
const MAX_OUTPUT = 200_000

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

// Control characters have no place in mail text. Three of them are the link
// markers of shared/links.ts, which a message must not be able to write itself.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f]/g

// Zero-width and filler characters that marketing mail pads its previews with,
// and the direction overrides used to disguise names ("invoice‮fdp.exe").
const INVISIBLE = /[­͏​-‏‪-‮⁠-⁩﻿]/g

const clip = (text: string): string =>
  text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n\n(The rest of this message is too long to show.)` : text

const tidy = (text: string): string =>
  clip(
    text
      .replace(INVISIBLE, '')
      .split('\n')
      .map((line) => line.replace(/[ \t ]+/g, ' ').trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim(),
  )

/** A header value (name, subject, file name) made safe to show on one line. */
export const displayText = (value: string): string =>
  value.replace(CONTROL, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim().slice(0, 500)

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
  readonly name: string
  readonly email: string
}

/** 'Maya Chen <maya@x.test>' -> { name: 'Maya Chen', email: 'maya@x.test' } */
export const parseAddress = (raw: string): Address => {
  const value = displayText(decodeHeader(raw.slice(0, 2000)))
  const match = value.match(/^([^<]*)<([^<>]+)>$/)
  if (!match) return { name: value, email: value }
  const [, name = '', email = ''] = match
  const cleaned = name.trim().replace(/^"(.*)"$/, '$1').trim()
  return { name: cleaned || email.trim(), email: email.trim() }
}

const isAscii = (text: string): boolean => /^[\x20-\x7e]*$/.test(text)

const encodeHeader = (text: string): string =>
  isAscii(text) ? text : `=?UTF-8?B?${Buffer.from(text, 'utf8').toString('base64')}?=`

// A header value must stay on one line, or it could smuggle in extra headers.
const oneLine = (text: string): string => text.replace(/[\r\n]+/g, ' ').trim()

export interface Outgoing {
  readonly from: string
  readonly to: string
  readonly subject: string
  readonly body: string
  readonly inReplyTo?: string
  readonly references?: string
}

/** A complete plain-text email, encoded the way Gmail's send endpoint wants it. */
export const buildRaw = (mail: Outgoing): string => {
  const headers = [
    `From: ${oneLine(mail.from)}`,
    `To: ${oneLine(mail.to)}`,
    `Subject: ${encodeHeader(oneLine(mail.subject))}`,
    ...(mail.inReplyTo ? [`In-Reply-To: ${oneLine(mail.inReplyTo)}`] : []),
    ...(mail.references ? [`References: ${oneLine(mail.references)}`] : []),
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset="UTF-8"',
    'Content-Transfer-Encoding: base64',
  ]
  const body = Buffer.from(mail.body.replace(/\r?\n/g, '\r\n'), 'utf8')
    .toString('base64')
    .replace(/(.{76})/g, '$1\r\n')
  return Buffer.from(`${headers.join('\r\n')}\r\n\r\n${body}`, 'utf8').toString('base64url')
}
