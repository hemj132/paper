import { createRequire } from 'node:module';
import fs from 'node:fs';
import path from 'node:path';

const require = createRequire(import.meta.url);
const { DatabaseSync } = require('node:sqlite');

export const DATA_DIR = process.env.PAPER_DATA_DIR || '/srv/paper/data';
export const BLOB_DIR = path.join(DATA_DIR, 'blobs');
export const DB_PATH = path.join(DATA_DIR, 'paper.db');
fs.mkdirSync(BLOB_DIR, { recursive: true });

export const db = new DatabaseSync(DB_PATH);
db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 5000;
PRAGMA foreign_keys = OFF;
`);

db.exec(`
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  password_hash TEXT NOT NULL,
  class_name TEXT,
  grade TEXT,
  role TEXT NOT NULL DEFAULT 'user',
  invite_code TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS invite_codes (
  code TEXT PRIMARY KEY,
  max_uses INTEGER NOT NULL DEFAULT 5,
  used_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  note TEXT
);
CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  remember INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
CREATE TABLE IF NOT EXISTS folders (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  parent_id TEXT,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_folders_owner ON folders(owner_id);
CREATE TABLE IF NOT EXISTS folder_assignments (
  owner_id TEXT NOT NULL,
  doc_type TEXT NOT NULL,
  doc_id TEXT NOT NULL,
  folder_id TEXT NOT NULL,
  PRIMARY KEY (owner_id, doc_type, doc_id)
);
CREATE INDEX IF NOT EXISTS idx_assign_folder ON folder_assignments(folder_id);
CREATE TABLE IF NOT EXISTS papers (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'public',
  source_type TEXT,
  source_filename TEXT,
  source_sha256 TEXT,
  source_size INTEGER,
  page_count INTEGER NOT NULL DEFAULT 0,
  question_count INTEGER NOT NULL DEFAULT 0,
  total_score REAL,
  grade TEXT,
  source_meta TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_papers_owner ON papers(owner_id);
CREATE TABLE IF NOT EXISTS paper_pages (
  paper_id TEXT NOT NULL,
  page_no INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  blob_sha256 TEXT NOT NULL,
  mime TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  PRIMARY KEY (paper_id, page_no)
);
CREATE TABLE IF NOT EXISTS paper_questions (
  id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL,
  section INTEGER NOT NULL DEFAULT 1,
  section_label TEXT NOT NULL DEFAULT '',
  no INTEGER NOT NULL,
  page_no INTEGER NOT NULL,
  bbox TEXT NOT NULL,
  snippet TEXT,
  source TEXT NOT NULL DEFAULT 'auto',
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_questions_paper ON paper_questions(paper_id);
CREATE TABLE IF NOT EXISTS notes (
  id TEXT PRIMARY KEY,
  paper_id TEXT NOT NULL,
  owner_id TEXT NOT NULL,
  title TEXT NOT NULL,
  visibility TEXT NOT NULL DEFAULT 'public',
  content TEXT NOT NULL DEFAULT '{}',
  annotation_count INTEGER NOT NULL DEFAULT 0,
  rev INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_notes_paper ON notes(paper_id);
CREATE INDEX IF NOT EXISTS idx_notes_owner ON notes(owner_id);
CREATE TABLE IF NOT EXISTS tombstones (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  deleted_at TEXT NOT NULL,
  deleted_by TEXT,
  PRIMARY KEY (entity_type, entity_id)
);
CREATE TABLE IF NOT EXISTS imports (
  id TEXT PRIMARY KEY,
  owner_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  source_type TEXT,
  file_name TEXT,
  file_size INTEGER,
  page_count INTEGER,
  options TEXT NOT NULL DEFAULT '{}',
  source_sha256 TEXT,
  questions TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_imports_owner ON imports(owner_id);
CREATE TABLE IF NOT EXISTS import_pages (
  import_id TEXT NOT NULL,
  page_no INTEGER NOT NULL,
  width INTEGER,
  height INTEGER,
  blob_sha256 TEXT NOT NULL,
  mime TEXT NOT NULL,
  byte_size INTEGER NOT NULL,
  PRIMARY KEY (import_id, page_no)
);
`);

const stmts = new Map<string, any>();
function prep(sql: string) {
  let s = stmts.get(sql);
  if (!s) {
    s = db.prepare(sql);
    stmts.set(sql, s);
  }
  return s;
}
const clean = (params: any[]) => params.map((v) => (v === undefined ? null : v));

export function all<T = any>(sql: string, ...params: any[]): T[] {
  return prep(sql).all(...clean(params)) as T[];
}
export function get<T = any>(sql: string, ...params: any[]): T | undefined {
  return prep(sql).get(...clean(params)) as T | undefined;
}
export function run(sql: string, ...params: any[]): { changes: number; lastInsertRowid: number } {
  return prep(sql).run(...clean(params)) as any;
}

export function tx<T>(fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const r = fn();
    db.exec('COMMIT');
    return r;
  } catch (e) {
    try {
      db.exec('ROLLBACK');
    } catch {
      /* ignore */
    }
    throw e;
  }
}
