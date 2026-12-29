import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { reusePort } from '../server/listen.js';

/**
 * A tiny unprivileged front that serves the public address while the application is
 * stopped for an update. It shares the port with the application through SO_REUSEPORT
 * during each handoff, serves the self-contained maintenance page and refuses API
 * traffic; the page reloads itself with the Retry-After/Refresh timing until the real
 * application owns the address again. It has no release, state or data access.
 */
const here = path.dirname(fileURLToPath(import.meta.url));
const pagePath = path.resolve(here, '..', '..', 'public', 'updating.html');
const fallback =
  '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Inumio is updating</title></head><body style="font-family:system-ui,sans-serif;background:#f2f3f5;color:#2f343d;display:grid;place-items:center;min-height:100vh;margin:0"><main style="width:min(480px,90vw);background:#fff;padding:36px;border-radius:6px"><h1 style="margin-top:0">Inumio is updating</h1><p>Chat is briefly unavailable while this workspace is updated. Your messages and files are safe.</p><p>This page will return to Inumio automatically when it is ready.</p></main></body></html>';
let page = fallback;
try {
  page = fs.readFileSync(pagePath, 'utf8');
} catch {
  // The self-contained fallback keeps the maintenance front useful without the asset.
}
const markPath = path.resolve(here, '..', '..', 'public', 'brand', 'inumio-mark-512.png');
let mark: Buffer | undefined;
try {
  mark = fs.readFileSync(markPath);
} catch {
  // The page still works if the product mark is missing from the release tree.
}
const assetFiles = new Map<string, { body: Buffer; type: string }>();
for (const [route, file, type] of [
  ['/aperture.css', 'aperture.css', 'text/css; charset=utf-8'],
  ['/layout-boot.js', 'layout-boot.js', 'text/javascript; charset=utf-8'],
  ['/favicon.ico', 'favicon.ico', 'image/x-icon'],
  ['/brand/favicon-32x32.png', 'brand/favicon-32x32.png', 'image/png'],
  ['/brand/apple-touch-icon.png', 'brand/apple-touch-icon.png', 'image/png'],
] as const) {
  try {
    assetFiles.set(route, {
      body: fs.readFileSync(path.resolve(here, '..', '..', 'public', file)),
      type,
    });
  } catch {
    // The page still works without an asset the release tree may not carry.
  }
}

const host = process.env.HOST || '127.0.0.1';
const rawPort = process.env.PORT || '3300';
if (!/^\d+$/.test(rawPort)) {
  console.error('maintenance: PORT is not valid');
  process.exit(1);
}
const port = Number(rawPort);
if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
  console.error('maintenance: PORT is out of range');
  process.exit(1);
}

const securityHeaders: Record<string, string> = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'X-Robots-Tag': 'noindex',
};
const maintenanceCsp =
  "default-src 'none'; script-src 'self'; style-src 'unsafe-inline' 'self'; img-src 'self' data:; base-uri 'none'; frame-ancestors 'none'; form-action 'none'";

const server = http.createServer((request, response) => {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (
    url.pathname === '/brand/inumio-mark-512.png' &&
    mark &&
    (request.method === 'GET' || request.method === 'HEAD')
  ) {
    response.writeHead(200, {
      ...securityHeaders,
      'Content-Type': 'image/png',
      'Content-Length': String(mark.length),
      'Cache-Control': 'no-store',
    });
    response.end(request.method === 'HEAD' ? undefined : mark);
    return;
  }
  const asset = assetFiles.get(url.pathname);
  if (asset && (request.method === 'GET' || request.method === 'HEAD')) {
    response.writeHead(200, {
      ...securityHeaders,
      'Content-Type': asset.type,
      'Content-Length': String(asset.body.length),
      'Cache-Control': 'no-store',
    });
    response.end(request.method === 'HEAD' ? undefined : asset.body);
    return;
  }
  const api =
    url.pathname === '/api' ||
    url.pathname.startsWith('/api/') ||
    url.pathname === '/mcp';
  if (api) {
    const body = JSON.stringify({
      error: 'Inumio is updating. Try again shortly.',
      code: 'updating',
    });
    response.writeHead(503, {
      ...securityHeaders,
      'Content-Type': 'application/json; charset=utf-8',
      'Content-Length': String(Buffer.byteLength(body)),
      'Cache-Control': 'no-store',
      'Retry-After': '5',
    });
    if (request.method !== 'HEAD') response.end(body);
    else response.end();
    return;
  }
  const acceptsHtml = String(request.headers.accept ?? '').includes('text/html');
  if (acceptsHtml) {
    const body = Buffer.from(page, 'utf8');
    response.writeHead(503, {
      ...securityHeaders,
      'Content-Security-Policy': maintenanceCsp,
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': String(body.length),
      'Cache-Control': 'no-store',
      'Retry-After': '5',
      Refresh: '5',
    });
    if (request.method !== 'HEAD') response.end(body);
    else response.end();
    return;
  }
  const body = 'Inumio is updating. Try again shortly.\n';
  response.writeHead(503, {
    ...securityHeaders,
    'Content-Type': 'text/plain; charset=utf-8',
    'Content-Length': String(Buffer.byteLength(body)),
    'Cache-Control': 'no-store',
    'Retry-After': '5',
  });
  if (request.method !== 'HEAD') response.end(body);
  else response.end();
});
server.on('upgrade', (_request, socket) => {
  socket.write('HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\nContent-Length: 0\r\n\r\n');
  socket.destroy();
});
server.on('error', (error) => {
  console.error(`maintenance: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
server.listen({ port, host, reusePort }, () => {
  console.log(`Inumio maintenance front listening on http://${host}:${port}`);
});
const shutdown = (): void => {
  server.closeAllConnections();
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1000).unref();
};
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
