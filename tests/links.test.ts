import { expect, test } from 'bun:test'
import { disguisedHost, encodeLink, modelText, segments } from '../shared/links'

const links = (body: string): string[] => segments(body).flatMap((segment) => (segment.kind === 'link' ? [segment.href] : []))
const texts = (body: string): string[] => segments(body).map((segment) => segment.text)

test('a bracket closed inside a link belongs to it', () => {
  expect(links('See https://en.wikipedia.org/wiki/Mercury_(planet) for more.')).toEqual(['https://en.wikipedia.org/wiki/Mercury_(planet)'])
  expect(links('(https://en.wikipedia.org/wiki/Mercury_(planet)).')).toEqual(['https://en.wikipedia.org/wiki/Mercury_(planet)'])
})

test('a bracket around a link and punctuation after it stay text', () => {
  expect(texts('(see https://example.com/a) and https://example.com/b.')).toEqual(['(see ', 'https://example.com/a', ') and ', 'https://example.com/b', '.'])
  expect(links('Go to https://example.com/a?b=c!?')).toEqual(['https://example.com/a?b=c'])
})

test('thousands of brackets are read in time that grows with their number', () => {
  const started = performance.now()
  expect(links('https://example.com/' + '('.repeat(1_500) + ')'.repeat(3_000))).toEqual(['https://example.com/' + '('.repeat(1_500) + ')'.repeat(1_500)])
  expect(links(('https://example.com/' + ')'.repeat(2_000) + ' ').repeat(200))).toHaveLength(200)
  expect(segments('https://example.com/' + '()'.repeat(200_000) + ')'.repeat(200_000)).length).toBeGreaterThan(0)
  expect(performance.now() - started).toBeLessThan(1000)
})

const honest: readonly (readonly [string, string])[] = [
  ['apple.com', 'https://www.apple.com/'],
  ['www.apple.com', 'https://apple.com/'],
  ['Only $19.99 today', 'https://shop.example.com/'],
  ['Version 2.0 is out', 'https://blog.example.com/'],
  ['10.30am', 'https://cal.example.com'],
  ['e.g. this', 'https://example.com/'],
  ['Update to v1.2 now', 'https://example.com/'],
]

const disguised: readonly (readonly [string, string, string])[] = [
  ['paypal.com', 'https://evil.example/', 'evil.example'],
  ['paypal.com', 'https://paypal.com.evil.example/', 'paypal.com.evil.example'],
  ['www.paypal.com', 'https://www.paypa1.com/', 'www.paypa1.com'],
  ['apple.com', 'https://support.apple.com/', 'support.apple.com'],
  ['apple.com', 'https://wwwapple.com/', 'wwwapple.com'],
  ['Login', 'https://user:secret@apple.com/', 'apple.com'],
  ['apple.com', 'https://apple.com@evil.example/', 'evil.example'],
  ['bücher.example', 'https://other.example', 'other.example'],
  ['аpple.com', 'https://apple.com', 'apple.com'],
  ['paypal．com', 'https://evil.example', 'evil.example'],
  ['paypal。com', 'https://evil.example', 'evil.example'],
  ['192.168.1.1', 'https://evil.example', 'evil.example'],
  ['0x7f.0.0.1', 'https://evil.example', 'evil.example'],
  ['report.pdf', 'https://evil.example', 'evil.example'],
  ['St.Patrick', 'https://evil.example', 'evil.example'],
  ['paypal.com-login', 'https://evil.example/', 'evil.example'],
  ['paypal.com1', 'https://evil.example/', 'evil.example'],
  ['paypal.c0m', 'https://evil.example/', 'evil.example'],
]

test('a label is the same site as its destination with or without www', () => {
  for (const [label, href] of honest) expect(disguisedHost(label, href)).toBeNull()
  expect(disguisedHost('paypal．com', 'https://www.paypal.com')).toBeNull()
})

test('a label naming another site still warns', () => {
  for (const [label, href, host] of disguised) expect(disguisedHost(label, href)).toBe(host)
})

test('the model is told the same as the reader', () => {
  for (const [label, href] of honest) {
    const host = new URL(href).hostname
    expect(modelText(encodeLink(label, href))).toBe(label.includes(host.replace(/^www\./, '')) ? label : label + ' (goes to ' + host + ')')
  }
  expect(modelText(encodeLink('Only $19.99 today', 'https://shop.example.com/'))).toBe('Only $19.99 today (goes to shop.example.com)')
  for (const [label, href, host] of disguised) expect(modelText(encodeLink(label, href))).toBe(label + ' (goes to ' + host + ')')
})
