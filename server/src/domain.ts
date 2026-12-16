import { all, get, run } from './db.js';
import { err } from './errors.js';
import { daysAgoIso, nowIso, parseJson } from './util.js';

export const LOCK_DAYS = Number(process.env.PAPER_LOCK_DAYS || 30);

export function addTombstone(type: 'paper' | 'note', id: string, by: string): void {
  run(
    'INSERT OR IGNORE INTO tombstones (entity_type, entity_id, deleted_at, deleted_by) VALUES (?,?,?,?)',
    type,
    id,
    nowIso(),
    by,
  );
}

export function isTombstoned(type: 'paper' | 'note', id: string): boolean {
  return !!get('SELECT 1 AS x FROM tombstones WHERE entity_type = ? AND entity_id = ?', type, id);
}

export function loadPaperForRead(id: string, me: any): any {
  const p = get('SELECT * FROM papers WHERE id = ?', id);
  if (!p) {
    if (isTombstoned('paper', id)) throw err.gone('该试卷已被删除');
    throw err.notFound('试卷不存在');
  }
  if (p.deleted_at) throw err.gone('该试卷已被删除');
  if (p.owner_id !== me.id && p.visibility !== 'public') throw err.forbidden('无权查看该试卷');
  return p;
}

export function loadNoteForRead(id: string, me: any): any {
  const n = get('SELECT * FROM notes WHERE id = ?', id);
  if (!n) {
    if (isTombstoned('note', id)) throw err.gone('该笔记已被删除');
    throw err.notFound('笔记不存在');
  }
  if (n.deleted_at) throw err.gone('该笔记已被删除');
  const p = get('SELECT * FROM papers WHERE id = ?', n.paper_id);
  if (!p || p.deleted_at) throw err.gone('该笔记所属试卷已被删除');
  if (n.owner_id !== me.id && n.visibility !== 'public') throw err.forbidden('无权查看该笔记');
  return n;
}

export function loadNoteForWrite(id: string, me: any): any {
  const n = get('SELECT * FROM notes WHERE id = ?', id);
  if (!n) {
    if (isTombstoned('note', id)) throw err.gone('该笔记已被删除');
    throw err.notFound('笔记不存在');
  }
  if (n.deleted_at) throw err.gone('该笔记已被删除');
  const p = get('SELECT * FROM papers WHERE id = ?', n.paper_id);
  if (!p || p.deleted_at) throw err.gone('该笔记所属试卷已被删除');
  if (n.owner_id !== me.id) throw err.forbidden('只能修改自己的笔记');
  return n;
}

/** 锁定判定：试卷下存在「他人拥有 + 非空 + 近 N 天有编辑」的笔记。 */
export function lockInfo(paperId: string, ownerId: string): any[] {
  return all(
    `SELECT n.id, n.title, n.updated_at, u.username AS owner_name
       FROM notes n JOIN users u ON u.id = n.owner_id
      WHERE n.paper_id = ? AND n.owner_id <> ? AND n.deleted_at IS NULL
        AND n.annotation_count > 0 AND n.updated_at >= ?
      ORDER BY n.updated_at DESC`,
    paperId,
    ownerId,
    daysAgoIso(LOCK_DAYS),
  );
}

export function paperPermissions(p: any, me: any): any {
  const mine = p.owner_id === me.id;
  const locked = mine ? lockInfo(p.id, p.owner_id).length > 0 : false;
  const hideLocked = mine && locked && p.visibility === 'public';
  return {
    canEditPaper: mine,
    canChangeVisibility: mine && !hideLocked,
    canDelete: mine && !locked,
    deleteLocked: locked,
    lockReason: locked ? '其下已有他人笔记' : null,
    canCreateNote: true,
    canExportQuestions: true,
  };
}

export function noteBrief(n: any, me: any): any {
  return {
    id: n.id,
    title: n.title,
    owner: { id: n.owner_id, name: n.owner_name },
    mine: n.owner_id === me.id,
    visibility: n.visibility,
    readOnly: n.owner_id !== me.id,
    annotationCount: n.annotation_count,
    updatedAt: n.updated_at,
  };
}

export function visibleNotesOfPaper(paperId: string, me: any): any[] {
  return all(
    `SELECT n.*, u.username AS owner_name FROM notes n JOIN users u ON u.id = n.owner_id
      WHERE n.paper_id = ? AND n.deleted_at IS NULL AND (n.owner_id = ? OR n.visibility = 'public')
      ORDER BY n.updated_at DESC`,
    paperId,
    me.id,
  );
}

export function paperPages(paperId: string): any[] {
  return all('SELECT * FROM paper_pages WHERE paper_id = ? ORDER BY page_no', paperId).map((pg) => ({
    pageNo: pg.page_no,
    width: pg.width,
    height: pg.height,
    imageUrl: `/api/papers/${paperId}/pages/${pg.page_no}/image`,
  }));
}

export function paperBrief(p: any, me: any): any {
  return {
    id: p.id,
    title: p.title,
    owner: { id: p.owner_id, name: p.owner_name || p.owner_id },
    mine: p.owner_id === me.id,
    visibility: p.visibility,
    pageCount: p.page_count,
    questionCount: p.question_count,
    totalScore: p.total_score,
    createdAt: p.created_at,
    updatedAt: p.updated_at,
  };
}

export function countAnnotations(content: any): number {
  try {
    const pages = Array.isArray(content?.pages) ? content.pages : [];
    let c = 0;
    for (const pg of pages) {
      c += (Array.isArray(pg.strokes) ? pg.strokes.length : 0);
      c += (Array.isArray(pg.shapes) ? pg.shapes.length : 0);
      c += (Array.isArray(pg.texts) ? pg.texts.length : 0);
    }
    return c;
  } catch {
    return 0;
  }
}

export function defaultNoteContent(pageCount = 0): any {
  const pages = [];
  for (let i = 1; i <= pageCount; i++) pages.push({ pageNo: i, strokes: [], shapes: [], texts: [] });
  return { version: 1, pages };
}

export function normalizeContent(content: any): any {
  if (!content || typeof content !== 'object' || Array.isArray(content)) throw err.validation('content 必须是对象');
  const pages = Array.isArray(content.pages) ? content.pages : [];
  const out = pages.map((pg: any) => ({
    pageNo: Number(pg?.pageNo) || 1,
    strokes: Array.isArray(pg?.strokes) ? pg.strokes : [],
    shapes: Array.isArray(pg?.shapes) ? pg.shapes : [],
    texts: Array.isArray(pg?.texts) ? pg.texts : [],
  }));
  return { version: 1, pages: out };
}

export function noteDetail(n: any, me: any): any {
  const p = get('SELECT * FROM papers WHERE id = ?', n.paper_id);
  return {
    id: n.id,
    paperId: n.paper_id,
    paperTitle: p?.title || '',
    owner: { id: n.owner_id, name: n.owner_name || '' },
    mine: n.owner_id === me.id,
    readOnly: n.owner_id !== me.id,
    title: n.title,
    visibility: n.visibility,
    annotationCount: n.annotation_count,
    rev: n.rev,
    createdAt: n.created_at,
    updatedAt: n.updated_at,
    paper: {
      pageCount: p?.page_count || 0,
      pages: p ? paperPages(p.id) : [],
    },
    content: parseJson(n.content, defaultNoteContent(p?.page_count || 0)),
  };
}
