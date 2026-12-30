import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  compareMessages,
  mergeMessageHistory,
} from '../src/client/message-sync.js';
import { repoRoot } from '../src/server/config.js';
import type { Message } from '../src/shared/types.js';

function message(id: string, createdAt: string, body = id): Message {
  return {
    id,
    roomId: 'room-1',
    body,
    createdAt,
    editedAt: null,
    author: {
      id: 'user-1',
      username: 'alice',
      displayName: 'Alice',
      role: 'member',
      avatarColor: '#1D74F5',
      avatarUrl: null,
    },
    mentions: [],
    attachments: [],
    attachment: null,
    readByEveryone: false,
  };
}

test('a history page keeps a live message that arrived while it was being fetched', () => {
  const page = [message('m1', '2026-12-30T20:00:00.000Z'), message('m2', '2026-12-30T20:01:00.000Z')];
  const live = [message('m3', '2026-12-30T20:02:00.000Z')];
  const merged = mergeMessageHistory(page, live);
  assert.deepEqual(
    merged.map((entry) => entry.id),
    ['m1', 'm2', 'm3'],
  );
});

test('a re-fetched page updates its own messages and keeps older loaded history', () => {
  const older = [
    message('m1', '2026-12-30T19:50:00.000Z'),
    message('m2', '2026-12-30T19:51:00.000Z'),
  ];
  const page = [
    { ...message('m2', '2026-12-30T19:51:00.000Z', 'edited body'), editedAt: '2026-12-30T19:52:00.000Z' },
    message('m3', '2026-12-30T20:00:00.000Z'),
  ];
  const merged = mergeMessageHistory(page, older);
  assert.deepEqual(
    merged.map((entry) => entry.id),
    ['m1', 'm2', 'm3'],
  );
  assert.equal(merged.find((entry) => entry.id === 'm2')?.body, 'edited body');
});

test('messages sort by creation time, then id, matching the server history order', () => {
  const sameTime = [message('b', '2026-12-30T20:00:00.000Z'), message('a', '2026-12-30T20:00:00.000Z')];
  assert.deepEqual(
    sameTime.sort(compareMessages).map((entry) => entry.id),
    ['a', 'b'],
  );
});

const client = fs.readFileSync(path.join(repoRoot, 'src', 'client', 'app.ts'), 'utf8');

test('socket reconnects and visible resumes reconcile missed room messages', () => {
  assert.match(
    client,
    /subscribeToAllRooms\(\);\s*if \(state\.room\) subscribeToRoom\(state\.room\);\s*reportViewing\(\);\s*\/\/ A new socket can open after messages were sent/,
  );
  assert.match(client, /void catchUpWorkspace\(\);/);
  assert.match(
    client,
    /if \(connectionRunning && !connectionAttempt && connectionPhase === 'waiting'\) reconnectNow\(\);\s*void catchUpWorkspace\(\);\s*if \(state\.room\) void markRoomRead\(state\.room\.id\);/,
  );
  assert.match(
    client,
    /async function catchUpWorkspace\(\): Promise<void> \{[\s\S]*?await refreshRoomsFromServer\(\);\s*await catchUpActiveRoomMessages\(\);/,
  );
});

test('room entry and history refreshes keep frames that arrive mid-fetch', () => {
  assert.match(
    client,
    /state\.messages\.push\(message\);\s*liveMessageFrames\.set\(message\.id, \+\+liveMessageFrame\);/,
  );
  assert.match(
    client,
    /const liveSequenceAtFetch = liveMessageFrame;[\s\S]*?state\.messages = mergeMessageHistory\(response\.messages, liveMessagesSince\(liveSequenceAtFetch\)\);/,
  );
  assert.match(client, /async function catchUpActiveRoomMessages\(\): Promise<void> \{/);
});
