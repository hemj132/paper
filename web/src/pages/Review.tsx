import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, NoteContent, NoteDetail, PageContent, PaperPage, Shape, Stroke, fmtTime, newId } from '../api';
import { Shell } from '../components/Shell';
import { Icon, Modal, Spinner, toast } from '../components/ui';
import { cacheGet, cacheSet } from '../lib/cache';
import {
  countAnnotations,
  drawPageAnnotations,
  drawShape,
  drawStroke,
  hitShape,
  hitStroke,
  parabolaPoints,
  translateShape,
  translateStroke,
} from '../lib/draw';

type Tool = 'pen' | 'marker' | 'line' | 'circle' | 'curve' | 'eraser' | 'select';
type SaveStatus = 'saved' | 'saving' | 'dirty' | 'error';
type Draft = { kind: 'stroke' | 'shape'; pageNo: number; obj: any } | null;
type DragState = { start: [number, number]; orig: Stroke | Shape; obj: Stroke | Shape; snapped: boolean; moved: boolean } | null;
type EraseState = { snap: NoteContent; used: boolean; changed: boolean } | null;
type PanState = { sx: number; sy: number; ox: number; oy: number } | null;

const COLORS = ['#e03131', '#2563eb', '#1c1b18', '#2f9e44', '#f08c00', '#9333ea'];
const WIDTHS = [2, 3.2, 5];
const TOOL_KEYS: Record<string, Tool> = { p: 'pen', m: 'marker', l: 'line', c: 'circle', q: 'curve', e: 'eraser', s: 'select' };

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v)) as T;
}

function normalizeContent(content: any, pageCount: number): NoteContent {
  const byNo = new Map<number, PageContent>();
  for (const pg of content?.pages || []) {
    byNo.set(Number(pg.pageNo) || 1, {
      pageNo: Number(pg.pageNo) || 1,
      strokes: Array.isArray(pg.strokes) ? pg.strokes : [],
      shapes: Array.isArray(pg.shapes) ? pg.shapes : [],
      texts: Array.isArray(pg.texts) ? pg.texts : [],
    });
  }
  const pages: PageContent[] = [];
  const n = Math.max(1, pageCount || 1);
  for (let i = 1; i <= n; i++) {
    pages.push(byNo.get(i) || { pageNo: i, strokes: [], shapes: [], texts: [] });
  }
  return { version: 1, pages };
}

