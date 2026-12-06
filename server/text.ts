import { randomBytes } from 'node:crypto'
import { domainToASCII } from 'node:url'
import { encodeLink } from '../shared/links'

const LATIN_1 =
  'nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest ' +
  'Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig ' +
  'agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml'

const GREEK_CAPITALS = 'Alpha Beta Gamma Delta Epsilon Zeta Eta Theta Iota Kappa Lambda Mu Nu Xi Omicron Pi Rho _ Sigma Tau Upsilon Phi Chi Psi Omega'

const GREEK_SMALL = 'alpha beta gamma delta epsilon zeta eta theta iota kappa lambda mu nu xi omicron pi rho sigmaf sigma tau upsilon phi chi psi omega'

const SYMBOLS: Readonly<Record<string, number>> = {
  quot: 34, amp: 38, apos: 39, lt: 60, gt: 62,
  OElig: 338, oelig: 339, Scaron: 352, scaron: 353, Yuml: 376, fnof: 402, circ: 710, tilde: 732,
  thetasym: 977, upsih: 978, piv: 982,
  ensp: 8194, emsp: 8195, thinsp: 8201, zwnj: 8204, zwj: 8205, lrm: 8206, rlm: 8207,
  ndash: 8211, mdash: 8212, lsquo: 8216, rsquo: 8217, sbquo: 8218, ldquo: 8220, rdquo: 8221, bdquo: 8222,
  dagger: 8224, Dagger: 8225, bull: 8226, hellip: 8230, permil: 8240, prime: 8242, Prime: 8243,
  lsaquo: 8249, rsaquo: 8250, oline: 8254, frasl: 8260, euro: 8364,
  image: 8465, weierp: 8472, real: 8476, trade: 8482, alefsym: 8501,
  larr: 8592, uarr: 8593, rarr: 8594, darr: 8595, harr: 8596, crarr: 8629,
  lArr: 8656, uArr: 8657, rArr: 8658, dArr: 8659, hArr: 8660,
  forall: 8704, part: 8706, exist: 8707, empty: 8709, nabla: 8711, isin: 8712, notin: 8713, ni: 8715,
  prod: 8719, sum: 8721, minus: 8722, lowast: 8727, radic: 8730, prop: 8733, infin: 8734, ang: 8736,
  and: 8743, or: 8744, cap: 8745, cup: 8746, int: 8747, there4: 8756, sim: 8764, cong: 8773, asymp: 8776,
  ne: 8800, equiv: 8801, le: 8804, ge: 8805, sub: 8834, sup: 8835, nsub: 8836, sube: 8838, supe: 8839,
  oplus: 8853, otimes: 8855, perp: 8869, sdot: 8901, lceil: 8968, rceil: 8969, lfloor: 8970, rfloor: 8971,
  lang: 9001, rang: 9002, loz: 9674, spades: 9824, clubs: 9827, hearts: 9829, diams: 9830,
}

const UNSEEN = ['shy', 'zwnj', 'zwj', 'lrm', 'rlm'] as const
const PLAIN_SPACES = ['nbsp', 'ensp', 'emsp', 'thinsp'] as const

const numbered = (names: string, first: number): [string, string][] =>
  names
    .split(' ')
    .map((name, index): [string, string] => [name, String.fromCodePoint(first + index)])
    .filter(([name]) => name !== '_')

const ENTITIES: ReadonlyMap<string, string> = new Map([
  ...numbered(LATIN_1, 0xa0),
  ...numbered(GREEK_CAPITALS, 0x391),
  ...numbered(GREEK_SMALL, 0x3b1),
  ...Object.entries(SYMBOLS).map(([name, code]): [string, string] => [name, String.fromCodePoint(code)]),
  ...UNSEEN.map((name): [string, string] => [name, '']),
  ...PLAIN_SPACES.map((name): [string, string] => [name, ' ']),
])

const namedEntity = (name: string): string | undefined => ENTITIES.get(name) ?? ENTITIES.get(name.toLowerCase())

const MAX_INPUT = 2_000_000
const MAX_OUTPUT = 100_000

const codePoint = (value: number): string =>
  Number.isInteger(value) && value > 0 && value <= 0x10ffff ? String.fromCodePoint(value) : ' '

