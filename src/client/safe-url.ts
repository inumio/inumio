import { resolveSafeRenderUrl } from '../shared/render-url.js';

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
  return resolveSafeRenderUrl(value, pageOrigin);
}
