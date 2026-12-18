/**
 * One line of message text, parsed into the pieces the client renders.
 *
 * This lives in `shared/` because the rules are content, not DOM: the same
 * tokens the browser uses can be asserted in a test without a browser. The
 * parser recognises three things, in this order at every position:
 *
 *   1. `**strong**` — the one emphasis form the composer has always rendered.
 *   2. `[label](target)` and `<target>` — Markdown links, which is how the AI
 *      lanes cite sources (`sourceList()` in `src/ai/search.ts`).
 *   3. Bare `https://`, `http://`, `www.` and e-mail addresses.
 *
 * Only `http:`, `https:` and `mailto:` become links. Everything else — notably
 * `javascript:` and `data:` — stays text, so a hostile message cannot smuggle
 * in a scheme the browser would execute. A URL with a username or password in
 * its authority is also left as text, because its visible text and its real
 * host disagree.
 */

export type RichToken =
  | { readonly type: 'text'; readonly text: string }
  | { readonly type: 'strong'; readonly children: RichToken[] }
  | { readonly type: 'link'; readonly text: string; readonly href: string };

/** A link token's href and its source offsets in the original body. */
export interface RichLinkSpan {
  readonly href: string;
  readonly start: number;
  readonly end: number;
}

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

/** `**text**`; the old renderer's exact shape, kept so emphasis does not change. */
const STRONG = /\*\*([^*\n]+)\*\*/y;

/** A host with a dotted name, optionally with a port, path, query and fragment. */
const BARE_HOST = /^(?:[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?\.)+[A-Za-z]{2,}(?::\d{1,5})?(?:[/?#][^\s<>"']*)?$/;

const TRAILING_PUNCTUATION = new Set([
  '.', ',', ';', ':', '!', '?', '*', '"', "'", '”', '’', '…',
]);
const CLOSING: Record<string, string> = { ')': '(', ']': '[', '}': '{' };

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

interface Scanned {
  text: string;
  /** Null when the candidate was recognised but refused; the caller keeps it as text. */
  href: string | null;
  end: number;
}

function readStrong(
  text: string,
  at: number,
  onLink?: (span: RichLinkSpan) => void,
  baseOffset = 0,
): { token: RichToken; end: number } | null {
  if (!text.startsWith('**', at)) return null;
  STRONG.lastIndex = at;
  const match = STRONG.exec(text);
  if (!match) return null;
  return {
    token: {
      type: 'strong',
      children: parseRichText(match[1] ?? '', onLink, baseOffset + at + 2),
    },
    end: at + match[0].length,
  };
}

function readMarkdownLink(
  text: string,
  at: number,
): { token: RichToken; end: number } | null {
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
): { token: RichToken; end: number } | null {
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

/** Parse one line of message text into text, strong runs and links. */
export function parseRichText(
  text: string,
  onLink?: (span: RichLinkSpan) => void,
  baseOffset = 0,
): RichToken[] {
  const tokens: RichToken[] = [];
  let run = '';
  let at = 0;

  const flush = (): void => {
    if (!run) return;
    tokens.push({ type: 'text', text: run });
    run = '';
  };

  while (at < text.length) {
    const strong = readStrong(text, at, onLink, baseOffset);
    if (strong) {
      flush();
      tokens.push(strong.token);
      at = strong.end;
      continue;
    }

    const markdown = readMarkdownLink(text, at);
    if (markdown) {
      flush();
      tokens.push(markdown.token);
      if (onLink && markdown.token.type === 'link') {
        onLink({
          href: markdown.token.href,
          start: baseOffset + at,
          end: baseOffset + markdown.end,
        });
      }
      at = markdown.end;
      continue;
    }

    const angle = readAngleLink(text, at);
    if (angle) {
      flush();
      tokens.push(angle.token);
      if (onLink && angle.token.type === 'link') {
        onLink({ href: angle.token.href, start: baseOffset + at, end: baseOffset + angle.end });
      }
      at = angle.end;
      continue;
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

/** Extract the link tokens with their offsets, in source order. */
export function findRichLinks(text: string): RichLinkSpan[] {
  const links: RichLinkSpan[] = [];
  parseRichText(text, (span) => links.push(span));
  return links;
}

/** True when `href` is one of the three schemes the renderer will anchor. */
export function isSafeHref(href: string): boolean {
  return /^(?:https?:|mailto:)/i.test(href);
}