const decodeEntities = (text: string): string =>
  text.replace(/&(#x[0-9a-f]{1,8}|#\d{1,8}|[a-z][a-z0-9]{0,9});/gi, (whole, name: string) => {
    if (name.startsWith('#x') || name.startsWith('#X')) return codePoint(parseInt(name.slice(2), 16))
    if (name.startsWith('#')) return codePoint(parseInt(name.slice(1), 10))
    return namedEntity(name) ?? whole
  })

const charClass = (ranges: readonly (readonly [number, number?])[]): string =>
  `[${ranges
    .map(([from, to]) => {
      const hex = (code: number): string => `\\u{${code.toString(16)}}`
      return to === undefined ? hex(from) : `${hex(from)}-${hex(to)}`
    })
    .join('')}]`

const CONTROL = new RegExp(charClass([[0x00, 0x08], [0x0b, 0x1f], [0x7f]]), 'gu')

const INVISIBLE = new RegExp(
  charClass([
    [0x00ad],
    [0x034f],
    [0x061c],
    [0x115f, 0x1160],
    [0x17b4, 0x17b5],
    [0x180b, 0x180f],
    [0x200b, 0x200f],
    [0x202a, 0x202e],
    [0x2060, 0x206f],
    [0x3164],
    [0xfe00, 0xfe0e],
    [0xfeff],
    [0xffa0],
    [0xe0000, 0xe0fff],
  ]),
  'gu',
)

const SPACES = new RegExp(`${charClass([[0x20], [0x09], [0xa0]])}+`, 'gu')
const KEPT_SPACE = '\u0004'
const KEPT_TAB = '\u0005'

const clip = (text: string): string =>
  text.length > MAX_OUTPUT ? `${text.slice(0, MAX_OUTPUT)}\n\n(The rest of this message is too long to show.)` : text

const tidyLines = (text: string, tidyLine: (line: string) => string): string =>
  clip(
    text
      .replace(INVISIBLE, '')
      .split('\n')
      .map(tidyLine)
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .replace(/^\n+|\n+$/g, ''),
  )

const tidyHtmlLine = (line: string): string =>
  line.replace(SPACES, ' ').trim().replaceAll(KEPT_SPACE, ' ').replaceAll(KEPT_TAB, '\t').trimEnd()

const tidyPlainLine = (line: string): string => line.replaceAll(' ', ' ').trimEnd()

const tidyHtml = (text: string): string => tidyLines(text, tidyHtmlLine)

const tidyPlain = (text: string): string => tidyLines(text, tidyPlainLine)

export const displayText = (value: string, max = 500): string =>
  value.replace(CONTROL, ' ').replace(INVISIBLE, '').replace(/\s+/g, ' ').trim().slice(0, max)

const SKIPPED = ['style', 'script', 'head', 'title', 'svg'] as const
const CLOSING: ReadonlyMap<string, RegExp> = new Map(
  SKIPPED.map((name) => [name, new RegExp(`</${name}\\s*>`, 'gi')]),
)
const BLOCKS = new Set([
  'address', 'article', 'aside', 'caption', 'center', 'dd', 'dl', 'dt', 'figcaption', 'figure', 'footer', 'form',
  'header', 'hr', 'li', 'main', 'nav', 'ol', 'section', 'table', 'tr', 'ul',
])
const PARAGRAPHS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6'])
const CELLS = new Set(['td', 'th'])
const FRAMES = new Set(['div', 'blockquote'])

const hrefOf = (tag: string): string => {
  const match = /\bhref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(tag)
  return decodeEntities(match?.[1] ?? match?.[2] ?? match?.[3] ?? '').replace(CONTROL, '')
}

type Role = 'quote' | 'container' | 'attribution' | 'plain'

