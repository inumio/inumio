import type { IncomingMessage } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import type { Config } from './config.js';
import type { DB } from './db.js';
import { authenticateRequest, hashToken } from './auth.js';
import { isRoomMember, mustChangePassword } from './store.js';
import { detailedReadReceiptsEnabled } from './read-receipts.js';
import { markdownEnabled } from './markdown.js';
import type { PublicUser, SocketEvent, UserState } from '../shared/types.js';

interface Client {
  socket: WebSocket;
  user: PublicUser;
  tokenHash: string | undefined;
  rooms: Set<string>;
  /**
   * The room this page last said a person is actually looking at: current room, tab
   * visible and window focused. Everything else is null. It is per socket so one focused
   * tab can silence every other tab of the same account.
   */
  viewingRoomId: string | null;
  alive: boolean;
  /** Token bucket for inbound frames on this connection. */
  frameTokens: number;
  frameRefillAt: number;
  /** Error frames sent in the current error window; suppresses reply floods. */
  errorReplies: number;
  errorWindowAt: number;
}

/**
 * The presence service owns the live connection count. The realtime layer only reports
 * edges: a socket opened, a socket closed, or the client said the person is active.
 */
export interface RealtimeHooks {
  connected?: (userId: string) => UserState[] | undefined;
  disconnected?: (userId: string) => void;
  activity?: (userId: string) => void;
  /** A composer said it started or stopped typing; the room is already membership-checked. */
  typing?: (user: PublicUser, roomId: string, active: boolean) => void;
}

export interface Realtime {
  handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void;
  broadcast(roomId: string, event: SocketEvent): void;
  broadcastAll(event: SocketEvent): void;
  broadcastToUser(userId: string, event: SocketEvent): void;
  /** Send an event to every live socket whose account currently has the admin role. */
  broadcastAdmins(event: SocketEvent): void;
  /**
   * True when any live socket of `userId` reports that its page is focused on `roomId`.
   * Notifications use it to stay quiet for the whole account instead of one tab.
   */
  isViewingRoom(userId: string, roomId: string): boolean;
  /** Drop subscriptions to a room for anyone outside `allowed`; null lifts the restriction. */
  restrictRoom(roomId: string, allowed: Set<string> | null): void;
  setHooks(hooks: RealtimeHooks): void;
  /** Close every socket opened with this session token, e.g. on logout. */
  closeSession(tokenHash: string): void;
  /**
   * Close a user's sockets, optionally sparing the session that made the change.
   * Used when a password change revokes other sessions or an administrator ends all of
   * them. The close code lets the client show the sign-in screen instead of reconnecting.
   */
  closeUserSessions(
    userId: string,
    options?: { exceptTokenHash?: string; code?: number; reason?: string },
  ): number;
  /** Close live sockets for an application-wide maintenance state. */
  closeAll(code: number, reason: string): number;
  close(): void;
}

