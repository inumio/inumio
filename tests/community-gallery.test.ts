import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  connectSocket,
  createTestApp,
  destroyTestApp,
  login,
  makeUser,
  request,
  waitForEvent,
  closeSocket,
  type TestContext,
} from './helpers.js';
import { repoRoot } from '../src/server/config.js';
import { purgeDeletedUserHousekeeping } from '../src/server/store.js';
import {
  createPlaygroundImage,
  savePlaygroundImage,
} from '../src/image-playground/store.js';
import {
  getCommunityGallerySettings,
  saveCommunityGallerySettings,
  COMMUNITY_GALLERY_SETTINGS_KEY,
} from '../src/community-gallery/settings.js';
import {
  blockCommunityGalleryItem,
  communityGalleryHasNew,
  getCommunityContributionById,
  getCommunityGallerySortPreference,
  getCommunityGalleryViewMarker,
  listBlockedCommunityGallery,
  publishCommunityGalleryImage,
  releaseCommunityGalleryItem,
  saveCommunityGallerySortPreference,
  unpublishCommunityGalleryItem,
} from '../src/community-gallery/store.js';
import type {
  CommunityGalleryAdminPayload,
  CommunityGalleryListing,
  CommunityGalleryStatus,
} from '../src/shared/community-gallery.js';
import type { ImagePlaygroundGallery } from '../src/shared/image-playground.js';
import type { PublicUser } from '../src/shared/types.js';

const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAFgwJ/lw1c9wAAAABJRU5ErkJggg==';
const PNG = Buffer.from(PNG_BASE64, 'base64');

interface GalleryFixture {
  context: TestContext;
  admin: PublicUser;
  alice: PublicUser;
  bob: PublicUser;
  adminCookie: string;
  aliceCookie: string;
  bobCookie: string;
}

async function fixture(): Promise<GalleryFixture> {
  const context = await createTestApp();
  const admin = await makeUser(context, 'admin', { role: 'admin', displayName: 'Admin' });
  const alice = await makeUser(context, 'alice', { displayName: 'Alice' });
  const bob = await makeUser(context, 'bob', { displayName: 'Bob' });
  const adminCookie = (await login(context, 'admin')).cookie;
  const aliceCookie = (await login(context, 'alice')).cookie;
  const bobCookie = (await login(context, 'bob')).cookie;
  return { context, admin, alice, bob, adminCookie, aliceCookie, bobCookie };
}

async function savedImage(
  context: TestContext,
  userId: string,
  prompt: string,
  at = new Date().toISOString(),
): Promise<string> {
  const id = crypto.randomUUID();
  const storedName = `${id}.png`;
  const directory = path.join(context.dir, 'uploads', 'image-playground');
  fs.mkdirSync(directory, { recursive: true });
  fs.writeFileSync(path.join(directory, storedName), PNG);
  createPlaygroundImage(context.app.db, {
    id,
    userId,
    prompt,
    seed: 4242,
    storedName,
    filename: `image-4242.png`,
    mime: 'image/png',
    fileSize: PNG.length,
    width: 1,
    height: 1,
    workflowName: 'workflow',
    workflowLabel: 'Workflow',
    modelName: 'model',
    generationSettings: '{}',
    createdAt: at,
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  });
  const saved = savePlaygroundImage(context.app.db, userId, id, 10_000, at);
  assert.equal(saved.kind, 'saved');
  return id;
}

function unsavedImage(context: TestContext, userId: string, prompt: string): string {
  const id = crypto.randomUUID();
  createPlaygroundImage(context.app.db, {
    id,
    userId,
    prompt,
    seed: 7,
    storedName: `${id}.png`,
    filename: 'image-7.png',
    mime: 'image/png',
    fileSize: PNG.length,
    width: 1,
    height: 1,
    workflowName: 'workflow',
    workflowLabel: 'Workflow',
    modelName: 'model',
    generationSettings: '{}',
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
  });
  return id;
}

async function share(
  context: TestContext,
  cookie: string,
  imageId: string,
): Promise<{ status: number; body: any }> {
  return request(context, '/api/community-gallery/share', {
    method: 'POST',
    cookie,
    body: { imageId },
  });
}

async function listing(
  context: TestContext,
  cookie: string,
  sort?: string,
): Promise<CommunityGalleryListing> {
  const response = await request(
    context,
    `/api/community-gallery${sort ? `?sort=${encodeURIComponent(sort)}` : ''}`,
    { cookie },
  );
  assert.equal(response.status, 200);
  return response.body as CommunityGalleryListing;
}

async function status(context: TestContext, cookie: string): Promise<CommunityGalleryStatus> {
  const response = await request(context, '/api/community-gallery/status', { cookie });
  assert.equal(response.status, 200);
  return response.body as CommunityGalleryStatus;
}

async function rawDownload(
  context: TestContext,
  cookie: string,
  pathPart: string,
  headers: Record<string, string> = {},
): Promise<Response> {
  return fetch(`${context.baseUrl}${pathPart}`, {
    headers: { Cookie: cookie, ...headers },
  });
}

async function adminPayload(
  context: TestContext,
  adminCookie: string,
): Promise<CommunityGalleryAdminPayload> {
  const response = await request(context, '/api/admin/community-gallery', {
    cookie: adminCookie,
  });
  assert.equal(response.status, 200);
  return response.body as CommunityGalleryAdminPayload;
}

test('community gallery settings have independent defaults and validate their own fields', async () => {
  const context = await createTestApp();
  try {
    const admin = await makeUser(context, 'admin', { role: 'admin' });
    assert.deepEqual(getCommunityGallerySettings(context.app.db), {
      enabled: true,
      membersCanShare: true,
      defaultSort: 'newest',
      maxImages: 200,
    });
    const invalid = saveCommunityGallerySettings(
      context.app.db,
      { maxImages: 0, defaultSort: 'random', enabled: 'yes' },
      admin.id,
    );
    assert.equal(invalid.errors.length, 3);
    assert.equal(getCommunityGallerySettings(context.app.db).maxImages, 200);
    const saved = saveCommunityGallerySettings(
      context.app.db,
      { enabled: false, membersCanShare: false, defaultSort: 'oldest', maxImages: 500 },
      admin.id,
    );
    assert.deepEqual(saved.errors, []);
    assert.deepEqual(getCommunityGallerySettings(context.app.db), {
      enabled: false,
      membersCanShare: false,
      defaultSort: 'oldest',
      maxImages: 500,
    });
    const record = context.app.db
      .prepare('SELECT value FROM app_settings WHERE key = ?')
      .get(COMMUNITY_GALLERY_SETTINGS_KEY) as { value: string };
    assert.equal(JSON.parse(record.value).maxImages, 500);
  } finally {
    await destroyTestApp(context);
  }
});

