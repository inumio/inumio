import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { loadConfig } from '../src/server/config.js';
import { FileMutationGate } from '../src/server/file-mutation-gate.js';
import { destroyTestApp, makeUser, openTestApp } from './helpers.js';

interface HookResponse {
  status: number;
  body: {
    snapshotId?: string;
    directory?: string;
    manifest?: {
      database: string;
      uploads: string;
      config: string[];
      consistency: string;
      fileStaging: { hardLinks: number; copies: number; directories: number };
    };
    error?: string;
    message?: string;
    ok?: boolean;
  };
}

function hookRequest(
  socketPath: string,
  method: string,
  requestPath: string,
  body?: unknown,
): Promise<HookResponse> {
  const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const request = http.request(
      {
        socketPath,
        path: requestPath,
        method,
        headers: {
          Accept: 'application/json',
          ...(payload
            ? { 'Content-Type': 'application/json', 'Content-Length': String(payload.length) }
            : {}),
        },
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let parsed: unknown;
          try {
            parsed = text.length === 0 ? {} : JSON.parse(text);
          } catch {
            parsed = { message: text };
          }
          resolve({
            status: response.statusCode ?? 0,
            body: parsed as HookResponse['body'],
          });
        });
      },
    );
    request.on('error', reject);
    if (payload) request.write(payload);
    request.end();
  });
}

function currentGroupName(): string | undefined {
  const gid = process.getgid?.();
  if (gid === undefined) return undefined;
  for (const line of fs.readFileSync('/etc/group', 'utf8').split('\n')) {
    const fields = line.split(':');
    if (Number(fields[2]) === gid) return fields[0];
  }
  return undefined;
}

