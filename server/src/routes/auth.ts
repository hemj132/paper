import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import JSZip from 'jszip';
import { all, get, run, tx } from '../db.js';
import {
  clearSessionCookie,
  createSession,
  currentSession,
  dummyVerify,
  hashPassword,
  publicUser,
  rateLimit,
  requireUser,
  sessionUser,
  setSessionCookie,
  verifyPassword,
} from '../auth.js';
import { err } from '../errors.js';
import { clientIp, nowIso, parseJson, uid } from '../util.js';
import { blobPath } from '../blobs.js';
import fs from 'node:fs';

const emailRe = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

const registerSchema = z.object({
  email: z.string().trim().min(3).max(120).regex(emailRe, '邮箱格式不正确'),
  username: z.string().trim().min(2, '用户名至少 2 个字符').max(20, '用户名最多 20 个字符'),
  password: z.string().min(8, '密码至少 8 位').max(128),
  inviteCode: z.string().trim().min(1, '请填写邀请码').max(64),
  className: z.string().trim().regex(/^\d{1,4}$/, '班级只需填写数字（1–4 位）').optional().nullable(),
  grade: z.string().trim().max(20).optional().nullable(),
});

const loginSchema = z.object({
  identifier: z.string().trim().min(1, '请填写邮箱或用户名').max(120),
  password: z.string().min(1, '请填写密码').max(128),
  rememberDevice: z.boolean().optional(),
});

const meSchema = z.object({
  username: z.string().trim().min(2).max(20).optional(),
  email: z.string().trim().min(3).max(120).regex(emailRe, '邮箱格式不正确').optional(),
  className: z.string().trim().regex(/^\d{1,4}$/, '班级只需填写数字（1–4 位）').optional().nullable(),
  grade: z.string().trim().max(20).optional().nullable(),
});

const passwordSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(8, '新密码至少 8 位').max(128),
});

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