test('a contribution is one row per image, republishes in place, and cascades on image deletion', async () => {
  const context = await createTestApp();
  try {
    const alice = await makeUser(context, 'alice');
    const imageId = await savedImage(context, alice.id, 'one');
    const first = publishCommunityGalleryImage(
      context.app.db,
      alice.id,
      imageId,
      200,
      '2026-01-01T00:00:01.000Z',
    );
    assert.equal(first.kind, 'published');
    if (first.kind !== 'published') throw new Error('expected published');
    const contributionId = first.contributionId;
    const again = publishCommunityGalleryImage(
      context.app.db,
      alice.id,
      imageId,
      200,
      '2026-01-01T00:00:05.000Z',
    );
    assert.equal(again.kind, 'published');
    if (again.kind !== 'published') throw new Error('expected published');
    assert.equal(again.contributionId, contributionId);
    assert.equal(again.alreadyPublished, true);
    assert.equal(again.addedAt, '2026-01-01T00:00:01.000Z');

    assert.equal(unpublishCommunityGalleryItem(context.app.db, alice.id, contributionId, '2026-01-02T00:00:00.000Z').kind, 'unpublished');
    const unpublished = getCommunityContributionById(context.app.db, contributionId);
    assert.equal(unpublished?.state, 'unpublished');
    assert.equal(unpublished?.unpublished_at, '2026-01-02T00:00:00.000Z');

    const republished = publishCommunityGalleryImage(
      context.app.db,
      alice.id,
      imageId,
      200,
      '2026-01-03T00:00:00.000Z',
    );
    assert.equal(republished.kind, 'published');
    if (republished.kind !== 'published') throw new Error('expected published');
    assert.equal(republished.contributionId, contributionId);
    assert.equal(republished.addedAt, '2026-01-03T00:00:00.000Z');
    assert.equal(republished.alreadyPublished, false);

    // An administrator may block an unpublished contribution and release never republishes.
    unpublishCommunityGalleryItem(context.app.db, alice.id, contributionId, '2026-01-04T00:00:00.000Z');
    const admin = await makeUser(context, 'admin', { role: 'admin' });
    assert.ok(blockCommunityGalleryItem(context.app.db, admin.id, contributionId, '2026-01-05T00:00:00.000Z'));
    assert.equal(getCommunityContributionById(context.app.db, contributionId)?.state, 'blocked');
    assert.equal(releaseCommunityGalleryItem(context.app.db, contributionId, '2026-01-06T00:00:00.000Z'), 'released');
    assert.equal(getCommunityContributionById(context.app.db, contributionId)?.state, 'unpublished');
    assert.equal(getCommunityContributionById(context.app.db, contributionId)?.blocked_at, null);
    assert.equal(getCommunityContributionById(context.app.db, contributionId)?.blocked_by, null);
    assert.equal(listBlockedCommunityGallery(context.app.db).length, 0);

    const file = path.join(context.dir, 'uploads', 'image-playground', `${imageId}.png`);
    assert.equal(fs.existsSync(file), true);
    context.app.db.prepare('DELETE FROM image_playground_images WHERE id = ?').run(imageId);
    assert.equal(getCommunityContributionById(context.app.db, contributionId), undefined);
    assert.equal(
      (context.app.db
        .prepare('SELECT COUNT(*) AS n FROM community_gallery_items')
        .get() as { n: number }).n,
      0,
    );
  } finally {
    await destroyTestApp(context);
  }
});

test('two members and an administrator: only owners share saved images, and anonymous access is refused', async () => {
  const f = await fixture();
  try {
    const own = await savedImage(f.context, f.alice.id, 'alice saved');
    const preview = unsavedImage(f.context, f.alice.id, 'alice preview');
    const bobImage = await savedImage(f.context, f.bob.id, 'bob saved');

    assert.equal((await share(f.context, f.aliceCookie, own)).status, 200);
    assert.equal((await share(f.context, f.aliceCookie, preview)).status, 409);
    assert.equal((await share(f.context, f.aliceCookie, bobImage)).status, 404);
    assert.equal((await share(f.context, f.bobCookie, own)).status, 404);

    const anonymousStatus = await request(f.context, '/api/community-gallery/status');
    assert.equal(anonymousStatus.status, 401);
    const anonymousListing = await request(f.context, '/api/community-gallery');
    assert.equal(anonymousListing.status, 401);
    const anonymousShare = await request(f.context, '/api/community-gallery/share', {
      method: 'POST',
      body: { imageId: own },
    });
    assert.equal(anonymousShare.status, 401);

    const aliceListing = await listing(f.context, f.aliceCookie);
    const bobListing = await listing(f.context, f.bobCookie);
    assert.equal(aliceListing.items.length, 1);
    assert.equal(bobListing.items.length, 1);
    const card = bobListing.items[0]!;
    assert.equal(card.contributor.displayName, 'Alice');
    assert.equal(card.prompt, 'alice saved');
    assert.equal(card.seed, 4242);
    assert.deepEqual(card.viewer, {
      isOwner: false,
      canRemove: false,
      canBlock: false,
      canDeletePermanently: false,
    });
    assert.equal(card.imageUrl.includes('stored_name'), false);
    assert.equal(JSON.stringify(bobListing).includes('image-playground'), false);

    const anonymousContent = await request(
      f.context,
      `/api/community-gallery/items/${card.id}/content`,
    );
    assert.equal(anonymousContent.status, 401);

    // The card resolves the contributor's current profile, never a stale share-time copy.
    const renamed = await request(f.context, '/api/me', {
      method: 'PATCH',
      cookie: f.aliceCookie,
      body: { displayName: 'Alice Renamed' },
    });
    assert.equal(renamed.status, 200);
    assert.equal(
      (await listing(f.context, f.bobCookie)).items[0]?.contributor.displayName,
      'Alice Renamed',
    );

    // The private gallery carries the current share state for the owner.
    const gallery = await request(f.context, '/api/image-playground/gallery', {
      cookie: f.aliceCookie,
    });
    assert.equal(gallery.status, 200);
    const images = (gallery.body as ImagePlaygroundGallery).images;
    assert.equal(images[0]?.community?.state, 'published');
    assert.ok(images[0]?.community?.contributionId);
  } finally {
    await destroyTestApp(f.context);
  }
});

