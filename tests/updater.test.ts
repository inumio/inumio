import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test, { type TestContext as NodeTestContext } from 'node:test';
import {
  configuredAssetOrigins,
  loadConfig,
  OFFICIAL_UPDATE_FEED_URL,
  OFFICIAL_UPDATE_FEED_URL_ARM64,
  officialFeedUrlFor,
  OFFICIAL_UPDATE_TRUST_FILE,
} from '../src/server/config.js';
import { compareSemver } from '../src/server/version.js';
import {
  fetchUpdateFeed,
  parseUpdateFeed,
  UpdateFeedError,
  validateUpdateFeedUrl,
} from '../src/updater/feed.js';
import { keyIdForPublicKey, signUpdateEnvelope, verifyUpdateEnvelope } from '../src/updater/signing.js';
import { parseUpdateTrust } from '../src/updater/trust.js';
import { UpdateService } from '../src/updater/service.js';
import {
  UPDATE_FEED_FORMAT,
  UPDATE_FEED_KIND,
  UPDATE_PACKAGE_FORMAT,
  type AdminUpdatesView,
  type SignedUpdateDocument,
  type UpdateFeed,
  type UpdateRelease,
  type UpdateTrustedKey,
} from '../src/shared/updater.js';
import {
  connectSocket,
  destroyTestApp,
  login,
  makeUser,
  openTestApp,
  request,
  waitForEvent,
  type TestContext,
} from './helpers.js';
import { readUpdateState } from '../src/updater/state.js';

function makeFeedKey(role: 'feed' | 'release' = 'feed'): {
  privateKey: crypto.KeyObject;
  trusted: UpdateTrustedKey;
} {
  const pair = crypto.generateKeyPairSync('ed25519');
  return {
    privateKey: pair.privateKey,
    trusted: {
      keyId: keyIdForPublicKey(pair.publicKey),
      role,
      publicKey: pair.publicKey.export({ type: 'spki', format: 'der' }).toString('base64url'),
    },
  };
}

function feedPayload(overrides: Partial<UpdateFeed> = {}): UpdateFeed {
  const now = new Date();
  return {
    kind: UPDATE_FEED_KIND,
    formatVersion: UPDATE_FEED_FORMAT,
    channel: 'stable',
    sequence: 10,
    publishedAt: new Date(now.getTime() - 60_000).toISOString(),
    expiresAt: new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString(),
    releases: [
      {
        version: '9.9.9',
        channel: 'stable',
        releaseId: 'test-release-9.9.9',
        publishedAt: now.toISOString(),
        notes: 'A signed test release.',
      },
    ],
    ...overrides,
  };
}

interface FeedServer {
  url: string;
  requests: () => number;
  setDocument: (document: SignedUpdateDocument) => void;
  close: () => Promise<void>;
}

