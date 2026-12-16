import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { all, get } from '../db.js';
import { requireUser } from '../auth.js';
import { ApiError, err } from '../errors.js';
import { nowIso, parseJson } from '../util.js';
import { loadPaperForRead } from '../domain.js';

const summarySchema = z.object({ paperIds: z.array(z.string().trim().min(1)).max(200) });

const itemsSchema = z.object({
  paperIds: z.array(z.string().trim().min(1)).max(200),
  selection: z
    .array(
      z.object({
        paperId: z.string().trim().min(1),
        section: z.number().int().min(1).max(100).optional().default(1),
        no: z.number().int().min(1).max(300),
      }),
    )
    .max(5000),
  includeMyAnnotations: z.boolean().optional(),
});

export async function miscRoutes(app: FastifyInstance): Promise<void> {
  app.post('/api/errbook/summary', async (req, reply) => {
    const me = requireUser(req);
    const body = summarySchema.parse(req.body || {});
    const papersOut: any[] = [];
    const skipped: any[] = [];
    const numberMap = new Map<string, { section: number; sectionLabel: string; no: number; count: number; items: any[] }>();
    const sectionLabels = new Map<number, string>();
    let maxNo = 0;

    for (const paperId of body.paperIds) {
      let paper: any;
      try {
        paper = loadPaperForRead(paperId, me);
      } catch (e: any) {
        skipped.push({ paperId, code: e instanceof ApiError ? e.code : 'ERROR', message: e?.message || '无法访问' });
        continue;
      }
      const owner = get('SELECT username FROM users WHERE id = ?', paper.owner_id);
      papersOut.push({
        id: paper.id,
        title: paper.title,
        pageCount: paper.page_count,
        questionCount: paper.question_count,
        mine: paper.owner_id === me.id,
        visibility: paper.visibility,
        ownerName: owner?.username || '',
      });
      const qs = all('SELECT * FROM paper_questions WHERE paper_id = ? ORDER BY section, no', paper.id);
      for (const q of qs) {
        if (q.no > maxNo) maxNo = q.no;
        const section = q.section ?? 1;
        const label = q.section_label || '';
        if (label && !sectionLabels.has(section)) sectionLabels.set(section, label);
        const key = `${section}:${q.no}`;
        let entry = numberMap.get(key);
        if (!entry) {
          entry = { section, sectionLabel: label, no: q.no, count: 0, items: [] };
          numberMap.set(key, entry);
        }
        entry.items.push({ paperId: paper.id, paperTitle: paper.title, pageNo: q.page_no, questionId: q.id });
        entry.count++;
      }
    }
    const numbers = Array.from(numberMap.values()).sort(
      (a, b) => a.section - b.section || a.no - b.no,
    );
    const sections = Array.from(new Set(numbers.map((n) => n.section)))
      .sort((a, b) => a - b)
      .map((s) => ({
        section: s,
        label: sectionLabels.get(s) || '',
        numbers: numbers.filter((n) => n.section === s).map((n) => n.no),
      }));
    reply.send({
      papers: papersOut,
      numbers,
      sections,
      maxNo,
      totalSelectedPapers: papersOut.length,
      skipped,
    });
  });

  app.post('/api/errbook/items', async (req, reply) => {
    const me = requireUser(req);
    const body = itemsSchema.parse(req.body || {});
    const wanted = new Map<string, Set<string>>();
    for (const s of body.selection) {
      if (!wanted.has(s.paperId)) wanted.set(s.paperId, new Set());
      wanted.get(s.paperId)!.add(`${s.section ?? 1}:${s.no}`);
    }
    const items: any[] = [];
    const skipped: any[] = [];
    const myNotes: any[] = [];
    const paperOrder = body.paperIds.length ? body.paperIds : Array.from(wanted.keys());

    for (const paperId of paperOrder) {
      const nos = wanted.get(paperId);
      if (!nos || nos.size === 0) continue;
      let paper: any;
      try {
        paper = loadPaperForRead(paperId, me);
      } catch (e: any) {
        for (const no of nos) skipped.push({ paperId, no, code: e instanceof ApiError ? e.code : 'ERROR' });
        continue;
      }
      const pages = new Map<number, any>();
      for (const pg of all('SELECT * FROM paper_pages WHERE paper_id = ?', paper.id)) pages.set(pg.page_no, pg);
      const qs = all('SELECT * FROM paper_questions WHERE paper_id = ? ORDER BY section, no', paper.id);
      const byKey = new Map<string, any>();
      for (const q of qs) {
        const key = `${q.section ?? 1}:${q.no}`;
        if (!byKey.has(key)) byKey.set(key, q);
      }
      const sortedKeys = Array.from(nos).sort((a, b) => {
        const [sa, na] = a.split(':').map(Number);
        const [sb, nb] = b.split(':').map(Number);
        return sa - sb || na - nb;
      });
      for (const key of sortedKeys) {
        const q = byKey.get(key);
        const [section, no] = key.split(':').map(Number);
        if (!q) {
          skipped.push({ paperId, section, no, code: 'QUESTION_NOT_FOUND' });
          continue;
        }
        const pg = pages.get(q.page_no);
        items.push({
          paperId: paper.id,
          paperTitle: paper.title,
          section: q.section ?? 1,
          sectionLabel: q.section_label || '',
          no: q.no,
          pageNo: q.page_no,
          pageWidth: pg?.width || null,
          pageHeight: pg?.height || null,
          bbox: parseJson(q.bbox, { x: 0, y: 0, w: 1, h: 0.1 }),
          snippet: q.snippet || '',
          source: q.source,
          imageUrl: `/api/papers/${paper.id}/pages/${q.page_no}/image`,
        });
      }
      if (body.includeMyAnnotations) {
        const mine = get(
          "SELECT id FROM notes WHERE paper_id = ? AND owner_id = ? AND deleted_at IS NULL ORDER BY updated_at DESC LIMIT 1",
          paper.id,
          me.id,
        );
        if (mine) myNotes.push({ paperId: paper.id, noteId: mine.id });
      }
    }
    reply.send({ items, myNotes, skipped });
  });

  app.get('/api/sync/changes', async (req, reply) => {
    const me = requireUser(req);
    const since = String((req.query as any)?.since || '').trim();
    const now = nowIso();
    const pWhere = since ? 'AND updated_at >= ?' : '';
    const pArgs = since ? [me.id, since] : [me.id];
    const papers = all(
      `SELECT id, title, updated_at, deleted_at FROM papers
        WHERE (owner_id = ? OR visibility = 'public') ${pWhere} ORDER BY updated_at`,
      ...pArgs,
    ).map((p) => ({ id: p.id, title: p.title, updatedAt: p.updated_at, deleted: !!p.deleted_at }));
    const notes = all(
      `SELECT id, paper_id, rev, updated_at, deleted_at FROM notes
        WHERE (owner_id = ? OR visibility = 'public') ${pWhere} ORDER BY updated_at`,
      ...pArgs,
    ).map((n) => ({ id: n.id, paperId: n.paper_id, rev: n.rev, updatedAt: n.updated_at, deleted: !!n.deleted_at }));
    const tombstones = since
      ? all('SELECT entity_type, entity_id, deleted_at FROM tombstones WHERE deleted_at >= ? ORDER BY deleted_at', since)
      : all('SELECT entity_type, entity_id, deleted_at FROM tombstones ORDER BY deleted_at');
    reply.send({
      serverTime: now,
      papers,
      notes,
      tombstones: tombstones.map((t) => ({ type: t.entity_type, id: t.entity_id, deletedAt: t.deleted_at })),
    });
  });
}