const roleOf = (name: string, tag: string): Role => {
  const lower = tag.toLowerCase()
  if (name === 'blockquote')
    return lower.includes('gmail_quote') || /\btype\s*=\s*["']?cite/.test(lower) ? 'quote' : 'plain'
  if (lower.includes('gmail_attr') || lower.includes('moz-cite-prefix')) return 'attribution'
  return lower.includes('gmail_quote') ? 'container' : 'plain'
}

type Voice = 'writer' | 'quote' | 'attribution'

interface Span {
  readonly from: number
  readonly voice: Voice
  readonly container: number
}

interface Passage {
  readonly voice: Voice
  readonly container: number
  readonly text: string
}

const FORWARDED = /^\s*(?:-{3,}|begin forwarded message)/i

const passagesOf = (pieces: readonly string[], spans: readonly Span[]): Passage[] =>
  spans.map((span, index) => ({
    voice: span.voice,
    container: span.container,
    text: pieces.slice(span.from, spans[index + 1]?.from ?? pieces.length).join(''),
  }))

const forwardedContainers = (passages: readonly Passage[]): Set<number> => {
  const attributions = new Map<number, string>()
  for (const passage of passages) {
    if (passage.voice !== 'attribution' || passage.container === -1) continue
    attributions.set(passage.container, (attributions.get(passage.container) ?? '') + passage.text)
  }
  return new Set([...attributions].filter(([, text]) => FORWARDED.test(text)).map(([container]) => container))
}

const withForwardsKept = (passages: readonly Passage[]): Passage[] => {
  const forwarded = forwardedContainers(passages)
  return passages.map((passage) =>
    forwarded.has(passage.container) || (passage.voice === 'quote' && FORWARDED.test(passage.text))
      ? { ...passage, voice: 'writer' }
      : passage,
  )
}

const answersBetweenQuotes = (voices: readonly Voice[]): boolean => {
  const said = voices.filter((voice) => voice !== 'attribution')
  const first = said.indexOf('quote')
  if (first === -1) return true
  const last = said.lastIndexOf('quote')
  return !said.slice(0, first).includes('writer') || said.slice(first, last).includes('writer')
}

const markedAsQuote = (text: string): string =>
  text
    .split('\n')
    .map((line) => (/\S/.test(line) ? `> ${line}` : line))
    .join('\n')

const withoutQuotes = (pieces: readonly string[], spans: readonly Span[]): string => {
  const passages = withForwardsKept(passagesOf(pieces, spans))
  const voices = passages.filter((passage) => /\S/.test(passage.text)).map((passage) => passage.voice)
  if (!answersBetweenQuotes(voices)) return passages.filter((passage) => passage.voice === 'writer').map((passage) => passage.text).join('')
  return passages.map((passage) => (passage.voice === 'quote' ? markedAsQuote(passage.text) : passage.text)).join('')
}

const flowing = (text: string): string => text.replace(/[\n\t]/g, ' ')

const preformatted = (text: string): string => text.replace(/[  ]/g, KEPT_SPACE).replaceAll('\t', KEPT_TAB)

interface Frame {
  readonly name: string
  readonly role: Role
}

export const htmlToText = (html: string, dropQuoted = false): string => {
  const source = html.slice(0, MAX_INPUT).replace(/\r\n?/g, '\n')
  const pieces: string[] = []
  const spans: Span[] = [{ from: 0, voice: 'writer', container: -1 }]
  const frames: Frame[] = []
  const framesOpen = new Map<string, number>()
  const rolesOpen = new Map<Role, number>()
  let container = -1
  let containers = 0
  let containerQuoted = false
  let lineHasText = false
  let preformattedDepth = 0
  let link: { href: string; from: number } | null = null
  const missing = new Set<string>()

  const emit = (text: string): void => {
    if (text === '') return
    pieces.push(text)
    const lastBreak = text.lastIndexOf('\n')
    const tail = lastBreak === -1 ? text : text.slice(lastBreak + 1)
    if (lastBreak !== -1) lineHasText = /\S/.test(tail)
    else if (/\S/.test(tail)) lineHasText = true
  }

  const startLine = (): void => {
    if (lineHasText) emit('\n')
  }

  const closeLink = (): void => {
    if (!link) return
    const label = pieces.splice(link.from).join('').replace(/\s+/g, ' ').trim()
    const href = link.href
    link = null
    emit(encodeLink(label, href))
  }

  const opened = (role: Role): number => rolesOpen.get(role) ?? 0

  const currentSpan = (): Omit<Span, 'from'> => {
    const inContainer = opened('container') > 0 ? container : -1
    if (opened('quote') > 0) return { voice: 'quote', container: inContainer }
    if (opened('attribution') > 0) return { voice: 'attribution', container: inContainer }
    if (inContainer !== -1) return { voice: containerQuoted ? 'writer' : 'attribution', container: inContainer }
    return { voice: 'writer', container: -1 }
  }

  const followSpan = (): void => {
    const now = currentSpan()
    const last = spans[spans.length - 1]
    if (last && last.voice === now.voice && last.container === now.container) return
    closeLink()
    const span = { from: pieces.length, ...now }
    if (last && last.from === pieces.length) spans[spans.length - 1] = span
    else spans.push(span)
  }

  const count = <Key>(counts: Map<Key, number>, key: Key, change: number): void => {
    counts.set(key, (counts.get(key) ?? 0) + change)
  }

  const openFrame = (name: string, tag: string): void => {
    const found = roleOf(name, tag)
    const role = found !== 'plain' && found !== 'quote' && opened('quote') > 0 ? 'plain' : found
    if (role === 'container' && opened('container') === 0) {
      containers += 1
      container = containers
      containerQuoted = false
    }
    if (role === 'quote' && opened('quote') === 0 && opened('container') > 0) containerQuoted = true
    frames.push({ name, role })
    count(framesOpen, name, 1)
    count(rolesOpen, role, 1)
    followSpan()
  }

  const closeFrame = (name: string): void => {
    if ((framesOpen.get(name) ?? 0) === 0) return
    for (let frame = frames.pop(); frame; frame = frames.pop()) {
      count(framesOpen, frame.name, -1)
      count(rolesOpen, frame.role, -1)
      if (frame.name === name) break
    }
    followSpan()
  }

  const openTag = (name: string, tag: string): void => {
    if (name === 'a') {
      closeLink()
      link = { href: hrefOf(tag), from: pieces.length }
    } else if (name === 'br') emit('\n')
    else if (FRAMES.has(name)) {
      startLine()
      openFrame(name, tag)
    } else if (name === 'pre') {
      startLine()
      preformattedDepth += 1
    } else if (PARAGRAPHS.has(name)) {
      startLine()
      emit('\n')
    } else if (BLOCKS.has(name)) {
      startLine()
      if (name === 'li') emit('- ')
    }
  }

  const closeTag = (name: string): void => {
    if (name === 'a') closeLink()
    else if (FRAMES.has(name)) {
      startLine()
      closeFrame(name)
    } else if (name === 'pre') {
      startLine()
      preformattedDepth = Math.max(0, preformattedDepth - 1)
    } else if (PARAGRAPHS.has(name) || BLOCKS.has(name)) startLine()
    else if (CELLS.has(name)) emit(' ')
  }

  const emitText = (raw: string): void => {
    const text = decodeEntities(raw).replace(CONTROL, '')
    emit(preformattedDepth > 0 ? preformatted(text) : flowing(text))
  }

  let at = 0
  while (at < source.length) {
    const open = source.indexOf('<', at)
    const textEnd = open === -1 ? source.length : open
    if (textEnd > at) emitText(source.slice(at, textEnd))
    if (open === -1) break

    if (!/[a-zA-Z/!?]/.test(source[open + 1] ?? '')) {
      emit('<')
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
    if (close === -1) break
    const tag = source.slice(open + 1, close)
    at = close + 1

    const parsed = /^(\/?)([a-zA-Z][a-zA-Z0-9]*)/.exec(tag)
    if (!parsed) continue
    const name = (parsed[2] ?? '').toLowerCase()

    if (parsed[1] === '/') {
      closeTag(name)
      continue
    }

    const closer = CLOSING.get(name)
    if (closer && !missing.has(name)) {
      closer.lastIndex = at
      if (closer.test(source)) {
        at = closer.lastIndex
        continue
      }
      missing.add(name)
    }

    openTag(name, tag)
  }
  closeLink()
  return tidyHtml(dropQuoted ? withoutQuotes(pieces, spans) : pieces.join(''))
}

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

const LINE_ENDS = new RegExp(`\\n|${charClass([[0x85], [0x2028, 0x2029]])}`, 'u')

export const quoted = (text: string): string =>
  text.split(LINE_ENDS).map((line) => (line === '' ? '|' : `| ${line}`)).join('\n')

const isQuotedOrBlank = (line: string): boolean => line === '' || line.startsWith('>')

interface Cut {
  readonly start: number
  readonly end: number
}

export const stripQuoted = (text: string): string => {
  const lines = text.slice(0, MAX_INPUT).replace(/\r\n/g, '\n').replace(CONTROL, '').split('\n')
  const trimmed = lines.map((line) => line.trim())

  const quotedFrom = new Array<boolean>(lines.length + 1).fill(false)
  const nextUnquoted = new Array<number>(lines.length + 1).fill(lines.length)
  for (let index = lines.length - 1; index >= 0; index--) {
    const line = trimmed[index] ?? ''
    quotedFrom[index] = line.startsWith('>') || (quotedFrom[index + 1] ?? false)
    nextUnquoted[index] = isQuotedOrBlank(line) ? (nextUnquoted[index + 1] ?? lines.length) : index
  }

  const writerAbove = new Array<boolean>(lines.length + 1).fill(false)
  for (let index = 0; index < lines.length; index++) {
    writerAbove[index + 1] = (writerAbove[index] ?? false) || !isQuotedOrBlank(trimmed[index] ?? '')
  }

  const headerLength = (index: number): number => {
    const line = trimmed[index] ?? ''
    if (!line.startsWith('On') || line.length > 500) return 0
    if (/^On\b.+\bwrote:$/.test(line)) return 1
    return /^On\b.+/.test(line) && (trimmed[index + 1] ?? '').endsWith('wrote:') ? 2 : 0
  }

  const quoteBlockEnd = (index: number): number => {
    const length = headerLength(index)
    if (length === 0 || !(quotedFrom[index + length] ?? false)) return -1
    const end = nextUnquoted[index + length] ?? lines.length
    if (quotedFrom[end] ?? false) return -1
    return end === lines.length || (writerAbove[index] ?? false) ? end : -1
  }

  const cutAt = (index: number): Cut | null => {
    if (/^-{2,}\s*Original Message\s*-{2,}$/i.test(trimmed[index] ?? '')) return { start: index, end: lines.length }
    const end = quoteBlockEnd(index)
    return end === -1 ? null : { start: index, end }
  }

  const start = lines.findIndex((_line, index) => cutAt(index) !== null)
  const cut = start === -1 ? null : cutAt(start)
  const kept = cut ? [...lines.slice(0, cut.start), ...lines.slice(cut.end)] : lines
  while (kept.length > 0 && /^(>.*|\s*)$/.test(kept[kept.length - 1] ?? '')) kept.pop()
  return tidyPlain(kept.join('\n'))
}

export const cleanPlain = (text: string): string =>
  tidyPlain(text.slice(0, MAX_INPUT).replace(/\r\n/g, '\n').replace(CONTROL, ''))

const ENCODED_WORD = /=\?([^?]+)\?([bq])\?([^?]*)\?=/gi

interface EncodedWord {
  readonly charset: string
  readonly kind: string
  readonly bytes: Buffer
  readonly whole: string
  readonly start: number
  readonly end: number
}

const wordBytes = (kind: string, data: string): Buffer =>
  kind === 'b'
    ? Buffer.from(data, 'base64')
    : Buffer.from(
        data.replace(/_/g, ' ').replace(/=([0-9a-f]{2})/gi, (_m, hex: string) => String.fromCharCode(parseInt(hex, 16))),
        'latin1',
      )

const encodedWords = (value: string): EncodedWord[] =>
  [...value.matchAll(ENCODED_WORD)].map((match) => {
    const kind = (match[2] ?? '').toLowerCase()
    return {
      charset: (match[1] ?? '').toLowerCase(),
      kind,
      bytes: wordBytes(kind, match[3] ?? ''),
      whole: match[0],
      start: match.index,
      end: match.index + match[0].length,
    }
  })

const continues = (previous: EncodedWord | undefined, word: EncodedWord): boolean =>
  previous !== undefined && previous.end === word.start && previous.charset === word.charset && previous.kind === word.kind

const runsOf = (words: readonly EncodedWord[]): EncodedWord[][] =>
  words.reduce<EncodedWord[][]>((runs, word, index) => {
    const run = runs[runs.length - 1]
    if (run && continues(words[index - 1], word)) run.push(word)
    else runs.push([word])
    return runs
  }, [])

const decodeRun = (run: readonly EncodedWord[]): string => {
  try {
    return new TextDecoder(run[0]?.charset).decode(Buffer.concat(run.map((word) => word.bytes)))
  } catch {
    return run.map((word) => word.whole).join('')
  }
}

export const decodeHeader = (value: string): string => {
  const joined = value.replace(/(\?=)\s+(=\?)/g, '$1$2')
  const parts: string[] = []
  let at = 0
  for (const run of runsOf(encodedWords(joined))) {
    const first = run[0]
    const last = run[run.length - 1]
    if (!first || !last) continue
    parts.push(joined.slice(at, first.start), decodeRun(run))
    at = last.end
  }
  parts.push(joined.slice(at))
  return parts.join('')
}

export interface Address {
  readonly name: string
  readonly email: string
}

const honestDomain = (email: string): string => {
  const at = email.lastIndexOf('@')
  if (at === -1 || /^[\x20-\x7e]*$/.test(email)) return email
  const ascii = domainToASCII(email.slice(at + 1))
  return ascii === '' ? email : `${email.slice(0, at + 1)}${ascii}`
}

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
  return { name: displayText(decodeHeader(value), NAME_MAX * 2) || '(no sender)', email: '' }
}

export const fileName = (raw: string): string => {
  const name = displayText(raw, 5000)
  return name.length <= 120 ? name : `${name.slice(0, 80)} ... ${name.slice(-30)}`
}

export const savedName = (raw: string): string => {
  const name = displayText(raw, 5000)
    .replace(/[\\/:*?"<>|]/g, '_')
    .replace(/^[._\s]+/, '')
  const kept = name.length <= 200 ? name : `${name.slice(0, 150)}${name.slice(-50)}`
  return kept === '' ? 'attachment' : kept
}

export const parseAddresses = (raw: string): Address[] => splitAddresses(raw.slice(0, 20_000)).map(parseAddress)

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

const LINE_BREAKS = new RegExp(`${charClass([[0x00, 0x1f], [0x7f], [0x85], [0x2028, 0x2029]])}+`, 'gu')
const oneLine = (text: string): string => text.replace(LINE_BREAKS, ' ').trim()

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

const base64Lines = (bytes: Uint8Array): string =>
  Buffer.from(bytes).toString('base64').replace(/(.{76})/g, '$1\r\n')

const fileParameter = (parameter: 'name' | 'filename', name: string): string => {
  const clean = oneLine(name).replace(/["\\]/g, '_')
  if (isAscii(clean)) return `${parameter}="${clean}"`
  const percent = encodeURIComponent(clean).replace(/['()*]/g, (char) => `%${char.charCodeAt(0).toString(16).toUpperCase()}`)
  return `${parameter}="${encodeHeader(clean)}"; ${parameter}*=UTF-8''${percent}`
}

const MEDIA_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/i

export const mediaType = (type: string): string => (MEDIA_TYPE.test(type) ? type.toLowerCase() : 'application/octet-stream')

export const buildMessage = (mail: Outgoing): Buffer => {
  const text = Buffer.from(mail.body.replace(/\r?\n/g, '\r\n'), 'utf8')
  const files = mail.files ?? []
  const boundary = `minimail-${randomBytes(12).toString('hex')}`
  const content =
    files.length === 0
      ? ['Content-Type: text/plain; charset="UTF-8"', 'Content-Transfer-Encoding: base64']
      : [`Content-Type: multipart/mixed; boundary="${boundary}"`]
  const headers = [
    `From: ${oneLine(mail.from)}`,
    `To: ${oneLine(mail.to)}`,
    ...(mail.cc ? [`Cc: ${oneLine(mail.cc)}`] : []),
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

export const buildRaw = (mail: Outgoing): string => buildMessage(mail).toString('base64url')

export const joinedParts = (texts: readonly string[]): string => clip(texts.filter((text) => text !== '').join('\n\n'))
