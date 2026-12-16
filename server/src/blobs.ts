import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { BLOB_DIR, get } from './db.js';

export function blobPath(sha: string): string {
  return path.join(BLOB_DIR, sha.slice(0, 2), sha.slice(2, 4), sha);
}

export function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 写入 blob（按 sha256 去重，先写临时文件再原子改名）。返回 sha 与字节数。 */
export function putBlob(buf: Buffer): { sha256: string; byteSize: number } {
  const sha = sha256Hex(buf);
  const dest = blobPath(sha);
  if (!fs.existsSync(dest)) {
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = `${dest}.tmp-${process.pid}-${Date.now()}`;
    fs.writeFileSync(tmp, buf);
    fs.renameSync(tmp, dest);
  }
  return { sha256: sha, byteSize: buf.length };
}

export function readBlob(sha: string): Buffer | null {
  const p = blobPath(sha);
  if (!fs.existsSync(p)) return null;
  return fs.readFileSync(p);
}

export function blobExists(sha: string): boolean {
  return !!sha && fs.existsSync(blobPath(sha));
}

/** 没有任何引用时清理 blob（纸面页 / 导入页 / 原文件）。 */
export function gcBlob(sha: string | null | undefined): void {
  if (!sha) return;
  const refs =
    (get('SELECT 1 AS x FROM paper_pages WHERE blob_sha256 = ? LIMIT 1', sha) ? 1 : 0) +
    (get('SELECT 1 AS x FROM import_pages WHERE blob_sha256 = ? LIMIT 1', sha) ? 1 : 0) +
    (get('SELECT 1 AS x FROM papers WHERE source_sha256 = ? LIMIT 1', sha) ? 1 : 0) +
    (get('SELECT 1 AS x FROM imports WHERE source_sha256 = ? LIMIT 1', sha) ? 1 : 0);
  if (refs > 0) return;
  try {
    fs.unlinkSync(blobPath(sha));
  } catch {
    /* ignore */
  }
}
