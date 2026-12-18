import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashPassword } from './auth.js';
import { loadConfig, repoRoot } from './config.js';
import type { DB } from './db.js';
import { openDatabase } from './db.js';
import {
  addRoomMemberIfMissing,
  countMessages,
  createRoom,
  createUser,
  findRoomByName,
  findUserByUsername,
  insertMessage,
  setRoomFavorite,
  toPublicUser,
} from './store.js';
import type { PublicUser, Room } from '../shared/types.js';
import { instanceSetupState } from './setup.js';
import { AI_BOT_RESERVED_USERNAME_MESSAGE, isReservedAiBotUsername } from '../shared/ai.js';

export interface SeedOptions {
  adminUsername?: string;
  adminDisplayName?: string;
  adminPassword?: string;
}

export interface SeedResult {
  admin: PublicUser;
  createdAdmin: boolean;
  passwordGenerated: boolean;
  password?: string;
  rooms: Room[];
  messagesInserted: number;
}

const ROOM_SEEDS: Array<{ name: string; displayName: string; favorite?: boolean }> = [
  { name: 'general', displayName: 'General', favorite: true },
  { name: 'random', displayName: 'Random' },
  { name: 'engineering', displayName: 'Engineering' },
  { name: 'design', displayName: 'Design' },
  { name: 'support', displayName: 'Support' },
  { name: 'product', displayName: 'Product' },
  { name: 'announcements', displayName: 'Announcements' },
  { name: 'operations', displayName: 'Operations' },
];

const MESSAGE_SEEDS: Array<{ author: 'admin' | 'alex'; body: string; at: string }> = [
  {
    author: 'admin',
    at: '2026-12-12T21:44:00.000Z',
    body: 'Welcome to the local demo workspace. This database is safe to recreate.',
  },
  {
    author: 'alex',
    at: '2026-12-12T21:46:00.000Z',
    body: 'The seeded channels are ready for a tour of the interface.',
  },
  {
    author: 'admin',
    at: '2026-12-12T21:47:00.000Z',
    body: 'Create rooms, invite people, and configure the assistant from the administration surface.',
  },
  {
    author: 'admin',
    at: '2026-12-12T21:48:00.000Z',
    body: 'Files, mentions, notifications, and search can all be tried from the composer and sidebar.',
  },
];

function generatedPassword(): string {
  return crypto.randomBytes(18).toString('base64url');
}

/**
 * Idempotent demo seed. Creates the admin only when absent, never resets an existing
 * password, and only writes channel history when the channel has no messages.
 */