test('unread rules: own shares and pre-existing images do not count; a snapshot marker keeps a load-time arrival unread', async () => {
  const f = await fixture();
  try {
    // Alice shares before Carol is created.
    const beforeCarol = await savedImage(f.context, f.alice.id, 'before carol');
    assert.equal((await share(f.context, f.aliceCookie, beforeCarol)).status, 200);

    // Create a fresh account after the contribution already exists.
    const carol = await makeUser(f.context, 'carol', { displayName: 'Carol' });
    const carolCookie = (await login(f.context, 'carol')).cookie;

    assert.equal((await status(f.context, f.aliceCookie)).hasNew, false, 'own share is never new');
    assert.equal((await status(f.context, carolCookie)).hasNew, false, 'pre-existing image is not new');
    assert.equal(communityGalleryHasNew(f.context.app.db, carol.id), false);

    await new Promise((resolve) => setTimeout(resolve, 5));
    const afterBob = await savedImage(f.context, f.alice.id, 'after carol');
    assert.equal((await share(f.context, f.aliceCookie, afterBob)).status, 200);
    assert.equal((await status(f.context, carolCookie)).hasNew, true);

    const snapshot = await listing(f.context, carolCookie);
    const snapshotMarker = snapshot.marker;
    assert.equal(snapshot.items.length, 2);

    // A contribution arriving between the rendered snapshot and marking it seen stays unread.
    const duringLoad = await savedImage(f.context, f.alice.id, 'during load');
    assert.equal((await share(f.context, f.aliceCookie, duringLoad)).status, 200);
    const oldSeen = await request(f.context, '/api/community-gallery/seen', {
      method: 'POST',
      cookie: carolCookie,
      body: { marker: snapshotMarker },
    });
    assert.equal(oldSeen.status, 200);
    assert.equal((oldSeen.body as { hasNew: boolean }).hasNew, true);
    assert.equal((await status(f.context, carolCookie)).hasNew, true);

    const next = await listing(f.context, carolCookie);
    assert.equal(next.items.length, 3);
    const seen = await request(f.context, '/api/community-gallery/seen', {
      method: 'POST',
      cookie: carolCookie,
      body: { marker: next.marker },
    });
    assert.equal(seen.status, 200);
    assert.equal((seen.body as { hasNew: boolean }).hasNew, false);
    assert.equal(await getCommunityGalleryViewMarker(f.context.app.db, carol.id), next.marker);

    // A new item raises the hint; withholding it removes it from the unread calculation.
    await new Promise((resolve) => setTimeout(resolve, 5));
    const withheld = await savedImage(f.context, f.alice.id, 'withheld later');
    assert.equal((await share(f.context, f.aliceCookie, withheld)).status, 200);
    assert.equal((await status(f.context, carolCookie)).hasNew, true);
    const withheldCard = (await listing(f.context, carolCookie)).items.find(
      (item) => item.prompt === 'withheld later',
    )!;
    assert.equal(
      (await request(f.context, `/api/community-gallery/items/${withheldCard.id}`, {
        method: 'DELETE',
        cookie: f.aliceCookie,
      })).status,
      200,
    );
    assert.equal((await status(f.context, carolCookie)).hasNew, false);
  } finally {
    await destroyTestApp(f.context);
  }
});

test('sort preferences are per account, pinned, and inherited from the administrator default', async () => {
  const f = await fixture();
  try {
    const images = await Promise.all([
      savedImage(f.context, f.alice.id, 'first'),
      savedImage(f.context, f.alice.id, 'second'),
      savedImage(f.context, f.alice.id, 'third'),
    ]);
    assert.equal(publishCommunityGalleryImage(f.context.app.db, f.alice.id, images[0]!, 200, '2026-01-01T00:00:01.000Z').kind, 'published');
    assert.equal(publishCommunityGalleryImage(f.context.app.db, f.alice.id, images[1]!, 200, '2026-01-01T00:00:02.000Z').kind, 'published');
    assert.equal(publishCommunityGalleryImage(f.context.app.db, f.alice.id, images[2]!, 200, '2026-01-01T00:00:03.000Z').kind, 'published');

    const aliceNewest = await listing(f.context, f.aliceCookie);
    assert.equal(aliceNewest.status.sort, 'newest');
    assert.deepEqual(
      aliceNewest.items.map((item) => item.prompt),
      ['third', 'second', 'first'],
    );
    const aliceOldest = await listing(f.context, f.aliceCookie, 'oldest');
    assert.deepEqual(
      aliceOldest.items.map((item) => item.prompt),
      ['first', 'second', 'third'],
    );

    // Alice pins oldest even though the installation default is newest.
    const pin = await request(f.context, '/api/community-gallery/preference', {
      method: 'POST',
      cookie: f.aliceCookie,
      body: { sort: 'oldest' },
    });
    assert.equal(pin.status, 200);
    assert.equal(getCommunityGallerySortPreference(f.context.app.db, f.alice.id), 'oldest');

    // Bob has no choice and inherits the administrator default.
    const patch = await request(f.context, '/api/admin/community-gallery', {
      method: 'PATCH',
      cookie: f.adminCookie,
      body: { defaultSort: 'oldest' },
    });
    assert.equal(patch.status, 200);
    assert.equal((await listing(f.context, f.bobCookie)).status.sort, 'oldest');
    assert.deepEqual(
      (await listing(f.context, f.bobCookie)).items.map((item) => item.prompt),
      ['first', 'second', 'third'],
    );

    // Bob pins newest, then the default changes again: Bob's explicit choice wins.
    await request(f.context, '/api/community-gallery/preference', {
      method: 'POST',
      cookie: f.bobCookie,
      body: { sort: 'newest' },
    });
    await request(f.context, '/api/admin/community-gallery', {
      method: 'PATCH',
      cookie: f.adminCookie,
      body: { defaultSort: 'shuffle' },
    });
    assert.equal((await listing(f.context, f.bobCookie)).status.sort, 'newest');
    assert.equal((await listing(f.context, f.aliceCookie)).status.sort, 'oldest');
    assert.equal((await status(f.context, f.bobCookie)).sortPreference, 'newest');
    assert.equal((await status(f.context, f.bobCookie)).sort, 'newest');

    // An explicit choice equal to the default is still pinned.
    const carol = await makeUser(f.context, 'carol');
    await saveCommunityGallerySortPreference(f.context.app.db, carol.id, 'newest');
    assert.equal(getCommunityGallerySortPreference(f.context.app.db, carol.id), 'newest');

    const bad = await request(f.context, '/api/community-gallery/preference', {
      method: 'POST',
      cookie: f.aliceCookie,
      body: { sort: 'random' },
    });
    assert.equal(bad.status, 400);
  } finally {
    await destroyTestApp(f.context);
  }
});

