/**
 * Inline and block Markdown parsing for chat messages.
 *
 * This lives in `shared/` because the rules are content, not DOM: the same
 * tokens the browser uses can be asserted in a test without a browser.
 *
 * The inline parser recognises, in this order at every position:
 *
 *   1. Backslash escapes.
 *   2. `` `code` `` spans.
 *   3. `**strong**`, `__strong__` and `***strong emphasis***`.
 *   4. `~~strikethrough~~`.
 *   5. `*emphasis*` and `_emphasis_`.
 *   6. `[label](target)` and `<target>` Markdown links.
 *   7. Bare `https://`, `http://`, `www.` and e-mail addresses.
 *
 * Only `http:`, `https:` and `mailto:` become links. Everything else — notably
 * `javascript:` and `data:` — stays text, so a hostile message cannot smuggle
 * in a scheme the browser would execute. A URL with a username or password in
 * its authority is also left as text, because its visible text and its real
 * host disagree.
 *
 * `parseMarkdown()` adds the block layer: headings, paragraphs, fenced and
 * indented code, blockquotes, lists (including task items), tables and rules.
 * The renderer builds DOM nodes from these tokens and never interprets raw
 * HTML, so a message cannot inject markup.
 */

export type RichToken =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'strong'; readonly children: RichToken[] }
  | { readonly type: 'emphasis'; readonly children: RichToken[] }
  | { readonly type: 'strike'; readonly children: RichToken[] }
  | { readonly type: 'code'; readonly text: string }
  | { readonly type: 'link'; readonly text: string; readonly href: string };

/** A link token's href and its source offsets in the original body. */
export interface RichLinkSpan {
  readonly href: string;
  readonly start: number;
  readonly end: number;
}

export type MarkdownAlign = 'left' | 'center' | 'right' | null;

export interface MarkdownListItem {
  readonly blocks: MarkdownBlock[];
  /** Present only for a task-list item: true is checked, false is open. */
  readonly checked?: boolean;
}

export type MarkdownBlock =
  | { readonly type: 'paragraph'; readonly lines: RichToken[][] }
  | {
      readonly type: 'heading';
      readonly level: 1 | 2 | 3 | 4 | 5 | 6;
      readonly inlines: RichToken[];
    }
  | { readonly type: 'code'; readonly language: string | null; readonly text: string }
  | { readonly type: 'quote'; readonly blocks: MarkdownBlock[] }
  | {
      readonly type: 'list';
      readonly ordered: boolean;
      readonly start: number;
      readonly items: MarkdownListItem[];
    }
  | {
      readonly type: 'table';
      readonly align: MarkdownAlign[];
      readonly header: RichToken[][];
      readonly rows: RichToken[][][];
    }
  | { readonly type: 'rule' };

