import type { FastifyInstance } from 'fastify';
import fs from 'node:fs';
import { z } from 'zod';
import { all, get, run, tx } from '../db.js';
import { requireUser } from '../auth.js';
import { err } from '../errors.js';
import { nowIso, parseJson, uid } from '../util.js';
import { blobPath, gcBlob } from '../blobs.js';
import {
  addTombstone,
  defaultNoteContent,
  isTombstoned,
  loadPaperForRead,
  lockInfo,
  noteBrief,
  paperPages,
  paperPermissions,
  visibleNotesOfPaper,
} from '../domain.js';

const patchPaperSchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(200, '标题最多 200 个字符').optional(),
  visibility: z.enum(['public', 'private']).optional(),
  folderId: z.string().trim().nullable().optional(),
});

const createNoteSchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  visibility: z.enum(['public', 'private']).optional(),
});

export function questionOut(q: any): any {
  return {
    id: q.id,
    section: q.section ?? 1,
    sectionLabel: q.section_label || '',
    no: q.no,
    pageNo: q.page_no,
    bbox: parseJson(q.bbox, { x: 0, y: 0, w: 1, h: 0.1 }),
    snippet: q.snippet || '',
    source: q.source,
  };
}

export function paperDetail(paper: any, me: any): any {
  const owner = get('SELECT username FROM users WHERE id = ?', paper.owner_id);
  const notes = visibleNotesOfPaper(paper.id, me);
  const folder = get(
    "SELECT folder_id FROM folder_assignments WHERE owner_id = ? AND doc_type = 'paper' AND doc_id = ?",
    me.id,
    paper.id,
  );
  return {
    id: paper.id,
    title: paper.title,
    owner: { id: paper.owner_id, name: owner?.username || '' },
    mine: paper.owner_id === me.id,
    visibility: paper.visibility,
    sourceType: paper.source_type,
    sourceFilename: paper.source_filename,
    pageCount: paper.page_count,
    questionCount: paper.question_count,
    totalScore: paper.total_score,
    grade: paper.grade,
    sourceMeta: parseJson(paper.source_meta, {}),
    folderId: folder?.folder_id || null,
    createdAt: paper.created_at,
    updatedAt: paper.updated_at,
    pages: paperPages(paper.id),
    permissions: paperPermissions(paper, me),
    notes: notes.map((n) => noteBrief(n, me)),
  };
}