export function createRealtime(db: DB, config: Config): Realtime {
  // An explicit frame cap: larger frames get the ws library's 1009 (message too big).
  const wss = new WebSocketServer({ noServer: true, maxPayload: config.wsLimits.maxFrameBytes });
  const clients = new Set<Client>();
  let hooks: RealtimeHooks = {};

  function dropClient(client: Client): void {
    if (!clients.delete(client)) return;
    hooks.disconnected?.(client.user.id);
  }

  const heartbeat = setInterval(() => {
    for (const client of clients) {
      if (!client.alive) {
        client.socket.terminate();
        dropClient(client);
        continue;
      }
      client.alive = false;
      try {
        client.socket.ping();
      } catch {
        dropClient(client);
      }
    }
  }, 30_000);
  heartbeat.unref();

  function send(client: Client, event: SocketEvent): void {
    if (client.socket.readyState === WebSocket.OPEN) client.socket.send(JSON.stringify(event));
  }

  /** Consume one inbound-frame token; false means the connection exceeded its budget. */
  function takeFrameToken(client: Client): boolean {
    const now = Date.now();
    const elapsed = Math.max(0, now - client.frameRefillAt) / 1000;
    client.frameTokens = Math.min(
      Math.max(1, config.wsLimits.frameBurst),
      client.frameTokens + elapsed * Math.max(0, config.wsLimits.framesPerSecond),
    );
    client.frameRefillAt = now;
    if (client.frameTokens < 1) return false;
    client.frameTokens -= 1;
    return true;
  }

  /** Reply with an error at most N times per window, so invalid frames cannot flood. */
  function sendError(client: Client, detail: string): void {
    const now = Date.now();
    if (now - client.errorWindowAt >= config.wsLimits.errorWindowMs) {
      client.errorWindowAt = now;
      client.errorReplies = 0;
    }
    if (client.errorReplies >= config.wsLimits.errorReplies) return;
    client.errorReplies += 1;
    send(client, { type: 'error', detail });
  }

  function handleUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer): void {
    let pathname = '/';
    try {
      pathname = new URL(req.url ?? '/', 'http://localhost').pathname;
    } catch {
      socket.destroy();
      return;
    }
    if (pathname !== '/ws') {
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    const origin = req.headers.origin;
    if (origin) {
      try {
        if (new URL(origin).host !== req.headers.host) {
          socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
          socket.destroy();
          return;
        }
      } catch {
        socket.destroy();
        return;
      }
    }
    const { user, token } = authenticateRequest(db, req, config);
    if (!user) {
      socket.write('HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    // The API refuses every route but the password change while an administrator-set
    // password is pending. Do not let the live socket be a way around that gate.
    if (mustChangePassword(db, user.id)) {
      socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      socket.destroy();
      return;
    }
    let userConnections = 0;
    for (const client of clients) {
      if (client.user.id === user.id) userConnections += 1;
    }
    if (userConnections >= config.wsLimits.maxConnectionsPerUser) {
      socket.write(
        'HTTP/1.1 429 Too Many Requests\r\nConnection: close\r\nContent-Length: 0\r\n\r\n',
      );
      socket.destroy();
      return;
    }
    wss.handleUpgrade(req, socket, head, (ws) => {
      const client: Client = {
        socket: ws,
        user,
        tokenHash: token ? hashToken(token) : undefined,
        rooms: new Set(),
        viewingRoomId: null,
        alive: true,
        frameTokens: Math.max(1, config.wsLimits.frameBurst),
        frameRefillAt: Date.now(),
        errorReplies: 0,
        errorWindowAt: 0,
      };
      clients.add(client);
      ws.on('pong', () => {
        client.alive = true;
      });
      ws.on('message', (data) => {
        if (!takeFrameToken(client)) {
          client.socket.close(1008, 'inbound frame rate exceeded');
          return;
        }
        let event: unknown;
        try {
          event = JSON.parse(String(data));
        } catch {
          sendError(client, 'invalid JSON');
          return;
        }
        if (!event || typeof event !== 'object') return;
        const command = event as { type?: unknown; roomId?: unknown };
        if (command.type === 'subscribe' && typeof command.roomId === 'string') {
          if (!isRoomMember(db, user.id, command.roomId)) {
            sendError(client, 'not a member of that room');
            return;
          }
          client.rooms.add(command.roomId);
          send(client, { type: 'subscribed', roomId: command.roomId });
          return;
        }
        if (command.type === 'unsubscribe' && typeof command.roomId === 'string') {
          client.rooms.delete(command.roomId);
          return;
        }
        if (command.type === 'activity') {
          hooks.activity?.(user.id);
          return;
        }
        if (command.type === 'viewing') {
          const viewingRoomId = (command as { roomId?: unknown }).roomId;
          if (viewingRoomId === null) {
            client.viewingRoomId = null;
          } else if (
            typeof viewingRoomId === 'string' &&
            isRoomMember(db, user.id, viewingRoomId)
          ) {
            client.viewingRoomId = viewingRoomId;
          } else {
            // A stale or forged room must not keep silencing a real room.
            client.viewingRoomId = null;
          }
          return;
        }
        if (
          command.type === 'typing' &&
          typeof command.roomId === 'string' &&
          command.roomId.length > 0
        ) {
          if (!isRoomMember(db, user.id, command.roomId)) {
            sendError(client, 'not a member of that room');
            return;
          }
          hooks.typing?.(user, command.roomId, (command as { active?: unknown }).active !== false);
          return;
        }
        if (command.type === 'ping') {
          send(client, { type: 'pong' });
        }
      });
      ws.on('close', () => dropClient(client));
      ws.on('error', () => dropClient(client));
      const states = hooks.connected?.(user.id);
      send(client, {
        type: 'ready',
        user,
        states,
        detailedReadReceipts: detailedReadReceiptsEnabled(db),
        markdownEnabled: markdownEnabled(db),
      });
    });
  }

  function clearViewing(roomId: string): void {
    for (const client of clients) {
      if (client.viewingRoomId === roomId) client.viewingRoomId = null;
    }
  }

  function broadcast(roomId: string, event: SocketEvent): void {
    if (event.type === 'room_deleted') clearViewing(roomId);
    const payload = JSON.stringify(event);
    for (const client of clients) {
      if (client.rooms.has(roomId) && client.socket.readyState === WebSocket.OPEN) {
        client.socket.send(payload);
      }
    }
  }

  function broadcastAll(event: SocketEvent): void {
    if (event.type === 'room_deleted' && event.roomId) clearViewing(event.roomId);
    const payload = JSON.stringify(event);
    for (const client of clients) {
      if (client.socket.readyState === WebSocket.OPEN) client.socket.send(payload);
    }
  }

  function broadcastToUser(userId: string, event: SocketEvent): void {
    for (const client of clients) {
      if (client.user.id === userId) send(client, event);
    }
  }

  function broadcastAdmins(event: SocketEvent): void {
    for (const client of clients) {
      if (client.user.role === 'admin') send(client, event);
    }
  }

  function isViewingRoom(userId: string, roomId: string): boolean {
    for (const client of clients) {
      if (client.user.id === userId && client.viewingRoomId === roomId) return true;
    }
    return false;
  }

  function restrictRoom(roomId: string, allowed: Set<string> | null): void {
    for (const client of clients) {
      if (allowed && !allowed.has(client.user.id) && client.viewingRoomId === roomId) {
        client.viewingRoomId = null;
      }
      if (!client.rooms.has(roomId)) continue;
      if (allowed && !allowed.has(client.user.id)) {
        client.rooms.delete(roomId);
        send(client, { type: 'rooms_changed' });
      }
    }
  }

  function setHooks(next: RealtimeHooks): void {
    hooks = next;
  }

  function closeSession(tokenHash: string): void {
    for (const client of [...clients]) {
      if (client.tokenHash === tokenHash) client.socket.close(4001, 'signed out');
    }
  }

  function closeUserSessions(
    userId: string,
    options: { exceptTokenHash?: string; code?: number; reason?: string } = {},
  ): number {
    const code = options.code ?? 4001;
    const reason = options.reason ?? 'session ended';
    let closed = 0;
    for (const client of [...clients]) {
      if (client.user.id !== userId) continue;
      if (options.exceptTokenHash && client.tokenHash === options.exceptTokenHash) continue;
      client.socket.close(code, reason);
      closed += 1;
    }
    return closed;
  }

  function closeAll(code: number, reason: string): number {
    let closed = 0;
    for (const client of [...clients]) {
      if (client.socket.readyState !== WebSocket.OPEN) continue;
      client.socket.close(code, reason);
      closed += 1;
    }
    return closed;
  }

  function close(): void {
    clearInterval(heartbeat);
    for (const client of clients) client.socket.terminate();
    clients.clear();
    wss.close();
  }

  return {
    handleUpgrade,
    broadcast,
    broadcastAll,
    broadcastToUser,
    broadcastAdmins,
    isViewingRoom,
    restrictRoom,
    setHooks,
    closeSession,
    closeUserSessions,
    closeAll,
    close,
  };
}
