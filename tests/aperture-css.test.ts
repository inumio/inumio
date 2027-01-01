import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { TABLET_ROOM_LIST_MIN_WIDTH } from '../src/shared/layout.js';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const css = fs.readFileSync(path.join(repoRoot, 'public', 'aperture.css'), 'utf8');

/** Split a selector list on top-level commas only (commas inside :is() stay put). */
function splitSelectors(prelude: string): string[] {
  const selectors: string[] = [];
  let depth = 0;
  let start = 0;
  for (let index = 0; index < prelude.length; index += 1) {
    const char = prelude[index];
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth -= 1;
    else if (char === ',' && depth === 0) {
      selectors.push(prelude.slice(start, index).trim());
      start = index + 1;
    }
  }
  const last = prelude.slice(start).trim();
  if (last) selectors.push(last);
  return selectors;
}

function styleRules(source: string): Array<{ selector: string; body: string }> {
  const clean = source.replace(/\/\*[\s\S]*?\*\//g, '');
  const rules: Array<{ selector: string; body: string }> = [];
  function scan(text: string): void {
    let index = 0;
    while (index < text.length) {
      while (index < text.length && /\s/.test(text[index] ?? '')) index += 1;
      if (index >= text.length) return;
      const open = text.indexOf('{', index);
      if (open < 0) return;
      const prelude = text.slice(index, open).trim();
      let depth = 1;
      let close = open + 1;
      while (close < text.length && depth > 0) {
        if (text[close] === '{') depth += 1;
        else if (text[close] === '}') depth -= 1;
        close += 1;
      }
      const body = text.slice(open + 1, close - 1);
      if (prelude.startsWith('@')) {
        if (/^@(media|supports|layer)\b/.test(prelude)) scan(body);
      } else {
        for (const selector of splitSelectors(prelude)) rules.push({ selector, body });
      }
      index = close;
    }
  }
  scan(clean);
  return rules;
}

test('every Aperture rule is scoped to the phone or tablet layout', () => {
  const rules = styleRules(css);
  assert.ok(rules.length > 50, 'the stylesheet has real rules');
  for (const rule of rules) {
    assert.match(
      rule.selector,
      /(?:html:is\(\[data-layout="phone"\], \[data-layout="tablet"\]\)|html\[data-layout="(?:phone|tablet)"\])/,
      `unscoped selector: ${rule.selector}`,
    );
  }
});

test('Aperture keeps safe areas, blur fallbacks and touch-visible message actions', () => {
  assert.match(css, /env\(safe-area-inset-(?:top|bottom|left|right)/);
  assert.match(css, /-webkit-backdrop-filter:/);
  assert.match(css, /@supports not \(\(-webkit-backdrop-filter/);
  assert.match(css, /\.message\.actions-open \.message-actions\s*\{[^}]*display:\s*flex/);
  assert.match(css, /\.message-touch-menu/);
  assert.match(css, /--ap-touch:\s*44px/);
  assert.match(css, /min-height:\s*var\(--ap-touch\)/);
  assert.match(css, /font-size:\s*1rem/);
  assert.match(
    css,
    /\.modal-body\s*\{[^}]*flex:\s*1;[^}]*min-height:\s*0;[^}]*overflow-y:\s*auto;/,
    'full-screen sheets must give their body the scrolling height',
  );
  assert.doesNotMatch(
    css,
    /\.modal-card > \.modal-body\s*\{[^}]*flex:\s*none/,
    'the modal body must not be pinned to its content height',
  );
});

test('tablet shell uses the plan width and the 980 px list threshold', () => {
  assert.equal(TABLET_ROOM_LIST_MIN_WIDTH, 980);
  assert.match(css, /@media \(max-width: 979\.98px\)/);
  assert.match(css, /html\[data-layout="tablet"\] \.sidebar\s*\{[^}]*width:\s*330px/);
});

test('short landscape phones compact the header and dock instead of losing the content', () => {
  assert.match(css, /@media \(orientation: landscape\) and \(max-height: 480px\)/);
  assert.match(css, /html\[data-layout="phone"\] \.aperture-chats-heading h1\s*\{[^}]*font-size:\s*1\.5rem/);
  assert.match(css, /html\[data-layout="phone"\] \.aperture-nav\s*\{[^}]*bottom:/);
});

test('links and mentions stay legible inside the blue own-message bubble', () => {
  const ownBubble = 'html:is\\(\\[data-layout="phone"\\], \\[data-layout="tablet"\\]\\) \\.message\\.message-own \\.message-body';
  assert.match(
    css,
    new RegExp(`${ownBubble} \\.message-link,\\s*${ownBubble} \\.mention\\s*\\{[^}]*color:\\s*#ffffff`),
    'the own-message bubble recolours links and mentions',
  );
  assert.match(
    css,
    new RegExp(`${ownBubble} \\.message-link\\s*\\{[^}]*text-decoration:\\s*underline`),
    'links are underlined when colour no longer distinguishes them',
  );
  assert.match(
    css,
    new RegExp(`${ownBubble} \\.mention\\s*\\{[^}]*background:\\s*rgba\\(255, 255, 255, 0\\.18\\)`),
    'the mention pill keeps its shape against the blue bubble',
  );
});

test('the mobile typing line sits above the composer box, not under it', () => {
  const mobileTypingRule = css.match(
    /html:is\(\[data-layout="phone"\], \[data-layout="tablet"\]\) \.typing-indicator\s*\{([^}]*)\}/,
  );
  assert.ok(mobileTypingRule, 'the mobile typing line rule exists');
  assert.match(
    mobileTypingRule[1] ?? '',
    /position:\s*static/,
    'the line takes its own row so the composer box cannot cover it',
  );
  assert.match(
    mobileTypingRule[1] ?? '',
    /margin:\s*0 0 0\.25rem 1rem/,
    'the line keeps a gap above the box and its inset from the edge',
  );
});