async function startFeed(initial: SignedUpdateDocument): Promise<FeedServer> {
  let document = initial;
  let requests = 0;
  const server = http.createServer((req, res) => {
    requests += 1;
    if (req.method !== 'GET' || req.url !== '/feed.json') {
      res.writeHead(404);
      res.end();
      return;
    }
    const body = JSON.stringify(document);
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) });
    res.end(body);
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('feed server has no port');
  return {
    url: `http://127.0.0.1:${address.port}/feed.json`,
    requests: () => requests,
    setDocument: (next) => {
      document = next;
    },
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

function signedFeed(key: ReturnType<typeof makeFeedKey>, payload: UpdateFeed): SignedUpdateDocument {
  return signUpdateEnvelope(payload, [{ keyId: key.trusted.keyId, privateKey: key.privateKey }]);
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error('condition was not met before the timeout');
}

function updateConfig(
  dir: string,
  feedUrl: string,
  trustedKeys: UpdateTrustedKey[],
): ReturnType<typeof loadConfig>['update'] {
  return {
    feedUrl,
    channel: 'stable',
    trustedKeys,
    source: 'configured',
    statePath: path.join(dir, 'updater-state.json'),
    uploadDir: path.join(dir, 'update-uploads'),
    maxPackageBytes: 512 * 1024 * 1024,
    assetOrigins: [],
    autoCheckIntervalMs: 6 * 60 * 60 * 1000,
  };
}

async function updateAdmin(context: TestContext): Promise<string> {
  await makeUser(context, 'admin', { role: 'admin' });
  return (await login(context, 'admin')).cookie;
}

test('update feeds require TLS in production and loopback HTTP only in development', () => {
  assert.equal(validateUpdateFeedUrl('https://updates.example/feed.json', true).protocol, 'https:');
  assert.throws(() => validateUpdateFeedUrl('http://updates.example/feed.json', true), /HTTPS/);
  assert.throws(() => validateUpdateFeedUrl('http://127.0.0.1:4517/feed.json', true), /HTTPS/);
  assert.equal(validateUpdateFeedUrl('http://127.0.0.1:4517/feed.json', false).port, '4517');
  assert.throws(() => validateUpdateFeedUrl('https://user:pass@updates.example/feed.json', true), /credentials/);
  assert.throws(() => validateUpdateFeedUrl('https://updates.example/feed.json?token=x', true), /query/);
});

test('asset origins require HTTPS in production and allow loopback HTTP in development', () => {
  assert.deepEqual(configuredAssetOrigins('http://127.0.0.1:4517', undefined, false), [
    'http://127.0.0.1:4517',
  ]);
  assert.throws(
    () => configuredAssetOrigins('http://127.0.0.1:4517', undefined, true),
    /HTTPS/,
  );
});

test('SemVer precedence matches the standard', () => {
  assert.equal(compareSemver('1.0.0', '2.0.0'), -1);
  assert.equal(compareSemver('1.10.0', '1.9.0'), 1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0-alpha', '1.0.0-alpha.1'), -1);
  assert.equal(compareSemver('1.0.0-alpha.1', '1.0.0-alpha.beta'), -1);
  assert.equal(compareSemver('1.0.0-beta.2', '1.0.0-beta.11'), -1);
  assert.equal(compareSemver('1.0.0-rc.1', '1.0.0'), -1);
  assert.equal(compareSemver('1.0.0+build.1', '1.0.0+build.2'), 0);
  assert.equal(compareSemver('0.3.0-rc.2.4', '0.3.0'), -1);
});

test('signed envelopes bind payload bytes, purpose and a role-valid key', () => {
  const key = makeFeedKey();
  const payload = feedPayload();
  const document = signedFeed(key, payload);
  const verified = verifyUpdateEnvelope<UpdateFeed>(document, {
    kind: UPDATE_FEED_KIND,
    role: 'feed',
    trustedKeys: [key.trusted],
  });
  assert.equal(verified.releases[0]?.version, '9.9.9');

  const tampered = {
    ...document,
    payload: Buffer.from(JSON.stringify({ ...payload, sequence: 11 }), 'utf8').toString('base64url'),
  };
  assert.throws(
    () =>
      verifyUpdateEnvelope(tampered, {
        kind: UPDATE_FEED_KIND,
        role: 'feed',
        trustedKeys: [key.trusted],
      }),
    /no valid signature/,
  );
  const releaseKey = makeFeedKey('release');
  assert.throws(
    () =>
      verifyUpdateEnvelope(document, {
        kind: UPDATE_FEED_KIND,
        role: 'release',
        trustedKeys: [{ ...releaseKey.trusted, role: 'release' }],
      }),
    /no valid signature/,
  );
  assert.throws(
    () =>
      verifyUpdateEnvelope(document, {
        kind: 'inumio.release-manifest',
        role: 'feed',
        trustedKeys: [key.trusted],
      }),
    /different purpose/,
  );
  assert.throws(
    () =>
      verifyUpdateEnvelope(document, {
        kind: UPDATE_FEED_KIND,
        role: 'feed',
        trustedKeys: [{ ...key.trusted, revoked: true }],
      }),
    /no valid signature/,
  );
  assert.throws(
    () =>
      verifyUpdateEnvelope(document, {
        kind: UPDATE_FEED_KIND,
        role: 'feed',
        trustedKeys: [{ ...key.trusted, notAfter: new Date(Date.now() - 60_000).toISOString() }],
      }),
    /no valid signature/,
  );
});

test('the trust file validates every key before it can be used', () => {
  const key = makeFeedKey();
  const parsed = parseUpdateTrust(JSON.stringify({ formatVersion: 1, keys: [key.trusted] }));
  assert.equal(parsed[0]?.keyId, key.trusted.keyId);
  assert.throws(
    () =>
      parseUpdateTrust(
        JSON.stringify({ formatVersion: 1, keys: [key.trusted, { ...key.trusted, role: 'release' }] }),
      ),
    /repeats a keyId/,
  );
  assert.throws(
    () =>
      parseUpdateTrust(
        JSON.stringify({ formatVersion: 1, keys: [{ ...key.trusted, publicKey: 'not-a-key' }] }),
      ),
    /invalid public key/,
  );
});

test('a feed must be signed, current, correctly channelled and unambiguous', () => {
  const key = makeFeedKey();
  const payload = feedPayload();
  assert.equal(parseUpdateFeed(payload, { channel: 'stable' }).channel, 'stable');
  assert.throws(
    () => parseUpdateFeed(payload, { channel: 'staging' }),
    /another channel/,
  );
  assert.throws(
    () =>
      parseUpdateFeed(payload, {
        channel: 'stable',
        now: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000),
      }),
    /expired/,
  );
  assert.throws(
    () =>
      parseUpdateFeed(
        {
          ...payload,
          releases: [payload.releases[0], { ...payload.releases[0], releaseId: 'other' }],
        },
        { channel: 'stable' },
      ),
    /repeats a version/,
  );
  assert.throws(
    () =>
      parseUpdateFeed(
        {
          ...payload,
          channel: 'staging',
          releases: payload.releases.map((release) => ({ ...release, channel: 'staging' })),
        },
        { channel: 'stable' },
      ),
    /another channel/,
  );
});

test('the feed transport refuses a cross-origin redirect and sends no credentials', async (t) => {
  const key = makeFeedKey();
  const document = signedFeed(key, feedPayload());
  let targetRequests = 0;
  const target = http.createServer((_req, res) => {
    targetRequests += 1;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify(document));
  });
  await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', resolve));
  const targetAddress = target.address();
  if (!targetAddress || typeof targetAddress === 'string') throw new Error('target has no port');
  let credentialHeaders = 0;
  const origin = http.createServer((request, res) => {
    if (request.headers.cookie || request.headers.authorization) credentialHeaders += 1;
    res.writeHead(302, { location: `http://127.0.0.1:${targetAddress.port}/feed.json` });
    res.end();
  });
  await new Promise<void>((resolve) => origin.listen(0, '127.0.0.1', resolve));
  t.after(
    () =>
      new Promise<void>((resolve) => {
        target.closeAllConnections();
        target.close(() => resolve());
      }),
  );
  t.after(
    () =>
      new Promise<void>((resolve) => {
        origin.closeAllConnections();
        origin.close(() => resolve());
      }),
  );
  const address = origin.address();
  if (!address || typeof address === 'string') throw new Error('origin has no port');
  await assert.rejects(
    fetchUpdateFeed({
      feedUrl: `http://127.0.0.1:${address.port}/feed.json`,
      channel: 'stable',
      trustedKeys: [key.trusted],
      production: false,
    }),
    (error: unknown) => error instanceof UpdateFeedError && /another origin/.test(error.message),
  );
  assert.equal(targetRequests, 0);
  assert.equal(credentialHeaders, 0);
});