test('file mutation gate freezes writes and deletes for a snapshot fence', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-gate-'));
  try {
    const gate = new FileMutationGate();
    const file = path.join(directory, 'old.bin');
    fs.writeFileSync(file, 'old');

    const fence = gate.beginFence();
    await fence;
    let writeAcquired = false;
    const pendingWrite = gate.acquireWrite().then((release) => {
      writeAcquired = true;
      return release;
    });
    await Promise.resolve();
    assert.equal(writeAcquired, false);

    gate.deleteFile(file);
    assert.equal(fs.existsSync(file), true);

    gate.endFence();
    const release = await pendingWrite;
    assert.equal(writeAcquired, true);
    release();
    assert.equal(fs.existsSync(file), false);
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

test('file mutation gate waits for an active writer before fencing', async () => {
  const gate = new FileMutationGate();
  const releaseWrite = await gate.acquireWrite();
  let fenceFinished = false;
  const fence = gate.beginFence().then(() => {
    fenceFinished = true;
  });
  await Promise.resolve();
  assert.equal(fenceFinished, false);
  releaseWrite();
  await fence;
  assert.equal(fenceFinished, true);
  gate.endFence();
});

test('the production configuration enables the snapshot hook by default and allows disabling it', () => {
  const previousNodeEnv = process.env.NODE_ENV;
  const previousHook = process.env.INUMIO_BACKUP_HOOK_SOCKET;
  const previousGroup = process.env.INUMIO_BACKUP_HOOK_GROUP;
  const previousDb = process.env.DB_PATH;
  const previousAiEnv = process.env.INUMIO_AI_ENV;
  try {
    process.env.NODE_ENV = 'production';
    delete process.env.INUMIO_BACKUP_HOOK_SOCKET;
    delete process.env.INUMIO_BACKUP_HOOK_GROUP;
    delete process.env.DB_PATH;
    delete process.env.INUMIO_AI_ENV;
    const enabled = loadConfig();
    assert.equal(enabled.backupHookSocket, path.join(path.dirname(enabled.dbPath), 'backup-hook.sock'));
    assert.equal(enabled.aiEnvFile.endsWith(path.join('state', 'ai.env')), true);

    process.env.INUMIO_BACKUP_HOOK_SOCKET = 'off';
    assert.equal(loadConfig().backupHookSocket, undefined);
    process.env.INUMIO_BACKUP_HOOK_GROUP = 'inumio-backup';
    assert.equal(loadConfig().backupHookGroup, 'inumio-backup');
  } finally {
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
    if (previousHook === undefined) delete process.env.INUMIO_BACKUP_HOOK_SOCKET;
    else process.env.INUMIO_BACKUP_HOOK_SOCKET = previousHook;
    if (previousGroup === undefined) delete process.env.INUMIO_BACKUP_HOOK_GROUP;
    else process.env.INUMIO_BACKUP_HOOK_GROUP = previousGroup;
    if (previousDb === undefined) delete process.env.DB_PATH;
    else process.env.DB_PATH = previousDb;
    if (previousAiEnv === undefined) delete process.env.INUMIO_AI_ENV;
    else process.env.INUMIO_AI_ENV = previousAiEnv;
  }
});

test('backup hook stages a consistent database, uploads, and AI environment', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-backup-hook-'));
  const socketPath = path.join(directory, 'backup-hook.sock');
  const aiEnvFile = path.join(directory, 'ai.env');
  fs.writeFileSync(aiEnvFile, 'AI_ENGINE_KEY=test-only\n');
  const context = await openTestApp(directory, {
    backupHookSocket: socketPath,
    aiEnvFile,
  });
  try {
    await makeUser(context, 'alice');
    const upload = path.join(context.app.config.uploadsDir, 'attachment.bin');
    fs.writeFileSync(upload, 'attachment payload');
    const nested = path.join(context.app.config.uploadsDir, 'avatars', 'avatar.bin');
    fs.mkdirSync(path.dirname(nested), { recursive: true });
    fs.writeFileSync(nested, 'avatar payload');

    const socket = fs.statSync(socketPath);
    assert.equal(socket.isSocket(), true);
    assert.equal(socket.mode & 0o777, 0o600);

    const created = await hookRequest(socketPath, 'POST', '/v1/snapshot', {
      snapshotId: 'snap-test-0001',
    });
    assert.equal(created.status, 201);
    assert.equal(created.body.snapshotId, 'snap-test-0001');
    assert.ok(created.body.directory);
    assert.equal(created.body.manifest?.database, 'database.sqlite');
    assert.equal(created.body.manifest?.uploads, 'uploads');
    assert.equal(created.body.manifest?.consistency, 'online-sqlite-backup-with-file-mutation-fence');
    assert.equal(created.body.manifest?.config.includes('config/ai.env'), true);
    assert.ok(
      (created.body.manifest?.fileStaging.hardLinks ?? 0) + (created.body.manifest?.fileStaging.copies ?? 0) >= 2,
    );

    const staged = created.body.directory!;
    assert.equal(fs.existsSync(path.join(staged, 'manifest.json')), true);
    assert.equal(fs.readFileSync(path.join(staged, 'config', 'ai.env'), 'utf8'), 'AI_ENGINE_KEY=test-only\n');
    assert.equal(fs.readFileSync(path.join(staged, 'uploads', 'attachment.bin'), 'utf8'), 'attachment payload');
    assert.equal(fs.readFileSync(path.join(staged, 'uploads', 'avatars', 'avatar.bin'), 'utf8'), 'avatar payload');

    const snapshotDatabase = new DatabaseSync(path.join(staged, 'database.sqlite'), { readOnly: true });
    try {
      const row = snapshotDatabase
        .prepare('SELECT username FROM users WHERE username = ?')
        .get('alice') as { username?: string } | undefined;
      assert.equal(row?.username, 'alice');
    } finally {
      snapshotDatabase.close();
    }

    // A staged upload is a hard link (or a copy when the filesystem lacks links), so
    // removing the live name after the fence releases must not lose the snapshot.
    fs.unlinkSync(upload);
    assert.equal(fs.readFileSync(path.join(staged, 'uploads', 'attachment.bin'), 'utf8'), 'attachment payload');

    const duplicate = await hookRequest(socketPath, 'POST', '/v1/snapshot', {
      snapshotId: 'snap-test-0001',
    });
    assert.equal(duplicate.status, 409);
    assert.equal(duplicate.body.error, 'snapshot-exists');

    const invalid = await hookRequest(socketPath, 'POST', '/v1/snapshot', { snapshotId: 'short' });
    assert.equal(invalid.status, 400);
    assert.equal(invalid.body.error, 'invalid-snapshot-id');

    const status = await hookRequest(socketPath, 'GET', '/v1/status');
    assert.equal(status.status, 200);
    assert.equal(status.body.ok, true);

    const released = await hookRequest(socketPath, 'DELETE', '/v1/snapshot/snap-test-0001');
    assert.equal(released.status, 200);
    assert.equal(fs.existsSync(staged), false);
    const missing = await hookRequest(socketPath, 'DELETE', '/v1/snapshot/snap-test-0001');
    assert.equal(missing.status, 404);
  } finally {
    await destroyTestApp(context);
  }
});

test('backup hook exposes a group-readable socket and staged tree only when configured', async (t) => {
  const groupName = currentGroupName();
  if (!groupName) {
    t.skip('no group name is available for the current process');
    return;
  }
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-backup-group-'));
  const socketPath = path.join(directory, 'backup-hook.sock');
  const context = await openTestApp(directory, {
    backupHookSocket: socketPath,
    backupHookGroup: groupName,
  });
  try {
    const upload = path.join(context.app.config.uploadsDir, 'group-readable.bin');
    fs.writeFileSync(upload, 'group-visible payload');
    const originalMode = fs.statSync(upload).mode & 0o777;
    const gid = process.getgid?.();
    const socket = fs.statSync(socketPath);
    assert.equal(socket.mode & 0o777, 0o660);
    assert.equal(socket.gid, gid);
    assert.equal(fs.statSync(directory).mode & 0o777, 0o710);

    const created = await hookRequest(socketPath, 'POST', '/v1/snapshot', {
      snapshotId: 'snap-group-0001',
    });
    assert.equal(created.status, 201);
    const staged = created.body.directory!;
    const manifest = created.body.manifest!;
    assert.equal(manifest.fileStaging.hardLinks, 0);
    assert.ok(manifest.fileStaging.copies >= 1);
    for (const stagedDirectory of [staged, path.join(staged, 'uploads')]) {
      const stats = fs.statSync(stagedDirectory);
      assert.equal(stats.mode & 0o777, 0o750);
      assert.equal(stats.gid, gid);
    }
    for (const stagedFile of [
      path.join(staged, 'database.sqlite'),
      path.join(staged, 'manifest.json'),
      path.join(staged, 'uploads', 'group-readable.bin'),
    ]) {
      const stats = fs.statSync(stagedFile);
      assert.equal(stats.mode & 0o777, 0o640);
      assert.equal(stats.gid, gid);
    }
    const metadataPath = path.join(staged, '.inumio-backup-metadata.json');
    const metadataStats = fs.statSync(metadataPath);
    assert.equal(metadataStats.mode & 0o777, 0o640);
    assert.equal(metadataStats.gid, gid);
    const metadata = JSON.parse(fs.readFileSync(metadataPath, 'utf8')) as Record<
      string,
      { mode: number; uid: number; gid: number }
    >;
    assert.equal(metadata['uploads/group-readable.bin']?.mode, originalMode);
    assert.equal(metadata['uploads/group-readable.bin']?.uid, fs.statSync(upload).uid);
    assert.equal(metadata['uploads/group-readable.bin']?.gid, fs.statSync(upload).gid);
    assert.equal(fs.statSync(upload).mode & 0o777, originalMode);
  } finally {
    await destroyTestApp(context);
  }
});

test('backup hook refuses to start a snapshot while the update gate is active', async () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-backup-gate-'));
  const socketPath = path.join(directory, 'backup-hook.sock');
  const updateGatePath = path.join(directory, 'update.gate');
  const context = await openTestApp(directory, {
    backupHookSocket: socketPath,
    updateGatePath,
  });
  try {
    fs.writeFileSync(updateGatePath, '');
    const blocked = await hookRequest(socketPath, 'POST', '/v1/snapshot', {
      snapshotId: 'snap-gate-0001',
    });
    assert.equal(blocked.status, 503);
    assert.equal(blocked.body.error, 'update-gate-active');

    fs.unlinkSync(updateGatePath);
    const created = await hookRequest(socketPath, 'POST', '/v1/snapshot', {
      snapshotId: 'snap-gate-0001',
    });
    assert.equal(created.status, 201);
    const released = await hookRequest(socketPath, 'DELETE', '/v1/snapshot/snap-gate-0001');
    assert.equal(released.status, 200);
  } finally {
    await destroyTestApp(context);
  }
});
