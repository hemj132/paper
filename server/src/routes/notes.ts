import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, get, run, tx } from '../db.js';
import { requireUser } from '../auth.js';
import { err } from '../errors.js';
import { nowIso, parseJson, uid } from '../util.js';
import { addTombstone, countAnnotations, loadNoteForRead, loadNoteForWrite, normalizeContent, noteDetail } from '../domain.js';

const contentSchema = z.object({
  rev: z.number().int().nonnegative().optional(),
  content: z.any(),
  annotationCount: z.number().int().nonnegative().optional(),
});

const patchNoteSchema = z.object({
  title: z.string().trim().min(1, '标题不能为空').max(200, '标题最多 200 个字符').optional(),
  visibility: z.enum(['public', 'private']).optional(),
});

const copySchema = z.object({
  title: z.string().trim().min(1).max(200).optional(),
  visibility: z.enum(['public', 'private']).optional(),
});

const MAX_CONTENT = 10 * 1024 * 1024;

export async function noteRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/notes/:id', async (req, reply) => {
    const me = requireUser(req);
    const id = (req.params as any).id;
    loadNoteForRead(id, me);
    const n = get('SELECT n.*, u.username AS owner_name FROM notes n JOIN users u ON u.id = n.owner_id WHERE n.id = ?', id);
    reply.send(noteDetail(n, me));
  });

  app.put('/api/notes/:id/content', async (req, reply) => {
    const me = requireUser(req);
    const id = (req.params as any).id;
    const note = loadNoteForWrite(id, me);
    const body = contentSchema.parse(req.body || {});
    const content = normalizeContent(body.content);
    const serialized = JSON.stringify(content);
    if (Buffer.byteLength(serialized, 'utf8') > MAX_CONTENT) throw err.tooLarge('笔记内容超过 10MB 上限');
    const annotationCount =
      body.annotationCount !== undefined && Number.isInteger(body.annotationCount)
        ? body.annotationCount
        : countAnnotations(content);
    const now = nowIso();
    const nextRev = (note.rev || 0) + 1;
    tx(() => {
      run(
        'UPDATE notes SET content = ?, annotation_count = ?, rev = ?, updated_at = ? WHERE id = ?',
        serialized,
        annotationCount,
        nextRev,
        now,
        note.id,
      );
      run('UPDATE papers SET updated_at = ? WHERE id = ?', now, note.paper_id);
    });
    reply.send({ id: note.id, rev: nextRev, savedAt: now, annotationCount });
  });

  app.patch('/api/notes/:id', async (req, reply) => {
    const me = requireUser(req);
    const note = loadNoteForWrite((req.params as any).id, me);
    const body = patchNoteSchema.parse(req.body || {});
    const now = nowIso();
    run(
      'UPDATE notes SET title = ?, visibility = ?, updated_at = ? WHERE id = ?',
      body.title !== undefined ? body.title : note.title,
      body.visibility !== undefined ? body.visibility : note.visibility,
      now,
      note.id,
    );
    run('UPDATE papers SET updated_at = ? WHERE id = ?', now, note.paper_id);
    const n = get('SELECT n.*, u.username AS owner_name FROM notes n JOIN users u ON u.id = n.owner_id WHERE n.id = ?', note.id);
    reply.send({
      id: n.id,
      paperId: n.paper_id,
      title: n.title,
      visibility: n.visibility,
      annotationCount: n.annotation_count,
      rev: n.rev,
      updatedAt: n.updated_at,
    });
  });

  app.delete('/api/notes/:id', async (req, reply) => {
    const me = requireUser(req);
    const note = loadNoteForWrite((req.params as any).id, me);
    const now = nowIso();
    tx(() => {
      run('UPDATE notes SET deleted_at = ?, updated_at = ? WHERE id = ?', now, now, note.id);
      addTombstone('note', note.id, me.id);
      run("DELETE FROM folder_assignments WHERE doc_type = 'note' AND doc_id = ?", note.id);
      run('UPDATE papers SET updated_at = ? WHERE id = ?', now, note.paper_id);
    });
    reply.code(204).send();
  });

  app.post('/api/notes/:id/copy', async (req, reply) => {
    const me = requireUser(req);
    const src = loadNoteForRead((req.params as any).id, me);
    const body = copySchema.parse(req.body || {});
    const id = uid('n', 4);
    const now = nowIso();
    const title = body.title || `${src.title}（我的副本）`;
    const visibility = body.visibility || 'public';
    run(
      `INSERT INTO notes (id, paper_id, owner_id, title, visibility, content, annotation_count, rev, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      id,
      src.paper_id,
      me.id,
      title,
      visibility,
      src.content,
      src.annotation_count,
      1,
      now,
      now,
    );
    run('UPDATE papers SET updated_at = ? WHERE id = ?', now, src.paper_id);
    reply.code(201).send({
      id,
      paperId: src.paper_id,
      ownerId: me.id,
      title,
      visibility,
      annotationCount: src.annotation_count,
      rev: 1,
      createdAt: now,
    });
  });
}
