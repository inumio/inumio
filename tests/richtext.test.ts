import assert from 'node:assert/strict';
import test from 'node:test';
import { isSafeHref, parseRichText, type RichToken } from '../src/shared/richtext.js';

function plain(tokens: RichToken[]): string {
  let text = '';
  for (const token of tokens) {
    if (token.type === 'strong' || token.type === 'emphasis' || token.type === 'strike') {
      text += plain(token.children);
    } else text += token.text;
  }
  return text;
}

function links(tokens: RichToken[]): Array<{ text: string; href: string }> {
  const found: Array<{ text: string; href: string }> = [];
  for (const token of tokens) {
    if (token.type === 'link') found.push({ text: token.text, href: token.href });
    else if (token.type === 'strong' || token.type === 'emphasis' || token.type === 'strike') {
      found.push(...links(token.children));
    }
  }
  return found;
}

test('bare http and https URLs become links and keep their visible text', () => {
  const tokens = parseRichText('see https://example.com/a?b=1 now');
  assert.deepEqual(links(tokens), [
    { text: 'https://example.com/a?b=1', href: 'https://example.com/a?b=1' },
  ]);
  assert.equal(plain(tokens), 'see https://example.com/a?b=1 now');
  assert.equal(tokens[0]?.type, 'text');

  assert.deepEqual(links(parseRichText('http://example.com')), [
    { text: 'http://example.com', href: 'http://example.com/' },
  ]);
});

test('sentence punctuation is trimmed but balanced parentheses are kept', () => {
  const sentence = parseRichText('Look at (https://example.com/x).');
  assert.deepEqual(links(sentence), [{ text: 'https://example.com/x', href: 'https://example.com/x' }]);
  assert.equal(plain(sentence), 'Look at (https://example.com/x).');

  const wikipedia = parseRichText('https://en.wikipedia.org/wiki/Foo_(bar)');
  assert.deepEqual(links(wikipedia), [
    {
      text: 'https://en.wikipedia.org/wiki/Foo_(bar)',
      href: 'https://en.wikipedia.org/wiki/Foo_(bar)',
    },
  ]);

  const quoted = parseRichText('"https://example.com/x", she said');
  assert.equal(links(quoted)[0]?.href, 'https://example.com/x');
});

test('www hosts and e-mail addresses become links', () => {
  assert.deepEqual(links(parseRichText('www.example.com/path')), [
    { text: 'www.example.com/path', href: 'https://www.example.com/path' },
  ]);
  assert.deepEqual(links(parseRichText('mail me@example.com.')), [
    { text: 'me@example.com', href: 'mailto:me@example.com' },
  ]);
  assert.deepEqual(links(parseRichText('<me@example.com>')), [
    { text: 'me@example.com', href: 'mailto:me@example.com' },
  ]);
});

test('Markdown links render their label, not the markup', () => {
  const tokens = parseRichText(
    'Sources: [Weather Underground](https://example.com/weather/forecast)',
  );
  assert.deepEqual(links(tokens), [
    {
      text: 'Weather Underground',
      href: 'https://example.com/weather/forecast',
    },
  ]);
  assert.equal(plain(tokens), 'Sources: Weather Underground');

  assert.deepEqual(links(parseRichText('[Docs](example.com/docs)')), [
    { text: 'Docs', href: 'https://example.com/docs' },
  ]);
  assert.deepEqual(links(parseRichText('<https://example.com>')), [
    { text: 'https://example.com', href: 'https://example.com/' },
  ]);
});

test('the AI source-list shape links every bullet in one line', () => {
  const tokens = parseRichText('- [timeanddate — forecast](https://example.com/weather/@1234567/ext)');
  assert.deepEqual(links(tokens), [
    {
      text: 'timeanddate — forecast',
      href: 'https://example.com/weather/@1234567/ext',
    },
  ]);
  // The `@` inside the URL must stay part of the link, never a mention token.
  assert.equal(plain(tokens), '- timeanddate — forecast');
});

test('strong text is preserved and can contain a link', () => {
  const tokens = parseRichText('**Example** https://example.com');
  assert.equal(tokens[0]?.type, 'strong');
  assert.equal(plain(tokens), 'Example https://example.com');
  assert.deepEqual(links(tokens), [{ text: 'https://example.com', href: 'https://example.com/' }]);

  const inside = parseRichText('**https://example.com**');
  assert.deepEqual(inside, [
    {
      type: 'strong',
      children: [{ type: 'link', text: 'https://example.com', href: 'https://example.com/' }],
    },
  ]);
});

test('unsafe schemes and userinfo links stay text', () => {
  for (const input of [
    'javascript:alert(1)',
    '[click](javascript:alert(1))',
    'data:text/html,hello',
    '[data](data:text/html,hello)',
    'https://user:secret@example.com/path',
    'https://example.com@evil.example/',
  ]) {
    const tokens = parseRichText(input);
    assert.deepEqual(links(tokens), [], `${input} must not become a link`);
    assert.equal(plain(tokens), input, `${input} must keep its text`);
  }
  assert.equal(isSafeHref('https://example.com'), true);
  assert.equal(isSafeHref('mailto:me@example.com'), true);
  assert.equal(isSafeHref('javascript:alert(1)'), false);
  assert.equal(isSafeHref('data:text/html,hi'), false);
});

test('word-internal lookalikes and filenames stay text', () => {
  for (const input of [
    'xhttps://example.com',
    'awww.example.com',
    'README.md',
    'package.json',
    'version 1.2.3',
    'not.a.link',
  ]) {
    const tokens = parseRichText(input);
    assert.deepEqual(links(tokens), [], `${input} must not become a link`);
    assert.equal(plain(tokens), input);
  }
});

test('empty and punctuation-only lines keep their characters', () => {
  assert.deepEqual(parseRichText(''), []);
  for (const input of ['**', '[', '(', '<', ')', ']', '>', '@nora', 'hello * world']) {
    assert.equal(plain(parseRichText(input)), input);
  }
});
