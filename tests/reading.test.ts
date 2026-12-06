import { expect, test } from 'bun:test'
import { cleanPlain, decodeHeader, htmlToText, stripQuoted } from '../server/text'

const linesOf = (text: string): string[] => text.split('\n').filter((line) => line !== '')

test('a plain reply written below or between the quotes keeps everything', () => {
  const below = 'On Mon, Jan 1, 2024 at 10:00 AM Bob <bob@x.com> wrote:\n> Are you coming?\n> And bringing wine?\n\nYes to both!\n\nAlice'
  expect(stripQuoted(below)).toBe(below)
  expect(stripQuoted('Hi,\n\nOn Mon, Bob wrote:\n> Q1?\nYes.\n> Q2?\nNo.\n')).toBe('Hi,\n\nOn Mon, Bob wrote:\n> Q1?\nYes.\n> Q2?\nNo.')
})

test('a plain reply written above the quote loses the quote and its header', () => {
  expect(stripQuoted('Sure.\n\nOn Mon, Bob wrote:\n> Q1?\n> Q2?\n')).toBe('Sure.')
  expect(stripQuoted('Sure.\n\nOn Mon, Jan 1, 2024 at 10:00 AM Bob\n<bob@x.com> wrote:\n> Q1?\n\n> Q2?\n')).toBe('Sure.')
  expect(stripQuoted('Sure.\n-----Original Message-----\nFrom: Bob\n\nOld')).toBe('Sure.')
})

test('a plain reply below one quote keeps it, and still drops older history quoted under it', () => {
  const text = 'On Mon, Bob wrote:\n> Lunch?\n\nYes.\n\nOn Sun, Carol wrote:\n> Who wants lunch?\n'
  expect(stripQuoted(text)).toBe('On Mon, Bob wrote:\n> Lunch?\n\nYes.')
})

test('a plain reply written above one quote keeps the signature or list footer below it', () => {
  expect(stripQuoted('Sure.\n\nOn Mon, Jan 1, 2024 at 10:00 AM Bob <bob@x.com> wrote:\n\n> old\n> text\n>\n\n-- \nMaya\n')).toBe('Sure.\n\n--\nMaya')
  expect(
    stripQuoted('Sure.\n\nOn Mon, Jan 1, 2024 at 10:00 AM Bob <bob@x.com> wrote:\n> old\n> text\n_______________________________________________\nlist mailing list\nlist@example.org\n'),
  ).toBe('Sure.\n\n_______________________________________________\nlist mailing list\nlist@example.org')
  expect(stripQuoted('On Mon, Bob wrote:\n> old\n\nMy answer.\n\n-- \nMaya')).toBe('On Mon, Bob wrote:\n> old\n\nMy answer.\n\n--\nMaya')
  expect(stripQuoted('Thanks!\n\nOn Mon, Bob wrote:\n> old\n> older\n')).toBe('Thanks!')
  expect(stripQuoted('I said this.\n\nOn Monday he wrote: hello to everyone\n\nAnd then more text.')).toBe('I said this.\n\nOn Monday he wrote: hello to everyone\n\nAnd then more text.')
})

test('a long plain reply is read in time that grows with its length', () => {
  const started = performance.now()
  expect(stripQuoted('Sure.\nOn Mon, Bob wrote:\n' + '> q\n\n'.repeat(100_000) + 'Maya')).toBe('Sure.\nMaya')
  expect(stripQuoted('On Mon, Bob wrote:\n' + '> q\na\n'.repeat(100_000)).length).toBeGreaterThan(0)
  expect(performance.now() - started).toBeLessThan(1000)
})

test('a header with nothing quoted after it is ordinary text', () => {
  expect(stripQuoted('On Monday we wrote:\nthe plan.')).toBe('On Monday we wrote:\nthe plan.')
})

test('text before an opening block starts a new line, without adding blank lines', () => {
  expect(
    htmlToText('<div dir="ltr">Hi John,<div>Are you free on Friday?</div><div>Let me know.</div><div><br></div><div>Maya</div></div>'),
  ).toBe('Hi John,\nAre you free on Friday?\nLet me know.\n\nMaya')
  expect(htmlToText('<div>A</div><div>B</div>')).toBe('A\nB')
  expect(htmlToText('<p>A</p><p>B</p>')).toBe('A\n\nB')
  expect(htmlToText('<div>A</div><br><div>B</div>')).toBe('A\n\nB')
  expect(htmlToText('Text<hr>More')).toBe('Text\nMore')
  expect(htmlToText('<span>one</span> <b>two</b>')).toBe('one two')
})