export async function paperRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/papers/:id', async (req, reply) => {
    const me = requireUser(req);
    const paper = loadPaperForRead((req.params as any).id, me);
    reply.send(paperDetail(paper, me));
  });

  app.patch('/api/papers/:id', async (req, reply) => {
    const me = requireUser(req);
    const id = (req.params as any).id;
    const paper = get('SELECT * FROM papers WHERE id = ?', id);
    if (!paper) {
      if (isTombstoned('paper', id)) throw err.gone('该试卷已被删除');
      throw err.notFound('试卷不存在');
    }
    if (paper.deleted_at) throw err.gone('该试卷已被删除');
    if (paper.owner_id !== me.id) throw err.forbidden('只能修改自己的试卷');
    const body = patchPaperSchema.parse(req.body || {});
    if (body.visibility === 'private' && paper.visibility !== 'private') {
      const locked = lockInfo(paper.id, paper.owner_id);
      if (locked.length > 0) {
        throw err.paperLocked('其下已有他人笔记，不可隐藏', {
          lockedByNotes: locked.map((n) => ({ id: n.id, ownerName: n.owner_name, updatedAt: n.updated_at })),
        });
      }
    }
    if (body.folderId !== undefined && body.folderId) {
      const f = get('SELECT * FROM folders WHERE id = ?', body.folderId);
      if (!f) throw err.notFound('文件夹不存在');
      if (f.owner_id !== me.id) throw err.forbidden('只能使用自己的文件夹');
    }
    const now = nowIso();
    tx(() => {
      run(
        'UPDATE papers SET title = ?, visibility = ?, updated_at = ? WHERE id = ?',
        body.title !== undefined ? body.title : paper.title,
        body.visibility !== undefined ? body.visibility : paper.visibility,
        now,
        paper.id,
      );
      if (body.folderId !== undefined) {
        if (body.folderId) {
          run(
            `INSERT INTO folder_assignments (owner_id, doc_type, doc_id, folder_id) VALUES (?,?,?,?)
             ON CONFLICT(owner_id, doc_type, doc_id) DO UPDATE SET folder_id = excluded.folder_id`,
            me.id,
            'paper',
            paper.id,
            body.folderId,
          );
        } else {
          run("DELETE FROM folder_assignments WHERE owner_id = ? AND doc_type = 'paper' AND doc_id = ?", me.id, paper.id);
        }
      }
    });
    reply.send(paperDetail(get('SELECT * FROM papers WHERE id = ?', paper.id), me));
  });

  app.delete('/api/papers/:id', async (req, reply) => {
    const me = requireUser(req);
    const id = (req.params as any).id;
    const paper = get('SELECT * FROM papers WHERE id = ?', id);
    if (!paper) {
      if (isTombstoned('paper', id)) throw err.gone('该试卷已被删除');
      throw err.notFound('试卷不存在');
    }
    if (paper.deleted_at) throw err.gone('该试卷已被删除');
    if (paper.owner_id !== me.id) throw err.forbidden('只能删除自己的试卷');
    const locked = lockInfo(paper.id, paper.owner_id);
    if (locked.length > 0) {
      throw err.paperLocked('其下已有他人笔记', {
        lockedByNotes: locked.map((n) => ({ id: n.id, ownerName: n.owner_name, updatedAt: n.updated_at })),
      });
    }
    const notes = all('SELECT * FROM notes WHERE paper_id = ? AND deleted_at IS NULL', paper.id);
    const pages = all('SELECT blob_sha256 FROM paper_pages WHERE paper_id = ?', paper.id);
    const now = nowIso();
    tx(() => {
      run('UPDATE papers SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, paper.id);
      addTombstone('paper', paper.id, me.id);
      for (const n of notes) {
        run('UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, n.id);
        addTombstone('note', n.id, me.id);
        run("DELETE FROM folder_assignments WHERE doc_type = 'note' AND doc_id = ?", n.id);
      }
      run("DELETE FROM folder_assignments WHERE doc_type = 'paper' AND doc_id = ?", paper.id);
      run('DELETE FROM paper_pages WHERE paper_id = ?', paper.id);
    });
    for (const pg of pages) gcBlob(pg.blob_sha256);
    if (paper.source_sha256) gcBlob(paper.source_sha256);
    reply.code(204).send();
  });

  app.get('/api/papers/:id/pages/:pageNo/image', async (req, reply) => {
    const me = requireUser(req);
    const paperId = (req.params as any).id;
    const pageNo = Number((req.params as any).pageNo);
    loadPaperForRead(paperId, me);
    const pg = get('SELECT * FROM paper_pages WHERE paper_id = ? AND page_no = ?', paperId, pageNo);
    if (!pg) throw err.notFound('页面不存在');
    const etag = `"${pg.blob_sha256}"`;
    if (req.headers['if-none-match'] === etag) {
      reply.code(304).header('ETag', etag).send();
      return;
    }
    const p = blobPath(pg.blob_sha256);
    if (!fs.existsSync(p)) throw err.notFound('底图文件缺失');
    reply
      .header('Content-Type', pg.mime)
      .header('ETag', etag)
      .header('Cache-Control', 'private, max-age=86400')
      .header('Content-Length', String(pg.byte_size))
      .send(fs.readFileSync(p));
  });

  app.get('/api/papers/:id/questions', async (req, reply) => {
    const me = requireUser(req);
    const paperId = (req.params as any).id;
    loadPaperForRead(paperId, me);
    const rows = all('SELECT * FROM paper_questions WHERE paper_id = ? ORDER BY sort, no', paperId);
    reply.send({ paperId, questions: rows.map(questionOut) });
  });

  app.post('/api/papers/:id/notes', async (req, reply) => {
    const me = requireUser(req);
    const paper = loadPaperForRead((req.params as any).id, me);
    const body = createNoteSchema.parse(req.body || {});
    const id = uid('n', 4);
    const now = nowIso();
    const title = body.title || `${me.username} · 讲评笔记`;
    const visibility = body.visibility || 'public';
    run(
      `INSERT INTO notes (id, paper_id, owner_id, title, visibility, content, annotation_count, rev, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      id,
      paper.id,
      me.id,
      title,
      visibility,
      JSON.stringify(defaultNoteContent(paper.page_count)),
      0,
      1,
      now,
      now,
    );
    run('UPDATE papers SET updated_at = ? WHERE id = ?', now, paper.id);
    reply.code(201).send({ id, paperId: paper.id, title, visibility, rev: 1, annotationCount: 0, createdAt: now });
  });
}