test('one vote per member, switching and clearing, with no voting on unpublished cards', async () => {
  const f = await fixture();
  try {
    const imageId = await savedImage(f.context, f.alice.id, 'vote me');
    const shared = await share(f.context, f.aliceCookie, imageId);
    assert.equal(shared.status, 200);
    const contributionId = (shared.body as { contributionId: string }).contributionId;

    const initial = (await listing(f.context, f.bobCookie)).items[0]!;
    assert.deepEqual(initial.votes, { up: 0, down: 0, mine: null });
    assert.equal(initial.upvotes, 0);
    assert.equal(initial.downvotes, 0);
    assert.equal(initial.myVote, null);

    const anonymousVote = await request(
      f.context,
      `/api/community-gallery/items/${contributionId}/vote`,
      { method: 'POST', body: { value: 'up' } },
    );
    assert.equal(anonymousVote.status, 401);

    const invalid = await request(
      f.context,
      `/api/community-gallery/items/${contributionId}/vote`,
      { method: 'POST', cookie: f.bobCookie, body: { value: 'sideways' } },
    );
    assert.equal(invalid.status, 400);

    const bobSocket = await connectSocket(f.context, f.bobCookie);
    const aliceSocket = await connectSocket(f.context, f.aliceCookie);
    try {
      const voteEvent = waitForEvent(
        aliceSocket,
        (event) =>
          event.type === 'community_gallery_changed' &&
          event.communityGallery?.reason === 'votes',
      );
      const up = await request(
        f.context,
        `/api/community-gallery/items/${contributionId}/vote`,
        { method: 'POST', cookie: f.bobCookie, body: { value: 'up' } },
      );
      assert.equal(up.status, 200);
      assert.deepEqual((up.body as { votes: unknown }).votes, {
        up: 1,
        down: 0,
        mine: 'up',
      });
      assert.equal((await voteEvent).communityGallery?.reason, 'votes');

      // Repeating the same vote is idempotent, not a second vote.
      const upAgain = await request(
        f.context,
        `/api/community-gallery/items/${contributionId}/vote`,
        { method: 'POST', cookie: f.bobCookie, body: { value: 'up' } },
      );
      assert.equal(upAgain.status, 200);
      assert.deepEqual((upAgain.body as { votes: unknown }).votes, {
        up: 1,
        down: 0,
        mine: 'up',
      });

      // Another member adds a vote; switching moves the existing row rather than adding.
      assert.equal(
        (await request(
          f.context,
          `/api/community-gallery/items/${contributionId}/vote`,
          { method: 'POST', cookie: f.aliceCookie, body: { value: 'up' } },
        )).status,
        200,
      );
      const switched = await request(
        f.context,
        `/api/community-gallery/items/${contributionId}/vote`,
        { method: 'POST', cookie: f.bobCookie, body: { value: 'down' } },
      );
      assert.equal(switched.status, 200);
      assert.deepEqual((switched.body as { votes: unknown }).votes, {
        up: 1,
        down: 1,
        mine: 'down',
      });

      const bobCard = (await listing(f.context, f.bobCookie)).items[0]!;
      assert.deepEqual(bobCard.votes, { up: 1, down: 1, mine: 'down' });
      const aliceCard = (await listing(f.context, f.aliceCookie)).items[0]!;
      assert.deepEqual(aliceCard.votes, { up: 1, down: 1, mine: 'up' });

      // A null value clears the vote; DELETE does the same.
      const cleared = await request(
        f.context,
        `/api/community-gallery/items/${contributionId}/vote`,
        { method: 'POST', cookie: f.bobCookie, body: { value: null } },
      );
      assert.equal(cleared.status, 200);
      assert.deepEqual((cleared.body as { votes: unknown }).votes, {
        up: 1,
        down: 0,
        mine: null,
      });
      assert.equal(
        (await request(
          f.context,
          `/api/community-gallery/items/${contributionId}/vote`,
          { method: 'DELETE', cookie: f.aliceCookie },
        )).status,
        200,
      );
      assert.deepEqual(
        (await listing(f.context, f.bobCookie)).items[0]!.votes,
        { up: 0, down: 0, mine: null },
      );

      // Taking the card down keeps the tallies on the image and refuses new votes.
      await request(f.context, '/api/community-gallery/items/' + contributionId, {
        method: 'DELETE',
        cookie: f.aliceCookie,
      });
      const afterUnshare = await request(
        f.context,
        `/api/community-gallery/items/${contributionId}/vote`,
        { method: 'POST', cookie: f.bobCookie, body: { value: 'up' } },
      );
      assert.equal(afterUnshare.status, 404);
      const privateGallery = await request(f.context, '/api/image-playground/gallery', {
        cookie: f.aliceCookie,
      });
      const privateImage = (privateGallery.body as ImagePlaygroundGallery).images[0]!;
      assert.deepEqual(privateImage.votes, { up: 0, down: 0, mine: null });
    } finally {
      await closeSocket(bobSocket);
      await closeSocket(aliceSocket);
    }
  } finally {
    await destroyTestApp(f.context);
  }
});

test('vote tallies survive unpublishing and add to the same totals after a re-share', async () => {
  const f = await fixture();
  try {
    const imageId = await savedImage(f.context, f.alice.id, 'durable votes');
    const first = await share(f.context, f.aliceCookie, imageId);
    assert.equal(first.status, 200);
    const contributionId = (first.body as { contributionId: string }).contributionId;
    assert.equal(
      (await request(
        f.context,
        `/api/community-gallery/items/${contributionId}/vote`,
        { method: 'POST', cookie: f.bobCookie, body: { value: 'up' } },
      )).status,
      200,
    );
    assert.equal(
      (await request(
        f.context,
        `/api/community-gallery/items/${contributionId}/vote`,
        { method: 'POST', cookie: f.adminCookie, body: { value: 'down' } },
      )).status,
      200,
    );

    assert.equal(
      (await request(f.context, `/api/community-gallery/items/${contributionId}`, {
        method: 'DELETE',
        cookie: f.aliceCookie,
      })).status,
      200,
    );
    assert.equal((await listing(f.context, f.bobCookie)).items.length, 0);

    // The owner's private card still carries the statistics row.
    const privateGallery = await request(f.context, '/api/image-playground/gallery', {
      cookie: f.aliceCookie,
    });
    const privateImage = (privateGallery.body as ImagePlaygroundGallery).images[0]!;
    assert.deepEqual(privateImage.votes, { up: 1, down: 1, mine: null });
    assert.equal(privateImage.upvotes, 1);
    assert.equal(privateImage.downvotes, 1);
    assert.equal(privateImage.community?.state, 'unpublished');

    // Re-sharing resumes the same contribution and tallies; new votes add to them.
    const second = await share(f.context, f.aliceCookie, imageId);
    assert.equal(second.status, 200);
    assert.equal(
      (second.body as { contributionId: string }).contributionId,
      contributionId,
    );
    const resumed = (await listing(f.context, f.bobCookie)).items[0]!;
    assert.deepEqual(resumed.votes, { up: 1, down: 1, mine: 'up' });
    assert.equal(
      (await request(
        f.context,
        `/api/community-gallery/items/${contributionId}/vote`,
        { method: 'POST', cookie: f.aliceCookie, body: { value: 'up' } },
      )).status,
      200,
    );
    assert.deepEqual(
      (await listing(f.context, f.bobCookie)).items[0]!.votes,
      { up: 2, down: 1, mine: 'up' },
    );

    // Deleting the private image removes its votes with the image.
    assert.equal(
      (await request(f.context, `/api/image-playground/images/${imageId}`, {
        method: 'DELETE',
        cookie: f.aliceCookie,
      })).status,
      200,
    );
    assert.equal(
      (f.context.app.db
        .prepare('SELECT COUNT(*) AS n FROM community_gallery_votes')
        .get() as { n: number }).n,
      0,
    );
  } finally {
    await destroyTestApp(f.context);
  }
});