test('lists, tables and quotes each start on their own line', () => {
  const text = htmlToText(
    '<div>Shopping list:<ul><li>Milk</li><li>Eggs</li></ul>Thanks<table><tr><td>Total</td><td>$5</td></tr></table>Bye<blockquote>quoted wisdom</blockquote>end</div>',
  )
  expect(linesOf(text)).toEqual(['Shopping list:', '- Milk', '- Eggs', 'Thanks', 'Total $5', 'Bye', 'quoted wisdom', 'end'])
})

const FORWARD =
  '<div dir="ltr">Here is the invoice you asked for.</div><br><div class="gmail_quote gmail_quote_container"><div dir="ltr" class="gmail_attr">---------- Forwarded message ---------<br>From: Acme &lt;billing@acme.com&gt;<br>Subject: Invoice 42</div><br><div>Total due: $420 by Friday. Account 12345.</div></div>'

const INLINE =
  '<div dir="ltr">See inline.</div><div class="gmail_quote"><div class="gmail_attr">On Mon Bob wrote:</div><blockquote class="gmail_quote">Q1?</blockquote><div>Yes, at 5pm.</div><blockquote class="gmail_quote">Q2?</blockquote><div>No.</div></div>'

const GMAIL_REPLY =
  '<div dir="ltr">Sounds good.</div><br><div class="gmail_quote"><div dir="ltr" class="gmail_attr">On Mon, Jan 1, 2024 at 10:00 AM Bob &lt;bob@x.com&gt; wrote:<br></div><blockquote class="gmail_quote" style="margin:0 0 0 .8ex"><div>Old text</div></blockquote></div>'

test('a forward inside a reply is shown whole', () => {
  const text = htmlToText(FORWARD, true)
  expect(text).toContain('Here is the invoice you asked for.')
  expect(text).toContain('---------- Forwarded message ---------\nFrom: Acme <billing@acme.com>\nSubject: Invoice 42')
  expect(text).toContain('Total due: $420 by Friday. Account 12345.')
})

test('a forwarded thread keeps its own quoted history', () => {
  const text = htmlToText(
    '<div>FYI</div><div class="gmail_quote"><div class="gmail_attr">---------- Forwarded message ---------<br>From: Bob</div><div>Latest</div><div class="gmail_quote"><div class="gmail_attr">On Sun Carol wrote:</div><blockquote class="gmail_quote">Earliest</blockquote></div></div>',
    true,
  )
  expect(text).toContain('Latest')
  expect(text).toContain('Earliest')
  expect(htmlToText('Look<br><blockquote type="cite"><div>Begin forwarded message:</div><div>Old news</div></blockquote>', true)).toContain('Old news')
})

test('answers written between quotes are kept with the quotes they answer, marked as quotes', () => {
  expect(htmlToText(INLINE, true)).toBe('See inline.\nOn Mon Bob wrote:\n> Q1?\nYes, at 5pm.\n> Q2?\nNo.')
})

test('a reply written above the quote loses the quote and its attribution', () => {
  expect(htmlToText(GMAIL_REPLY, true)).toBe('Sounds good.')
  expect(htmlToText('<div dir="ltr">Sounds good.</div><div class="gmail_quote">On Mon Bob &lt;b@x.com&gt; wrote:<br><blockquote class="gmail_quote">Old</blockquote></div>', true)).toBe('Sounds good.')
  expect(htmlToText('Reply text<br><blockquote type="cite"><div>On 1 Jan 2024, at 10:00, Bob wrote:</div><br><div>Old</div></blockquote>', true)).toBe('Reply text')
  expect(htmlToText('<p>Yes.</p><div class="moz-cite-prefix">On 1/1/24 Bob wrote:<br></div><blockquote type="cite">Old</blockquote>', true)).toBe('Yes.')
})

test('text after a quote written above ends is kept, and nested quotes go as one', () => {
  expect(
    htmlToText('Yes.<blockquote type="cite">Old<blockquote type="cite">Older</blockquote>still old</blockquote>-- <br>Alice', true),
  ).toBe('Yes.\n--\nAlice')
})

test('nothing is dropped when quotes are not asked to be dropped', () => {
  expect(htmlToText(GMAIL_REPLY)).toBe('Sounds good.\n\nOn Mon, Jan 1, 2024 at 10:00 AM Bob <bob@x.com> wrote:\nOld text')
  expect(htmlToText(INLINE)).toBe('See inline.\nOn Mon Bob wrote:\nQ1?\nYes, at 5pm.\nQ2?\nNo.')
})

