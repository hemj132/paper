import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, get, run, tx } from '../db.js';
import { requireUser } from '../auth.js';
import { err } from '../errors.js';
import { nowIso, uid } from '../util.js';
import { noteBrief } from '../domain.js';

const folderCreateSchema = z.object({
  name: z.string().trim().min(1, '请填写文件夹名称').max(60, '名称最多 60 个字符'),
  parentId: z.string().trim().nullable().optional(),
});

const folderPatchSchema = z.object({
  name: z.string().trim().min(1).max(60).optional(),
  parentId: z.string().trim().nullable().optional(),
});

function ownFolder(id: string, meId: string): any {
  const f = get('SELECT * FROM folders WHERE id = ?', id);
  if (!f) throw err.notFound('文件夹不存在');
  if (f.owner_id !== meId) throw err.forbidden('只能操作自己的文件夹');
  return f;
}

function folderOut(f: any): any {
  return { id: f.id, name: f.name, parentId: f.parent_id ?? null, createdAt: f.created_at };
}

export async function docsRoutes(app: FastifyInstance): Promise<void> {
  app.get('/api/docs', async (req, reply) => {
    const me = requireUser(req);
    const q = (req.query || {}) as any;
    const scope = ['all', 'mine', 'others'].includes(q.scope) ? q.scope : 'all';
    const type = ['all', 'paper', 'note'].includes(q.type) ? q.type : 'all';
    const sort = ['updated', 'name', 'type'].includes(q.sort) ? q.sort : 'updated';
    const search = String(q.q || '').trim().toLowerCase();
    const className = String(q.className || '').trim();
    const folderId = q.folderId ? String(q.folderId) : '';

    const papers = all(
      `SELECT p.*, u.username AS owner_name, u.class_name AS owner_class
         FROM papers p JOIN users u ON u.id = p.owner_id
        WHERE p.deleted_at IS NULL AND (p.owner_id = ? OR p.visibility = 'public')`,
      me.id,
    );
    const notes = all(
      `SELECT n.*, u.username AS owner_name
         FROM notes n JOIN users u ON u.id = n.owner_id
        WHERE n.deleted_at IS NULL AND (n.owner_id = ? OR n.visibility = 'public')`,
      me.id,
    );
    const assignments = all('SELECT doc_type, doc_id, folder_id FROM folder_assignments WHERE owner_id = ?', me.id);
    const folderOfPaper = new Map<string, string>();
    const folderOfNote = new Map<string, string>();
    for (const a of assignments) {
      if (a.doc_type === 'paper') folderOfPaper.set(a.doc_id, a.folder_id);
      else folderOfNote.set(a.doc_id, a.folder_id);
    }
    const notesByPaper = new Map<string, any[]>();
    for (const n of notes) {
      if (!notesByPaper.has(n.paper_id)) notesByPaper.set(n.paper_id, []);
      notesByPaper.get(n.paper_id)!.push(n);
    }

    const counts = {
      all: papers.length,
      mine: papers.filter((p) => p.owner_id === me.id).length,
      others: papers.filter((p) => p.owner_id !== me.id).length,
    };

    let list = papers.filter((p) => {
      if (scope === 'mine' && p.owner_id !== me.id) return false;
      if (scope === 'others' && p.owner_id === me.id) return false;
      if (className && (p.owner_class || '') !== className) return false;
      const myFolder = folderOfPaper.get(p.id) || '';
      if (folderId === 'root') {
        if (myFolder) return false;
      } else if (folderId) {
        if (myFolder !== folderId) return false;
      }
      return true;
    });
    if (search) {
      list = list.filter((p) => {
        const ns = notesByPaper.get(p.id) || [];
        return (
          p.title.toLowerCase().includes(search) ||
          (p.owner_name || '').toLowerCase().includes(search) ||
          ns.some(
            (n) =>
              n.title.toLowerCase().includes(search) || (n.owner_name || '').toLowerCase().includes(search),
          )
        );
      });
    }
    if (type === 'note') list = list.filter((p) => (notesByPaper.get(p.id) || []).length > 0);
    if (sort === 'name') list.sort((a, b) => a.title.localeCompare(b.title, 'zh-CN'));
    else if (sort === 'type')
      list.sort(
        (a, b) =>
          String(a.source_type || '').localeCompare(String(b.source_type || '')) ||
          a.title.localeCompare(b.title, 'zh-CN'),
      );
    else list.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));

    const folders = all('SELECT * FROM folders WHERE owner_id = ? ORDER BY created_at', me.id);
    const paperOut = list.map((p) => {
      const ns = (notesByPaper.get(p.id) || []).slice().sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
      return {
        id: p.id,
        title: p.title,
        owner: { id: p.owner_id, name: p.owner_name },
        mine: p.owner_id === me.id,
        visibility: p.visibility,
        pageCount: p.page_count,
        questionCount: p.question_count,
        totalScore: p.total_score,
        folderId: folderOfPaper.get(p.id) || null,
        noteCount: ns.length,
        createdAt: p.created_at,
        updatedAt: p.updated_at,
        notes: ns.map((n) => noteBrief(n, me)),
      };
    });

    const folderOutList = folders.map((f) => {
      const fPapers = papers.filter((p) => folderOfPaper.get(p.id) === f.id);
      let noteCount = 0;
      for (const p of fPapers) noteCount += (notesByPaper.get(p.id) || []).length;
      return {
        id: f.id,
        name: f.name,
        parentId: f.parent_id ?? null,
        paperCount: fPapers.length,
        noteCount,
      };
    });

    reply.send({ counts, folders: folderOutList, papers: paperOut });
  });

  app.post('/api/folders', async (req, reply) => {
    const me = requireUser(req);
    const body = folderCreateSchema.parse(req.body || {});
    const parentId = body.parentId || null;
    if (parentId) ownFolder(parentId, me.id);
    const dup = get(
      'SELECT id FROM folders WHERE owner_id = ? AND COALESCE(parent_id, \'\') = COALESCE(?, \'\') AND name = ?',
      me.id,
      parentId,
      body.name,
    );
    if (dup) throw err.folderExists();
    const id = uid('f', 4);
    run(
      'INSERT INTO folders (id, owner_id, parent_id, name, created_at) VALUES (?,?,?,?,?)',
      id,
      me.id,
      parentId,
      body.name,
      nowIso(),
    );
    reply.code(201).send({ id, name: body.name, parentId, paperCount: 0, noteCount: 0 });
  });

  app.patch('/api/folders/:id', async (req, reply) => {
    const me = requireUser(req);
    const id = (req.params as any).id;
    const f = ownFolder(id, me.id);
    const body = folderPatchSchema.parse(req.body || {});
    const nextName = body.name !== undefined ? body.name : f.name;
    const nextParent = body.parentId !== undefined ? body.parentId || null : f.parent_id || null;
    if (nextParent) {
      if (nextParent === id) throw err.folderCycle();
      const parent = ownFolder(nextParent, me.id);
      let cur: any = parent;
      while (cur) {
        if (cur.id === id) throw err.folderCycle();
        cur = cur.parent_id ? get('SELECT * FROM folders WHERE id = ?', cur.parent_id) : null;
      }
    }
    const dup = get(
      'SELECT id FROM folders WHERE owner_id = ? AND COALESCE(parent_id, \'\') = COALESCE(?, \'\') AND name = ? AND id <> ?',
      me.id,
      nextParent,
      nextName,
      id,
    );
    if (dup) throw err.folderExists();
    run('UPDATE folders SET name = ?, parent_id = ? WHERE id = ?', nextName, nextParent, id);
    const updated = get('SELECT * FROM folders WHERE id = ?', id);
    reply.send({ ...folderOut(updated), paperCount: 0, noteCount: 0 });
  });

  app.delete('/api/folders/:id', async (req, reply) => {
    const me = requireUser(req);
    const id = (req.params as any).id;
    const f = ownFolder(id, me.id);
    tx(() => {
      run('UPDATE folders SET parent_id = ? WHERE owner_id = ? AND parent_id = ?', f.parent_id ?? null, me.id, id);
      if (f.parent_id) {
        run('UPDATE folder_assignments SET folder_id = ? WHERE owner_id = ? AND folder_id = ?', f.parent_id, me.id, id);
      } else {
        run('DELETE FROM folder_assignments WHERE owner_id = ? AND folder_id = ?', me.id, id);
      }
      run('DELETE FROM folders WHERE id = ?', id);
    });
    reply.code(204).send();
  });
}
