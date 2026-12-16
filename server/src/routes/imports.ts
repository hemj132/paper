import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, get, run, tx } from '../db.js';
import { requireUser } from '../auth.js';
import { err } from '../errors.js';
import { nowIso, parseJson, uid } from '../util.js';
import { gcBlob, putBlob } from '../blobs.js';

const createSchema = z.object({
  sourceType: z.enum(['pdf', 'image']),
  fileName: z.string().trim().min(1).max(255),
  fileSize: z.number().int().nonnegative().optional(),
  pageCount: z.number().int().min(1).max(500).optional(),
  options: z.record(z.any()).optional(),
});

const bboxSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
  w: z.number().min(0).max(1),
  h: z.number().min(0).max(1),
});

const questionsSchema = z.object({
  questions: z
    .array(
      z.object({
        section: z.number().int().min(1).max(100).optional().default(1),
        sectionLabel: z.string().max(60).optional().default(''),
        no: z.number().int().min(1).max(300),
        pageNo: z.number().int().min(1).max(500),
        bbox: bboxSchema,
        snippet: z.string().max(300).optional().nullable(),
        source: z.enum(['auto', 'manual']).optional(),
      }),
    )
    .max(500),
});

const commitSchema = z.object({
  title: z.string().trim().min(1, '请填写试卷名称').max(200, '试卷名称最多 200 个字符'),
  visibility: z.enum(['public', 'private']).optional(),
  folderId: z.string().trim().nullable().optional(),
  totalScore: z.number().min(0).max(1000).optional().nullable(),
  grade: z.string().trim().max(20).optional().nullable(),
  sourceMeta: z.record(z.any()).optional(),
});

const IMAGE_MIMES = ['image/png', 'image/jpeg', 'image/webp', 'image/jpg'];

function ownImport(id: string, me: any): any {
  const imp = get('SELECT * FROM imports WHERE id = ?', id);
  if (!imp) throw err.notFound('导入草稿不存在');
  if (imp.owner_id !== me.id) throw err.forbidden('只能操作自己的导入草稿');
  return imp;
}

function requireDraft(imp: any): void {
  if (imp.status === 'committed') throw err.importCommitted();
  if (imp.status !== 'draft') throw err.gone('该导入草稿已取消');
}

function importOut(imp: any): any {
  const pages = all('SELECT * FROM import_pages WHERE import_id = ? ORDER BY page_no', imp.id);
  return {
    importId: imp.id,
    status: imp.status,
    sourceType: imp.source_type,
    fileName: imp.file_name,
    fileSize: imp.file_size,
    pageCount: imp.page_count,
    options: parseJson(imp.options, {}),
    pages: pages.map((p) => ({ pageNo: p.page_no, width: p.width, height: p.height })),
    questions: parseJson(imp.questions, []),
    updatedAt: imp.updated_at,
  };
}