export async function seedDatabase(db: DB, options: SeedOptions = {}): Promise<SeedResult> {
  const setup = instanceSetupState(db);
  if (setup !== 'unmanaged') {
    throw new Error(
      setup === 'pending'
        ? 'this installation is waiting for setup; complete it with the printed setup link instead of seeding'
        : 'this installation was configured through setup; the demo seed is disabled for it',
    );
  }
  const username = options.adminUsername ?? 'owner';
  const displayName = options.adminDisplayName ?? 'Owner';
  let password = options.adminPassword;
  let passwordGenerated = false;

  let adminRow = findUserByUsername(db, username);
  let createdAdmin = false;
  if (!adminRow) {
    if (isReservedAiBotUsername(username)) {
      throw new Error(`INUMIO_ADMIN_USERNAME: ${AI_BOT_RESERVED_USERNAME_MESSAGE}`);
    }
    createdAdmin = true;
    if (!password) {
      password = generatedPassword();
      passwordGenerated = true;
    }
    if (password.length < 10) {
      throw new Error('INUMIO_ADMIN_PASSWORD must be at least 10 characters');
    }
    createUser(db, {
      username,
      displayName,
      passwordHash: await hashPassword(password),
      role: 'admin',
      avatarColor: '#1D74F5',
      createdAt: '2026-12-12T12:00:00.000Z',
    });
    adminRow = findUserByUsername(db, username);
    if (!adminRow) throw new Error('seeded admin could not be read back');
  }

  let alexRow = findUserByUsername(db, 'alex');
  if (!alexRow) {
    createUser(db, {
      username: 'alex',
      displayName: 'Alex',
      passwordHash: await hashPassword(generatedPassword()),
      role: 'admin',
      avatarColor: '#2DE0A5',
      createdAt: '2026-12-12T12:00:01.000Z',
    });
    alexRow = findUserByUsername(db, 'alex')!;
  }

  const rooms: Room[] = [];
  let offset = 0;
  for (const seed of ROOM_SEEDS) {
    let room = findRoomByName(db, seed.name);
    if (!room) {
      room = createRoom(db, {
        name: seed.name,
        displayName: seed.displayName,
        isPrivate: false,
        createdBy: adminRow.id,
        createdAt: new Date(Date.UTC(2026, 11, 12, 12, 0, offset++)).toISOString(),
      });
    }
    addRoomMemberIfMissing(db, {
      roomId: room.id,
      userId: adminRow.id,
      isFavorite: seed.favorite,
      joinedAt: '2026-12-12T12:00:00.000Z',
      lastReadAt: '2026-12-12T21:48:00.001Z',
    });
    addRoomMemberIfMissing(db, {
      roomId: room.id,
      userId: alexRow.id,
      isFavorite: seed.favorite,
      joinedAt: '2026-12-12T12:00:00.000Z',
      lastReadAt: '2026-12-12T21:48:00.001Z',
    });
    if (seed.favorite) setRoomFavorite(db, room.id, adminRow.id, true);
    rooms.push(room);
  }

  const demoChannel = rooms.find((room) => room.name === 'general');
  if (!demoChannel) throw new Error('seed is missing the fixture channel');
  let messagesInserted = 0;
  if (countMessages(db, demoChannel.id) === 0) {
    for (const seed of MESSAGE_SEEDS) {
      insertMessage(db, {
        roomId: demoChannel.id,
        userId: seed.author === 'admin' ? adminRow.id : alexRow.id,
        body: seed.body,
        createdAt: seed.at,
      });
      messagesInserted += 1;
    }
  }

  const admin: PublicUser = toPublicUser(adminRow);
  return {
    admin,
    createdAdmin,
    passwordGenerated,
    password: createdAdmin ? password : undefined,
    rooms,
    messagesInserted,
  };
}

export function writeSeedPasswordFile(password: string): string {
  const file = path.join(repoRoot, 'state', 'seed-admin-password.txt');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${password}\n`, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
  return file;
}

async function main(): Promise<void> {
  const config = loadConfig();
  const { db, applied } = openDatabase(config.dbPath, config.migrationsDir);
  try {
    const result = await seedDatabase(db, {
      adminPassword: process.env.INUMIO_ADMIN_PASSWORD,
      adminUsername: process.env.INUMIO_ADMIN_USERNAME,
      adminDisplayName: process.env.INUMIO_ADMIN_DISPLAY_NAME,
    });
    console.log(`database: ${config.dbPath}`);
    console.log(`migrations applied: ${applied.length}`);
    console.log(`admin: ${result.admin.username} (${result.admin.displayName})`);
    console.log(`rooms: ${result.rooms.length}`);
    console.log(`messages inserted: ${result.messagesInserted}`);
    if (result.passwordGenerated && result.password) {
      const file = writeSeedPasswordFile(result.password);
      console.log(`generated admin password: ${result.password}`);
      console.log(`also written (mode 600, gitignored): ${file}`);
    } else if (result.password) {
      console.log('admin password: taken from INUMIO_ADMIN_PASSWORD (not echoed)');
    } else {
      console.log('admin already existed; password unchanged');
    }
  } finally {
    db.close();
  }
}

const invokedDirectly =
  process.argv[1] !== undefined &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (invokedDirectly) {
  main().catch((error: unknown) => {
    console.error(error);
    process.exitCode = 1;
  });
}
