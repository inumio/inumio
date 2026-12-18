import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { WebSocket } from 'ws';
import { hashPassword } from '../src/server/auth.js';
import { createApp, type App, type CreateAppOptions } from '../src/server/app.js';
import { loadConfig, repoRoot, type Config } from '../src/server/config.js';
import { addRoomMember, createRoom, createUser } from '../src/server/store.js';
import type { PublicUser, Role, Room, SocketEvent } from '../src/shared/types.js';

export const TEST_PASSWORD = 'test-password-123';

export interface TestContext {
  app: App;
  baseUrl: string;
  dir: string;
}

let cachedHash: string | undefined;

export async function testPasswordHash(): Promise<string> {
  if (!cachedHash) cachedHash = await hashPassword(TEST_PASSWORD);
  return cachedHash;
}

export async function openTestApp(
  dir: string,
  overrides: Partial<Config> = {},
  appOptions: CreateAppOptions = {},
): Promise<TestContext> {
  const config = loadConfig({
    host: '127.0.0.1',
    port: 0,
    dbPath: path.join(dir, 'inumio.sqlite'),
    migrationsDir: path.join(repoRoot, 'migrations'),
    cookieSecure: false,
    logRequests: false,
    uploadsDir: path.join(dir, 'uploads'),
    ...overrides,
  });
  const app = await createApp(config, appOptions);
  await new Promise<void>((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', () => {
      app.server.off('error', reject);
      resolve();
    });
  });
  return { app, baseUrl: `http://127.0.0.1:${app.port()}`, dir };
}

export async function createTestApp(
  overrides: Partial<Config> = {},
  appOptions: CreateAppOptions = {},
): Promise<TestContext> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'inumio-test-'));
  return openTestApp(dir, overrides, appOptions);
}

export async function destroyTestApp(context: TestContext): Promise<void> {
  await context.app.close();
  fs.rmSync(context.dir, { recursive: true, force: true });
}

export async function makeUser(
  context: TestContext,
  username: string,
  options: { role?: Role; displayName?: string } = {},
): Promise<PublicUser> {
  return createUser(context.app.db, {
    username,
    displayName: options.displayName ?? username,
    passwordHash: await testPasswordHash(),
    role: options.role ?? 'member',
  });
}

export function makeRoom(
  context: TestContext,
  name: string,
  displayName: string,
  members: PublicUser[],
  options: { isPrivate?: boolean } = {},
): Room {
  const first = members[0];
  if (!first) throw new Error('a room needs at least one member');
  const room = createRoom(context.app.db, {
    name,
    displayName,
    isPrivate: options.isPrivate ?? true,
    createdBy: first.id,
  });
  for (const member of members) addRoomMember(context.app.db, { roomId: room.id, userId: member.id });
  return room;
}

export interface LoginResult {
  cookie: string;
  user: PublicUser;
  setCookie: string;
  mustChangePassword: boolean;
  recoveryCodesRemaining: number;
}

export async function login(
  context: TestContext,
  username: string,
  password = TEST_PASSWORD,
): Promise<LoginResult> {
  const response = await fetch(`${context.baseUrl}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username, password }),
  });
  const body = (await response.json()) as {
    user?: PublicUser;
    error?: string;
    mustChangePassword?: boolean;
    recoveryCodesRemaining?: number;
  };
  if (response.status !== 200 || !body.user) {
    throw new Error(`login failed: ${response.status} ${body.error ?? ''}`);
  }
  const headers = response.headers as Headers & { getSetCookie?: () => string[] };
  const setCookie = headers.getSetCookie?.()[0] ?? response.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  return {
    cookie,
    user: body.user,
    setCookie,
    mustChangePassword: Boolean(body.mustChangePassword),
    recoveryCodesRemaining: body.recoveryCodesRemaining ?? 0,
  };
}

export interface ApiResponse {
  status: number;
  body: unknown;
  headers: Headers;
}

export async function request(
  context: TestContext,
  route: string,
  options: {
    method?: string;
    cookie?: string;
    body?: unknown;
    headers?: Record<string, string>;
  } = {},
): Promise<ApiResponse> {
  const headers: Record<string, string> = { ...(options.headers ?? {}) };
  if (options.cookie) headers.Cookie = options.cookie;
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${context.baseUrl}${route}`, {
    method: options.method ?? 'GET',
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  });
  let body: unknown = undefined;
  try {
    body = await response.json();
  } catch {
    body = undefined;
  }
  return { status: response.status, body, headers: response.headers };
}

function parseSocketEvent(data: unknown): SocketEvent {
  return JSON.parse(String(data)) as SocketEvent;
}

export function connectSocket(context: TestContext, cookie: string): Promise<WebSocket> {
  const url = `${context.baseUrl.replace(/^http/, 'ws')}/ws`;
  const socket = new WebSocket(url, { headers: { Cookie: cookie } });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      socket.terminate();
      reject(new Error('websocket ready timeout'));
    }, 5000);
    const onMessage = (data: unknown): void => {
      const event = parseSocketEvent(data);
      if (event.type === 'ready') {
        cleanup();
        resolve(socket);
      }
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off('message', onMessage);
      socket.off('error', onError);
    };
    socket.on('message', onMessage);
    socket.once('error', onError);
  });
}

export function waitForEvent(
  socket: WebSocket,
  predicate: (event: SocketEvent) => boolean,
  timeoutMs = 3000,
): Promise<SocketEvent> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(new Error('websocket event timeout'));
    }, timeoutMs);
    const onMessage = (data: unknown): void => {
      const event = parseSocketEvent(data);
      if (predicate(event)) {
        cleanup();
        resolve(event);
      }
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      socket.off('message', onMessage);
    };
    socket.on('message', onMessage);
  });
}

export async function subscribe(socket: WebSocket, roomId: string): Promise<void> {
  const ack = waitForEvent(
    socket,
    (event) => event.type === 'subscribed' && event.roomId === roomId,
  );
  socket.send(JSON.stringify({ type: 'subscribe', roomId }));
  await ack;
}

/**
 * Tell the server which room this socket's page is actively viewing. A ping afterwards is
 * the barrier: websocket frames are handled in order, so the viewing state is in place
 * when the pong arrives.
 */
export async function setViewing(socket: WebSocket, roomId: string | null): Promise<void> {
  const pong = waitForEvent(socket, (event) => event.type === 'pong');
  socket.send(JSON.stringify({ type: 'viewing', roomId }));
  socket.send(JSON.stringify({ type: 'ping' }));
  await pong;
}

export function closeSocket(socket: WebSocket | undefined): Promise<void> {
  if (!socket || socket.readyState === WebSocket.CLOSED) return Promise.resolve();
  return new Promise((resolve) => {
    socket.once('close', () => resolve());
    socket.close();
  });
}
