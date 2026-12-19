import type http from 'node:http';

/**
 * Linux lets independent processes share a bound TCP port when every listener sets
 * SO_REUSEPORT. The updater relies on that to keep the public port held by the
 * maintenance front while the application stops and starts. Node exposes the option
 * only on supported platforms, so it is enabled only on Linux; the release package
 * ships a runtime that understands it.
 */
export const reusePort = process.platform === 'linux';

export async function listenHttpServer(
  server: http.Server,
  host: string,
  port: number,
): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => reject(error);
    server.once('error', onError);
    server.listen({ host, port, reusePort }, () => {
      server.off('error', onError);
      resolve();
    });
  });
}
