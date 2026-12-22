const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;
const RENDER_PATH_ORIGIN = 'https://render.invalid';

/**
 * True when `value` is a root-relative URL that resolves to its own origin.
 * This is the server-side half of the clean render contract: only same-origin
 * paths may reach a rendered src or href. Protocol-relative URLs, backslash
 * variants, and control characters that the URL parser strips are rejected.
 */
export function isSafeRenderPath(value: string | null | undefined): value is string {
  if (!value || CONTROL_CHARACTERS.test(value)) return false;
  if (!value.startsWith('/')) return false;
  try {
    const url = new URL(value, RENDER_PATH_ORIGIN);
    return (
      url.origin === RENDER_PATH_ORIGIN &&
      (url.protocol === 'http:' || url.protocol === 'https:')
    );
  } catch {
    return false;
  }
}

/**
 * Resolve a value that may reach a src or href. Only root-relative same-origin
 * paths and same-origin blob: URLs are allowed. Returns an absolute URL so
 * callers cannot accidentally change its base later.
 */
export function resolveSafeRenderUrl(
  value: string | null | undefined,
  pageOrigin: string,
): string | undefined {
  if (!value || !pageOrigin || pageOrigin === 'null') return undefined;
  if (CONTROL_CHARACTERS.test(value)) return undefined;

  if (value.startsWith('blob:')) {
    let url: URL;
    try {
      url = new URL(value);
    } catch {
      return undefined;
    }
    if (url.protocol !== 'blob:' || url.origin !== pageOrigin) return undefined;
    return url.href;
  }

  if (!isSafeRenderPath(value)) return undefined;
  let url: URL;
  try {
    url = new URL(value, pageOrigin);
  } catch {
    return undefined;
  }
  if (url.origin !== pageOrigin) return undefined;
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  return url.href;
}
