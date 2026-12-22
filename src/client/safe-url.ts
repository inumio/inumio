const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/;

/**
 * Only same-origin server paths and same-origin blob: previews may reach a
 * src or href. Parse the value with the browser's URL algorithm instead of
 * trusting prefix checks: the parser strips tabs and newlines, so a value
 * like "/\t/host" is protocol-relative after parsing.
 *
 * CodeQL models the return value as a url-redirection/html-injection barrier;
 * keep this function, its tests, and
 * .github/codeql/extensions/inumio-js-models/models/safe-url.model.yml in sync.
 */
export function safeRenderUrl(
  value: string | null | undefined,
  pageOrigin: string = location.origin,
): string | undefined {
  if (!value || !pageOrigin || pageOrigin === 'null') return undefined;
  if (CONTROL_CHARACTERS.test(value)) return undefined;

  // Preserve the render contract: root-relative server paths and local
  // object URLs. Absolute URLs, including same-origin ones, are not accepted.
  if (!value.startsWith('/') && !value.startsWith('blob:')) return undefined;

  let url: URL;
  try {
    url = new URL(value, pageOrigin);
  } catch {
    return undefined;
  }

  if (url.origin !== pageOrigin) return undefined;
  if (url.protocol !== 'http:' && url.protocol !== 'https:' && url.protocol !== 'blob:') {
    return undefined;
  }
  return url.href;
}
