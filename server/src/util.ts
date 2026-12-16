import crypto from 'node:crypto';

export function uid(prefix: string, bytes = 4): string {
  return `${prefix}_${crypto.randomBytes(bytes).toString('hex')}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function daysAgoIso(days: number): string {
  return new Date(Date.now() - days * 86400 * 1000).toISOString();
}

export function clamp(v: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, v));
}

export function parseJson<T = any>(s: string | null | undefined, fallback: T): T {
  if (!s) return fallback;
  try {
    return JSON.parse(s) as T;
  } catch {
    return fallback;
  }
}

export function clientIp(req: any): string {
  return (req.ip || req.socket?.remoteAddress || 'unknown').toString();
}
