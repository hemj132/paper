import crypto from 'node:crypto';
import { get, run } from './db.js';
import { ApiError, err } from './errors.js';
import { uid, nowIso } from './util.js';

const SCRYPT_N = 16384;
const SCRYPT_R = 8;
const SCRYPT_P = 1;
const KEYLEN = 64;

export const COOKIE_NAME = 'paper_sid';

export function hashPassword(pw: string): string {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(pw, salt, KEYLEN, { N: SCRYPT_N, r: SCRYPT_R, p: SCRYPT_P });
  return `scrypt$${SCRYPT_N}$${SCRYPT_R}$${SCRYPT_P}$${salt.toString('base64')}$${hash.toString('base64')}`;
}

export function verifyPassword(pw: string, stored: string): boolean {
  try {
    const parts = stored.split('$');
    if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
    const n = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4], 'base64');
    const expected = Buffer.from(parts[5], 'base64');
    const actual = crypto.scryptSync(pw, salt, expected.length, { N: n, r, p });
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

const DUMMY_HASH = hashPassword('paper-dummy-password-for-timing');
export function dummyVerify(pw: string): void {
  verifyPassword(pw, DUMMY_HASH);
}

export function createSession(userId: string, remember: boolean): { token: string; expiresAt: string; maxAge: number } {
  const token = crypto.randomBytes(32).toString('hex');
  const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
  const maxAge = remember ? 30 * 86400 : 12 * 3600;
  const now = Date.now();
  const expiresAt = new Date(now + maxAge * 1000).toISOString();
  run(
    'INSERT INTO sessions (id, user_id, token_hash, remember, created_at, expires_at) VALUES (?,?,?,?,?,?)',
    uid('s_', 8),
    userId,
    tokenHash,
    remember ? 1 : 0,
    new Date(now).toISOString(),
    expiresAt,
  );
  return { token, expiresAt, maxAge };
}

function isHttpsReq(req: any): boolean {
  const proto = req?.headers?.['x-forwarded-proto'] || req?.protocol || '';
  return String(proto).split(',')[0].trim() === 'https';
}

export function setSessionCookie(reply: any, req: any, token: string, maxAge: number): void {
  const isHttps = isHttpsReq(req);
  reply.setCookie(COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: isHttps ? 'none' : 'lax',
    secure: isHttps,
    path: '/',
    maxAge,
  });
}

export function clearSessionCookie(reply: any, req?: any): void {
  const isHttps = isHttpsReq(req);
  reply.clearCookie(COOKIE_NAME, {
    path: '/',
    sameSite: isHttps ? 'none' : 'lax',
    secure: isHttps,
  });
}

export function currentSession(req: any): { user: any; sessionId: string } | null {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token || typeof token !== 'string') return null;
  const hash = crypto.createHash('sha256').update(token).digest('hex');
  const s = get('SELECT * FROM sessions WHERE token_hash = ?', hash);
  if (!s) return null;
  if (s.revoked_at) return null;
  if (new Date(s.expires_at).getTime() <= Date.now()) return null;
  const u = get('SELECT * FROM users WHERE id = ?', s.user_id);
  if (!u) return null;
  return { user: u, sessionId: s.id };
}

export function requireUser(req: any): any {
  const s = currentSession(req);
  if (!s) throw err.unauthenticated();
  return s.user;
}

const buckets = new Map<string, number[]>();

export function rateLimit(key: string, limits: { limit: number; windowMs: number }[]): void {
  const now = Date.now();
  const maxWindow = Math.max(...limits.map((l) => l.windowMs));
  const arr = (buckets.get(key) || []).filter((t) => now - t < maxWindow);
  for (const l of limits) {
    const hits = arr.filter((t) => now - t < l.windowMs).sort((a, b) => a - b);
    if (hits.length >= l.limit) {
      const retry = Math.max(1, Math.ceil((hits[0] + l.windowMs - now) / 1000));
      buckets.set(key, arr);
      throw err.rateLimited(retry);
    }
  }
  arr.push(now);
  buckets.set(key, arr);
  if (buckets.size > 4000) {
    for (const [k, v] of buckets) {
      if (!v.length || now - v[v.length - 1] > maxWindow) buckets.delete(k);
    }
  }
}

export function publicUser(u: any): any {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    className: u.class_name ?? null,
    grade: u.grade ?? null,
    role: u.role,
    createdAt: u.created_at,
    inviteCode: u.invite_code ?? null,
  };
}

export function sessionUser(u: any): any {
  return {
    id: u.id,
    username: u.username,
    email: u.email,
    className: u.class_name ?? null,
    grade: u.grade ?? null,
    role: u.role,
  };
}

export { ApiError };
