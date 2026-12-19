/**
 * One short phrase for a failed image-service request. The caller adds the surrounding
 * sentence so the admin connection check and a member's generation error can say the
 * same thing without exposing a JavaScript error name.
 */
export function networkFailureDetail(error: unknown): string {
  if (!(error instanceof Error)) return 'the connection failed';
  if (error.name === 'TimeoutError' || error.name === 'AbortError') {
    return 'the connection timed out';
  }
  const code = networkCode(error);
  switch (code) {
    case 'ECONNREFUSED':
      return 'the connection was refused';
    case 'ENOTFOUND':
    case 'EAI_AGAIN':
      return 'the host could not be found';
    case 'EHOSTUNREACH':
    case 'ENETUNREACH':
      return 'the host is unreachable';
    case 'ECONNRESET':
      return 'the connection was reset';
    case 'ETIMEDOUT':
      return 'the connection timed out';
    default:
      break;
  }
  const cause = (error as { cause?: unknown }).cause;
  if (
    cause &&
    typeof cause === 'object' &&
    'message' in cause &&
    typeof (cause as { message?: unknown }).message === 'string' &&
    /bad port/i.test((cause as { message: string }).message)
  ) {
    return 'that port is not allowed';
  }
  return 'the connection failed';
}

function networkCode(error: unknown, depth = 0): string | undefined {
  if (!error || typeof error !== 'object' || depth > 2) return undefined;
  const source = error as { code?: unknown; cause?: unknown; errors?: unknown };
  if (typeof source.code === 'string') return source.code;
  if (Array.isArray(source.errors)) {
    for (const nested of source.errors) {
      const code = networkCode(nested, depth + 1);
      if (code) return code;
    }
  }
  return networkCode(source.cause, depth + 1);
}