test('Popular sorts by net score with newest as the stable tie-break', async () => {
  const f = await fixture();
  try {
    const [oldImage, middleImage, newImage, badImage] = await Promise.all([
      savedImage(f.context, f.alice.id, 'old'),
      savedImage(f.context, f.alice.id, 'middle'),
      savedImage(f.context, f.alice.id, 'new'),
      savedImage(f.context, f.alice.id, 'bad'),
    ]);
    const publish = (imageId: string, at: string): string => {
      const result = publishCommunityGalleryImage(f.context.app.db, f.alice.id, imageId, 200, at);
      assert.equal(result.kind, 'published');
      if (result.kind !== 'published') throw new Error('expected published');
      return result.contributionId;
    };
    const oldId = publish(oldImage!, '2026-01-01T00:00:01.000Z');
    const middleId = publish(middleImage!, '2026-01-01T00:00:02.000Z');
    const newId = publish(newImage!, '2026-01-01T00:00:03.000Z');
    const badId = publish(badImage!, '2026-01-01T00:00:04.000Z');

    const vote = async (cookie: string, id: string, value: string): Promise<void> => {
      const response = await request(
        f.context,
        `/api/community-gallery/items/${id}/vote`,
        { method: 'POST', cookie, body: { value } },
      );
      assert.equal(response.status, 200);
    };
    // Old: 2 up, 1 down => net 1. Middle: 3 up => net 3. New: 1 up => net 1.
    await vote(f.aliceCookie, oldId, 'up');
    await vote(f.bobCookie, oldId, 'up');
    await vote(f.adminCookie, oldId, 'down');
    await vote(f.aliceCookie, middleId, 'up');
    await vote(f.bobCookie, middleId, 'up');
    await vote(f.adminCookie, middleId, 'up');
    await vote(f.aliceCookie, newId, 'up');
    // Bad: 0 up, 2 down => net -2.
    await vote(f.bobCookie, badId, 'down');
    await vote(f.adminCookie, badId, 'down');

    const popular = await listing(f.context, f.bobCookie, 'popular');
    assert.deepEqual(
      popular.items.map((item) => item.prompt),
      ['middle', 'new', 'old', 'bad'],
    );

    // Popular is a valid administrator default and a pinnable member preference.
    assert.equal(
      (await request(f.context, '/api/admin/community-gallery', {
        method: 'PATCH',
        cookie: f.adminCookie,
        body: { defaultSort: 'popular' },
      })).status,
      200,
    );
    assert.equal((await listing(f.context, f.bobCookie)).status.sort, 'popular');
    assert.equal(
      (await request(f.context, '/api/community-gallery/preference', {
        method: 'POST',
        cookie: f.aliceCookie,
        body: { sort: 'popular' },
      })).status,
      200,
    );
    assert.equal(
      getCommunityGallerySortPreference(f.context.app.db, f.alice.id),
      'popular',
    );
  } finally {
    await destroyTestApp(f.context);
  }
});

test('content and download recheck publication; download is an attachment with safe headers', async () => {
  const f = await fixture();
  try {
    const imageId = await savedImage(f.context, f.alice.id, 'download me');
    const shared = await share(f.context, f.aliceCookie, imageId);
    assert.equal(shared.status, 200);
    const contributionId = (shared.body as { contributionId: string }).contributionId;

    const inline = await rawDownload(
      f.context,
      f.bobCookie,
      `/api/community-gallery/items/${contributionId}/content`,
    );
    assert.equal(inline.status, 200);
    assert.equal(inline.headers.get('content-type'), 'image/png');
    assert.match(inline.headers.get('content-disposition') ?? '', /^inline;/);
    assert.equal(inline.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(inline.headers.get('cache-control'), 'private, no-cache');
    const inlineEtag = inline.headers.get('etag');
    assert.ok(inlineEtag, 'gallery content carries an ETag');
    assert.ok(inline.headers.get('last-modified'), 'gallery content carries Last-Modified');
    assert.deepEqual(Buffer.from(await inline.arrayBuffer()), PNG);

    const revalidated = await rawDownload(
      f.context,
      f.bobCookie,
      `/api/community-gallery/items/${contributionId}/content`,
      { 'If-None-Match': inlineEtag! },
    );
    assert.equal(revalidated.status, 304);
    assert.equal((await revalidated.arrayBuffer()).byteLength, 0);

    const download = await rawDownload(
      f.context,
      f.bobCookie,
      `/api/community-gallery/items/${contributionId}/download`,
    );
    assert.equal(download.status, 200);
    assert.equal(download.headers.get('content-type'), 'image/png');
    const disposition = download.headers.get('content-disposition') ?? '';
    assert.match(disposition, /^attachment;/);
    assert.match(disposition, new RegExp(`filename\\*=UTF-8''inumio-community-gallery-${contributionId}\\.png`));
    assert.equal(download.headers.get('x-content-type-options'), 'nosniff');
    assert.equal(download.headers.get('cache-control'), 'private, no-cache');
    assert.ok(download.headers.get('etag'), 'gallery downloads carry an ETag');
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), PNG);

    // Withdrawal is effective immediately for both routes.
    assert.equal(
      (await request(f.context, `/api/community-gallery/items/${contributionId}`, {
        method: 'DELETE',
        cookie: f.aliceCookie,
      })).status,
      200,
    );
    const after = await rawDownload(
      f.context,
      f.bobCookie,
      `/api/community-gallery/items/${contributionId}/content`,
    );
    assert.equal(after.status, 404);
    const afterWithValidator = await rawDownload(
      f.context,
      f.bobCookie,
      `/api/community-gallery/items/${contributionId}/content`,
      { 'If-None-Match': inlineEtag! },
    );
    assert.equal(afterWithValidator.status, 404, 'withdrawal still wins over a cached validator');
    const afterDownload = await rawDownload(
      f.context,
      f.bobCookie,
      `/api/community-gallery/items/${contributionId}/download`,
    );
    assert.equal(afterDownload.status, 404);
  } finally {
    await destroyTestApp(f.context);
  }
});

test('an administrator take-down sticks across owner unshare, blocks re-share, and release does not republish', async () => {
  const f = await fixture();
  try {
    const imageId = await savedImage(f.context, f.alice.id, 'moderated');
    const shared = await share(f.context, f.aliceCookie, imageId);
    assert.equal(shared.status, 200);
    const contributionId = (shared.body as { contributionId: string }).contributionId;

    // A member cannot block, and an administrator does not destroy the private file.
    const memberBlock = await request(
      f.context,
      `/api/admin/community-gallery/items/${contributionId}/block`,
      { method: 'POST', cookie: f.aliceCookie },
    );
    assert.equal(memberBlock.status, 403);

    const blocked = await request(
      f.context,
      `/api/admin/community-gallery/items/${contributionId}/block`,
      { method: 'POST', cookie: f.adminCookie },
    );
    assert.equal(blocked.status, 200);
    assert.equal((await listing(f.context, f.bobCookie)).items.length, 0);
    const file = path.join(f.context.dir, 'uploads', 'image-playground', `${imageId}.png`);
    assert.equal(fs.existsSync(file), true);
    const adminPreview = await rawDownload(
      f.context,
      f.adminCookie,
      `/api/admin/community-gallery/items/${contributionId}/content`,
    );
    assert.equal(adminPreview.status, 200);
    assert.deepEqual(Buffer.from(await adminPreview.arrayBuffer()), PNG);
    assert.equal(
      (await rawDownload(
        f.context,
        f.adminCookie,
        `/api/community-gallery/items/${contributionId}/content`,
      )).status,
      404,
    );

    // The owner's private gallery still shows the image and its blocked state.
    const gallery = await request(f.context, '/api/image-playground/gallery', {
      cookie: f.aliceCookie,
    });
    const images = (gallery.body as ImagePlaygroundGallery).images;
    assert.equal(images.length, 1);
    assert.equal(images[0]?.community?.state, 'blocked');

    // The owner cannot re-share while blocked, and their own unshare cannot defeat the block.
    assert.equal((await share(f.context, f.aliceCookie, imageId)).status, 403);
    const ownerUnshare = await request(
      f.context,
      `/api/community-gallery/items/${contributionId}`,
      { method: 'DELETE', cookie: f.aliceCookie },
    );
    assert.equal(ownerUnshare.status, 200);
    assert.equal(getCommunityContributionById(f.context.app.db, contributionId)?.state, 'blocked');
    assert.equal((await adminPayload(f.context, f.adminCookie)).blocked.length, 1);

    // The owner can still permanently delete the private image, which clears the moderation row.
    const deleted = await request(
      f.context,
      `/api/community-gallery/items/${contributionId}/permanent`,
      { method: 'DELETE', cookie: f.aliceCookie },
    );
    assert.equal(deleted.status, 200);
    assert.equal(fs.existsSync(file), false);
    assert.equal(getCommunityContributionById(f.context.app.db, contributionId), undefined);
    assert.equal((await adminPayload(f.context, f.adminCookie)).blocked.length, 0);

    // A second image demonstrates release -> unpublished -> owner chooses to share anew.
    const secondImage = await savedImage(f.context, f.alice.id, 'second moderated');
    const secondShare = await share(f.context, f.aliceCookie, secondImage);
    assert.equal(secondShare.status, 200);
    const secondId = (secondShare.body as { contributionId: string }).contributionId;
    assert.equal(
      (await request(f.context, `/api/admin/community-gallery/items/${secondId}/block`, {
        method: 'POST',
        cookie: f.adminCookie,
      })).status,
      200,
    );
    const release = await request(
      f.context,
      `/api/admin/community-gallery/items/${secondId}/release`,
      { method: 'POST', cookie: f.adminCookie },
    );
    assert.equal(release.status, 200);
    assert.equal(getCommunityContributionById(f.context.app.db, secondId)?.state, 'unpublished');
    assert.equal((await listing(f.context, f.bobCookie)).items.length, 0);
    assert.equal((await share(f.context, f.aliceCookie, secondImage)).status, 200);
    assert.equal((await listing(f.context, f.bobCookie)).items.length, 1);
  } finally {
    await destroyTestApp(f.context);
  }
});

