import assert from 'node:assert/strict';
import test from 'node:test';
import {
  MESSAGE_GROUP_WINDOW_MS,
  messageGroupPositions,
} from '../src/shared/messages.js';
import type { Message } from '../src/shared/types.js';

function message(id: string, authorId: string, createdAt: Date): Message {
  return {
    id,
    roomId: 'room',
    body: id,
    createdAt: createdAt.toISOString(),
    editedAt: null,
    author: {
      id: authorId,
      username: authorId,
      displayName: authorId,
      role: 'member',
      avatarColor: '#000000',
    },
    mentions: [],
    attachments: [],
    attachment: null,
    readByEveryone: false,
  };
}

test('message grouping: a same-author run gets one start, inner continuations, and one end', () => {
  const base = new Date(2026, 0, 15, 13, 0, 0);
  const positions = messageGroupPositions([
    message('a1', 'alice', base),
    message('a2', 'alice', new Date(base.getTime() + 60_000)),
    message('a3', 'alice', new Date(base.getTime() + 120_000)),
    message('a4', 'alice', new Date(base.getTime() + 120_001)),
  ]);

  assert.deepEqual(positions, ['start', 'middle', 'middle', 'end']);
});

test('message grouping: the two-minute edge is inclusive and one millisecond over breaks it', () => {
  const base = new Date(2026, 0, 15, 13, 0, 0);
  const atWindow = messageGroupPositions([
    message('a1', 'alice', base),
    message('a2', 'alice', new Date(base.getTime() + MESSAGE_GROUP_WINDOW_MS)),
  ]);
  const justOver = messageGroupPositions([
    message('a1', 'alice', base),
    message('a2', 'alice', new Date(base.getTime() + MESSAGE_GROUP_WINDOW_MS + 1)),
  ]);

  assert.deepEqual(atWindow, ['start', 'end']);
  assert.deepEqual(justOver, ['single', 'single']);
});

test('message grouping: a different author starts a new group immediately', () => {
  const base = new Date(2026, 0, 15, 13, 0, 0);
  const positions = messageGroupPositions([
    message('a1', 'alice', base),
    message('a2', 'alice', new Date(base.getTime() + 30_000)),
    message('b1', 'bob', new Date(base.getTime() + 45_000)),
    message('b2', 'bob', new Date(base.getTime() + 75_000)),
    message('a3', 'alice', new Date(base.getTime() + 90_000)),
  ]);

  assert.deepEqual(positions, ['start', 'end', 'start', 'end', 'single']);
});

test('message grouping: a date separator always breaks the run', () => {
  const beforeMidnight = new Date(2026, 0, 15, 23, 59, 0);
  const afterMidnight = new Date(2026, 0, 16, 0, 0, 0);
  const positions = messageGroupPositions([
    message('a1', 'alice', beforeMidnight),
    message('a2', 'alice', afterMidnight),
  ]);

  assert.deepEqual(positions, ['single', 'single']);
});

test('message grouping: one message and non-increasing timestamps stay single', () => {
  const base = new Date(2026, 0, 15, 13, 0, 0);
  assert.deepEqual(messageGroupPositions([message('a1', 'alice', base)]), ['single']);
  assert.deepEqual(
    messageGroupPositions([
      message('a1', 'alice', base),
      message('a2', 'alice', new Date(base.getTime() - 1000)),
    ]),
    ['single', 'single'],
  );
});