async function createUpdaterApp(t: NodeTestContext, feedUrl: string, key: UpdateTrustedKey[]): Promise<{
  context: TestContext;
  dir: string;
}> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-updater-test-'));
  const context = await openTestApp(dir, { update: updateConfig(dir, feedUrl, key) });
  t.after(async () => {
    await destroyTestApp(context);
  });
  return { context, dir };
}

test('the admin API checks only on request and persists the result outside the chat database', async (t) => {
  const key = makeFeedKey();
  const feed = await startFeed(signedFeed(key, feedPayload()));
  t.after(() => feed.close());
  const { context, dir } = await createUpdaterApp(t, feed.url, [key.trusted]);
  const cookie = await updateAdmin(context);
  const before = await request(context, '/api/admin/updates', { cookie });
  assert.equal(before.status, 200);
  assert.equal((before.body as AdminUpdatesView).checkAvailable, true);
  assert.equal((before.body as AdminUpdatesView).lastAttempt, undefined);
  assert.equal(feed.requests(), 0, 'opening the server tab must not contact the feed');

  const checked = await request(context, '/api/admin/updates/check', { cookie, method: 'POST' });
  assert.equal(checked.status, 200);
  const view = checked.body as AdminUpdatesView;
  assert.equal(view.lastAttempt?.outcome, 'available');
  assert.equal(view.lastAttempt?.release?.version, '9.9.9');
  assert.equal(view.lastSuccessful?.release?.version, '9.9.9');
  assert.equal(feed.requests(), 1);
  assert.equal(view.feedSource, 'configured');

  const stateFile = path.join(dir, 'updater-state.json');
  const state = JSON.parse(fs.readFileSync(stateFile, 'utf8')) as { formatVersion: number };
  assert.equal(state.formatVersion, 1);
  assert.equal(fs.statSync(stateFile).mode & 0o777, 0o600);

  const again = await request(context, '/api/admin/updates', { cookie });
  assert.equal((again.body as AdminUpdatesView).lastAttempt?.outcome, 'available');
  assert.equal(feed.requests(), 1, 'reading a result must not contact the feed');
});