test('a link that runs into a quote stays one link', () => {
  const text = htmlToText('Hi <a href="https://x.example/a">go<blockquote type="cite">Old</blockquote></a>', true)
  expect(text).toContain('\u0001go\u0002https://x.example/a\u0003')
})

test('quote tags by the ten thousand, nested or never closed, take time that grows with their number', () => {
  const started = performance.now()
  expect(htmlToText('Hi' + '<blockquote type="cite">x'.repeat(50_000), true)).toBe('Hi')
  expect(htmlToText('Hi' + '<blockquote type="cite">x</blockquote>y'.repeat(50_000), true)).toContain('y')
  expect(htmlToText('Hi' + '<div class="gmail_quote">'.repeat(50_000) + '</blockquote>'.repeat(50_000) + 'end', true)).toContain('end')
  expect(htmlToText('<div>'.repeat(50_000) + 'a' + '</div>'.repeat(50_000) + '<b>' + ' '.repeat(10) + '</b>'.repeat(50_000))).toBe('a')
  expect(performance.now() - started).toBeLessThan(2000)
})

test('named entities decode by their exact name, with a lower-case fallback', () => {
  expect(htmlToText('M&uuml;nchen caf&eacute; &rarr; 5 &times; 3 &laquo;hi&raquo; &frac12; &sup2; &Omega;&omega;&sigmaf; &thetasym;')).toBe(
    'München café → 5 × 3 «hi» ½ ² Ωως ϑ',
  )
  expect(htmlToText('&Eacute;&eacute; &Dagger;&dagger; &Prime;&prime; &rArr;&rarr; &THORN;&thorn;')).toBe('Éé ‡† ″′ ⇒→ Þþ')
  expect(htmlToText('&AMP; &LT;b&GT; &Yuml; &yuml;')).toBe('& <b> Ÿ ÿ')
  expect(htmlToText('&notarealname; &amp &unknown;')).toBe('&notarealname; &amp &unknown;')
})

test('invisible entities do not reach the text, and wide spaces become plain ones', () => {
  expect(htmlToText('a&zwnj;b&zwj;c&shy;d&lrm;e&rlm;f')).toBe('abcdef')
  expect(htmlToText('a&ensp;b&emsp;c&thinsp;d&nbsp;&nbsp;e')).toBe('a b c d e')
})

test('preformatted text keeps its lines and indentation', () => {
  expect(htmlToText('<pre>line1\n  indented\nline3</pre>')).toBe('line1\n  indented\nline3')
  expect(htmlToText('Code:<pre>if x:\r\n\tgo()\n    &amp;done</pre>after\nthe   block')).toBe('Code:\nif x:\n\tgo()\n    &done\nafter the block')
})

test('plain text keeps indentation and spacing, and still loses trailing space, extra blank lines and invisible text', () => {
  expect(cleanPlain('def f():\n    return 1')).toBe('def f():\n    return 1')
  expect(cleanPlain('col1   col2\n\tindented')).toBe('col1   col2\n\tindented')
  expect(cleanPlain('  first line indented  \n\n\n\n\nlast\u200b\u00a0 \n\n')).toBe('  first line indented\n\nlast')
  expect(stripQuoted('Here:\n    step one\n    step two\n\nOn Mon, Bob wrote:\n> Old')).toBe('Here:\n    step one\n    step two')
})

test('a header word split across encoded words, even mid-character, decodes whole', () => {
  const bytes = Buffer.from('こんにちは')
  const split = `=?UTF-8?B?${bytes.subarray(0, 4).toString('base64')}?= =?UTF-8?B?${bytes.subarray(4).toString('base64')}?=`
  expect(decodeHeader(split)).toBe('こんにちは')
  expect(decodeHeader('=?utf-8?q?caf=C3?=\r\n =?UTF-8?Q?=A9_au_lait?=')).toBe('café au lait')
  expect(decodeHeader('Re: =?UTF-8?B?44GT44KT?= and =?UTF-8?B?44Gr44Gh?=')).toBe('Re: こん and にち')
})

test('encoded words in different charsets or encodings decode on their own', () => {
  expect(decodeHeader('=?iso-8859-1?Q?Caf=E9?= =?UTF-8?B?w6k=?=')).toBe('Caféé')
  expect(decodeHeader('=?UTF-8?Q?a?= =?UTF-8?B?Yg==?=')).toBe('ab')
  expect(decodeHeader('=?no-such-charset?B?YQ==?= =?no-such-charset?B?Yg==?= x')).toBe('=?no-such-charset?B?YQ==?==?no-such-charset?B?Yg==?= x')
})
