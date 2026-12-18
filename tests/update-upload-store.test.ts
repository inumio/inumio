import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { UploadError, UpdateUploadStore } from '../src/updater/uploads.js';

function store(max = 1024): { store: UpdateUploadStore; root: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-upload-store-'));
  return { store: new UpdateUploadStore({ root, maxPackageBytes: max }), root };
}

test('uploads are resumable only at the received offset and complete under a lock', async () => {
  const { store: uploads, root } = store();
  try {
    const upload = await uploads.create(11, 'inumio.tar.gz');
    assert.equal(upload.complete, false);
    assert.equal(upload.chunkSize, 1024 * 1024);
    assert.deepEqual(
      { received: (await uploads.append(upload.uploadId, 0, Buffer.from('hello '))).received },
      { received: 6 },
    );
    const first = await uploads.append(upload.uploadId, 6, Buffer.from('world'));
    assert.equal(first.complete, true);
    assert.equal(first.received, 11);

    await assert.rejects(
      uploads.append(upload.uploadId, 0, Buffer.from('again')),
      (error: unknown) => error instanceof UploadError && error.status === 409 && error.code === 'upload_offset',
    );
    const pathBefore = path.join(root, `${upload.uploadId}.part`);
    let completedPath = '';
    const completed = await uploads.complete(upload.uploadId, async (archive) => {
      completedPath = archive;
      return fs.statSync(archive).size;
    });
    assert.equal(completed, 11);
    assert.equal(completedPath, pathBefore);
    uploads.remove(upload.uploadId);
    assert.equal(fs.existsSync(pathBefore), false);
    assert.throws(() => uploads.status(upload.uploadId), /not found/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

test('upload sizes, names, partial completions and chunk bounds are enforced', async () => {
  const { store: uploads, root } = store(8);
  try {
    await assert.rejects(uploads.create(9, 'too-big.tar.gz'), /outside the allowed range/);
    await assert.rejects(uploads.create(4, '../escape'), /name is invalid/);
    await assert.rejects(uploads.create(4, 'bad/name'), /name is invalid/);
    const upload = await uploads.create(8, 'small.tar.gz');
    await assert.rejects(uploads.complete(upload.uploadId, async () => 1), /not been fully uploaded/);
    const [one, two] = await Promise.allSettled([
      uploads.append(upload.uploadId, 0, Buffer.from('abcd')),
      uploads.append(upload.uploadId, 0, Buffer.from('wxyz')),
    ]);
    assert.equal([one, two].filter((item) => item.status === 'fulfilled').length, 1);
    assert.equal([one, two].filter((item) => item.status === 'rejected').length, 1);
    const current = uploads.status(upload.uploadId);
    await assert.rejects(
      uploads.append(upload.uploadId, current.received, Buffer.alloc(upload.chunkSize + 1)),
      /chunk is too large/,
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});


test('abandoned upload sessions and crashed download temporaries are removed', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-upload-cleanup-'));
  try {
    const uploads = new UpdateUploadStore({ root, maxPackageBytes: 1024, ttlMs: 1_000 });
    const old = await uploads.create(4, 'old.tar.gz');
    const recent = await uploads.create(4, 'recent.tar.gz');
    const oldRecord = path.join(root, `${old.uploadId}.json`);
    const parsed = JSON.parse(fs.readFileSync(oldRecord, 'utf8')) as { createdAt: string };
    parsed.createdAt = new Date(Date.now() - 60_000).toISOString();
    fs.writeFileSync(oldRecord, `${JSON.stringify(parsed, null, 2)}\n`);
    const oldPart = path.join(root, `${old.uploadId}.part`);
    const oldTime = new Date(Date.now() - 60_000);
    fs.utimesSync(oldPart, oldTime, oldTime);
    const download = path.join(root, '.download-crashed.part');
    fs.writeFileSync(download, 'partial');
    fs.utimesSync(download, oldTime, oldTime);

    const removed = uploads.cleanup();
    assert.equal(removed, 3);
    assert.equal(fs.existsSync(oldPart), false);
    assert.equal(fs.existsSync(oldRecord), false);
    assert.equal(fs.existsSync(download), false);
    assert.equal(uploads.status(recent.uploadId).size, 4);
    const recentRecord = path.join(root, `${recent.uploadId}.json`);
    assert.equal(fs.existsSync(recentRecord), true);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
});