test('a completed check survives an application restart', async (t) => {
  const key = makeFeedKey();
  const feed = await startFeed(signedFeed(key, feedPayload()));
  t.after(() => feed.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-updater-restart-'));
  const update = updateConfig(dir, feed.url, [key.trusted]);
  let context = await openTestApp(dir, { update });
  t.after(async () => {
    await context.app.close().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const firstCookie = await updateAdmin(context);
  await request(context, '/api/admin/updates/check', { cookie: firstCookie, method: 'POST' });
  await context.app.close();
  context = await openTestApp(dir, { update });
  const cookie = (await login(context, 'admin')).cookie;
  const view = await request(context, '/api/admin/updates', { cookie });
  assert.equal((view.body as AdminUpdatesView).lastAttempt?.release?.version, '9.9.9');
  assert.equal(feed.requests(), 1);
});

test('an up-to-date check remains readable and survives a restart', async (t) => {
  const key = makeFeedKey();
  const feed = await startFeed(signedFeed(key, feedPayload({ releases: [] })));
  t.after(() => feed.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-updater-current-'));
  const update = updateConfig(dir, feed.url, [key.trusted]);
  let context = await openTestApp(dir, { update });
  t.after(async () => {
    await context.app.close().catch(() => undefined);
    fs.rmSync(dir, { recursive: true, force: true });
  });
  const cookie = await updateAdmin(context);
  const checked = await request(context, '/api/admin/updates/check', {
    cookie,
    method: 'POST',
  });
  assert.equal(checked.status, 200);
  const view = checked.body as AdminUpdatesView;
  assert.equal(view.lastAttempt?.outcome, 'up-to-date');
  assert.equal(view.lastSuccessful?.outcome, 'up-to-date');
  assert.equal(view.checkAvailable, true);

  const again = await request(context, '/api/admin/updates', { cookie });
  assert.equal((again.body as AdminUpdatesView).lastAttempt?.outcome, 'up-to-date');
  await context.app.close();
  context = await openTestApp(dir, { update });
  const restarted = (await login(context, 'admin')).cookie;
  const afterRestart = await request(context, '/api/admin/updates', { cookie: restarted });
  assert.equal((afterRestart.body as AdminUpdatesView).lastAttempt?.outcome, 'up-to-date');
  assert.equal((afterRestart.body as AdminUpdatesView).checkAvailable, true);
  assert.equal(feed.requests(), 1);
});

test('a lower sequence is refused even if it is correctly signed', async (t) => {
  const key = makeFeedKey();
  const feed = await startFeed(signedFeed(key, feedPayload()));
  t.after(() => feed.close());
  const { context } = await createUpdaterApp(t, feed.url, [key.trusted]);
  const cookie = await updateAdmin(context);
  const first = await request(context, '/api/admin/updates/check', { cookie, method: 'POST' });
  assert.equal((first.body as AdminUpdatesView).lastAttempt?.outcome, 'available');

  feed.setDocument(signedFeed(key, feedPayload({ sequence: 9 })));
  const second = await request(context, '/api/admin/updates/check', { cookie, method: 'POST' });
  const view = second.body as AdminUpdatesView;
  assert.equal(view.lastAttempt?.outcome, 'error');
  assert.equal(view.lastAttempt?.code, 'feed_stale');
  assert.equal(view.lastSuccessful?.release?.version, '9.9.9');
  assert.equal(view.lastAttempt?.outcome === 'error' ? view.lastAttempt.message : '', 'This update feed is older than one this installation has already accepted.');
});

test('an untrusted signature is reported and never becomes an available release', async (t) => {
  const signer = makeFeedKey();
  const trusted = makeFeedKey();
  const feed = await startFeed(signedFeed(signer, feedPayload()));
  t.after(() => feed.close());
  const { context } = await createUpdaterApp(t, feed.url, [trusted.trusted]);
  const cookie = await updateAdmin(context);
  const response = await request(context, '/api/admin/updates/check', { cookie, method: 'POST' });
  assert.equal(response.status, 200);
  const view = response.body as AdminUpdatesView;
  assert.equal(view.lastAttempt?.outcome, 'error');
  assert.equal(view.lastAttempt?.code, 'feed_invalid');
  assert.equal(view.lastAttempt?.release, undefined);
});

test('only an administrator can read or start a check, and no feed is contacted without one', async (t) => {
  const key = makeFeedKey();
  const feed = await startFeed(signedFeed(key, feedPayload()));
  t.after(() => feed.close());
  const { context } = await createUpdaterApp(t, feed.url, [key.trusted]);
  const member = await makeUser(context, 'member');
  const memberCookie = (await login(context, 'member')).cookie;
  const anonymous = await request(context, '/api/admin/updates');
  assert.equal(anonymous.status, 401);
  const forbidden = await request(context, '/api/admin/updates', { cookie: memberCookie });
  assert.equal(forbidden.status, 403);
  const denied = await request(context, '/api/admin/updates/check', {
    cookie: memberCookie,
    method: 'POST',
  });
  assert.equal(denied.status, 403);
  assert.equal(feed.requests(), 0);
  assert.ok(member.id);
});

test('a check without a configured feed is unavailable and does not touch the network', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-updater-none-'));
  const context = await openTestApp(dir, {
    update: {
      channel: 'stable',
      trustedKeys: [],
      source: 'none',
      statePath: path.join(dir, 'state.json'),
      uploadDir: path.join(dir, 'update-uploads'),
      maxPackageBytes: 512 * 1024 * 1024,
      assetOrigins: [],
      autoCheckIntervalMs: 6 * 60 * 60 * 1000,
    },
  });
  t.after(async () => {
    await destroyTestApp(context);
  });
  const cookie = await updateAdmin(context);
  const view = await request(context, '/api/admin/updates', { cookie });
  assert.equal(view.status, 200);
  assert.equal((view.body as AdminUpdatesView).checkAvailable, false);
  assert.equal((view.body as AdminUpdatesView).feedUrl, null);
  const check = await request(context, '/api/admin/updates/check', { cookie, method: 'POST' });
  assert.equal(check.status, 409);
  assert.equal((check.body as { code?: string }).code, 'update_check_unavailable');
});

test('a signed feed can bind a package archive without losing URL or identity checks', () => {
  const base = feedPayload();
  const release = base.releases[0]!;
  const withPackage = {
    ...base,
    releases: [
      {
        ...release,
        package: {
          format: UPDATE_PACKAGE_FORMAT,
          url: 'https://github.com/inumio/inumio/releases/download/v0.3.0/inumio-0.3.0-linux-x64.tar.gz',
          size: 67_000_000,
          sha256: 'a'.repeat(64),
        },
      },
    ],
  };
  const parsed = parseUpdateFeed(withPackage, { channel: 'stable' });
  assert.equal(parsed.releases[0]?.package?.size, 67_000_000);
  assert.equal(parsed.releases[0]?.package?.format, UPDATE_PACKAGE_FORMAT);

  const invalid = [
    [{ url: 'http://updates.example/package.tar.gz' }, /must use HTTPS/],
    [{ url: 'https://user:pass@updates.example/package.tar.gz' }, /credentials/],
    [{ url: 'https://updates.example/package.tar.gz?token=x' }, /credentials, a query/],
    [{ size: 0 }, /package identity/],
    [{ sha256: 'not-a-digest' }, /package identity/],
    [{ format: 'zip' }, /unsupported package format/],
  ] as const;
  for (const [change, pattern] of invalid) {
    assert.throws(
      () =>
        parseUpdateFeed(
          {
            ...withPackage,
            releases: [
              {
                ...release,
                package: {
                  format: UPDATE_PACKAGE_FORMAT,
                  url: 'https://updates.example/package.tar.gz',
                  size: 67_000_000,
                  sha256: 'a'.repeat(64),
                  ...change,
                },
              },
            ],
          },
          { channel: 'stable' },
        ),
      pattern,
    );
  }
});

test('the official feed URL follows the CPU architecture', () => {
  assert.equal(officialFeedUrlFor('x64'), OFFICIAL_UPDATE_FEED_URL);
  assert.equal(officialFeedUrlFor('arm64'), OFFICIAL_UPDATE_FEED_URL_ARM64);
  assert.equal(officialFeedUrlFor('arm64'), 'https://raw.githubusercontent.com/inumio/inumio/main/updates/stable-linux-arm64.json');
  assert.notEqual(OFFICIAL_UPDATE_FEED_URL_ARM64, OFFICIAL_UPDATE_FEED_URL);
});

test('a fresh production install can check the published official feed', () => {
  const previous = {
    nodeEnv: process.env.NODE_ENV,
    feed: process.env.INUMIO_UPDATE_FEED,
    trust: process.env.INUMIO_UPDATE_TRUST,
  };
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.INUMIO_UPDATE_FEED;
    delete process.env.INUMIO_UPDATE_TRUST;
    const update = loadConfig().update;
    assert.equal(update.source, 'official');
    assert.equal(update.feedUrl, OFFICIAL_UPDATE_FEED_URL);
    assert.equal(update.configError, undefined);
    assert.ok(update.trustedKeys.some((key) => key.role === 'feed'));
    assert.ok(update.trustedKeys.some((key) => key.role === 'release'));
  } finally {
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous.nodeEnv;
    if (previous.feed === undefined) delete process.env.INUMIO_UPDATE_FEED;
    else process.env.INUMIO_UPDATE_FEED = previous.feed;
    if (previous.trust === undefined) delete process.env.INUMIO_UPDATE_TRUST;
    else process.env.INUMIO_UPDATE_TRUST = previous.trust;
  }
});

test('development without a configured feed leaves update checks unconfigured', () => {
  const previous = {
    nodeEnv: process.env.NODE_ENV,
    feed: process.env.INUMIO_UPDATE_FEED,
    trust: process.env.INUMIO_UPDATE_TRUST,
  };
  try {
    process.env.NODE_ENV = 'development';
    delete process.env.INUMIO_UPDATE_FEED;
    delete process.env.INUMIO_UPDATE_TRUST;
    const update = loadConfig().update;
    assert.equal(update.source, 'none');
    assert.equal(update.feedUrl, undefined);
    assert.equal(update.configError, undefined);
  } finally {
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous.nodeEnv;
    if (previous.feed === undefined) delete process.env.INUMIO_UPDATE_FEED;
    else process.env.INUMIO_UPDATE_FEED = previous.feed;
    if (previous.trust === undefined) delete process.env.INUMIO_UPDATE_TRUST;
    else process.env.INUMIO_UPDATE_TRUST = previous.trust;
  }
});

test('an explicit trust without a feed stays upload-only after a root bootstrap', () => {
  const previous = {
    nodeEnv: process.env.NODE_ENV,
    feed: process.env.INUMIO_UPDATE_FEED,
    trust: process.env.INUMIO_UPDATE_TRUST,
  };
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.INUMIO_UPDATE_FEED;
    process.env.INUMIO_UPDATE_TRUST = OFFICIAL_UPDATE_TRUST_FILE;
    const update = loadConfig().update;
    assert.equal(update.source, 'none');
    assert.equal(update.feedUrl, undefined);
    assert.equal(update.configError, undefined);
    assert.ok(update.trustedKeys.some((key) => key.role === 'release'));
  } finally {
    if (previous.nodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previous.nodeEnv;
    if (previous.feed === undefined) delete process.env.INUMIO_UPDATE_FEED;
    else process.env.INUMIO_UPDATE_FEED = previous.feed;
    if (previous.trust === undefined) delete process.env.INUMIO_UPDATE_TRUST;
    else process.env.INUMIO_UPDATE_TRUST = previous.trust;
  }
});

test('automatic update checks are off by default and an administrator can toggle them', async (t) => {
  const key = makeFeedKey();
  const feed = await startFeed(signedFeed(key, feedPayload()));
  t.after(() => feed.close());
  const { context, dir } = await createUpdaterApp(t, feed.url, [key.trusted]);
  const cookie = await updateAdmin(context);

  const before = await request(context, '/api/admin/updates', { cookie });
  assert.equal(before.status, 200);
  const initial = before.body as AdminUpdatesView;
  assert.equal(initial.autoCheck, false);
  assert.equal(initial.autoCheckIntervalMs, 6 * 60 * 60 * 1000);
  assert.equal(feed.requests(), 0, 'automatic checks default to off');

  const enabled = await request(context, '/api/admin/updates/settings', {
    cookie,
    method: 'PATCH',
    body: { autoCheck: true },
  });
  assert.equal(enabled.status, 200);
  const view = enabled.body as AdminUpdatesView;
  assert.equal(view.autoCheck, true);
  assert.equal(view.lastAttempt?.outcome, 'available');
  assert.equal(feed.requests(), 1, 'enabling checks immediately once');
  const state = readUpdateState(path.join(dir, 'updater-state.json'));
  assert.equal(state.autoCheck, true);
  assert.equal(state.notifiedReleaseId, 'test-release-9.9.9');

  const disabled = await request(context, '/api/admin/updates/settings', {
    cookie,
    method: 'PATCH',
    body: { autoCheck: false },
  });
  assert.equal(disabled.status, 200);
  assert.equal((disabled.body as AdminUpdatesView).autoCheck, false);
  assert.equal(feed.requests(), 1, 'disabling does not contact the feed');
});

test('periodic checks run only while automatic checking is enabled and due', async (t) => {
  const key = makeFeedKey();
  const feed = await startFeed(signedFeed(key, feedPayload()));
  t.after(() => feed.close());
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-updater-periodic-'));
  const update = {
    ...updateConfig(dir, feed.url, [key.trusted]),
    autoCheckIntervalMs: 150,
  };
  const context = await openTestApp(dir, { update }, { updateAutoCheckPollMs: 20 });
  t.after(() => destroyTestApp(context));
  const cookie = await updateAdmin(context);

  await new Promise((resolve) => setTimeout(resolve, 120));
  assert.equal(feed.requests(), 0, 'the default-off setting must not check at startup');

  const enabled = await request(context, '/api/admin/updates/settings', {
    cookie,
    method: 'PATCH',
    body: { autoCheck: true },
  });
  assert.equal(enabled.status, 200);
  await waitFor(() => feed.requests() >= 2);

  const disabled = await request(context, '/api/admin/updates/settings', {
    cookie,
    method: 'PATCH',
    body: { autoCheck: false },
  });
  assert.equal(disabled.status, 200);
  await new Promise((resolve) => setTimeout(resolve, 80));
  const settled = feed.requests();
  await new Promise((resolve) => setTimeout(resolve, 250));
  assert.equal(feed.requests(), settled, 'a disabled setting must stop further checks');
});

test('an available release is announced once to live administrators only', async (t) => {
  const key = makeFeedKey();
  const feed = await startFeed(signedFeed(key, feedPayload()));
  t.after(() => feed.close());
  const { context, dir } = await createUpdaterApp(t, feed.url, [key.trusted]);
  const adminCookie = await updateAdmin(context);
  await makeUser(context, 'member');
  const member = await login(context, 'member');
  const adminSocket = await connectSocket(context, adminCookie);
  const memberSocket = await connectSocket(context, member.cookie);
  t.after(() => {
    adminSocket.close();
    memberSocket.close();
  });

  const adminAnnouncement = waitForEvent(
    adminSocket,
    (event) => event.type === 'update_available',
  );
  const memberAnnouncement = waitForEvent(
    memberSocket,
    (event) => event.type === 'update_available',
    300,
  );
  const checked = await request(context, '/api/admin/updates/check', {
    cookie: adminCookie,
    method: 'POST',
  });
  assert.equal(checked.status, 200);
  const event = await adminAnnouncement;
  assert.equal(event.updateVersion, '9.9.9');
  assert.equal(event.updateReleaseId, 'test-release-9.9.9');
  await assert.rejects(memberAnnouncement);

  const state = readUpdateState(path.join(dir, 'updater-state.json'));
  assert.equal(state.notifiedReleaseId, 'test-release-9.9.9');
  const repeat = waitForEvent(
    adminSocket,
    (candidate) => candidate.type === 'update_available',
    300,
  );
  const second = await request(context, '/api/admin/updates/check', {
    cookie: adminCookie,
    method: 'POST',
  });
  assert.equal(second.status, 200);
  await assert.rejects(repeat);
});

test('automatic checks cannot be enabled without a feed and remain admin-only', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-updater-auto-none-'));
  const context = await openTestApp(dir, {
    update: {
      channel: 'stable',
      trustedKeys: [],
      source: 'none',
      statePath: path.join(dir, 'state.json'),
      uploadDir: path.join(dir, 'update-uploads'),
      maxPackageBytes: 512 * 1024 * 1024,
      assetOrigins: [],
      autoCheckIntervalMs: 6 * 60 * 60 * 1000,
    },
  });
  t.after(() => destroyTestApp(context));
  await makeUser(context, 'ordinary');
  const ordinaryCookie = (await login(context, 'ordinary')).cookie;
  const adminCookie = await updateAdmin(context);

  const forbidden = await request(context, '/api/admin/updates/settings', {
    cookie: ordinaryCookie,
    method: 'PATCH',
    body: { autoCheck: true },
  });
  assert.equal(forbidden.status, 403);
  const denied = await request(context, '/api/admin/updates/settings', {
    cookie: adminCookie,
    method: 'PATCH',
    body: { autoCheck: true },
  });
  assert.equal(denied.status, 409);
  assert.equal((denied.body as { code?: string }).code, 'update_check_unavailable');
  const view = await request(context, '/api/admin/updates', { cookie: adminCookie });
  assert.equal((view.body as AdminUpdatesView).autoCheck, false);
});

test('older update state files default automatic checks to off', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-updater-old-state-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'state.json');
  fs.writeFileSync(file, JSON.stringify({ formatVersion: 1 }));
  assert.equal(readUpdateState(file).autoCheck, false);
});

test('an exact older release can be resolved from the signed feed for a restore', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-updater-lookup-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const key = makeFeedKey();
  const release: UpdateRelease = {
    version: '0.3.0',
    channel: 'stable',
    releaseId: 'release-0.3.0',
    publishedAt: new Date().toISOString(),
    package: {
      format: UPDATE_PACKAGE_FORMAT,
      url: 'https://example.com/inumio-0.3.0-linux-x64.tar.gz',
      size: 1,
      sha256: 'a'.repeat(64),
    },
  };
  const feed = await startFeed(signedFeed(key, feedPayload({ releases: [release] })));
  t.after(() => feed.close());
  const service = new UpdateService({
    update: updateConfig(dir, feed.url, [key.trusted]),
    currentVersion: '0.4.0',
    production: false,
  });
  const found = await service.lookupRelease('0.3.0', 'release-0.3.0');
  assert.equal(found?.releaseId, 'release-0.3.0');
  assert.equal(await service.lookupRelease('0.2.0', 'release-0.2.0'), undefined);
  assert.equal(feed.requests(), 2);
});
