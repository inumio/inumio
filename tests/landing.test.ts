import assert from 'node:assert/strict';
import test from 'node:test';
import { landingRoom } from '../src/client/landing.js';
import type { Room } from '../src/shared/types.js';

function room(overrides: Partial<Room> & Pick<Room, 'id' | 'kind'>): Room {
  return {
    name: overrides.id,
    displayName: overrides.id,
    topic: null,
    isPrivate: false,
    iconUrl: null,
    joined: true,
    createdBy: 'someone',
    isFavorite: false,
    createdAt: '2026-12-12T12:00:00.000Z',
    unreadCount: 0,
    mentionCount: 0,
    lastReadAt: null,
    lastMessageAt: null,
    otherUser: null,
    ...overrides,
  };
}

test('an account with no joined room has no landing room', () => {
  assert.equal(
    landingRoom([
      room({ id: 'announcements', kind: 'channel', joined: false }),
      room({ id: 'general', kind: 'channel', joined: false }),
    ]),
    undefined,
  );
});

test('the first joined channel is the landing when nothing is favorited', () => {
  const rooms = [
    room({ id: 'announcements', kind: 'channel' }),
    room({ id: 'general', kind: 'channel' }),
  ];
  assert.equal(landingRoom(rooms)?.id, 'announcements');
});

test('a favorite channel wins over an earlier joined channel', () => {
  const rooms = [
    room({ id: 'announcements', kind: 'channel' }),
    room({ id: 'general', kind: 'channel', isFavorite: true }),
    room({ id: 'design', kind: 'channel', isFavorite: true }),
  ];
  assert.equal(landingRoom(rooms)?.id, 'general');
});

test('a direct message with unread traffic wins over a favorite channel', () => {
  const rooms = [
    room({ id: 'general', kind: 'channel', isFavorite: true }),
    room({ id: 'dm-bob', kind: 'dm', unreadCount: 3 }),
  ];
  assert.equal(landingRoom(rooms)?.id, 'dm-bob');
});

test('a read direct message does not displace the favorite channel', () => {
  const rooms = [
    room({ id: 'general', kind: 'channel', isFavorite: true }),
    room({ id: 'dm-bob', kind: 'dm', unreadCount: 0 }),
  ];
  assert.equal(landingRoom(rooms)?.id, 'general');
});

test('with only direct messages joined, the first sidebar row lands', () => {
  const rooms = [
    room({ id: 'dm-carol', kind: 'dm' }),
    room({ id: 'dm-bob', kind: 'dm', unreadCount: 1 }),
  ];
  assert.equal(landingRoom(rooms)?.id, 'dm-bob');
  assert.equal(
    landingRoom([
      room({ id: 'dm-carol', kind: 'dm' }),
      room({ id: 'dm-bob', kind: 'dm' }),
    ])?.id,
    'dm-carol',
  );
});