test('an administrator who is not the owner cannot hard-delete the private source file', async () => {
  const f = await fixture();
  try {
    const imageId = await savedImage(f.context, f.alice.id, 'owner source');
    const shared = await share(f.context, f.aliceCookie, imageId);
    assert.equal(shared.status, 200);
    const contributionId = (shared.body as { contributionId: string }).contributionId;
    const file = path.join(f.context.dir, 'uploads', 'image-playground', `${imageId}.png`);

    const adminPermanent = await request(
      f.context,
      `/api/community-gallery/items/${contributionId}/permanent`,
      { method: 'DELETE', cookie: f.adminCookie },
    );
    assert.equal(adminPermanent.status, 404);
    const adminPrivateDelete = await request(
      f.context,
      `/api/image-playground/images/${imageId}`,
      { method: 'DELETE', cookie: f.adminCookie },
    );
    assert.equal(adminPrivateDelete.status, 404);
    assert.equal(fs.existsSync(file), true);

    // The administrator's own image uses owner controls: his own share and deletion work.
    const adminImage = await savedImage(f.context, f.admin.id, 'admin own');
    const adminShare = await share(f.context, f.adminCookie, adminImage);
    assert.equal(adminShare.status, 200);
    const adminContribution = (adminShare.body as { contributionId: string }).contributionId;
    const ownerDelete = await request(
      f.context,
      `/api/community-gallery/items/${adminContribution}/permanent`,
      { method: 'DELETE', cookie: f.adminCookie },
    );
    assert.equal(ownerDelete.status, 200);
    assert.equal(
      fs.existsSync(path.join(f.context.dir, 'uploads', 'image-playground', `${adminImage}.png`)),
      false,
    );
  } finally {
    await destroyTestApp(f.context);
  }
});

test('owner deletion through the private image route removes the file and every gallery record', async () => {
  const f = await fixture();
  try {
    const imageId = await savedImage(f.context, f.alice.id, 'delete via private');
    const shared = await share(f.context, f.aliceCookie, imageId);
    assert.equal(shared.status, 200);
    const contributionId = (shared.body as { contributionId: string }).contributionId;
    const file = path.join(f.context.dir, 'uploads', 'image-playground', `${imageId}.png`);
    assert.equal(fs.existsSync(file), true);

    const deleted = await request(f.context, `/api/image-playground/images/${imageId}`, {
      method: 'DELETE',
      cookie: f.aliceCookie,
    });
    assert.equal(deleted.status, 200);
    assert.equal((deleted.body as { communityGalleryRemoved: boolean }).communityGalleryRemoved, true);
    assert.equal(fs.existsSync(file), false);
    assert.equal(getCommunityContributionById(f.context.app.db, contributionId), undefined);
    assert.equal((await listing(f.context, f.bobCookie)).items.length, 0);
  } finally {
    await destroyTestApp(f.context);
  }
});

test('the gallery cap, member-sharing switch and availability switch are enforced server-side', async () => {
  const f = await fixture();
  try {
    const images = await Promise.all([
      savedImage(f.context, f.alice.id, 'one'),
      savedImage(f.context, f.alice.id, 'two'),
      savedImage(f.context, f.alice.id, 'three'),
      savedImage(f.context, f.admin.id, 'admin image'),
    ]);
    const defaults = await adminPayload(f.context, f.adminCookie);
    assert.deepEqual(defaults.settings, {
      enabled: true,
      membersCanShare: true,
      defaultSort: 'newest',
      maxImages: 200,
    });
    assert.equal(defaults.maxImagesLimit, 500);
    assert.equal(defaults.maxImagesMin, 1);
    assert.equal(defaults.maxImagesDefault, 200);

    const badSettings = await request(f.context, '/api/admin/community-gallery', {
      method: 'PATCH',
      cookie: f.adminCookie,
      body: { maxImages: 0 },
    });
    assert.equal(badSettings.status, 400);
    const badSort = await request(f.context, '/api/admin/community-gallery', {
      method: 'PATCH',
      cookie: f.adminCookie,
      body: { defaultSort: 'random' },
    });
    assert.equal(badSort.status, 400);

    await request(f.context, '/api/admin/community-gallery', {
      method: 'PATCH',
      cookie: f.adminCookie,
      body: { maxImages: 2 },
    });
    assert.equal((await share(f.context, f.aliceCookie, images[0]!)).status, 200);
    assert.equal((await share(f.context, f.aliceCookie, images[1]!)).status, 200);
    assert.equal((await share(f.context, f.aliceCookie, images[2]!)).status, 409);
    // Administrators are subject to the same limit.
    assert.equal((await share(f.context, f.adminCookie, images[3]!)).status, 409);

    // Lowering the cap keeps existing cards and blocks new shares until there is room.
    await request(f.context, '/api/admin/community-gallery', {
      method: 'PATCH',
      cookie: f.adminCookie,
      body: { maxImages: 1 },
    });
    assert.equal((await listing(f.context, f.bobCookie)).items.length, 2);
    assert.equal((await share(f.context, f.aliceCookie, images[2]!)).status, 409);

    await request(f.context, '/api/admin/community-gallery', {
      method: 'PATCH',
      cookie: f.adminCookie,
      body: { maxImages: 10, membersCanShare: false },
    });
    assert.equal((await share(f.context, f.aliceCookie, images[2]!)).status, 403);
    assert.equal((await share(f.context, f.adminCookie, images[3]!)).status, 200);
    assert.equal((await status(f.context, f.aliceCookie)).canShare, false);
    assert.equal((await status(f.context, f.adminCookie)).canShare, true);

    // Turning the feature off blocks public reads, downloads and shares but retains records.
    const oneContrib = (await listing(f.context, f.bobCookie)).items[0]!;
    const off = await request(f.context, '/api/admin/community-gallery', {
      method: 'PATCH',
      cookie: f.adminCookie,
      body: { enabled: false },
    });
    assert.equal(off.status, 200);
    assert.equal((await status(f.context, f.bobCookie)).available, false);
    assert.equal((await request(f.context, '/api/community-gallery', { cookie: f.bobCookie })).status, 403);
    assert.equal((await share(f.context, f.aliceCookie, images[2]!)).status, 403);
    assert.equal(
      (await rawDownload(f.context, f.bobCookie, `/api/community-gallery/items/${oneContrib.id}/content`)).status,
      403,
    );
    assert.equal(
      (await rawDownload(f.context, f.bobCookie, `/api/community-gallery/items/${oneContrib.id}/download`)).status,
      403,
    );
    const retained = await adminPayload(f.context, f.adminCookie);
    assert.equal(retained.settings.enabled, false);
    assert.equal(retained.publishedCount, 3);
    assert.equal(
      (await request(f.context, '/api/community-gallery', { cookie: f.adminCookie })).status,
      403,
    );

    // Enabling again restores the retained cards.
    await request(f.context, '/api/admin/community-gallery', {
      method: 'PATCH',
      cookie: f.adminCookie,
      body: { enabled: true },
    });
    assert.equal((await listing(f.context, f.bobCookie)).items.length, 3);
  } finally {
    await destroyTestApp(f.context);
  }
});

