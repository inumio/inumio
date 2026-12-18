import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { UPDATE_PACKAGE_FORMAT, type UpdatePackage } from '../src/shared/updater.js';
import { downloadUpdatePackage, UpdateDownloadError } from '../src/updater/download.js';

interface Served {
  origin: string;
  requests: () => number;
  close: () => Promise<void>;
}

function serve(handler: (request: http.IncomingMessage, response: http.ServerResponse) => void): Promise<Served> {
  let requests = 0;
  const server = http.createServer((request, response) => {
    requests += 1;
    handler(request, response);
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('no port');
      resolve({
        origin: `http://127.0.0.1:${address.port}`,
        requests: () => requests,
        close: () => new Promise<void>((done) => server.close(() => done())),
      });
    });
  });
}

function reference(origin: string, route: string, bytes: Buffer): UpdatePackage {
  return {
    format: UPDATE_PACKAGE_FORMAT,
    url: `${origin}${route}`,
    size: bytes.length,
    sha256: crypto.createHash('sha256').update(bytes).digest('hex'),
  };
}

test('the downloader streams to a private file and verifies signed size, digest and same-origin redirects', async (t) => {
  const bytes = crypto.randomBytes(8193);
  const server = await serve((request, response) => {
    if (new URL(request.url ?? '/', 'http://localhost').pathname === '/archive') {
      response.writeHead(200, { 'content-length': bytes.length, 'content-type': 'application/octet-stream' });
      response.end(bytes);
      return;
    }
    if (request.url === '/redirect') {
      response.writeHead(302, { location: '/archive?token=test' });
      response.end();
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-download-'));
  t.after(async () => {
    await server.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const first = await downloadUpdatePackage(reference(server.origin, '/archive', bytes), {
    directory: dir,
    allowedOrigins: [server.origin],
    maxBytes: bytes.length,
    production: false,
  });
  assert.equal(first.bytes, bytes.length);
  assert.equal(first.sha256, reference(server.origin, '/archive', bytes).sha256);
  assert.deepEqual(fs.readFileSync(first.path), bytes);
  assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith('.download-')).length, 1);
  fs.rmSync(first.path);

  const redirected = await downloadUpdatePackage(reference(server.origin, '/redirect', bytes), {
    directory: dir,
    allowedOrigins: [server.origin],
    maxBytes: bytes.length,
    production: false,
  });
  assert.deepEqual(fs.readFileSync(redirected.path), bytes);
  fs.rmSync(redirected.path);
  assert.equal(server.requests(), 3);
});

test('downloads refuse unconfigured origins, cross-origin redirects and mismatched content', async (t) => {
  const bytes = crypto.randomBytes(4096);
  const second = await serve((_request, response) => {
    response.writeHead(200, { 'content-length': bytes.length });
    response.end(bytes);
  });
  const first = await serve((request, response) => {
    if (request.url === '/archive') {
      response.writeHead(200, { 'content-length': bytes.length });
      response.end(bytes);
      return;
    }
    if (request.url === '/away') {
      response.writeHead(302, { location: `${second.origin}/archive` });
      response.end();
      return;
    }
    if (request.url === '/wrong') {
      response.writeHead(200, { 'content-length': bytes.length });
      response.end(Buffer.concat([bytes.subarray(0, bytes.length - 1), Buffer.from('x')]));
      return;
    }
    response.writeHead(404);
    response.end();
  });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-download-refuse-'));
  t.after(async () => {
    await first.close();
    await second.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
  await assert.rejects(
    downloadUpdatePackage(reference(second.origin, '/archive', bytes), {
      directory: dir,
      allowedOrigins: [first.origin],
      maxBytes: bytes.length,
      production: false,
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'download_origin',
  );
  assert.equal(second.requests(), 0);
  await assert.rejects(
    downloadUpdatePackage(reference(first.origin, '/away', bytes), {
      directory: dir,
      allowedOrigins: [first.origin],
      maxBytes: bytes.length,
      production: false,
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'download_origin',
  );
  assert.equal(second.requests(), 0);
  await assert.rejects(
    downloadUpdatePackage(reference(first.origin, '/wrong', bytes), {
      directory: dir,
      allowedOrigins: [first.origin],
      maxBytes: bytes.length,
      production: false,
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'download_verify',
  );
  await assert.rejects(
    downloadUpdatePackage(
      { ...reference(first.origin, '/archive', bytes), size: bytes.length - 1 },
      {
        directory: dir,
        allowedOrigins: [first.origin],
        maxBytes: bytes.length,
        production: false,
      },
    ),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'download_size',
  );
  await assert.rejects(
    downloadUpdatePackage(reference(first.origin, '/archive', bytes), {
      directory: dir,
      allowedOrigins: [first.origin],
      maxBytes: bytes.length - 1,
      production: false,
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'download_size',
  );
  assert.equal(fs.readdirSync(dir).filter((name) => name.startsWith('.download-')).length, 0);
  await assert.rejects(
    downloadUpdatePackage(reference(first.origin, '/archive', bytes), {
      directory: dir,
      allowedOrigins: [first.origin],
      maxBytes: bytes.length,
      production: true,
    }),
    (error: unknown) => error instanceof UpdateDownloadError && error.code === 'download_url',
  );
});