export async function authRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/auth/register', async (req, reply) => {
    rateLimit(`register:${clientIp(req)}`, [
      { limit: Number(process.env.PAPER_RL_REG_MIN || 5), windowMs: 60_000 },
      { limit: Number(process.env.PAPER_RL_REG_HOUR || 20), windowMs: 3600_000 },
    ]);
    const body = registerSchema.parse(req.body);
    const user = tx(() => {
      const dup = get('SELECT id FROM users WHERE email = ? OR username = ?', body.email, body.username);
      if (dup) throw err.accountConflict();
      const upd = run(
        'UPDATE invite_codes SET used_count = used_count + 1 WHERE code = ? AND used_count < max_uses',
        body.inviteCode,
      );
      if (upd.changes === 0) throw err.inviteInvalid();
      const id = uid('u', 4);
      const now = nowIso();
      run(
        `INSERT INTO users (id, username, email, password_hash, class_name, grade, role, invite_code, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        id,
        body.username,
        body.email,
        hashPassword(body.password),
        body.className || null,
        body.grade || null,
        'user',
        body.inviteCode,
        now,
        now,
      );
      return get('SELECT * FROM users WHERE id = ?', id);
    });
    const sess = createSession(user.id, true);
    setSessionCookie(reply, req, sess.token, sess.maxAge);
    reply.code(201).send({ user: sessionUser(user), session: { expiresAt: sess.expiresAt } });
  });

  app.post('/api/auth/login', async (req, reply) => {
    rateLimit(`login:${clientIp(req)}`, [
      { limit: Number(process.env.PAPER_RL_LOGIN_MIN || 10), windowMs: 60_000 },
      { limit: Number(process.env.PAPER_RL_LOGIN_HOUR || 40), windowMs: 3600_000 },
    ]);
    const body = loginSchema.parse(req.body);
    const u = get('SELECT * FROM users WHERE email = ? OR username = ?', body.identifier, body.identifier);
    if (!u) {
      dummyVerify(body.password);
      throw err.invalidCredentials();
    }
    if (!verifyPassword(body.password, u.password_hash)) throw err.invalidCredentials();
    const sess = createSession(u.id, !!body.rememberDevice);
    setSessionCookie(reply, req, sess.token, sess.maxAge);
    reply.send({ user: publicUser(u) });
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const s = currentSession(req);
    if (s) run('UPDATE sessions SET revoked_at = ? WHERE id = ?', nowIso(), s.sessionId);
    clearSessionCookie(reply);
    reply.code(204).send();
  });

  app.get('/api/auth/me', async (req, reply) => {
    const me = requireUser(req);
    reply.send({ user: publicUser(me) });
  });

  app.patch('/api/me', async (req, reply) => {
    const me = requireUser(req);
    const body = meSchema.parse(req.body || {});
    const next = {
      username: body.username !== undefined ? body.username : me.username,
      email: body.email !== undefined ? body.email : me.email,
      className: body.className !== undefined ? body.className || null : me.class_name,
      grade: body.grade !== undefined ? body.grade || null : me.grade,
    };
    if (body.username !== undefined || body.email !== undefined) {
      const dup = get(
        'SELECT id FROM users WHERE (email = ? OR username = ?) AND id <> ?',
        next.email,
        next.username,
        me.id,
      );
      if (dup) throw err.accountConflict();
    }
    try {
      run(
        'UPDATE users SET username = ?, email = ?, class_name = ?, grade = ?, updated_at = ? WHERE id = ?',
        next.username,
        next.email,
        next.className,
        next.grade,
        nowIso(),
        me.id,
      );
    } catch (e: any) {
      if (String(e?.message || '').includes('UNIQUE')) throw err.accountConflict();
      throw e;
    }
    reply.send({ user: publicUser(get('SELECT * FROM users WHERE id = ?', me.id)) });
  });

  app.post('/api/me/password', async (req, reply) => {
    const me = requireUser(req);
    const body = passwordSchema.parse(req.body || {});
    if (!verifyPassword(body.currentPassword, me.password_hash)) throw err.invalidPassword();
    const s = currentSession(req);
    tx(() => {
      run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(body.newPassword), nowIso(), me.id);
      run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND id <> ? AND revoked_at IS NULL', nowIso(), me.id, s?.sessionId || '');
    });
    reply.code(204).send();
  });

  app.get('/api/me/export', async (req, reply) => {
    const me = requireUser(req);
    const format = String((req.query as any)?.format || 'zip').toLowerCase();
    const papers = all('SELECT * FROM papers WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at', me.id);
    const notes = all('SELECT * FROM notes WHERE owner_id = ? AND deleted_at IS NULL ORDER BY created_at', me.id);
    const exportedAt = nowIso();

    if (format === 'json') {
      const data = {
        app: 'paper',
        version: 1,
        exportedAt,
        user: { id: me.id, username: me.username },
        notes: notes.map((n) => ({
          id: n.id,
          paperId: n.paper_id,
          title: n.title,
          visibility: n.visibility,
          annotationCount: n.annotation_count,
          rev: n.rev,
          createdAt: n.created_at,
          updatedAt: n.updated_at,
          content: parseJson(n.content, { version: 1, pages: [] }),
        })),
      };
      reply
        .header('Content-Type', 'application/json; charset=utf-8')
        .header('Content-Disposition', `attachment; filename="paper-notes-${stamp()}.json"`)
        .send(JSON.stringify(data, null, 2));
      return;
    }

    const zip = new JSZip();
    const manifest: any = {
      app: 'paper',
      version: 1,
      exportedAt,
      user: { id: me.id, username: me.username, email: me.email },
      papers: [] as any[],
      notes: [] as any[],
    };
    for (const p of papers) {
      const dir = zip.folder(`papers/${p.id}`)!;
      const pages = all('SELECT * FROM paper_pages WHERE paper_id = ? ORDER BY page_no', p.id);
      const questions = all('SELECT * FROM paper_questions WHERE paper_id = ? ORDER BY sort, no', p.id);
      dir.file(
        'paper.json',
        JSON.stringify(
          {
            id: p.id,
            title: p.title,
            visibility: p.visibility,
            sourceType: p.source_type,
            sourceFilename: p.source_filename,
            pageCount: p.page_count,
            questionCount: p.question_count,
            totalScore: p.total_score,
            grade: p.grade,
            sourceMeta: parseJson(p.source_meta, {}),
            createdAt: p.created_at,
            updatedAt: p.updated_at,
          },
          null,
          2,
        ),
      );
      dir.file('questions.json', JSON.stringify(questions.map(qrow), null, 2));
      for (const pg of pages) {
        const ext = pg.mime === 'image/png' ? 'png' : pg.mime === 'image/webp' ? 'webp' : 'jpg';
        try {
          const buf = fs.readFileSync(blobPath(pg.blob_sha256));
          dir.file(`pages/${pg.page_no}.${ext}`, buf);
        } catch {
          /* blob missing: skip */
        }
      }
      manifest.papers.push({ id: p.id, title: p.title, pageCount: p.page_count, questionCount: p.question_count });
    }
    for (const n of notes) {
      zip.file(
        `notes/${n.id}.json`,
        JSON.stringify(
          {
            id: n.id,
            paperId: n.paper_id,
            title: n.title,
            visibility: n.visibility,
            annotationCount: n.annotation_count,
            rev: n.rev,
            createdAt: n.created_at,
            updatedAt: n.updated_at,
            content: parseJson(n.content, { version: 1, pages: [] }),
          },
          null,
          2,
        ),
      );
      manifest.notes.push({ id: n.id, paperId: n.paper_id, title: n.title });
    }
    zip.file('manifest.json', JSON.stringify(manifest, null, 2));
    const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'STORE' });
    reply
      .header('Content-Type', 'application/zip')
      .header('Content-Disposition', `attachment; filename="paper-export-${stamp()}.zip"`)
      .send(buf);
  });
}

function qrow(q: any): any {
  return {
    id: q.id,
    section: q.section ?? 1,
    sectionLabel: q.section_label || '',
    no: q.no,
    pageNo: q.page_no,
    bbox: parseJson(q.bbox, { x: 0, y: 0, w: 1, h: 0.1 }),
    snippet: q.snippet,
    source: q.source,
  };
}
