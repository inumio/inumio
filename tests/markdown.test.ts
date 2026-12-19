import assert from 'node:assert/strict';
import test from 'node:test';
import {
  parseMarkdown,
  parsePlainText,
  parseRichText,
  type MarkdownBlock,
  type RichToken,
} from '../src/shared/richtext.js';

function plain(tokens: RichToken[]): string {
  let text = '';
  for (const token of tokens) {
    if (token.type === 'strong' || token.type === 'emphasis' || token.type === 'strike') {
      text += plain(token.children);
    } else text += token.text;
  }
  return text;
}

function blockTypes(blocks: MarkdownBlock[]): string[] {
  return blocks.map((block) => block.type);
}

test('headings, paragraphs, rules and blockquotes become blocks', () => {
  const blocks = parseMarkdown('# Title\n\nHello **there**\nsecond line\n\n> quoted\n> line\n\n---');
  assert.deepEqual(blockTypes(blocks), ['heading', 'paragraph', 'quote', 'rule']);
  const heading = blocks[0];
  assert.equal(heading?.type, 'heading');
  if (heading?.type === 'heading') {
    assert.equal(heading.level, 1);
    assert.equal(plain(heading.inlines), 'Title');
  }
  const paragraph = blocks[1];
  assert.equal(paragraph?.type, 'paragraph');
  if (paragraph?.type === 'paragraph') {
    assert.equal(paragraph.lines.length, 2, 'chat keeps a single newline as a visible line');
    assert.equal(plain(paragraph.lines[0] ?? []), 'Hello there');
    assert.equal(plain(paragraph.lines[1] ?? []), 'second line');
  }
  const quote = blocks[2];
  assert.equal(quote?.type, 'quote');
  if (quote?.type === 'quote') {
    assert.deepEqual(blockTypes(quote.blocks), ['paragraph']);
  }
});

test('setext headings are recognised', () => {
  const blocks = parseMarkdown('Title\n=====\n\nSubtitle\n--------');
  assert.deepEqual(blockTypes(blocks), ['heading', 'heading']);
  assert.equal(blocks[0]?.type === 'heading' ? blocks[0].level : 0, 1);
  assert.equal(blocks[1]?.type === 'heading' ? blocks[1].level : 0, 2);
});

test('GitHub-style tables parse headers, alignment and formatted cells', () => {
  const blocks = parseMarkdown(
    '| Name | Count | Note |\n| :--- | ---: | :---: |\n| **one** | `1` | *a* |\n| two | 2 | ~~old~~ |',
  );
  assert.deepEqual(blockTypes(blocks), ['table']);
  const table = blocks[0];
  assert.equal(table?.type, 'table');
  if (table?.type !== 'table') return;
  assert.deepEqual(table.align, ['left', 'right', 'center']);
  assert.deepEqual(
    table.header.map((cell) => plain(cell)),
    ['Name', 'Count', 'Note'],
  );
  assert.equal(table.rows.length, 2);
  assert.deepEqual(
    table.rows[0]?.map((cell) => plain(cell)),
    ['one', '1', 'a'],
  );
  assert.equal(table.rows[0]?.[0]?.[0]?.type, 'strong');
  assert.equal(table.rows[0]?.[1]?.[0]?.type, 'code');
  assert.equal(table.rows[1]?.[2]?.[0]?.type, 'strike');
});

test('tables accept rows without outer pipes and escaped pipes inside cells', () => {
  const blocks = parseMarkdown('A | B\n--- | ---\nx \\| y | z');
  assert.deepEqual(blockTypes(blocks), ['table']);
  const table = blocks[0];
  if (table?.type !== 'table') return;
  assert.deepEqual(table.header.map((cell) => plain(cell)), ['A', 'B']);
  assert.deepEqual(table.rows[0]?.map((cell) => plain(cell)), ['x | y', 'z']);
});

test('unordered, ordered and nested lists keep their items and task state', () => {
  const blocks = parseMarkdown('- first\n- second\n  - nested\n\n3. third\n4. fourth\n\n- [x] done\n- [ ] open');
  assert.deepEqual(blockTypes(blocks), ['list', 'list', 'list']);
  const unordered = blocks[0];
  assert.equal(unordered?.type, 'list');
  if (unordered?.type !== 'list') return;
  assert.equal(unordered.ordered, false);
  assert.equal(unordered.items.length, 2);
  assert.deepEqual(blockTypes(unordered.items[1]?.blocks ?? []), ['paragraph', 'list']);

  const ordered = blocks[1];
  assert.equal(ordered?.type, 'list');
  if (ordered?.type !== 'list') return;
  assert.equal(ordered.ordered, true);
  assert.equal(ordered.start, 3);
  assert.equal(ordered.items.length, 2);

  const tasks = blocks[2];
  assert.equal(tasks?.type, 'list');
  if (tasks?.type !== 'list') return;
  assert.equal(tasks.items[0]?.checked, true);
  assert.equal(tasks.items[1]?.checked, false);
});

test('fenced and indented code stay literal', () => {
  const fenced = parseMarkdown('```ts\nconst **x** = 1;\n```');
  assert.deepEqual(blockTypes(fenced), ['code']);
  const code = fenced[0];
  if (code?.type !== 'code') return;
  assert.equal(code.language, 'ts');
  assert.equal(code.text, 'const **x** = 1;');

  const indented = parseMarkdown('    one\n    two');
  assert.deepEqual(blockTypes(indented), ['code']);
  const indentedCode = indented[0];
  if (indentedCode?.type !== 'code') return;
  assert.equal(indentedCode.language, null);
  assert.equal(indentedCode.text, 'one\ntwo');
});

test('inline emphasis, strike, code and escapes parse without touching code content', () => {
  const tokens = parseRichText('**bold** *italic* ~~gone~~ `**literal**` \\*star\\*');
  assert.deepEqual(
    tokens.map((token) => token.type),
    ['strong', 'text', 'emphasis', 'text', 'strike', 'text', 'code', 'text'],
  );
  assert.equal(plain(tokens), 'bold italic gone **literal** *star*');
  assert.equal(tokens[6]?.type === 'code' ? tokens[6].text : '', '**literal**');

  const nested = parseRichText('**bold *italic***');
  assert.equal(nested[0]?.type, 'strong');
  assert.equal(plain(nested), 'bold italic');
});

test('Markdown links stay safe and raw HTML stays text', () => {
  const tokens = parseRichText('[click](javascript:alert(1)) <img src=x onerror=alert(1)>');
  assert.equal(tokens.some((token) => token.type === 'link'), false);
  assert.equal(plain(tokens), '[click](javascript:alert(1)) <img src=x onerror=alert(1)>');
  const safe = parseRichText('[docs](https://example.com/docs)');
  assert.deepEqual(safe, [{ type: 'link', text: 'docs', href: 'https://example.com/docs' }]);
});

test('plain parsing disables Markdown syntax but keeps bare links', () => {
  const tokens = parsePlainText('**bold** [label](https://example.com) https://example.com');
  assert.equal(tokens.some((token) => token.type === 'strong'), false);
  assert.equal(tokens.some((token) => token.type === 'link' && token.text === 'label'), false);
  assert.equal(
    tokens.some((token) => token.type === 'link' && token.text === 'https://example.com'),
    true,
  );
  assert.equal(plain(tokens), '**bold** [label](https://example.com) https://example.com');
});
