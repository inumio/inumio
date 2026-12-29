import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import { PNG } from 'pngjs';
import {
  closeSocket,
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeRoom,
  makeUser,
  request,
  waitForEvent,
} from './helpers.js';
import { repoRoot } from '../src/server/config.js';
import { loadEmojiCatalog } from '../src/server/emoji-catalog.js';
import { isAnimatedImage } from '../src/server/custom-emoji.js';
import {
  buildEmojiIndex,
  emojiChoices,
  emojiNameProblem,
  emojiTokenBeforeCaret,
  findShortcodeMatches,
  normalizeEmojiAliases,
  normalizeEmojiName,
  rankEmojiMatches,
  resolveEmoji,
  tokenizeEmoji,
} from '../src/shared/emoji.js';
import type { CustomEmoji } from '../src/shared/types.js';

const catjam = fs.readFileSync(path.join(repoRoot, 'seed', 'custom-emoji', 'catjam.gif'));
const spotclap = fs.readFileSync(path.join(repoRoot, 'seed', 'custom-emoji', 'spotclap.gif'));

function pngBytes(width = 32, height = 32, seed = 1): Buffer {
  const png = new PNG({ width, height });
  for (let index = 0; index < png.data.length; index += 4) {
    png.data[index] = (index * seed) % 256;
    png.data[index + 1] = (index * 3 + 20) % 256;
    png.data[index + 2] = (index * 7 + 90) % 256;
    png.data[index + 3] = 255;
  }
  return PNG.sync.write(png);
}

async function uploadEmoji(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
  input: { name: string; aliases?: string[]; bytes: Uint8Array; nameHeader?: string },
): Promise<{ status: number; body: { emoji?: CustomEmoji; limits?: unknown; error?: string } }> {
  const response = await fetch(`${context.baseUrl}/api/admin/emoji`, {
    method: 'POST',
    headers: {
      Cookie: cookie,
      'Content-Type': 'image/gif',
      'X-Inumio-Emoji-Name': input.nameHeader ?? input.name,
      'X-Inumio-Emoji-Aliases': (input.aliases ?? []).join(','),
    },
    body: input.bytes as unknown as BodyInit,
  });
  const body = (await response.json().catch(() => ({}))) as {
    emoji?: CustomEmoji;
    limits?: unknown;
    error?: string;
  };
  return { status: response.status, body };
}

async function listEmoji(
  context: Awaited<ReturnType<typeof createTestApp>>,
  cookie: string,
): Promise<CustomEmoji[]> {
  const response = await request(context, '/api/emoji/custom', { cookie });
  assert.equal(response.status, 200);
  return (response.body as { emojis: CustomEmoji[] }).emojis;
}