test('account deletion removes own cards and files from the public gallery', async () => {
  const f = await fixture();
  try {
    const imageId = await savedImage(f.context, f.alice.id, 'ephemeral');
    assert.equal((await share(f.context, f.aliceCookie, imageId)).status, 200);
    const file = path.join(f.context.dir, 'uploads', 'image-playground', `${imageId}.png`);
    assert.equal((await listing(f.context, f.bobCookie)).items.length, 1);
    await request(f.context, '/api/community-gallery/preference', {
      method: 'POST',
      cookie: f.aliceCookie,
      body: { sort: 'oldest' },
    });
    await request(f.context, '/api/community-gallery/seen', {
      method: 'POST',
      cookie: f.aliceCookie,
      body: { marker: 0 },
    });
    await request(f.context, '/api/directory/seen', {
      method: 'POST',
      cookie: f.aliceCookie,
    });

    const deleted = await request(f.context, `/api/admin/users/${f.alice.id}`, {
      method: 'DELETE',
      cookie: f.adminCookie,
    });
    assert.equal(deleted.status, 200);
    const deletedBody = deleted.body as {
      communityPreferencesRemoved?: number;
      communityViewsRemoved?: number;
      directoryViewsRemoved?: number;
    };
    assert.equal(deletedBody.communityPreferencesRemoved, 1);
    assert.equal(deletedBody.communityViewsRemoved, 1);
    assert.equal(deletedBody.directoryViewsRemoved, 1);
    assert.equal(fs.existsSync(file), false);
    assert.equal((await listing(f.context, f.bobCookie)).items.length, 0);
    for (const table of [
      'community_gallery_items',
      'community_gallery_preferences',
      'community_gallery_views',
      'directory_views',
    ]) {
      assert.equal(
        (f.context.app.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as {
          n: number;
        }).n,
        0,
        `${table} should be empty after account deletion`,
      );
    }
  } finally {
    await destroyTestApp(f.context);
  }
});