function objBounds(o: Stroke | Shape): { x: number; y: number; w: number; h: number } {
  if ('points' in o) {
    const pts = o.points || [];
    if (pts.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
    let x1 = Infinity, y1 = Infinity, x2 = -Infinity, y2 = -Infinity;
    for (const [x, y] of pts) {
      if (x < x1) x1 = x;
      if (y < y1) y1 = y;
      if (x > x2) x2 = x;
      if (y > y2) y2 = y;
    }
    const pad = o.width / 2;
    return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
  }
  if (o.type === 'parabola') {
    const pts = parabolaPoints(o);
    const xs = pts.map((p) => p[0]);
    const ys = pts.map((p) => p[1]);
    const x1 = Math.min(...xs), x2 = Math.max(...xs), y1 = Math.min(...ys), y2 = Math.max(...ys);
    const pad = o.width / 2;
    return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
  }
  const x1 = Math.min(o.x1, o.x2), x2 = Math.max(o.x1, o.x2);
  const y1 = Math.min(o.y1, o.y2), y2 = Math.max(o.y1, o.y2);
  const pad = o.width / 2;
  return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
}

export default function Review(): React.ReactElement {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();

  const note = useQuery<NoteDetail & { offline?: boolean }>({
    queryKey: ['note', id],
    queryFn: async () => {
      try {
        const d = await api<NoteDetail>(`/api/notes/${id}`);
        await cacheSet(`note:${id}`, d);
        return d;
      } catch (e) {
        const ae = e as ApiError;
        if (ae.code === 'NETWORK') {
          const cached = await cacheGet<NoteDetail>(`note:${id}`);
          if (cached) return { ...cached, offline: true };
        }
        throw e;
      }
    },
    retry: false,
  });

  // ---- refs ----
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const initIdRef = useRef<string>('');
  const initializedRef = useRef(false);
  const pagesRef = useRef<PaperPage[]>([]);
  const contentRef = useRef<NoteContent>({ version: 1, pages: [] });
  const viewRef = useRef({ scale: 1, ox: 0, oy: 0, rot: 0 });
  const sizeRef = useRef({ w: 0, h: 0, dpr: 1 });
  const fitModeRef = useRef(true);
  const baseImgsRef = useRef<Map<number, HTMLImageElement>>(new Map());
  const draftRef = useRef<Draft>(null);
  const dragRef = useRef<DragState>(null);
  const eraseRef = useRef<EraseState>(null);
  const panRef = useRef<PanState>(null);
  const selectedRef = useRef<Stroke | Shape | null>(null);
  const undoRef = useRef<NoteContent[]>([]);
  const redoRef = useRef<NoteContent[]>([]);
  const toolRef = useRef<Tool>('pen');
  const colorRef = useRef(COLORS[0]);
  const widthIdxRef = useRef(1);
  const pageNoRef = useRef(1);
  const readOnlyRef = useRef(false);
  const spaceRef = useRef(false);
  const revRef = useRef(1);
  const noteRef = useRef<(NoteDetail & { offline?: boolean }) | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const rafRef = useRef(0);

  // ---- state ----
  const [ready, setReady] = useState(false);
  const [content, setContent] = useState<NoteContent>({ version: 1, pages: [] });
  const [tool, setToolState] = useState<Tool>('pen');
  const [color, setColorState] = useState(COLORS[0]);
  const [widthIdx, setWidthIdxState] = useState(1);
  const [pageNo, setPageNoState] = useState(1);
  const [pageCount, setPageCount] = useState(0);
  const [readOnly, setReadOnlyState] = useState(false);
  const [offline, setOffline] = useState(false);
  const [saveStatus, setSaveStatus] = useState<SaveStatus>('saved');
  const [savedAt, setSavedAt] = useState<string>('');
  const [meta, setMeta] = useState({ title: '', visibility: 'public' as 'public' | 'private' });
  const [metaDraft, setMetaDraft] = useState({ title: '', visibility: 'public' as 'public' | 'private' });
  const [metaOpen, setMetaOpen] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [histTick, setHistTick] = useState(0);
  const [fullscreen, setFullscreen] = useState(false);
  const [copying, setCopying] = useState(false);

  const noteId = note.data?.id || '';
  const ownerName = note.data?.owner?.name || '';
  const mine = !!note.data?.mine;

  // ---- page helpers ----
  const getPage = (no: number): PageContent => {
    const c = contentRef.current;
    let pg = c.pages.find((p) => p.pageNo === no);
    if (!pg) {
      pg = { pageNo: no, strokes: [], shapes: [], texts: [] };
      c.pages.push(pg);
      c.pages.sort((a, b) => a.pageNo - b.pageNo);
    }
    return pg;
  };

  // ---- drawing ----
  const draw = useCallback(() => {
    const cv = canvasRef.current;
    const ctx = cv?.getContext('2d');
    if (!cv || !ctx) return;
    const { w, h, dpr } = sizeRef.current;
    if (w === 0 || h === 0) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#e6e2d9';
    ctx.fillRect(0, 0, w, h);
    const pg = pagesRef.current[pageNoRef.current - 1];
    if (!pg) return;
    const v = viewRef.current;
    ctx.save();
    ctx.translate(v.ox, v.oy);
    ctx.rotate(v.rot);
    ctx.scale(v.scale, v.scale);
    // 纸张阴影与白底
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.18)';
    ctx.shadowBlur = 18 / v.scale;
    ctx.shadowOffsetY = 4 / v.scale;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, pg.width, pg.height);
    ctx.restore();
    const img = baseImgsRef.current.get(pg.pageNo);
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.drawImage(img, 0, 0, pg.width, pg.height);
    } else {
      ctx.fillStyle = '#c9c3b6';
      ctx.font = `${28 / v.scale}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.fillText('底图加载中…', pg.width / 2, pg.height / 2);
    }
    const pc = contentRef.current.pages.find((p) => p.pageNo === pageNoRef.current);
    drawPageAnnotations(ctx, pc);
    const dr = draftRef.current;
    if (dr) {
      if (dr.kind === 'stroke') drawStroke(ctx, dr.obj as Stroke);
      else drawShape(ctx, dr.obj as Shape);
    }
    const sel = selectedRef.current;
    if (sel) {
      const b = objBounds(sel);
      ctx.save();
      ctx.strokeStyle = '#2563eb';
      ctx.lineWidth = 1.6 / v.scale;
      ctx.setLineDash([6 / v.scale, 4 / v.scale]);
      ctx.strokeRect(b.x, b.y, b.w, b.h);
      ctx.restore();
    }
    ctx.restore();
  }, []);

  const requestDraw = useCallback(() => {
    if (rafRef.current) return;
    rafRef.current = requestAnimationFrame(() => {
      rafRef.current = 0;
      draw();
    });
  }, [draw]);

  const measure = useCallback(() => {
    const stage = stageRef.current;
    const cv = canvasRef.current;
    if (!stage || !cv) return;
    const rect = stage.getBoundingClientRect();
    const dpr = window.devicePixelRatio || 1;
    const w = Math.max(1, Math.floor(rect.width));
    const h = Math.max(1, Math.floor(rect.height));
    sizeRef.current = { w, h, dpr };
    cv.width = Math.floor(w * dpr);
    cv.height = Math.floor(h * dpr);
    cv.style.width = `${w}px`;
    cv.style.height = `${h}px`;
  }, []);

  const fitView = useCallback(() => {
    const pg = pagesRef.current[pageNoRef.current - 1];
    const { w, h } = sizeRef.current;
    if (!pg || w === 0 || h === 0) return;
    const pad = 22;
    const scale = Math.min((w - pad * 2) / pg.width, (h - pad * 2) / pg.height);
    viewRef.current = {
      scale: Math.max(0.05, scale),
      ox: (w - pg.width * scale) / 2,
      oy: (h - pg.height * scale) / 2,
      rot: 0,
    };
    fitModeRef.current = true;
    requestDraw();
  }, [requestDraw]);

  const screenToPage = (sx: number, sy: number): [number, number] => {
    const v = viewRef.current;
    const dx = sx - v.ox;
    const dy = sy - v.oy;
    const c = Math.cos(v.rot);
    const s = Math.sin(v.rot);
    return [(dx * c + dy * s) / v.scale, (-dx * s + dy * c) / v.scale];
  };

  const ensureImage = useCallback(
    (no: number) => {
      if (baseImgsRef.current.has(no)) return;
      const pg = pagesRef.current[no - 1];
      if (!pg) return;
      const img = new Image();
      img.onload = () => requestDraw();
      img.onerror = () => requestDraw();
      img.src = pg.imageUrl;
      baseImgsRef.current.set(no, img);
    },
    [requestDraw],
  );

  // ---- autosave ----
  const doSave = useCallback(async (): Promise<void> => {
    if (readOnlyRef.current || savingRef.current) return;
    if (!dirtyRef.current) return;
    savingRef.current = true;
    dirtyRef.current = false;
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    setSaveStatus('saving');
    const snapshot = contentRef.current;
    try {
      const r = await api<{ rev: number; savedAt: string; annotationCount: number }>(`/api/notes/${id}/content`, {
        method: 'PUT',
        body: { rev: revRef.current, content: snapshot, annotationCount: countAnnotations(snapshot) },
      });
      revRef.current = r.rev;
      setSavedAt(r.savedAt);
      setSaveStatus('saved');
      const base = noteRef.current || ({} as any);
      await cacheSet(`note:${id}`, { ...base, content: snapshot, rev: r.rev, annotationCount: r.annotationCount, updatedAt: r.savedAt });
      savingRef.current = false;
      if (dirtyRef.current) {
        setSaveStatus('dirty');
        timerRef.current = window.setTimeout(() => void doSave(), 1800);
      }
    } catch {
      savingRef.current = false;
      dirtyRef.current = true;
      setSaveStatus('error');
      const base = noteRef.current || ({} as any);
      await cacheSet(`note:${id}`, { ...base, content: snapshot });
    }
  }, [id]);

  const scheduleSave = useCallback(() => {
    if (readOnlyRef.current) return;
    dirtyRef.current = true;
    setSaveStatus((s) => (s === 'saving' ? s : 'dirty'));
    if (timerRef.current) clearTimeout(timerRef.current);
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      void doSave();
    }, 1800);
  }, [doSave]);

  const flushSave = useCallback(async () => {
    if (timerRef.current) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (dirtyRef.current) await doSave();
  }, [doSave]);

  const bumpAndSave = () => {
    setContent(clone(contentRef.current));
    scheduleSave();
  };

  // ---- history ----
  const pushHistorySnapshot = (snap: NoteContent) => {
    undoRef.current.push(snap);
    if (undoRef.current.length > 60) undoRef.current.shift();
    redoRef.current = [];
    setHistTick((t) => t + 1);
  };
  const pushHistory = () => pushHistorySnapshot(clone(contentRef.current));

  const undo = () => {
    if (readOnlyRef.current) return;
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current.push(clone(contentRef.current));
    contentRef.current = prev;
    selectedRef.current = null;
    setSelectedId(null);
    setContent(clone(prev));
    setHistTick((t) => t + 1);
    requestDraw();
    scheduleSave();
  };

  const redo = () => {
    if (readOnlyRef.current) return;
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(clone(contentRef.current));
    contentRef.current = next;
    selectedRef.current = null;
    setSelectedId(null);
    setContent(clone(next));
    setHistTick((t) => t + 1);
    requestDraw();
    scheduleSave();
  };

  // ---- init ----
  useEffect(() => {
    const d = note.data;
    if (!d) return;
    if (initIdRef.current === d.id && initializedRef.current) return;
    initIdRef.current = d.id;
    initializedRef.current = false;
    const norm = normalizeContent(d.content, d.paper.pageCount);
    pagesRef.current = d.paper.pages;
    contentRef.current = norm;
    setContent(norm);
    revRef.current = d.rev || 1;
    noteRef.current = d;
    setMeta({ title: d.title, visibility: d.visibility });
    setPageCount(d.paper.pageCount);
    readOnlyRef.current = d.readOnly;
    setReadOnlyState(d.readOnly);
    setOffline(!!d.offline);
    setPageNoState(1);
    pageNoRef.current = 1;
    setSavedAt(d.updatedAt);
    setSaveStatus('saved');
    dirtyRef.current = false;
    savingRef.current = false;
    undoRef.current = [];
    redoRef.current = [];
    baseImgsRef.current = new Map();
    selectedRef.current = null;
    setSelectedId(null);
    draftRef.current = null;
    dragRef.current = null;
    eraseRef.current = null;
    panRef.current = null;
    if (d.readOnly) {
      toolRef.current = 'select';
      setToolState('select');
    }
    fitModeRef.current = true;
    initializedRef.current = true;
    setReady(true);
    setHistTick((t) => t + 1);
    requestAnimationFrame(() => {
      measure();
      fitView();
      ensureImage(1);
      ensureImage(2);
      requestDraw();
    });
  }, [note.data, measure, fitView, ensureImage, requestDraw]);

  // 查询失败或切换笔记时重置
  useEffect(() => {
    if (note.isError) {
      initializedRef.current = false;
      setReady(false);
    }
  }, [note.isError]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, []);

  // 离页兜底：把未保存内容用 keepalive 送出
  useEffect(() => {
    const onHide = () => {
      if (!dirtyRef.current || readOnlyRef.current || !noteId) return;
      try {
        fetch(`/api/notes/${noteId}/content`, {
          method: 'PUT',
          headers: { 'content-type': 'application/json', 'x-paper-client': '1' },
          body: JSON.stringify({ rev: revRef.current, content: contentRef.current, annotationCount: countAnnotations(contentRef.current) }),
          credentials: 'same-origin',
          keepalive: true,
        }).catch(() => undefined);
      } catch {
        /* ignore */
      }
    };
    window.addEventListener('pagehide', onHide);
    return () => window.removeEventListener('pagehide', onHide);
  }, [noteId]);

  // ResizeObserver
  useEffect(() => {
    if (!ready) return;
    const stage = stageRef.current;
    if (!stage) return;
    const ro = new ResizeObserver(() => {
      measure();
      if (fitModeRef.current) fitView();
      else requestDraw();
    });
    ro.observe(stage);
    return () => ro.disconnect();
  }, [ready, measure, fitView, requestDraw]);

  // 滚轮缩放
  useEffect(() => {
    if (!ready) return;
    const cv = canvasRef.current;
    if (!cv) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = cv.getBoundingClientRect();
      const sx = e.clientX - rect.left;
      const sy = e.clientY - rect.top;
      const v = viewRef.current;
      const [px, py] = screenToPage(sx, sy);
      const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
      const next = Math.max(0.06, Math.min(12, v.scale * factor));
      v.scale = next;
      const c = Math.cos(v.rot);
      const s = Math.sin(v.rot);
      v.ox = sx - next * (px * c - py * s);
      v.oy = sy - next * (px * s + py * c);
      fitModeRef.current = false;
      requestDraw();
    };
    cv.addEventListener('wheel', onWheel, { passive: false });
    return () => cv.removeEventListener('wheel', onWheel);
  }, [ready, requestDraw]);

  // 全屏状态
  useEffect(() => {
    const onFs = () => setFullscreen(!!document.fullscreenElement);
    document.addEventListener('fullscreenchange', onFs);
    return () => document.removeEventListener('fullscreenchange', onFs);
  }, []);

  // ---- toolbar actions ----
  function setTool(t: Tool) {
    if (readOnlyRef.current) return;
    toolRef.current = t;
    setToolState(t);
    if (t !== 'select') {
      selectedRef.current = null;
      setSelectedId(null);
    }
    requestDraw();
  }
  function setColor(c: string) {
    colorRef.current = c;
    setColorState(c);
  }
  function setWidthIdx(i: number) {
    widthIdxRef.current = i;
    setWidthIdxState(i);
  }

  function zoomBy(factor: number) {
    const { w, h } = sizeRef.current;
    const v = viewRef.current;
    const sx = w / 2;
    const sy = h / 2;
    const [px, py] = screenToPage(sx, sy);
    const next = Math.max(0.06, Math.min(12, v.scale * factor));
    v.scale = next;
    const c = Math.cos(v.rot);
    const s = Math.sin(v.rot);
    v.ox = sx - next * (px * c - py * s);
    v.oy = sy - next * (px * s + py * c);
    fitModeRef.current = false;
    requestDraw();
  }

  function rotateBy(delta: number) {
    const { w, h } = sizeRef.current;
    const cx = w / 2;
    const cy = h / 2;
    const [px, py] = screenToPage(cx, cy);
    const v = viewRef.current;
    v.rot += delta;
    const c = Math.cos(v.rot);
    const s = Math.sin(v.rot);
    v.ox = cx - v.scale * (px * c - py * s);
    v.oy = cy - v.scale * (px * s + py * c);
    fitModeRef.current = false;
    requestDraw();
  }

  function toggleFullscreen() {
    const el = rootRef.current;
    if (!el) return;
    if (document.fullscreenElement) {
      document.exitFullscreen().catch(() => undefined);
    } else {
      el.requestFullscreen().catch(() => undefined);
    }
  }

  function gotoPage(no: number) {
    const total = pagesRef.current.length || 1;
    const n = Math.max(1, Math.min(total, no));
    if (n === pageNoRef.current) return;
    pageNoRef.current = n;
    setPageNoState(n);
    selectedRef.current = null;
    setSelectedId(null);
    draftRef.current = null;
    dragRef.current = null;
    eraseRef.current = null;
    panRef.current = null;
    fitModeRef.current = true;
    ensureImage(n);
    ensureImage(n + 1);
    ensureImage(n - 1);
    requestAnimationFrame(() => {
      fitView();
      requestDraw();
    });
  }

  // ---- pointer / editing ----
  function hitTest(x: number, y: number): Stroke | Shape | null {
    const pc = contentRef.current.pages.find((p) => p.pageNo === pageNoRef.current);
    if (!pc) return null;
    const tol = 6 / viewRef.current.scale;
    for (let i = pc.shapes.length - 1; i >= 0; i--) {
      if (hitShape(pc.shapes[i], x, y, tol)) return pc.shapes[i];
    }
    for (let i = pc.strokes.length - 1; i >= 0; i--) {
      if (hitStroke(pc.strokes[i], x, y, tol)) return pc.strokes[i];
    }
    return null;
  }

  function replaceObject(idToFind: string, next: Stroke | Shape) {
    const pc = contentRef.current.pages.find((p) => p.pageNo === pageNoRef.current);
    if (!pc) return;
    if ('points' in next) {
      const idx = pc.strokes.findIndex((s) => s.id === idToFind);
      if (idx >= 0) pc.strokes[idx] = next as Stroke;
    } else {
      const idx = pc.shapes.findIndex((s) => s.id === idToFind);
      if (idx >= 0) pc.shapes[idx] = next as Shape;
    }
  }

  function eraseAt(x: number, y: number) {
    const pc = contentRef.current.pages.find((p) => p.pageNo === pageNoRef.current);
    const er = eraseRef.current;
    if (!pc || !er) return;
    const tol = 8 / viewRef.current.scale;
    let hitAny = false;
    for (let i = pc.strokes.length - 1; i >= 0; i--) {
      if (hitStroke(pc.strokes[i], x, y, tol)) {
        pc.strokes.splice(i, 1);
        hitAny = true;
      }
    }
    for (let i = pc.shapes.length - 1; i >= 0; i--) {
      if (hitShape(pc.shapes[i], x, y, tol)) {
        pc.shapes.splice(i, 1);
        hitAny = true;
      }
    }
    if (hitAny) {
      if (!er.used) {
        pushHistorySnapshot(er.snap);
        er.used = true;
      }
      er.changed = true;
      requestDraw();
    }
  }

  function localPoint(e: React.PointerEvent): [number, number] {
    const rect = canvasRef.current!.getBoundingClientRect();
    return [e.clientX - rect.left, e.clientY - rect.top];
  }

  function startPan(sx: number, sy: number, e: React.PointerEvent) {
    const v = viewRef.current;
    panRef.current = { sx, sy, ox: v.ox, oy: v.oy };
    try {
      canvasRef.current?.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
  }

  function onPointerDown(e: React.PointerEvent) {
    if (!ready) return;
    if (e.button === 2) return;
    const [sx, sy] = localPoint(e);
    if (e.button === 1 || spaceRef.current) {
      e.preventDefault();
      startPan(sx, sy, e);
      return;
    }
    if (readOnlyRef.current) {
      startPan(sx, sy, e);
      return;
    }
    const [x, y] = screenToPage(sx, sy);
    const t = toolRef.current;
    if (t === 'pen' || t === 'marker') {
      pushHistory();
      const base = WIDTHS[widthIdxRef.current];
      const stroke: Stroke = {
        id: newId('s'),
        color: colorRef.current,
        width: t === 'marker' ? base * 5 : base,
        hl: t === 'marker' ? true : undefined,
        points: [[x, y]],
      };
      draftRef.current = { kind: 'stroke', pageNo: pageNoRef.current, obj: stroke };
      try {
        canvasRef.current?.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      requestDraw();
    } else if (t === 'line' || t === 'circle' || t === 'curve') {
      pushHistory();
      const base = WIDTHS[widthIdxRef.current];
      const sh: Shape = {
        id: newId('h'),
        type: t === 'line' ? 'line' : t === 'circle' ? 'circle' : 'parabola',
        color: colorRef.current,
        width: base,
        x1: x,
        y1: y,
        x2: x,
        y2: y,
      };
      draftRef.current = { kind: 'shape', pageNo: pageNoRef.current, obj: sh };
      try {
        canvasRef.current?.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      requestDraw();
    } else if (t === 'eraser') {
      eraseRef.current = { snap: clone(contentRef.current), used: false, changed: false };
      try {
        canvasRef.current?.setPointerCapture(e.pointerId);
      } catch {
        /* ignore */
      }
      eraseAt(x, y);
    } else if (t === 'select') {
      const hit = hitTest(x, y);
      if (hit) {
        selectedRef.current = hit;
        setSelectedId(hit.id);
        dragRef.current = { start: [x, y], orig: clone(hit), obj: hit, snapped: false, moved: false };
        try {
          canvasRef.current?.setPointerCapture(e.pointerId);
        } catch {
          /* ignore */
        }
        requestDraw();
      } else {
        selectedRef.current = null;
        setSelectedId(null);
        startPan(sx, sy, e);
        requestDraw();
      }
    }
  }

  function onPointerMove(e: React.PointerEvent) {
    if (!ready) return;
    const [sx, sy] = localPoint(e);
    if (panRef.current) {
      const v = viewRef.current;
      v.ox = panRef.current.ox + (sx - panRef.current.sx);
      v.oy = panRef.current.oy + (sy - panRef.current.sy);
      fitModeRef.current = false;
      requestDraw();
      return;
    }
    const [x, y] = screenToPage(sx, sy);
    const dr = draftRef.current;
    if (dr) {
      if (dr.kind === 'stroke') {
        const stroke = dr.obj as Stroke;
        const ne = e.nativeEvent as any;
        const evs: PointerEvent[] = typeof ne.getCoalescedEvents === 'function' ? ne.getCoalescedEvents() : [ne];
        const rect = canvasRef.current!.getBoundingClientRect();
        for (const ev of evs.length ? evs : [ne]) {
          const [px, py] = screenToPage(ev.clientX - rect.left, ev.clientY - rect.top);
          const pts = stroke.points;
          const last = pts[pts.length - 1];
          if (!last || Math.hypot(px - last[0], py - last[1]) >= 1.1) pts.push([px, py]);
        }
      } else {
        const sh = dr.obj as Shape;
        sh.x2 = x;
        sh.y2 = y;
      }
      requestDraw();
      return;
    }
    if (eraseRef.current) {
      eraseAt(x, y);
      return;
    }
    const dg = dragRef.current;
    if (dg) {
      const dx = x - dg.start[0];
      const dy = y - dg.start[1];
      if (Math.hypot(dx, dy) > 0.4) {
        if (!dg.snapped) {
          pushHistory();
          dg.snapped = true;
        }
        const moved: Stroke | Shape =
          'points' in dg.orig ? translateStroke(dg.orig as Stroke, dx, dy) : translateShape(dg.orig as Shape, dx, dy);
        replaceObject(dg.obj.id, moved);
        dg.obj = moved;
        dg.moved = true;
        selectedRef.current = moved;
        requestDraw();
      }
    }
  }

  function onPointerUp(e: React.PointerEvent) {
    try {
      canvasRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (panRef.current) {
      panRef.current = null;
      return;
    }
    const dr = draftRef.current;
    if (dr) {
      draftRef.current = null;
      if (dr.kind === 'stroke') {
        const pg = getPage(dr.pageNo);
        pg.strokes.push(dr.obj as Stroke);
        bumpAndSave();
      } else {
        const sh = dr.obj as Shape;
        const w = Math.abs(sh.x2 - sh.x1);
        const h = Math.abs(sh.y2 - sh.y1);
        if (w < 4 && h < 4) {
          undoRef.current.pop();
          setHistTick((t) => t + 1);
        } else {
          const pg = getPage(dr.pageNo);
          pg.shapes.push(sh);
          bumpAndSave();
        }
      }
      requestDraw();
    }
    if (eraseRef.current) {
      const er = eraseRef.current;
      eraseRef.current = null;
      if (er.changed) bumpAndSave();
      requestDraw();
    }
    const dg = dragRef.current;
    if (dg) {
      dragRef.current = null;
      if (dg.moved) bumpAndSave();
      requestDraw();
    }
  }

  function deleteSelected() {
    const sel = selectedRef.current;
    if (!sel || readOnlyRef.current) return;
    pushHistory();
    const pc = getPage(pageNoRef.current);
    if ('points' in sel) pc.strokes = pc.strokes.filter((s) => s.id !== sel.id);
    else pc.shapes = pc.shapes.filter((s) => s.id !== sel.id);
    selectedRef.current = null;
    setSelectedId(null);
    bumpAndSave();
    requestDraw();
  }

  function nudgeSelected(dx: number, dy: number) {
    const sel = selectedRef.current;
    if (!sel || readOnlyRef.current) return;
    pushHistory();
    const moved: Stroke | Shape = 'points' in sel ? translateStroke(sel as Stroke, dx, dy) : translateShape(sel as Shape, dx, dy);
    replaceObject(sel.id, moved);
    selectedRef.current = moved;
    bumpAndSave();
    requestDraw();
  }

  // 键盘快捷键
  useEffect(() => {
    if (!ready) return;
    const isTyping = (t: EventTarget | null) => {
      const el = t as HTMLElement | null;
      if (!el) return false;
      const tag = el.tagName;
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || el.isContentEditable;
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (isTyping(e.target)) return;
      const k = e.key;
      if (k === ' ') {
        spaceRef.current = true;
        e.preventDefault();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 'y') {
        e.preventDefault();
        redo();
        return;
      }
      if ((e.ctrlKey || e.metaKey) && k.toLowerCase() === 's') {
        e.preventDefault();
        void flushSave();
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const lower = k.toLowerCase();
      if (lower === 'f') {
        e.preventDefault();
        toggleFullscreen();
      } else if (lower === '0') {
        e.preventDefault();
        fitView();
      } else if (lower === 'r') {
        e.preventDefault();
        rotateBy(e.shiftKey ? -Math.PI / 12 : Math.PI / 12);
      } else if (k === 'Delete' || k === 'Backspace') {
        if (selectedRef.current) {
          e.preventDefault();
          deleteSelected();
        }
      } else if (k === 'Escape') {
        selectedRef.current = null;
        setSelectedId(null);
        requestDraw();
      } else if (k === 'PageDown') {
        e.preventDefault();
        gotoPage(pageNoRef.current + 1);
      } else if (k === 'PageUp') {
        e.preventDefault();
        gotoPage(pageNoRef.current - 1);
      } else if (k.startsWith('Arrow') && selectedRef.current) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        if (k === 'ArrowLeft') nudgeSelected(-step, 0);
        if (k === 'ArrowRight') nudgeSelected(step, 0);
        if (k === 'ArrowUp') nudgeSelected(0, -step);
        if (k === 'ArrowDown') nudgeSelected(0, step);
      } else if (TOOL_KEYS[lower] && !readOnlyRef.current) {
        setTool(TOOL_KEYS[lower]);
      }
    };
    const onKeyUp = (e: KeyboardEvent) => {
      if (e.key === ' ') spaceRef.current = false;
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
    };
  }, [ready, flushSave, fitView, requestDraw]);

  // ---- note meta actions ----
  async function saveMeta() {
    const title = metaDraft.title.trim();
    if (!title) {
      toast('err', '笔记名称不能为空');
      return;
    }
    try {
      await api(`/api/notes/${id}`, { method: 'PATCH', body: { title, visibility: metaDraft.visibility } });
      setMeta({ title, visibility: metaDraft.visibility });
      const base = noteRef.current;
      if (base) noteRef.current = { ...base, title, visibility: metaDraft.visibility };
      qc.setQueryData(['note', id], (old: any) => (old ? { ...old, title, visibility: metaDraft.visibility } : old));
      qc.invalidateQueries({ queryKey: ['docs'] });
      qc.invalidateQueries({ queryKey: ['paper'] });
      setMetaOpen(false);
      toast('ok', '笔记信息已保存');
    } catch (e) {
      toast('err', (e as ApiError).message || '保存失败');
    }
  }

  async function saveAsNew() {
    const title = metaDraft.title.trim();
    if (!title) {
      toast('err', '请填写新笔记名称');
      return;
    }
    setCopying(true);
    try {
      await flushSave();
      const r = await api<{ id: string }>(`/api/notes/${id}/copy`, { body: { title, visibility: metaDraft.visibility } });
      toast('ok', '已另存为新笔记');
      qc.invalidateQueries({ queryKey: ['docs'] });
      qc.invalidateQueries({ queryKey: ['paper'] });
      setMetaOpen(false);
      nav(`/notes/${r.id}`);
    } catch (e) {
      toast('err', (e as ApiError).message || '另存失败');
    } finally {
      setCopying(false);
    }
  }

  async function copyFromReadOnly() {
    setCopying(true);
    try {
      const r = await api<{ id: string }>(`/api/notes/${id}/copy`, {
        body: { title: `${meta.title}（我的副本）`, visibility: 'public' },
      });
      toast('ok', '已基于此笔记新建我的笔记');
      qc.invalidateQueries({ queryKey: ['docs'] });
      qc.invalidateQueries({ queryKey: ['paper'] });
      nav(`/notes/${r.id}`);
    } catch (e) {
      toast('err', (e as ApiError).message || '新建失败');
    } finally {
      setCopying(false);
    }
  }

  // ---- render ----
  const err = note.error as ApiError | null;

  if (note.isLoading) {
    return (
      <Shell crumb={<><Link to="/">工作台</Link> / <b>讲评</b></>}>
        <Spinner label="正在加载笔记…" />
      </Shell>
    );
  }

  if (!note.data) {
    return (
      <Shell crumb={<><Link to="/">工作台</Link> / <b>讲评</b></>}>
        <div className="wrap-page">
          <div className="empty" style={{ paddingTop: 90 }}>
            <b>{err?.status === 410 ? '这份笔记已被删除' : err?.status === 403 ? '无权查看这份笔记' : '笔记不存在'}</b>
            <span>{err?.message || '可能已被归属者删除或设为仅自己可见'}</span>
            <div className="mt16">
              <Link to="/" className="btn">返回工作台</Link>
            </div>
          </div>
        </div>
      </Shell>
    );
  }

  const annCount = countAnnotations(content);
  const canUndo = undoRef.current.length > 0;
  const canRedo = redoRef.current.length > 0;
  void histTick;
  const showPalette = !readOnly && ['pen', 'marker', 'line', 'circle', 'curve'].includes(tool);

  const tools: { key: Tool; icon: string; title: string }[] = [
    { key: 'pen', icon: 'pen', title: '画笔 (P)' },
    { key: 'marker', icon: 'marker', title: '高亮 (M)' },
    { key: 'line', icon: 'line', title: '直线 (L)' },
    { key: 'circle', icon: 'circle', title: '圆 / 椭圆 (C)' },
    { key: 'curve', icon: 'curve', title: '抛物线 (Q)' },
    { key: 'eraser', icon: 'eraser', title: '橡皮 · 只擦批注 (E)' },
    { key: 'select', icon: 'select', title: '选择 / 拖动 (S)' },
  ];

  const saveChip = readOnly ? (
    <span className="savechip"><Icon name="lock" size={12} /> 只读 · 不会保存</span>
  ) : saveStatus === 'error' ? (
    <span className="savechip error" title="点击重试保存" onClick={() => { dirtyRef.current = true; void doSave(); }}>
      <Icon name="warn" size={12} /> 保存失败 · 点击重试
    </span>
  ) : saveStatus === 'saving' ? (
    <span className="savechip saving">保存中…</span>
  ) : saveStatus === 'dirty' ? (
    <span className="savechip">待保存…</span>
  ) : (
    <span className="savechip saved">
      <Icon name="check" size={12} /> 已保存{savedAt ? ` · ${fmtTime(savedAt)}` : ''}
    </span>
  );

  return (
    <Shell
      crumb={
        <>
          <Link to="/">工作台</Link>
          {' / '}
          <Link to={`/papers/${note.data.paperId}`} style={{ maxWidth: 260, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
            {note.data.paperTitle}
          </Link>
          {' / '}
          <b style={{ maxWidth: 220, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{meta.title}</b>
        </>
      }
    >
      <div className="review" ref={rootRef}>
        <div className="rv-top">
          <Link to={`/papers/${note.data.paperId}`} className="icon-btn" title="返回试卷">
            <Icon name="back" size={16} />
          </Link>
          <div className="rv-title">
            <b>{meta.title}</b>
            <span>
              {mine ? `我的笔记 · ${meta.visibility === 'public' ? '其他人可见' : '仅自己可见'} · 变更后 1.8 秒自动保存` : `他人 · ${ownerName} · 只读 · 可以翻页、缩放、全屏，但不能批注也不会保存`}
              {' · '}批注 {annCount} 处
            </span>
          </div>
          {saveChip}
          {mine ? (
            <button
              className="btn sm"
              onClick={() => {
                setMetaDraft({ title: meta.title, visibility: meta.visibility });
                setMetaOpen(true);
              }}
            >
              <Icon name="save" size={13} /> 保存 / 改可见性
            </button>
          ) : (
            <button className="btn sm primary" disabled={copying} onClick={copyFromReadOnly}>
              基于此新建我的笔记
            </button>
          )}
          <button className="icon-btn" title="全屏 (F)" onClick={toggleFullscreen}>
            <Icon name="fullscreen" size={16} />
          </button>
        </div>

        <div className="rv-body">
          <div className={`rv-stage tool-${tool}`} ref={stageRef}>
            <canvas
              ref={canvasRef}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={onPointerUp}
              onPointerCancel={onPointerUp}
              onContextMenu={(e) => e.preventDefault()}
            />

            {!readOnly ? (
              <div className="rv-tools">
                {tools.map((t) => (
                  <button key={t.key} className={`tool-btn ${tool === t.key ? 'on' : ''}`} title={t.title} onClick={() => setTool(t.key)}>
                    <Icon name={t.icon} size={18} />
                  </button>
                ))}
                <div className="tool-sep" />
                <button className="tool-btn" title="撤销 (Ctrl+Z)" disabled={!canUndo} onClick={undo} style={{ opacity: canUndo ? 1 : 0.35 }}>
                  <Icon name="undo" size={18} />
                </button>
                <button className="tool-btn" title="重做 (Ctrl+Shift+Z)" disabled={!canRedo} onClick={redo} style={{ opacity: canRedo ? 1 : 0.35 }}>
                  <Icon name="redo" size={18} />
                </button>
              </div>
            ) : null}

            {showPalette ? (
              <div className="rv-palette">
                {COLORS.map((c) => (
                  <button key={c} className={`swatch ${color === c ? 'on' : ''}`} style={{ background: c }} title={c} onClick={() => setColor(c)} />
                ))}
                <div className="tool-sep" />
                {WIDTHS.map((w, i) => (
                  <button
                    key={w}
                    className={`swatch ${widthIdx === i ? 'on' : ''}`}
                    title={`粗细 ${i + 1}`}
                    onClick={() => setWidthIdx(i)}
                    style={{ background: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}
                  >
                    <span style={{ width: 14, height: i + 1.5, borderRadius: 3, background: '#1c1b18', display: 'block' }} />
                  </button>
                ))}
              </div>
            ) : null}

            <div className="rv-side">
              <button className="rv-chip" title="缩小" onClick={() => zoomBy(1 / 1.25)}>
                <Icon name="zoomout" size={15} />
              </button>
              <button className="rv-chip" title="放大" onClick={() => zoomBy(1.25)}>
                <Icon name="zoomin" size={15} />
              </button>
              <button className="rv-chip" title="适应窗口 (0)" onClick={fitView}>
                <Icon name="fit" size={15} /> 适应
              </button>
              <button className="rv-chip" title="逆时针旋转 15° (Shift+R)" onClick={() => rotateBy(-Math.PI / 12)}>
                <Icon name="rotate" size={15} />
              </button>
              <button className="rv-chip" title="顺时针旋转 15° (R)" onClick={() => rotateBy(Math.PI / 12)}>
                <Icon name="rotate" size={15} />
              </button>
            </div>

            {offline ? (
              <div className="rv-banner offline">
                <Icon name="warn" size={15} />
                <span>当前网络不可用，正在显示本机缓存的笔记；恢复网络后请重试保存。</span>
              </div>
            ) : readOnly ? (
              <div className="rv-banner">
                <Icon name="lock" size={14} />
                <span>
                  只读 · 你正在查看 <b>{ownerName}</b> 的笔记。可以翻页、缩放、全屏，但不能批注，也不会保存。
                </span>
                <button className="btn xs primary" disabled={copying} onClick={copyFromReadOnly}>
                  基于此笔记新建我的笔记
                </button>
              </div>
            ) : null}

            {selectedId ? (
              <div className="rv-banner" style={{ top: 'auto', bottom: 70 }}>
                <Icon name="select" size={13} />
                <span>已选中批注：拖动移动 · 方向键微调 · Delete 删除</span>
                <button className="btn xs danger" onClick={deleteSelected}>
                  删除
                </button>
              </div>
            ) : null}

            <div className="rv-pager">
              <button className="icon-btn" title="上一页 (PageUp)" disabled={pageNo <= 1} onClick={() => gotoPage(pageNo - 1)}>
                <Icon name="left" size={15} />
              </button>
              <span>
                第 {pageNo} / {pageCount} 页
              </span>
              <button className="icon-btn" title="下一页 (PageDown)" disabled={pageNo >= pageCount} onClick={() => gotoPage(pageNo + 1)}>
                <Icon name="right" size={15} />
              </button>
            </div>
          </div>
        </div>
      </div>

      <Modal
        open={metaOpen}
        title="保存笔记"
        onClose={() => setMetaOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => setMetaOpen(false)}>
              取消
            </button>
            <button className="btn" disabled={copying} onClick={saveAsNew}>
              另存为新笔记
            </button>
            <button className="btn primary" onClick={saveMeta}>
              保存到当前笔记
            </button>
          </>
        }
      >
        <div className="field">
          <label>
            <b>笔记名称</b>
            <span className="req">必填</span>
          </label>
          <input className="input" autoFocus maxLength={200} value={metaDraft.title} onChange={(e) => setMetaDraft({ ...metaDraft, title: e.target.value })} />
        </div>
        <div className="field">
          <label>
            <b>谁能看到这份笔记</b>
            <span className="req">必选</span>
          </label>
          <div className="col" style={{ gap: 8 }}>
            <label className="checkline">
              <input type="radio" checked={metaDraft.visibility === 'public'} onChange={() => setMetaDraft({ ...metaDraft, visibility: 'public' })} />
              其他人可见（可被查看、可被基于新建，但不能修改你的笔迹）
            </label>
            <label className="checkline">
              <input type="radio" checked={metaDraft.visibility === 'private'} onChange={() => setMetaDraft({ ...metaDraft, visibility: 'private' })} />
              仅自己可见（他人存档树不出现，也无法基于它新建）
            </label>
          </div>
        </div>
        <div className="callout">
          「另存为新笔记」会连同当前笔迹一起复制为新笔记，归属你本人；与原笔记不再有任何关联（不联动、不回写、不记录来源）。一份试卷下的多份笔记各自独立设置可见性，不随试卷联动。
        </div>
        <div className="hint mt8">快捷键：S 选择 · P 画笔 · M 高亮 · E 橡皮 · F 全屏 · 0 适应窗口 · R / Shift+R 旋转 15° · PageUp/PageDown 翻页 · Ctrl+Z 撤销</div>
      </Modal>
    </Shell>
  );
}