/** `https?://…`, case-insensitive, stopping at whitespace and quote angles. */
const SCHEME_URL = /https?:\/\/[^\s<>"']+/iy;

/** `www.…`, the scheme-less form a browser address bar often gives. */
const WWW_URL = /www\.[^\s<>"']+/iy;

/**
 * One e-mail address. The local part is intentionally narrower than RFC 5322:
 * `?`, `#` and `&` are legal there but would start a `mailto:` header, and no
 * address in the room needs them.
 */
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+/y;
const EMAIL_FULL = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/** A host with a dotted name, optionally with a port, path, query and fragment. */
const BARE_HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}(?::\d{1,5})?(?:[/?#][^\s<>"']*)?$/;

const TRAILING_PUNCTUATION = new Set([
  '.', ',', ';', ':', '!', '?', '*', '"', "'", '”', '’', '…',
]);
const CLOSING: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

/** The punctuation CommonMark lets a backslash escape. */
const ESCAPABLE = new Set('!"#$%&\'()*+,-./:;<=>?@[\\]^_`{|}~');

function sticky(expression: RegExp, text: string, at: number): string | null {
  expression.lastIndex = at;
  const match = expression.exec(text);
  return match ? match[0] : null;
}

function count(text: string, character: string): number {
  let total = 0;
  for (const entry of text) if (entry === character) total += 1;
  return total;
}

/**
 * Trim sentence punctuation from the end of a match. A closing bracket is only
 * removed while it is unbalanced, so `…/Foo_(bar)` keeps its `)` but a URL
 * wrapped in prose parentheses drops the wrapper's.
 */
function trimTrailing(raw: string): string {
  let end = raw.length;
  while (end > 0) {
    const character = raw[end - 1] ?? '';
    if (TRAILING_PUNCTUATION.has(character)) {
      end -= 1;
      continue;
    }
    const opening = CLOSING[character];
    if (opening) {
      const slice = raw.slice(0, end);
      if (count(slice, character) > count(slice, opening)) {
        end -= 1;
        continue;
      }
    }
    break;
  }
  return raw.slice(0, end);
}

function httpHref(raw: string): string | null {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  if (!url.hostname) return null;
  // `https://trusted.example@evil.example/` reads as one site and lands on
  // another. Leave it as text; the reader can still see the whole token.
  if (url.username || url.password) return null;
  return url.href;
}

function emailHref(address: string): string | null {
  return EMAIL_FULL.test(address) ? `mailto:${address}` : null;
}

/**
 * Resolve an explicit target (a Markdown or angle-bracket link). Unlike the
 * free-scanning autolinker this accepts a bare host, because the author marked
 * it as a target with brackets and meant it.
 */
function resolveTarget(raw: string): string | null {
  const value = raw.trim();
  if (!value) return null;
  if (/^https?:\/\//i.test(value)) return httpHref(value);
  if (/^www\./i.test(value)) {
    const href = httpHref(`https://${value}`);
    if (!href) return null;
    return href.startsWith('https://www.') ? href : null;
  }
  if (/^mailto:/i.test(value)) return emailHref(value.slice('mailto:'.length));
  if (EMAIL_FULL.test(value)) return emailHref(value);
  if (BARE_HOST.test(value)) return httpHref(`https://${value}`);
  return null;
}

/** True when the delimiter at `at` is preceded by an odd number of backslashes. */
function isEscaped(text: string, at: number): boolean {
  let slashes = 0;
  for (let index = at - 1; index >= 0 && text[index] === '\\'; index -= 1) slashes += 1;
  return slashes % 2 === 1;
}

/** Find the next run of `character` at least `minLength` long and pick its tail. */
function findClosingRun(
  text: string,
  from: number,
  character: string,
  minLength: number,
  exactLength = false,
): { start: number; end: number } | null {
  let index = from;
  while (index < text.length) {
    const found = text.indexOf(character, index);
    if (found === -1) return null;
    if (isEscaped(text, found)) {
      index = found + 1;
      continue;
    }
    let end = found;
    while (text[end] === character) end += 1;
    const length = end - found;
    if (length >= minLength && (!exactLength || length === minLength)) {
      // For a run longer than the delimiter, the delimiter is its tail: the
      // leading characters belong to the inner emphasis/strong span.
      return { start: end - minLength, end };
    }
    index = end;
  }
  return null;
}

interface DelimitedResult {
  token: RichToken;
  end: number;
}

function readCodeSpan(text: string, at: number): DelimitedResult | null {
  if (text[at] !== '`') return null;
  let run = 0;
  while (text[at + run] === '`') run += 1;
  let index = at + run;
  while (index < text.length) {
    const found = text.indexOf('`', index);
    if (found === -1) return null;
    let end = found;
    while (text[end] === '`') end += 1;
    if (end - found === run) {
      let content = text.slice(at + run, found);
      if (
        content.length >= 2 &&
        content.startsWith(' ') &&
        content.endsWith(' ') &&
        /[^ ]/.test(content)
      ) {
        content = content.slice(1, -1);
      }
      return { token: { type: 'code', text: content }, end };
    }
    index = end;
  }
  return null;
}

function readStrong(
  text: string,
  at: number,
  onLink: ((span: RichLinkSpan) => void) | undefined,
  baseOffset: number,
  markdown: boolean,
  codeSpans: boolean,
): DelimitedResult | null {
  const character = text[at];
  if (character !== '*' && character !== '_') return null;
  const triple = character.repeat(3);
  if (markdown && text.startsWith(triple, at)) {
    if (character === '_' && at > 0 && /[A-Za-z0-9]/.test(text[at - 1] ?? '')) return null;
    const close = findClosingRun(text, at + 3, character, 3);
    if (!close) return null;
    const content = text.slice(at + 3, close.start);
    if (!content || /^\s/.test(content) || /\s$/.test(content)) return null;
    const children = parseInline(content, onLink, baseOffset + at + 3, markdown, codeSpans);
    return {
      token: {
        type: 'strong',
        children: [{ type: 'emphasis', children }],
      },
      end: close.end,
    };
  }
  const double = character.repeat(2);
  if (!markdown || !text.startsWith(double, at)) return null;
  if (character === '_') {
    if (at > 0 && /[A-Za-z0-9]/.test(text[at - 1] ?? '')) return null;
    if (text[at + 2] === '_') return null;
  }
  const close = findClosingRun(text, at + 2, character, 2);
  if (!close) return null;
  const content = text.slice(at + 2, close.start);
  if (!content || /^\s/.test(content) || /\s$/.test(content)) return null;
  if (character === '_' && close.end < text.length && /[A-Za-z0-9]/.test(text[close.end] ?? '')) {
    return null;
  }
  return {
    token: {
      type: 'strong',
      children: parseInline(content, onLink, baseOffset + at + 2, markdown, codeSpans),
    },
    end: close.end,
  };
}

function readStrike(
  text: string,
  at: number,
  onLink: ((span: RichLinkSpan) => void) | undefined,
  baseOffset: number,
  markdown: boolean,
  codeSpans: boolean,
): DelimitedResult | null {
  if (!markdown || !text.startsWith('~~', at)) return null;
  const close = findClosingRun(text, at + 2, '~', 2);
  if (!close) return null;
  const content = text.slice(at + 2, close.start);
  if (!content || /^\s/.test(content) || /\s$/.test(content)) return null;
  return {
    token: {
      type: 'strike',
      children: parseInline(content, onLink, baseOffset + at + 2, markdown, codeSpans),
    },
    end: close.end,
  };
}

function readEmphasis(
  text: string,
  at: number,
  onLink: ((span: RichLinkSpan) => void) | undefined,
  baseOffset: number,
  markdown: boolean,
  codeSpans: boolean,
): DelimitedResult | null {
  const character = text[at];
  if (!markdown || (character !== '*' && character !== '_')) return null;
  if (text[at + 1] === character) return null;
  if (character === '_') {
    if (at > 0 && /[A-Za-z0-9]/.test(text[at - 1] ?? '')) return null;
  }
  const close = findClosingRun(text, at + 1, character, 1, true);
  if (!close) return null;
  if (character === '_' && close.end < text.length) {
    if (/[A-Za-z0-9]/.test(text[close.end] ?? '')) return null;
  }
  const content = text.slice(at + 1, close.start);
  if (!content || /^\s/.test(content) || /\s$/.test(content)) return null;
  return {
    token: {
      type: 'emphasis',
      children: parseInline(content, onLink, baseOffset + at + 1, markdown, codeSpans),
    },
    end: close.end,
  };
}

function readMarkdownLink(
  text: string,
  at: number,
): DelimitedResult | null {
  if (text[at] !== '[') return null;
  const closeBracket = text.indexOf(']', at + 1);
  if (closeBracket <= at + 1) return null;
  if (text[closeBracket + 1] !== '(') return null;

  let depth = 1;
  let end = closeBracket + 2;
  for (; end < text.length; end += 1) {
    const character = text[end];
    if (character === '(') depth += 1;
    else if (character === ')') {
      depth -= 1;
      if (depth === 0) break;
    }
  }
  if (depth !== 0) return null;

  const label = text.slice(at + 1, closeBracket);
  if (!label.trim()) return null;
  const href = resolveTarget(text.slice(closeBracket + 2, end));
  if (!href) return null;
  return {
    token: { type: 'link', text: label, href },
    end: end + 1,
  };
}

function readAngleLink(
  text: string,
  at: number,
): DelimitedResult | null {
  if (text[at] !== '<') return null;
  const close = text.indexOf('>', at + 1);
  if (close === -1) return null;
  const target = text.slice(at + 1, close).trim();
  if (!target || /\s/.test(target)) return null;
  const href = resolveTarget(target);
  if (!href) return null;
  return {
    token: { type: 'link', text: target, href },
    end: close + 1,
  };
}

/** A token may only start at a word boundary; otherwise `xhttps://…` is a word. */
function startsToken(text: string, at: number): boolean {
  if (at === 0) return true;
  return !/[A-Za-z0-9_.@/%-]/.test(text[at - 1] ?? '');
}

interface Scanned {
  text: string;
  /** Null when the candidate was recognised but refused; the caller keeps it as text. */
  href: string | null;
  end: number;
}

function readAutolink(text: string, at: number): Scanned | null {
  if (!startsToken(text, at)) return null;

  const scheme = sticky(SCHEME_URL, text, at);
  if (scheme) {
    const visible = trimTrailing(scheme);
    return { text: visible, href: httpHref(visible), end: at + visible.length };
  }

  const www = sticky(WWW_URL, text, at);
  if (www) {
    const visible = trimTrailing(www);
    return { text: visible, href: resolveTarget(visible), end: at + visible.length };
  }

  const email = sticky(EMAIL, text, at);
  if (email) {
    const visible = trimTrailing(email);
    return { text: visible, href: emailHref(visible), end: at + visible.length };
  }

  return null;
}

function parseInline(
  text: string,
  onLink: ((span: RichLinkSpan) => void) | undefined,
  baseOffset: number,
  markdown: boolean,
  codeSpans = true,
): RichToken[] {
  const tokens: RichToken[] = [];
  let run = '';
  let at = 0;

  const flush = (): void => {
    if (!run) return;
    tokens.push({ type: 'text', text: run });
    run = '';
  };

  const pushDelimited = (matched: DelimitedResult | null): boolean => {
    if (!matched) return false;
    flush();
    tokens.push(matched.token);
    at = matched.end;
    return true;
  };

  while (at < text.length) {
    if (markdown && text[at] === '\\' && at + 1 < text.length) {
      const escaped = text[at + 1] ?? '';
      if (ESCAPABLE.has(escaped)) {
        run += escaped;
        at += 2;
        continue;
      }
    }

    if (markdown && codeSpans && pushDelimited(readCodeSpan(text, at))) continue;
    if (markdown && pushDelimited(readStrong(text, at, onLink, baseOffset, markdown, codeSpans))) continue;
    if (markdown && pushDelimited(readStrike(text, at, onLink, baseOffset, markdown, codeSpans))) continue;
    if (markdown && pushDelimited(readEmphasis(text, at, onLink, baseOffset, markdown, codeSpans))) continue;

    if (markdown) {
      const markdownLink = readMarkdownLink(text, at);
      if (markdownLink) {
        flush();
        tokens.push(markdownLink.token);
        if (onLink && markdownLink.token.type === 'link') {
          onLink({
            href: markdownLink.token.href,
            start: baseOffset + at,
            end: baseOffset + markdownLink.end,
          });
        }
        at = markdownLink.end;
        continue;
      }

      const angle = readAngleLink(text, at);
      if (angle) {
        flush();
        tokens.push(angle.token);
        if (onLink && angle.token.type === 'link') {
          onLink({
            href: angle.token.href,
            start: baseOffset + at,
            end: baseOffset + angle.end,
          });
        }
        at = angle.end;
        continue;
      }
    }

    const link = readAutolink(text, at);
    if (link) {
      if (link.href) {
        flush();
        tokens.push({ type: 'link', text: link.text, href: link.href });
        if (onLink) {
          onLink({ href: link.href, start: baseOffset + at, end: baseOffset + link.end });
        }
      } else {
        // A refused candidate (`https://user@host`, a malformed www token) is
        // consumed whole so an inner e-mail cannot be picked up as a second link.
        run += link.text;
      }
      at = link.end;
      continue;
    }

    run += text[at] ?? '';
    at += 1;
  }

  flush();
  return tokens;
}

/** Parse one line of message text into inline tokens, including Markdown forms. */
export function parseRichText(
  text: string,
  onLink?: (span: RichLinkSpan) => void,
  baseOffset = 0,
): RichToken[] {
  return parseInline(text, onLink, baseOffset, true);
}

/**
 * Parse one line without Markdown syntax: only bare URLs, `www.` hosts and
 * e-mail addresses become links. Used when the workspace has Markdown off.
 */
export function parsePlainText(
  text: string,
  onLink?: (span: RichLinkSpan) => void,
  baseOffset = 0,
): RichToken[] {
  return parseInline(text, onLink, baseOffset, false);
}

/** Extract the link tokens with their offsets, in source order. */
export function findRichLinks(text: string): RichLinkSpan[] {
  const links: RichLinkSpan[] = [];
  // Vision resolves image URLs from the raw message, including one a person
  // wrapped in backticks. Keep that scan independent of Markdown code spans.
  parseInline(text, (span) => links.push(span), 0, true, false);
  return links;
}

/** True when `href` is one of the three schemes the renderer will anchor. */
export function isSafeHref(href: string): boolean {
  return /^(?:https?:|mailto:)/i.test(href);
}

/* --------------------------------------------------------------- block layer */

const ATX_HEADING = /^ {0,3}(#{1,6})(?:[ \t]+(.*)|[ \t]*)$/;
const SETEXT_UNDERLINE = /^ {0,3}(=+|-+)[ \t]*$/;
const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const HORIZONTAL_RULE = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const LIST_MARKER = /^( {0,3})([-*+]|\d{1,9}[.)])([ \t]+|$)(.*)$/;
const TASK_MARKER = /^\[([ xX])\]([ \t]+|$)(.*)$/;
const TABLE_DELIMITER_CELL = /^:?-+:?$/;

function isBlank(line: string): boolean {
  return /^\s*$/.test(line);
}

function indentColumns(line: string): number {
  let columns = 0;
  for (const character of line) {
    if (character === ' ') columns += 1;
    else if (character === '\t') columns += 4 - (columns % 4);
    else break;
  }
  return columns;
}

function stripIndent(line: string, columns: number): string {
  let used = 0;
  let index = 0;
  while (index < line.length && used < columns) {
    const character = line[index];
    if (character === ' ') {
      used += 1;
      index += 1;
    } else if (character === '\t') {
      const next = used + (4 - (used % 4));
      if (next <= columns) {
        used = next;
        index += 1;
      } else {
        return `${' '.repeat(next - columns)}${line.slice(index + 1)}`;
      }
    } else {
      break;
    }
  }
  return line.slice(index);
}

function stripUpTo3Indent(line: string): string {
  return line.replace(/^ {1,3}/, '');
}

function matchAtxHeading(
  line: string,
): { level: 1 | 2 | 3 | 4 | 5 | 6; text: string } | null {
  const match = ATX_HEADING.exec(line);
  if (!match) return null;
  const level = match[1]?.length;
  if (!level || level < 1 || level > 6) return null;
  const content = (match[2] ?? '').replace(/[ \t]+#+[ \t]*$/, '').trim();
  return { level: level as 1 | 2 | 3 | 4 | 5 | 6, text: content };
}

function isClosingFence(line: string, character: string, minimumLength: number): boolean {
  const match = /^ {0,3}(`+|~+)[ \t]*$/.exec(line);
  if (!match) return false;
  const run = match[1] ?? '';
  return run[0] === character && run.length >= minimumLength;
}

function matchListMarker(line: string): {
  indent: number;
  ordered: boolean;
  marker: string;
  rest: string;
  contentIndent: number;
  start: number;
} | null {
  const match = LIST_MARKER.exec(line);
  if (!match) return null;
  const indent = (match[1] ?? '').length;
  const marker = match[2] ?? '';
  const gap = match[3] ?? '';
  const rest = match[4] ?? '';
  // A tab in the gap counts as up to four columns; one space is always the minimum.
  const gapColumns = Math.max(1, indentColumns(gap));
  const ordered = /\d/.test(marker[0] ?? '');
  const start = ordered ? Number.parseInt(marker, 10) : 1;
  return {
    indent,
    ordered,
    marker,
    rest,
    contentIndent: indent + marker.length + gapColumns,
    start: Number.isFinite(start) ? start : 1,
  };
}

function startsBlock(line: string): boolean {
  return (
    matchAtxHeading(line) !== null ||
    isHorizontalRule(line) ||
    FENCE_OPEN.test(line) ||
    /^ {0,3}>/.test(line) ||
    matchListMarker(line) !== null
  );
}

function isHorizontalRule(line: string): boolean {
  return HORIZONTAL_RULE.test(line);
}

function splitTableRow(line: string): string[] {
  let value = line.trim();
  if (value.startsWith('|')) value = value.slice(1);
  if (value.endsWith('|') && !value.endsWith('\\|')) value = value.slice(0, -1);
  const cells: string[] = [];
  let current = '';
  let inCode = false;
  for (let index = 0; index < value.length; index += 1) {
    const character = value[index] ?? '';
    if (character === '\\' && index + 1 < value.length) {
      current += character;
      current += value[index + 1] ?? '';
      index += 1;
      continue;
    }
    if (character === '`') {
      inCode = !inCode;
      current += character;
      continue;
    }
    if (character === '|' && !inCode) {
      cells.push(current.trim());
      current = '';
      continue;
    }
    current += character;
  }
  cells.push(current.trim());
  return cells;
}

function isTableStart(lines: string[], index: number): boolean {
  const header = lines[index];
  const delimiter = lines[index + 1];
  if (header === undefined || delimiter === undefined) return false;
  if (!header.includes('|')) return false;
  if (!delimiter.includes('|') && !header.startsWith('|')) return false;
  const headerCells = splitTableRow(header);
  const delimiterCells = splitTableRow(delimiter);
  if (headerCells.length === 0 || headerCells.length !== delimiterCells.length) return false;
  return delimiterCells.every((cell) => TABLE_DELIMITER_CELL.test(cell));
}

function tableAlign(cell: string): MarkdownAlign {
  const left = cell.startsWith(':');
  const right = cell.endsWith(':');
  if (left && right) return 'center';
  if (left) return 'left';
  if (right) return 'right';
  return null;
}

function parseBlocks(lines: string[]): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let index = 0;

  while (index < lines.length) {
    const line = lines[index] ?? '';

    if (isBlank(line)) {
      index += 1;
      continue;
    }

    const fence = FENCE_OPEN.exec(line);
    if (fence) {
      const marker = fence[1] ?? '```';
      const info = fence[2] ?? '';
      const character = marker[0] ?? '`';
      if (character === '`' && info.includes('`')) {
        // A backtick fence's info string may not contain a backtick; treat as text.
      } else {
        const openingIndent = indentColumns(line);
        const language = info.trim().split(/\s+/)[0] || null;
        const body: string[] = [];
        index += 1;
        while (index < lines.length) {
          const current = lines[index] ?? '';
          if (isClosingFence(current, character, marker.length)) {
            index += 1;
            break;
          }
          body.push(stripIndent(current, openingIndent));
          index += 1;
        }
        blocks.push({ type: 'code', language, text: body.join('\n') });
        continue;
      }
    }

    if (indentColumns(line) >= 4) {
      const body: string[] = [];
      while (index < lines.length) {
        const current = lines[index] ?? '';
        if (isBlank(current)) {
          body.push('');
          index += 1;
          continue;
        }
        if (indentColumns(current) < 4) break;
        body.push(stripIndent(current, 4));
        index += 1;
      }
      while (body.length > 0 && isBlank(body[body.length - 1] ?? '')) body.pop();
      if (body.length > 0) blocks.push({ type: 'code', language: null, text: body.join('\n') });
      continue;
    }

    const heading = matchAtxHeading(line);
    if (heading) {
      blocks.push({
        type: 'heading',
        level: heading.level,
        inlines: parseRichText(heading.text),
      });
      index += 1;
      continue;
    }

    if (isHorizontalRule(line)) {
      blocks.push({ type: 'rule' });
      index += 1;
      continue;
    }

    if (/^ {0,3}>/.test(line)) {
      const inner: string[] = [];
      while (index < lines.length) {
        const current = lines[index] ?? '';
        const match = /^ {0,3}> ?(.*)$/.exec(current);
        if (!match) break;
        inner.push(match[1] ?? '');
        index += 1;
      }
      blocks.push({ type: 'quote', blocks: parseBlocks(inner) });
      continue;
    }

    if (isTableStart(lines, index)) {
      const headerCells = splitTableRow(lines[index] ?? '');
      const delimiterCells = splitTableRow(lines[index + 1] ?? '');
      const align = delimiterCells.map(tableAlign);
      const header = headerCells.map((cell) => parseRichText(cell));
      const rows: RichToken[][][] = [];
      index += 2;
      while (index < lines.length) {
        const current = lines[index] ?? '';
        if (isBlank(current) || !current.includes('|')) break;
        const cells = splitTableRow(current);
        rows.push(
          headerCells.map((_, column) => {
            const cell = cells[column] ?? '';
            return parseRichText(cell);
          }),
        );
        index += 1;
      }
      blocks.push({ type: 'table', align, header, rows });
      continue;
    }

    const firstMarker = matchListMarker(line);
    if (firstMarker) {
      const ordered = firstMarker.ordered;
      const baseIndent = firstMarker.indent;
      const start = firstMarker.start;
      const items: MarkdownListItem[] = [];
      while (index < lines.length) {
        const marker = matchListMarker(lines[index] ?? '');
        if (!marker || marker.ordered !== ordered || marker.indent !== baseIndent) break;
        const contentIndent = marker.contentIndent;
        const contentLines: string[] = [];
        if (marker.rest.length > 0) contentLines.push(marker.rest);
        index += 1;

        while (index < lines.length) {
          const current = lines[index] ?? '';
          if (isBlank(current)) {
            let next = index + 1;
            while (next < lines.length && isBlank(lines[next] ?? '')) next += 1;
            if (next >= lines.length) {
              index = next;
              break;
            }
            const nextLine = lines[next] ?? '';
            const nextMarker = matchListMarker(nextLine);
            if (nextMarker && nextMarker.indent === baseIndent && nextMarker.ordered === ordered) {
              index = next;
              break;
            }
            if (indentColumns(nextLine) >= contentIndent) {
              contentLines.push('');
              index += 1;
              continue;
            }
            index = next;
            break;
          }

          const nextMarker = matchListMarker(current);
          if (nextMarker && nextMarker.indent === baseIndent && nextMarker.ordered === ordered) {
            break;
          }
          if (indentColumns(current) >= contentIndent) {
            contentLines.push(stripIndent(current, contentIndent));
            index += 1;
            continue;
          }
          if (nextMarker && nextMarker.indent > baseIndent) {
            contentLines.push(stripIndent(current, baseIndent + 2));
            index += 1;
            continue;
          }
          if (!startsBlock(current)) {
            contentLines.push(stripUpTo3Indent(current));
            index += 1;
            continue;
          }
          break;
        }

        let checked: boolean | undefined;
        if (contentLines.length > 0) {
          const task = TASK_MARKER.exec(contentLines[0] ?? '');
          if (task) {
            checked = (task[1] ?? '').toLowerCase() === 'x';
            contentLines[0] = task[3] ?? '';
          }
        }
        while (contentLines.length > 0 && isBlank(contentLines[contentLines.length - 1] ?? '')) {
          contentLines.pop();
        }
        const itemBlocks = contentLines.length > 0 ? parseBlocks(contentLines) : [];
        items.push(checked === undefined ? { blocks: itemBlocks } : { blocks: itemBlocks, checked });
      }
      blocks.push({ type: 'list', ordered, start, items });
      continue;
    }

    // Paragraph, possibly followed by a setext underline. In chat a single new
    // line is a visible break, so each source line keeps its own token list.
    const paragraphLines: string[] = [];
    let setextLevel: 1 | 2 | undefined;
    while (index < lines.length) {
      const current = lines[index] ?? '';
      if (isBlank(current)) break;
      if (paragraphLines.length > 0) {
        const setext = SETEXT_UNDERLINE.exec(current);
        if (setext) {
          setextLevel = (setext[1] ?? '').startsWith('=') ? 1 : 2;
          index += 1;
          break;
        }
        if (startsBlock(current) || isTableStart(lines, index)) break;
      }
      paragraphLines.push(stripUpTo3Indent(current).trimEnd());
      index += 1;
    }
    if (setextLevel !== undefined) {
      blocks.push({
        type: 'heading',
        level: setextLevel,
        inlines: parseRichText(paragraphLines.join(' ').trim()),
      });
    } else if (paragraphLines.length > 0) {
      blocks.push({
        type: 'paragraph',
        lines: paragraphLines.map((paragraphLine) => parseRichText(paragraphLine)),
      });
    }
  }

  return blocks;
}

/** Parse a full message body into Markdown blocks. */
export function parseMarkdown(source: string): MarkdownBlock[] {
  return parseBlocks(source.replace(/\r\n?/g, '\n').split('\n'));
}
