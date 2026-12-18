import crypto from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import argon2 from 'argon2';
import type { Config } from './config.js';
import type { DB } from './db.js';
import { createSession, deleteSession, sessionUser } from './store.js';

const ARGON2_OPTIONS = {
  type: argon2.argon2id,
  memoryCost: 19_456,
  timeCost: 2,
  parallelism: 1,
} as const;

export async function hashPassword(password: string): Promise<string> {
  return argon2.hash(password, ARGON2_OPTIONS);
}

export async function verifyPassword(hash: string, password: string): Promise<boolean> {
  try {
    return await argon2.verify(hash, password);
  } catch {
    return false;
  }
}

export function newSessionToken(): string {
  return crypto.randomBytes(32).toString('base64url');
}

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export interface IssuedSession {
  token: string;
  expiresAt: string;
}

export function issueSession(
  db: DB,
  config: Config,
  userId: string,
  userAgent: string | null,
): IssuedSession {
  const token = newSessionToken();
  const expiresAt = new Date(Date.now() + config.sessionTtlMs).toISOString();
  createSession(db, { tokenHash: hashToken(token), userId, expiresAt, userAgent });
  return { token, expiresAt };
}

export function revokeSession(db: DB, token: string): void {
  deleteSession(db, hashToken(token));
}

export function parseCookies(header: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {};
  if (!header) return cookies;
  for (const part of header.split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    const value = part.slice(index + 1).trim();
    if (!name) continue;
    try {
      cookies[name] = decodeURIComponent(value);
    } catch {
      cookies[name] = value;
    }
  }
  return cookies;
}

export function sessionTokenFromRequest(req: IncomingMessage, config: Config): string | undefined {
  return parseCookies(req.headers.cookie)[config.sessionCookieName];
}

export function authenticateRequest(
  db: DB,
  req: IncomingMessage,
  config: Config,
): { user: ReturnType<typeof sessionUser>; token: string | undefined } {
  const token = sessionTokenFromRequest(req, config);
  if (!token) return { user: undefined, token: undefined };
  return { user: sessionUser(db, hashToken(token)), token };
}

export function sessionCookie(config: Config, token: string, maxAgeSeconds: number): string {
  const parts = [
    `${config.sessionCookieName}=${encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    `Max-Age=${maxAgeSeconds}`,
  ];
  if (config.cookieSecure) parts.push('Secure');
  return parts.join('; ');
}

export function clearSessionCookie(config: Config): string {
  return sessionCookie(config, '', 0);
}
