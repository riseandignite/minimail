import { afterEach, expect, test } from 'bun:test'
import { encodeLink } from '../shared/links'
import { parseUnsubscribe, postOneClick, shownUnsubscribe, unsubscribeLink } from '../server/unsubscribe'

const ONE_CLICK = 'List-Unsubscribe=One-Click'
const realFetch = globalThis.fetch

afterEach(() => {
  globalThis.fetch = realFetch
})

test('one-click web unsubscribe wins when the sender offers it', () => {
  expect(parseUnsubscribe('<mailto:leave@news.example?subject=bye>, <https://news.example/u/abc>', ONE_CLICK))
    .toEqual({ via: 'post', url: 'https://news.example/u/abc' })
})

test('without one-click, an email is sent rather than a page opened', () => {
  expect(parseUnsubscribe('<https://news.example/u/abc>, <mailto:leave@news.example?subject=bye%20now>', ''))
    .toEqual({ via: 'mail', to: 'leave@news.example', subject: 'bye now', body: 'Unsubscribe' })
  expect(parseUnsubscribe('<https://news.example/u/abc>', '')).toEqual({ via: 'web', url: 'https://news.example/u/abc' })
})

test('a mailto takes its subject and body, and nothing that adds recipients or headers', () => {
  const found = parseUnsubscribe('<mailto:leave@news.example?cc=boss@x.example&bcc=b@x.example&subject=a%0D%0ABcc:%20c@x.example>', '')
  expect(found).toEqual({ via: 'mail', to: 'leave@news.example', subject: 'a Bcc: c@x.example', body: 'Unsubscribe' })
  expect(parseUnsubscribe('<mailto:a@x.example,b@x.example>', '')).toBeNull()
  expect(parseUnsubscribe('<mailto:Someone%20%3Cb@x.example%3E>', '')).toEqual(
    { via: 'mail', to: 'b@x.example', subject: 'Unsubscribe', body: 'Unsubscribe' },
  )
})

test('only public https addresses are ever contacted', () => {
  for (const target of [
    'http://news.example/u',
    'https://localhost/u',
    'https://127.0.0.1/u',
    'https://10.0.0.1/u',
    'https://[::1]/u',
    'https://router.local/u',
    'https://intranet/u',
    'https://news.example:8443/u',
    'https://user:pass@news.example/u',
    'javascript:alert(1)',
    'file:///etc/passwd',
  ]) {
    expect(parseUnsubscribe(`<${target}>`, ONE_CLICK)).toBeNull()
  }
})

test('folded headers are read whole, and oversized ones are ignored', () => {
  expect(parseUnsubscribe('<https://news.example/\r\n u/abc>', ONE_CLICK)).toEqual({ via: 'post', url: 'https://news.example/u/abc' })
  expect(parseUnsubscribe(`<https://news.example/${'a'.repeat(5000)}>`, ONE_CLICK)).toBeNull()
  expect(parseUnsubscribe('no brackets https://news.example/u', ONE_CLICK)).toBeNull()
})

test('the page shows where an unsubscribe goes, not the secret link', () => {
  expect(shownUnsubscribe({ via: 'post', url: 'https://news.example/u/secret-token' })).toEqual({ via: 'post', to: 'news.example' })
  expect(shownUnsubscribe({ via: 'mail', to: 'leave@news.example', subject: 's', body: 'b' })).toEqual({ via: 'mail', to: 'leave@news.example' })
})

test('one-click posts exactly the RFC 8058 body, follows no redirect and reports refusals', async () => {
  const seen: { url: string; init: RequestInit | undefined }[] = []
  let status = 200
  globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    seen.push({ url: String(input), init })
    return new Response('ok', { status })
  }) as typeof fetch
  await postOneClick('https://news.example/u/abc')
  expect(seen[0]?.url).toBe('https://news.example/u/abc')
  expect(seen[0]?.init?.method).toBe('POST')
  expect(seen[0]?.init?.body).toBe(ONE_CLICK)
  expect(seen[0]?.init?.redirect).toBe('manual')
  status = 302
  await postOneClick('https://news.example/u/abc')
  status = 404
  await expect(postOneClick('https://news.example/u/abc')).rejects.toThrow('news.example refused the unsubscribe (404).')
  await expect(postOneClick('https://127.0.0.1/u')).rejects.toThrow('not one Minimail will contact')
  expect(seen).toHaveLength(3)
})

test('without the header, the last link whose words say unsubscribe is opened in the browser', () => {
  const body = [
    encodeLink('Check Out Now', 'https://shop.example/cart'),
    encodeLink('Instagram', 'https://instagram.example/shop'),
    encodeLink('unsubscribe', 'https://shop.example/unsub/abc'),
  ].join(' ')
  expect(unsubscribeLink(body)).toEqual({ via: 'web', url: 'https://shop.example/unsub/abc' })
  expect(unsubscribeLink(`Nie chcesz wiadomości? ${encodeLink('Wypisz się', 'http://sklep.example/wypisz')}`)).toEqual(
    { via: 'web', url: 'http://sklep.example/wypisz' },
  )
})

test('no link, a link that only mentions it in passing, or one to this computer gives no button', () => {
  expect(unsubscribeLink('To unsubscribe, reply STOP.')).toBeNull()
  expect(unsubscribeLink(encodeLink('Read our long article about why people unsubscribe from newsletters and what to do', 'https://x.example/a'))).toBeNull()
  expect(unsubscribeLink(encodeLink('Unsubscribe', 'http://127.0.0.1:8787/api/accounts/remove'))).toBeNull()
  expect(unsubscribeLink(encodeLink('Unsubscribe', 'mailto:stop@x.example'))).toBeNull()
})

test('with no unsubscribe link, an email settings link is the next best page', () => {
  for (const label of ['Email preferences', 'manage email preferences ›', 'Edit email settings', 'Notification preferences', 'Ustawienia powiadomień', 'Настройки рассылки']) {
    expect(unsubscribeLink(`Footer ${encodeLink(label, 'https://x.example/settings')}`)).toEqual({ via: 'web', url: 'https://x.example/settings' })
  }
  const both = `${encodeLink('Unsubscribe', 'https://x.example/unsub')} · ${encodeLink('Email preferences', 'https://x.example/settings')}`
  expect(unsubscribeLink(both)).toEqual({ via: 'web', url: 'https://x.example/unsub' })
  for (const label of ['Manage your subscriptions', 'Cookie preferences', 'Account settings', 'purchasing an AI subscription']) {
    expect(unsubscribeLink(encodeLink(label, 'https://x.example/other'))).toBeNull()
  }
})