export async function importRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/imports', async (req, reply) => {
    const me = requireUser(req);
    const body = createSchema.parse(req.body || {});
    const id = uid('imp', 4);
    const now = nowIso();
    run(
      `INSERT INTO imports (id, owner_id, status, source_type, file_name, file_size, page_count, options, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
      id,
      me.id,
      'draft',
      body.sourceType,
      body.fileName,
      body.fileSize ?? null,
      body.pageCount ?? null,
      JSON.stringify(body.options || {}),
      now,
      now,
    );
    reply.code(201).send({ importId: id, status: 'draft', createdAt: now });
  });

  app.get('/api/imports/:id', async (req, reply) => {
    const me = requireUser(req);
    const imp = ownImport((req.params as any).id, me);
    requireDraft(imp);
    reply.send(importOut(imp));
  });

  app.put('/api/imports/:id/source', { bodyLimit: 104 * 1024 * 1024 }, async (req, reply) => {
    const me = requireUser(req);
    const imp = ownImport((req.params as any).id, me);
    requireDraft(imp);
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (ct !== 'application/pdf' && !IMAGE_MIMES.includes(ct)) {
      throw err.validation('仅支持 application/pdf 或 image/* 的原始文件');
    }
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || buf.length === 0) throw err.validation('请求体为空');
    const old = imp.source_sha256;
    const { sha256, byteSize } = putBlob(buf);
    run('UPDATE imports SET source_sha256 = ?, file_size = ?, updated_at = ? WHERE id = ?', sha256, byteSize, nowIso(), imp.id);
    if (old && old !== sha256) gcBlob(old);
    reply.send({ sha256, byteSize });
  });

  app.put('/api/imports/:id/pages/:pageNo', { bodyLimit: 24 * 1024 * 1024 }, async (req, reply) => {
    const me = requireUser(req);
    const imp = ownImport((req.params as any).id, me);
    requireDraft(imp);
    const pageNo = Number((req.params as any).pageNo);
    if (!Number.isInteger(pageNo) || pageNo < 1 || pageNo > 500) throw err.validation('pageNo 无效');
    const ct = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
    if (!IMAGE_MIMES.includes(ct)) throw err.validation('页面底图必须是 image/png、image/jpeg 或 image/webp');
    const buf = req.body as Buffer;
    if (!Buffer.isBuffer(buf) || buf.length === 0) throw err.validation('请求体为空');
    const width = Number((req.query as any)?.width) || null;
    const height = Number((req.query as any)?.height) || null;
    const { sha256, byteSize } = putBlob(buf);
    const prev = get('SELECT blob_sha256 FROM import_pages WHERE import_id = ? AND page_no = ?', imp.id, pageNo);
    run(
      `INSERT INTO import_pages (import_id, page_no, width, height, blob_sha256, mime, byte_size)
       VALUES (?,?,?,?,?,?,?)
       ON CONFLICT(import_id, page_no) DO UPDATE SET width=excluded.width, height=excluded.height,
         blob_sha256=excluded.blob_sha256, mime=excluded.mime, byte_size=excluded.byte_size`,
      imp.id,
      pageNo,
      width,
      height,
      sha256,
      ct === 'image/jpg' ? 'image/jpeg' : ct,
      byteSize,
    );
    run('UPDATE imports SET updated_at = ? WHERE id = ?', nowIso(), imp.id);
    if (prev && prev.blob_sha256 !== sha256) gcBlob(prev.blob_sha256);
    reply.send({ pageNo, width, height, sha256 });
  });

  app.put('/api/imports/:id/questions', async (req, reply) => {
    const me = requireUser(req);
    const imp = ownImport((req.params as any).id, me);
    requireDraft(imp);
    const body = questionsSchema.parse(req.body || {});
    const seen = new Set<string>();
    const pages = new Set(all('SELECT page_no FROM import_pages WHERE import_id = ?', imp.id).map((r: any) => r.page_no));
    const cleaned = body.questions
      .map((q) => ({
        section: q.section ?? 1,
        sectionLabel: (q.sectionLabel || '').slice(0, 60),
        no: q.no,
        pageNo: q.pageNo,
        bbox: q.bbox,
        snippet: (q.snippet || '').slice(0, 300),
        source: q.source || 'auto',
      }))
      .sort((a, b) => a.section - b.section || a.no - b.no);
    for (const q of cleaned) {
      const key = `${q.section}:${q.no}`;
      if (seen.has(key)) throw err.validation(`第 ${q.section} 章第 ${q.no} 题重复`);
      seen.add(key);
      if (pages.size > 0 && !pages.has(q.pageNo)) throw err.validation(`第 ${q.section} 章第 ${q.no} 题的页码 ${q.pageNo} 不存在`);
    }
    run('UPDATE imports SET questions = ?, updated_at = ? WHERE id = ?', JSON.stringify(cleaned), nowIso(), imp.id);
    reply.send({
      questionCount: cleaned.length,
      recognized: cleaned.filter((q) => q.source === 'auto').length,
      manual: cleaned.filter((q) => q.source === 'manual').length,
    });
  });

  app.post('/api/imports/:id/commit', async (req, reply) => {
    const me = requireUser(req);
    const body = commitSchema.parse(req.body || {});
    const impId = (req.params as any).id;
    const result = tx(() => {
      const imp = ownImport(impId, me);
      if (imp.status === 'committed') throw err.importCommitted();
      if (imp.status !== 'draft') throw err.gone('该导入草稿已取消');
      const pages = all('SELECT * FROM import_pages WHERE import_id = ? ORDER BY page_no', imp.id);
      if (pages.length === 0) throw err.validation('至少需要上传 1 页底图才能完成导入');
      const folderId = body.folderId || null;
      if (folderId) {
        const f = get('SELECT * FROM folders WHERE id = ?', folderId);
        if (!f) throw err.notFound('文件夹不存在');
        if (f.owner_id !== me.id) throw err.forbidden('只能使用自己的文件夹');
      }
      const questions = parseJson<any[]>(imp.questions, []);
      const paperId = uid('p', 4);
      const now = nowIso();
      const visibility = body.visibility || 'public';
      const sourceMeta = {
        ...(body.sourceMeta || {}),
        importedFrom: imp.source_type === 'pdf' ? 'PDF' : '图片',
        options: parseJson(imp.options, {}),
      };
      run(
        `INSERT INTO papers (id, owner_id, title, visibility, source_type, source_filename, source_sha256, source_size,
           page_count, question_count, total_score, grade, source_meta, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        paperId,
        me.id,
        body.title,
        visibility,
        imp.source_type,
        imp.file_name,
        imp.source_sha256,
        imp.file_size,
        pages.length,
        questions.length,
        body.totalScore ?? null,
        body.grade ?? null,
        JSON.stringify(sourceMeta),
        now,
        now,
      );
      for (const pg of pages) {
        run(
          'INSERT INTO paper_pages (paper_id, page_no, width, height, blob_sha256, mime, byte_size) VALUES (?,?,?,?,?,?,?)',
          paperId,
          pg.page_no,
          pg.width,
          pg.height,
          pg.blob_sha256,
          pg.mime,
          pg.byte_size,
        );
      }
      let sort = 0;
      for (const q of questions) {
        run(
          'INSERT INTO paper_questions (id, paper_id, section, section_label, no, page_no, bbox, snippet, source, sort) VALUES (?,?,?,?,?,?,?,?,?,?)',
          uid('q', 4),
          paperId,
          q.section ?? 1,
          q.sectionLabel || '',
          q.no,
          q.pageNo,
          JSON.stringify(q.bbox),
          q.snippet || '',
          q.source || 'auto',
          sort++,
        );
      }
      if (folderId) {
        run(
          `INSERT INTO folder_assignments (owner_id, doc_type, doc_id, folder_id) VALUES (?,?,?,?)
           ON CONFLICT(owner_id, doc_type, doc_id) DO UPDATE SET folder_id = excluded.folder_id`,
          me.id,
          'paper',
          paperId,
          folderId,
        );
      }
      run("UPDATE imports SET status = 'committed', questions = NULL, updated_at = ? WHERE id = ?", now, imp.id);
      run('DELETE FROM import_pages WHERE import_id = ?', imp.id);
      return { paperId, title: body.title, visibility, pageCount: pages.length, questionCount: questions.length, folderId, createdAt: now };
    });
    reply.code(201).send(result);
  });

  app.delete('/api/imports/:id', async (req, reply) => {
    const me = requireUser(req);
    const imp = ownImport((req.params as any).id, me);
    if (imp.status === 'committed') throw err.importCommitted();
    if (imp.status === 'cancelled') {
      reply.code(204).send();
      return;
    }
    const shas = all('SELECT blob_sha256 FROM import_pages WHERE import_id = ?', imp.id).map((r: any) => r.blob_sha256);
    tx(() => {
      run('DELETE FROM import_pages WHERE import_id = ?', imp.id);
      run("UPDATE imports SET status = 'cancelled', questions = NULL, source_sha256 = NULL, updated_at = ? WHERE id = ?", nowIso(), imp.id);
    });
    for (const s of shas) gcBlob(s);
    if (imp.source_sha256) gcBlob(imp.source_sha256);
    reply.code(204).send();
  });
}