test('the standard catalog loads, serves and ranks shortcodes', async (t) => {
  const context = await createTestApp();
  t.after(() => destroyTestApp(context));

  const catalog = loadEmojiCatalog(context.app.config.publicDir);
  assert.equal(catalog.catalog.emojis.length, 2827);
  assert.match(catalog.catalog.version, /^noto-emoji-/);
  assert.match(catalog.catalog.source, /Noto Emoji 2D/);
  assert.ok(catalog.reserved.has('grinning'));
  assert.ok(catalog.reserved.has('smile'));
  assert.ok(catalog.catalog.sheets.people?.cols);
  assert.ok(catalog.catalog.categories.some((category) => category.key === 'people'));

  const served = await fetch(`${context.baseUrl}/emoji/catalog.json`);
  assert.equal(served.status, 200);
  const wire = (await served.json()) as typeof catalog.catalog;
  assert.equal(wire.version, catalog.catalog.version);

  const sheet = await fetch(`${context.baseUrl}/emoji/sheets/people-sprites.png`);
  assert.equal(sheet.status, 200);
  assert.equal(sheet.headers.get('content-type'), 'image/png');

  const traversal = await fetch(`${context.baseUrl}/emoji/%2e%2e/%2e%2e/package.json`);
  assert.equal(traversal.status, 404);

  const index = buildEmojiIndex(catalog.catalog, []);
  assert.equal(resolveEmoji(index, 'grinning')?.kind, 'standard');
  assert.equal(resolveEmoji(index, 'smile')?.kind, 'standard');

  const matches = rankEmojiMatches('grin', emojiChoices(index), { limit: 8 });
  assert.ok(matches.length > 0);
  assert.ok(matches.some((entry) => entry.shortcode === 'grinning'));

  assert.equal(emojiTokenBeforeCaret(':cat', 4)?.query, 'cat');
  assert.equal(emojiTokenBeforeCaret('hello :cat', 10)?.query, 'cat');
  assert.equal(emojiTokenBeforeCaret('hello:cat', 9), undefined);
  assert.equal(emojiTokenBeforeCaret(':cat:', 5), undefined);

  // A custom prefix outranks an equally-good standard exact match: the workspace's own
  // set is what its people mean when they type `:cat`.
  const custom: CustomEmoji = {
    id: 'e-rank',
    name: 'catjam',
    aliases: ['whitecat'],
    url: '/emoji-custom/e-rank?v=1',
    mime: 'image/gif',
    extension: 'gif',
    size: catjam.length,
    width: 274,
    height: 150,
    animated: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const customRank = rankEmojiMatches('cat', emojiChoices(buildEmojiIndex(catalog.catalog, [custom])), {
    limit: 8,
  });
  assert.equal(customRank[0]?.shortcode, 'catjam');
  assert.equal(customRank.some((entry) => entry.shortcode === 'cat'), true);
});

test('shortcode parsing respects boundaries and resolves known names', () => {
  assert.deepEqual(
    findShortcodeMatches(':smile: and :catjam:').map((match) => match.name),
    ['smile', 'catjam'],
  );
  assert.deepEqual(findShortcodeMatches('https://example.test/:smile:'), []);
  assert.deepEqual(findShortcodeMatches('word:smile:'), []);
  assert.deepEqual(findShortcodeMatches(':smile: :cat:').map((match) => match.name), ['smile', 'cat']);

  const catalog = loadEmojiCatalog(path.join(repoRoot, 'public')).catalog;
  const custom: CustomEmoji = {
    id: 'e1',
    name: 'catjam',
    aliases: ['whitecat'],
    url: '/emoji-custom/e1?v=1',
    mime: 'image/gif',
    extension: 'gif',
    size: catjam.length,
    width: 274,
    height: 150,
    animated: true,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
  const index = buildEmojiIndex(catalog, [custom]);
  const tokens = tokenizeEmoji(':catjam: :whitecat: :smile: :nope:', index);
  assert.deepEqual(
    tokens.map((token) => (token.type === 'emoji' ? token.entry.shortcode : token.text)),
    ['catjam', ' ', 'catjam', ' ', 'smile', ' :nope:'],
  );
  assert.equal(resolveEmoji(index, 'whitecat')?.kind, 'custom');
});

test('custom emoji names and aliases are normalised and validated', () => {
  assert.equal(normalizeEmojiName(':CatJam:'), 'catjam');
  // A colon run followed by another character once made /:+$/ backtrack
  // quadratically on header-sized input; the scan must stay linear.
  const colonRun = `${':'.repeat(50_000)}x`;
  const startedAt = performance.now();
  assert.equal(normalizeEmojiName(colonRun), 'x');
  assert.ok(performance.now() - startedAt < 1_000, 'colon trimming stayed linear');
  assert.equal(emojiNameProblem('catjam'), null);
  assert.match(emojiNameProblem('') ?? '', /required/);
  assert.match(emojiNameProblem('cat jam') ?? '', /only letters/);
  assert.match(emojiNameProblem('-cat') ?? '', /must start/);
  assert.match(emojiNameProblem('a'.repeat(65)) ?? '', /cannot exceed/);
  assert.deepEqual(normalizeEmojiAliases('whitecat, kitty\nwhitecat'), {
    aliases: ['whitecat', 'kitty'],
    problem: null,
  });
  assert.match(
    normalizeEmojiAliases(Array.from({ length: 20 }, (_, index) => `alias${index}`)).problem ?? '',
    /at most/,
  );
});

test('a custom emoji can be uploaded, aliased, served, renamed, replaced and deleted', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const bob = await makeUser(context, 'bob');
  const room = makeRoom(context, 'general', 'General', [admin, bob]);
  const adminSession = await login(context, 'admin');
  const bobSession = await login(context, 'bob');
  const bobSocket = await connectSocket(context, bobSession.cookie);
  t.after(async () => {
    await closeSocket(bobSocket);
    await destroyTestApp(context);
  });

  assert.deepEqual(await listEmoji(context, bobSession.cookie), []);
  const anonymous = await fetch(`${context.baseUrl}/api/emoji/custom`);
  assert.equal(anonymous.status, 401);

  const announced = waitForEvent(
    bobSocket,
    (event) => event.type === 'emoji_changed' && event.emoji?.name === 'catjam',
  );
  const created = await uploadEmoji(context, adminSession.cookie, {
    name: ':CatJam:',
    aliases: ['whitecat', 'kitty'],
    bytes: catjam,
  });
  assert.equal(created.status, 201);
  const emoji = created.body.emoji;
  assert.ok(emoji);
  assert.equal(emoji.name, 'catjam');
  assert.deepEqual(emoji.aliases, ['kitty', 'whitecat']);
  assert.equal(emoji.mime, 'image/gif');
  assert.equal(emoji.extension, 'gif');
  assert.equal(emoji.size, catjam.length);
  assert.equal(emoji.animated, true);
  assert.match(emoji.url, /^\/emoji-custom\/[^/]+\?v=/);
  assert.equal((await announced).type, 'emoji_changed');

  const listed = await listEmoji(context, bobSession.cookie);
  assert.equal(listed.length, 1);
  assert.equal(listed[0]?.name, 'catjam');
  const adminList = await request(context, '/api/admin/emoji', { cookie: adminSession.cookie });
  assert.equal(adminList.status, 200);
  assert.equal((adminList.body as { count: number }).count, 1);
  assert.equal(
    (await request(context, '/api/admin/emoji', { cookie: bobSession.cookie })).status,
    403,
  );

  const catalog = loadEmojiCatalog(context.app.config.publicDir).catalog;
  const index = buildEmojiIndex(catalog, listed);
  assert.equal(resolveEmoji(index, 'catjam')?.kind, 'custom');
  assert.equal(resolveEmoji(index, 'whitecat')?.kind, 'custom');
  assert.equal(resolveEmoji(index, 'kitty')?.kind, 'custom');

  const served = await fetch(`${context.baseUrl}${emoji.url}`, {
    headers: { Cookie: bobSession.cookie },
  });
  assert.equal(served.status, 200);
  assert.equal(served.headers.get('content-type'), 'image/gif');
  assert.match(
    served.headers.get('cache-control') ?? '',
    /private, max-age=31536000, immutable/,
  );
  const emojiEtag = served.headers.get('etag');
  assert.ok(emojiEtag, 'the custom emoji response carries an ETag');
  assert.equal(Buffer.compare(Buffer.from(await served.arrayBuffer()), catjam), 0);
  const notModified = await fetch(`${context.baseUrl}${emoji.url}`, {
    headers: { Cookie: bobSession.cookie, 'If-None-Match': emojiEtag! },
  });
  assert.equal(notModified.status, 304);
  assert.equal((await notModified.arrayBuffer()).byteLength, 0);
  const anonymousImage = await fetch(`${context.baseUrl}${emoji.url}`);
  assert.equal(anonymousImage.status, 401);

  // A message keeps the text; the shared index is what turns it into an image.
  const sent = await request(context, `/api/rooms/${room.id}/messages`, {
    method: 'POST',
    cookie: bobSession.cookie,
    body: { body: 'hey :catjam: and :smile:' },
  });
  assert.equal(sent.status, 201);
  const body = (sent.body as { message: { body: string } }).message.body;
  assert.equal(body, 'hey :catjam: and :smile:');
  const tokens = tokenizeEmoji(body, index);
  assert.equal(tokens.filter((token) => token.type === 'emoji').length, 2);

  const renamedEvent = waitForEvent(
    bobSocket,
    (event) => event.type === 'emoji_changed' && event.emoji?.name === 'catjam2',
  );
  const renamed = await request(context, `/api/admin/emoji/${emoji.id}`, {
    method: 'PATCH',
    cookie: adminSession.cookie,
    body: { name: 'catjam2', aliases: ['whitecat'] },
  });
  assert.equal(renamed.status, 200);
  assert.equal((renamed.body as { emoji: CustomEmoji }).emoji.name, 'catjam2');
  assert.equal((await renamedEvent).type, 'emoji_changed');
  assert.equal(resolveEmoji(buildEmojiIndex(catalog, await listEmoji(context, bobSession.cookie)), 'catjam'), undefined);
  assert.equal(
    resolveEmoji(buildEmojiIndex(catalog, await listEmoji(context, bobSession.cookie)), 'catjam2')?.kind,
    'custom',
  );

  const replacement = pngBytes(64, 64, 3);
  const replacedEvent = waitForEvent(
    bobSocket,
    (event) => event.type === 'emoji_changed' && event.emoji?.mime === 'image/png',
  );
  const replaced = await fetch(`${context.baseUrl}/api/admin/emoji/${emoji.id}/image`, {
    method: 'POST',
    headers: { Cookie: adminSession.cookie, 'Content-Type': 'image/png' },
    body: replacement as unknown as BodyInit,
  });
  assert.equal(replaced.status, 200);
  const replacedBody = (await replaced.json()) as { emoji: CustomEmoji };
  assert.equal(replacedBody.emoji.extension, 'png');
  assert.notEqual(replacedBody.emoji.url, emoji.url);
  assert.equal((await replacedEvent).type, 'emoji_changed');
  const filesDir = path.join(context.app.config.uploadsDir, 'custom-emoji');
  assert.equal(fs.readdirSync(filesDir).length, 1, 'the old file is unlinked');
  assert.equal(
    fs.statSync(path.join(filesDir, fs.readdirSync(filesDir)[0]!)).mode & 0o777,
    0o600,
  );
  assert.equal(
    (await fetch(`${context.baseUrl}${emoji.url}`, { headers: { Cookie: bobSession.cookie } }))
      .status,
    200,
    'the old URL still resolves to the new image',
  );

  const deletedEvent = waitForEvent(
    bobSocket,
    (event) => event.type === 'emoji_changed' && event.emojiId === emoji.id,
  );
  const deleted = await request(context, `/api/admin/emoji/${emoji.id}`, {
    method: 'DELETE',
    cookie: adminSession.cookie,
  });
  assert.equal(deleted.status, 200);
  assert.equal((await deletedEvent).type, 'emoji_changed');
  assert.deepEqual(await listEmoji(context, bobSession.cookie), []);
  assert.equal(fs.readdirSync(filesDir).length, 0);
  assert.equal(
    (await fetch(`${context.baseUrl}${replacedBody.emoji.url}`, {
      headers: { Cookie: bobSession.cookie },
    })).status,
    404,
  );
});

test('custom emoji writes are admin-only and enforce the vocabulary', async (t) => {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin' });
  const bob = await makeUser(context, 'bob');
  const adminSession = await login(context, 'admin');
  const bobSession = await login(context, 'bob');
  t.after(() => destroyTestApp(context));

  const memberUpload = await uploadEmoji(context, bobSession.cookie, {
    name: 'catjam',
    bytes: catjam,
  });
  assert.equal(memberUpload.status, 403);

  const first = await uploadEmoji(context, adminSession.cookie, {
    name: 'catjam',
    aliases: ['whitecat'],
    bytes: catjam,
  });
  assert.equal(first.status, 201);

  const duplicateName = await uploadEmoji(context, adminSession.cookie, {
    name: 'catjam',
    bytes: catjam,
  });
  assert.equal(duplicateName.status, 409);

  const duplicateAlias = await uploadEmoji(context, adminSession.cookie, {
    name: 'other',
    aliases: ['whitecat'],
    bytes: catjam,
  });
  assert.equal(duplicateAlias.status, 409);

  // A custom emoji must not shadow a standard shortcode or one of its aliases.
  const override = await uploadEmoji(context, adminSession.cookie, {
    name: 'smile',
    bytes: catjam,
  });
  assert.equal(override.status, 409);
  const aliasOverride = await uploadEmoji(context, adminSession.cookie, {
    name: 'not-smile',
    aliases: ['smile'],
    bytes: catjam,
  });
  assert.equal(aliasOverride.status, 409);
  const catalog = loadEmojiCatalog(context.app.config.publicDir).catalog;
  const liveIndex = buildEmojiIndex(catalog, await listEmoji(context, adminSession.cookie));
  assert.equal(resolveEmoji(liveIndex, 'smile')?.kind, 'standard');

  const invalid = await uploadEmoji(context, adminSession.cookie, {
    name: 'cat jam',
    bytes: catjam,
  });
  assert.equal(invalid.status, 400);

  const aliasEqualsName = await uploadEmoji(context, adminSession.cookie, {
    name: 'same',
    aliases: ['same'],
    bytes: catjam,
  });
  assert.equal(aliasEqualsName.status, 400);

  const tooMany = await uploadEmoji(context, adminSession.cookie, {
    name: 'many',
    aliases: Array.from({ length: 13 }, (_, index) => `alias${index}`),
    bytes: catjam,
  });
  assert.equal(tooMany.status, 400);

  const svg = await uploadEmoji(context, adminSession.cookie, {
    name: 'vector',
    bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'),
  });
  assert.equal(svg.status, 415);

  const animated = await uploadEmoji(context, adminSession.cookie, {
    name: 'spotclap',
    bytes: spotclap,
  });
  assert.equal(animated.status, 201);
  assert.equal(animated.body.emoji?.animated, true);
  assert.equal(isAnimatedImage(catjam, 'image/gif'), true);
  assert.equal(isAnimatedImage(pngBytes(), 'image/png'), false);
});

test('upload byte and dimension caps are enforced', async (t) => {
  const bytesLimited = await createTestApp({ maxCustomEmojiBytes: 100 });
  const byteAdmin = await makeUser(bytesLimited, 'admin', { role: 'admin' });
  const byteSession = await login(bytesLimited, 'admin');
  t.after(() => destroyTestApp(bytesLimited));

  const tooBig = await uploadEmoji(bytesLimited, byteSession.cookie, {
    name: 'big',
    bytes: catjam,
  });
  assert.equal(tooBig.status, 413);

  const dimensionLimited = await createTestApp({ maxCustomEmojiDimension: 8 });
  const dimensionAdmin = await makeUser(dimensionLimited, 'admin', { role: 'admin' });
  const dimensionSession = await login(dimensionLimited, 'admin');
  t.after(() => destroyTestApp(dimensionLimited));

  const tooWide = await uploadEmoji(dimensionLimited, dimensionSession.cookie, {
    name: 'wide',
    bytes: pngBytes(32, 32),
  });
  assert.equal(tooWide.status, 413);

  const empty = await uploadEmoji(dimensionLimited, dimensionSession.cookie, {
    name: 'empty',
    bytes: Buffer.alloc(0),
  });
  assert.equal(empty.status, 400);
});