test('residual per-user rows for already-deleted accounts are purged at startup', async () => {
  const f = await fixture();
  try {
    for (const cookie of [f.aliceCookie, f.bobCookie]) {
      await request(f.context, '/api/community-gallery/preference', {
        method: 'POST',
        cookie,
        body: { sort: 'newest' },
      });
      await request(f.context, '/api/community-gallery/seen', {
        method: 'POST',
        cookie,
        body: { marker: 0 },
      });
      await request(f.context, '/api/directory/seen', { method: 'POST', cookie });
      await request(f.context, '/api/notifications', {
        method: 'PATCH',
        cookie,
        body: { alertLevel: 'mentions' },
      });
    }

    // Simulate a tombstone written by an older build that left the rows behind.
    f.context.app.db
      .prepare('UPDATE users SET deleted_at = ? WHERE id = ?')
      .run(new Date().toISOString(), f.alice.id);

    const purged = purgeDeletedUserHousekeeping(f.context.app.db);
    assert.equal(purged.communityPreferencesRemoved, 1);
    assert.equal(purged.communityViewsRemoved, 1);
    assert.equal(purged.directoryViewsRemoved, 1);
    assert.equal(purged.notificationSettingsRemoved, 1);

    for (const table of [
      'community_gallery_preferences',
      'community_gallery_views',
      'directory_views',
      'user_notification_settings',
    ]) {
      const aliceRows = f.context.app.db
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
        .get(f.alice.id) as { n: number };
      const bobRows = f.context.app.db
        .prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE user_id = ?`)
        .get(f.bob.id) as { n: number };
      assert.equal(aliceRows.n, 0, `${table} must be cleared for the tombstone`);
      assert.equal(bobRows.n, 1, `${table} must keep live-account data`);
    }
    assert.ok(
      f.context.app.db.prepare('SELECT deleted_at FROM users WHERE id = ?').get(f.alice.id),
      'the tombstone itself is retained',
    );
  } finally {
    await destroyTestApp(f.context);
  }
});

test('gallery changes, seen markers and sort preferences reach live sessions over the socket', async () => {
  const f = await fixture();
  try {
    const bobSocket = await connectSocket(f.context, f.bobCookie);
    const bobSecondSocket = await connectSocket(f.context, f.bobCookie);
    try {
      const imageId = await savedImage(f.context, f.alice.id, 'live share');
      const shareEvent = waitForEvent(
        bobSocket,
        (event) => event.type === 'community_gallery_changed',
      );
      assert.equal((await share(f.context, f.aliceCookie, imageId)).status, 200);
      const shared = await shareEvent;
      assert.equal(shared.communityGallery?.reason, 'items');
      assert.equal(shared.communityGallery?.available, true);
      assert.equal(JSON.stringify(shared).includes('live share'), false);

      const seenEvent = waitForEvent(
        bobSocket,
        (event) =>
          event.type === 'community_gallery_changed' &&
          event.communityGallery?.reason === 'seen',
      );
      const seenOther = waitForEvent(
        bobSecondSocket,
        (event) =>
          event.type === 'community_gallery_changed' &&
          event.communityGallery?.reason === 'seen',
      );
      const snapshot = await listing(f.context, f.bobCookie);
      assert.equal((await status(f.context, f.bobCookie)).hasNew, true);
      assert.equal(
        (await request(f.context, '/api/community-gallery/seen', {
          method: 'POST',
          cookie: f.bobCookie,
          body: { marker: snapshot.marker },
        })).status,
        200,
      );
      assert.equal((await seenEvent).communityGallery?.reason, 'seen');
      assert.equal((await seenOther).communityGallery?.reason, 'seen');
      assert.equal((await status(f.context, f.bobCookie)).hasNew, false);

      const preferenceEvent = waitForEvent(
        bobSocket,
        (event) =>
          event.type === 'community_gallery_changed' &&
          event.communityGallery?.reason === 'preference',
      );
      const preferenceOther = waitForEvent(
        bobSecondSocket,
        (event) =>
          event.type === 'community_gallery_changed' &&
          event.communityGallery?.reason === 'preference',
      );
      assert.equal(
        (await request(f.context, '/api/community-gallery/preference', {
          method: 'POST',
          cookie: f.bobCookie,
          body: { sort: 'oldest' },
        })).status,
        200,
      );
      assert.equal((await preferenceEvent).communityGallery?.reason, 'preference');
      assert.equal((await preferenceOther).communityGallery?.reason, 'preference');
    } finally {
      await closeSocket(bobSocket);
      await closeSocket(bobSecondSocket);
    }
  } finally {
    await destroyTestApp(f.context);
  }
});

test('administrator settings changes announce availability without exposing private data', async () => {
  const f = await fixture();
  try {
    const socket = await connectSocket(f.context, f.bobCookie);
    try {
      const settingsEvent = waitForEvent(
        socket,
        (event) =>
          event.type === 'community_gallery_changed' &&
          event.communityGallery?.reason === 'settings',
      );
      const response = await request(f.context, '/api/admin/community-gallery', {
        method: 'PATCH',
        cookie: f.adminCookie,
        body: { enabled: false, maxImages: 250, defaultSort: 'oldest' },
      });
      assert.equal(response.status, 200);
      const event = await settingsEvent;
      assert.equal(event.communityGallery?.reason, 'settings');
      assert.equal(event.communityGallery?.available, false);
      assert.equal(JSON.stringify(event).includes('maxImages'), false);
    } finally {
      await closeSocket(socket);
    }
  } finally {
    await destroyTestApp(f.context);
  }
});

test('UI shell places the gallery icon after the camera and keeps the hint and modal copy accessible', () => {
  const markup = fs.readFileSync(path.join(repoRoot, 'public/index.html'), 'utf8');
  const camera = markup.indexOf('id="image-playground-button"');
  const gallery = markup.indexOf('id="community-gallery-button"');
  const fontSize = markup.indexOf('id="font-size-button"');
  assert.ok(camera > 0 && gallery > camera && fontSize > gallery);
  assert.match(
    markup,
    /class="icon-button community-gallery-button" type="button" id="community-gallery-button" title="Community Gallery" aria-label="Community Gallery"/,
  );
  assert.match(markup, /id="community-gallery-pane"/);
  assert.match(markup, /id="community-remove-modal"/);
  assert.match(markup, /role="alertdialog"[^>]*aria-labelledby="community-remove-title"/);
  assert.match(markup, /id="community-remove-cancel"[^>]*>Cancel</);
  assert.match(markup, /id="community-remove-destructive"[^>]*hidden>Delete permanently</);
  assert.match(markup, /id="admin-community-enabled"/);
  assert.match(markup, /id="admin-community-members"/);
  assert.match(markup, /id="admin-community-sort"/);
  assert.match(markup, /data-gallery-sort="popular">Popular</);
  assert.match(markup, /<option value="popular">Popular<\/option>/);
  assert.match(markup, /id="admin-community-max"/);
  assert.match(markup, /id="admin-community-blocked"/);
  assert.match(markup, /id="image-playground-prune-modal"/);
  assert.match(markup, /role="alertdialog"[^>]*aria-labelledby="image-playground-prune-title"/);
  assert.match(markup, /id="image-playground-prune-cancel"[^>]*>Cancel</);
  assert.match(markup, /id="image-playground-prune-confirm"[^>]*>Remove oldest and save</);
  assert.match(markup, /id="image-playground-prompt-toggle"/);
  assert.match(markup, /id="image-playground-prompt-copy"[^>]*>Copy prompt</);
  assert.match(
    markup,
    /id="community-gallery-private-link"[^>]*href="\/image-playground"[^>]*>Switch to My Private Gallery</,
  );
  assert.match(
    markup,
    /id="image-playground-community-link"[^>]*href="\/community-gallery"[^>]*hidden>Switch to Community Gallery</,
  );

  const client = fs.readFileSync(path.join(repoRoot, 'src/client/app.ts'), 'utf8');
  assert.match(client, /'Community Gallery, new images'/);
  assert.match(client, /Directory, new channels/);
  assert.match(client, /communityGalleryButton\.classList\.toggle\('has-new'/);
  assert.match(client, /communityRemoveCancel\.focus\(\)/);
  assert.match(client, /Delete permanently removes your private image, the public contribution, and the file/);
  assert.match(client, /private copy and file stay unchanged/);
  assert.match(client, /owner cannot share this image again until an administrator allows it/);
  assert.match(client, /pruneOldest: '1'/);
  assert.match(client, /pruneCount: String\(plan\.pruneCount\)/);
  assert.match(client, /refreshPromptDisclosures/);
  assert.match(client, /copyPromptText/);
  assert.match(client, /image-vote-row/);
  assert.match(client, /makeImageVoteRow\(image\.votes\)/);
  assert.match(client, /makeImageVoteRow\(card\.votes/);
  assert.match(client, /Thumbs up/);
  assert.match(client, /Thumbs down/);
  assert.match(client, /handleGallerySwitchLink\(communityGalleryPrivateLink/);
  assert.match(client, /handleGallerySwitchLink\(imagePlaygroundCommunityLink/);
  assert.match(client, /imagePlaygroundCommunityLink\.hidden = !available/);
  // Every sort advertised by the shell, including Popular, must reach the server.
  assert.match(client, /COMMUNITY_GALLERY_SORTS/);
  assert.match(client, /communityGallerySortFrom\(button\.dataset\.gallerySort\)/);
  assert.match(client, /communityGallerySortFrom\(next\.dataset\.gallerySort\)/);
  assert.equal(
    client.includes("sort === 'shuffle' || sort === 'newest' || sort === 'oldest'"),
    false,
  );
  // Prompts and profile text are rendered as text, never parsed as HTML.
  assert.equal(client.includes('innerHTML'), false);
  const css = fs.readFileSync(path.join(repoRoot, 'public/styles.css'), 'utf8');
  assert.match(css, /\.prompt-copy-button/);
  assert.match(css, /\.gallery-switch-link/);
  assert.match(css, /\.image-playground-prune-copy/);
  assert.match(css, /\.image-vote-row/);
  assert.match(css, /\.image-vote-button/);
  const mobile = css.slice(css.indexOf('@media (max-width: 640px)'));
  assert.equal(/community-gallery-card-download[^{]*\{\s*display:\s*none/s.test(mobile), false);
});
