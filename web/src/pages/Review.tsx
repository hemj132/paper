import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, NoteContent, NoteDetail, PageContent, PaperPage, Shape, Stroke, fmtTime, newId } from '../api';
import { Shell } from '../components/Shell';
import { Icon, Modal, Spinner } from '../components/ui';
import { cacheGet, cacheSet } from '../lib/cache';
import {
  countAnnotations,
  distToObj,
  drawPageAnnotations,
  drawShape,
  drawStroke,
  isNewParabola,
  isNewParabolaObj,
  isShape,
  isStroke,
  objBounds,
  transformObj,
  type Obj,
} from '../lib/draw';

type Tool = 'select' | 'pan' | 'pen' | 'hl' | 'line' | 'circle' | 'parabola' | 'eraser' | 'pick';
type SaveStatus = 'saved' | 'saving' | 'dirty' | 'error';
type Sel = { i: number; id: string } | null;
type Mode = 'draw' | 'shape' | 'erase' | 'drag' | 'pan' | 'pinch' | null;
type DockSide = 'bottom' | 'left' | 'right';
type PopKind = 'err' | 'more' | 'keys' | null;
type Draft = { i: number; kind: 'stroke' | 'shape'; obj: Obj; meta?: any };
type DragInfo = { i: number; kind: string; obj: Obj; orig: Obj; cx: number; cy: number; sx: number; sy: number; d0: number; a0: number; changed: boolean };
type Bounds = { x: number; y: number; w: number; h: number };

const COLORS = ['#e03131', '#1971c2', '#212529', '#2f9e44', '#f08c00', '#9c36b5'];
const HL_DEFAULT = '#ffd43b';
const WIDTHS = [2, 4, 7];
const WIDTH_DOTS = [9, 14, 20];
const ERASE_R = [13, 20, 30];
const DIR_ROT = [0, Math.PI, -Math.PI / 2, Math.PI / 2];
const DIR_LABELS = ['上', '下', '左', '右'];
const DOCK_LABEL: Record<DockSide, string> = { bottom: '底部', left: '左侧', right: '右侧' };
const DOCK_SHORT: Record<DockSide, string> = { bottom: '下', left: '左', right: '右' };

const TOOLS: { k: Tool; label: string; tip: string }[] = [
  { k: 'select', label: '选择', tip: '选择 / 调整图形（S）' },
  { k: 'pan', label: '浏览', tip: '单指拖动浏览试卷（V）' },
  { k: 'pen', label: '画笔', tip: '画笔（B）' },
  { k: 'hl', label: '高亮', tip: '半透明高亮笔（H）' },
  { k: 'line', label: '直线', tip: '拖动画直线（L）' },
  { k: 'circle', label: '圆', tip: '从圆心向外拖动画圆（C）' },
  { k: 'parabola', label: '抛物线', tip: '点一下放置，或从顶点向开口方向拖（P）' },
  { k: 'eraser', label: '橡皮', tip: '只擦批注，不动试卷（E）' },
  { k: 'pick', label: '选题', tip: '框选题目加入错题集（Q）' },
];

const KEY_ROWS: [string, string][] = [
  ['单指 / 鼠标左键', '书写、画图形、拖动选中图形'],
  ['双指 / Ctrl+滚轮', '缩放试卷，两指中点为锚'],
  ['浏览工具（V）', '单指拖动浏览试卷；空白处拖动也能平移'],
  ['S', '选择工具：点图形选中，拖动平移'],
  ['B / H / L / C / P / E / Q', '画笔 / 高亮 / 直线 / 圆 / 抛物线 / 橡皮 / 选题'],
  ['R / Shift+R', '选中图形右旋 / 左旋 15°'],
  ['方向键', '微调 1px（Shift 为 10px）'],
  ['Delete', '删除选中图形'],
  ['Ctrl+Z / Ctrl+Shift+Z', '撤销 / 重做'],
  ['Ctrl+S', '立即保存（平时 1.8 秒自动保存）'],
  ['0 / + / −', '适应窗口 / 放大 / 缩小'],
  ['PageUp / PageDown', '上一页 / 下一页'],
  ['F / Esc', '进入 / 退出全屏评讲（全屏时工具条自动靠左）'],
  ['D', '工具条位置：底部 / 左侧 / 右侧 循环切换'],
];

const ICONS: Record<string, React.ReactNode> = {
  brand: (
    <>
      <path d="M5 4h14v16H5z" />
      <path d="M9 9h6M9 13h4" />
    </>
  ),
  select: <path d="M5 3l14 8-6.2 1.6L10 20 5 3z" />,
  pan: (
    <>
      <path d="M12 3v18M3 12h18" />
      <path d="M12 3l-3 3M12 3l3 3M12 21l-3-3M12 21l3-3M3 12l3-3M3 12l3 3M21 12l-3-3M21 12l-3 3" />
    </>
  ),
  pen: (
    <>
      <path d="M4 20l1-4L16 5a2.1 2.1 0 0 1 3 3L8 19l-4 1z" />
      <path d="M14.5 7.5l3 3" />
    </>
  ),
  hl: (
    <>
      <path d="M9 3h7l1 5H8l1-5z" />
      <path d="M8 8h9l-1 6H9L8 8z" />
      <path d="M12.5 14v5M9.5 19h6" />
    </>
  ),
  line: (
    <>
      <path d="M4.5 19.5 19.5 4.5" />
      <circle cx="4.5" cy="19.5" r="1.6" />
      <circle cx="19.5" cy="4.5" r="1.6" />
    </>
  ),
  circle: <circle cx="12" cy="12" r="8" />,
  parabola: (
    <>
      <path d="M4 5c2 9 5 13 8 13s6-4 8-13" />
      <path d="M12 18v-6" />
    </>
  ),
  eraser: (
    <>
      <path d="M8 20h12" />
      <path d="M5 15l8-8 6 6-6 6H8l-3-3z" />
      <path d="M10 10l6 6" />
    </>
  ),
  pick: (
    <>
      <path d="M4 8V4h4M12 4h4M20 8V4M20 12v4M20 20h-4M12 20H8M4 16v4M4 12V8" />
      <path d="M9 12h6" />
    </>
  ),
  undo: (
    <>
      <path d="M9 7 4 12l5 5" />
      <path d="M4 12h10a5 5 0 0 1 0 10h-3" />
    </>
  ),
  redo: (
    <>
      <path d="M15 7l5 5-5 5" />
      <path d="M20 12H10a5 5 0 0 0 0 10h3" />
    </>
  ),
  trash: (
    <>
      <path d="M5 7h14" />
      <path d="M9 7V4h6v3" />
      <path d="M7 7l1 13h8l1-13" />
    </>
  ),
  prev: <path d="M15 5l-7 7 7 7" />,
  next: <path d="M9 5l7 7-7 7" />,
  minus: <path d="M5 12h14" />,
  plus: <path d="M12 5v14M5 12h14" />,
  fullscreen: <path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" />,
  grip: <path d="M9 6h.01M9 12h.01M9 18h.01M15 6h.01M15 12h.01M15 18h.01" />,
  dockL: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M9 4v16" />
      <path d="M12 9h6M12 13h4" />
    </>
  ),
  dockB: (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <path d="M3 15h18" />
      <path d="M6 10h4M6 13h6" />
    </>
  ),
  book: (
    <>
      <rect x="4" y="3" width="16" height="18" rx="2" />
      <path d="M8 8h8M8 12h8M8 16h5" />
    </>
  ),
  more: <path d="M6 12h.01M12 12h.01M18 12h.01" />,
  save: (
    <>
      <path d="M5 4h11l3 3v13H5z" />
      <path d="M8 4v5h7V4M8 20v-6h8v6" />
    </>
  ),
  keys: (
    <>
      <rect x="2" y="6" width="20" height="12" rx="2" />
      <path d="M6 10h.01M10 10h.01M14 10h.01M18 10h.01M6 14h12" />
    </>
  ),
  reset: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 4v5h5" />
    </>
  ),
  copy: (
    <>
      <rect x="9" y="9" width="11" height="11" rx="2" />
      <path d="M5 15V5h10" />
    </>
  ),
  close: <path d="M6 6l12 12M18 6L6 18" />,
  rotL: (
    <>
      <path d="M3 12a9 9 0 1 0 3-6.7" />
      <path d="M3 4v5h5" />
    </>
  ),
  rotR: (
    <>
      <path d="M21 12a9 9 0 1 1-3-6.7" />
      <path d="M21 4v5h-5" />
    </>
  ),
  home: <path d="M4 11l8-7 8 7v9h-5v-6H9v6H4z" />,
  back: <path d="M15 5l-7 7 7 7" />,
};

function RvIcon({ k }: { k: string }): React.ReactElement {
  return (
    <svg className="rv-ico" viewBox="0 0 24 24">
      {ICONS[k] || null}
    </svg>
  );
}

function clamp(v: number, a: number, b: number): number {
  return Math.min(b, Math.max(a, v));
}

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

function nextErrNo(content: NoteContent): number {
  let n = 0;
  for (const pg of content.pages || []) {
    for (const sh of pg.shapes || []) {
      if (sh.type === 'rect' && typeof sh.no === 'number') n = Math.max(n, sh.no);
    }
  }
  return n + 1;
}

function dirIndex(rot: number): number {
  let best = 0;
  let bd = Infinity;
  DIR_ROT.forEach((v, i) => {
    const d = Math.abs(Math.atan2(Math.sin(rot - v), Math.cos(rot - v)));
    if (d < bd) {
      bd = d;
      best = i;
    }
  });
  return best;
}

function typeLabel(o: Obj): string {
  if (isStroke(o)) return o.hl ? '高亮' : '笔迹';
  if (o.type === 'line') return '直线';
  if (o.type === 'circle') return '圆';
  if (o.type === 'parabola') return '抛物线';
  if (o.type === 'rect') return '错题框';
  return '批注';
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

  /* ---------------- refs ---------------- */
  const rootRef = useRef<HTMLDivElement>(null);
  const stageRef = useRef<HTMLElement>(null);
  const sizerRef = useRef<HTMLDivElement>(null);
  const pagesElRef = useRef<HTMLDivElement>(null);
  const ovRef = useRef<HTMLCanvasElement>(null);
  const octxRef = useRef<CanvasRenderingContext2D | null>(null);
  const pgElsRef = useRef<Array<HTMLDivElement | null>>([]);
  const inkRefs = useRef<Array<HTMLCanvasElement | null>>([]);
  const dockElRef = useRef<HTMLDivElement>(null);
  const gripRef = useRef<HTMLButtonElement>(null);

  const pagesRef = useRef<PaperPage[]>([]);
  const contentRef = useRef<NoteContent>({ version: 1, pages: [] });
  const zoomRef = useRef(1);
  const inkKRef = useRef<number[]>([]);
  const selRef = useRef<Sel>(null);
  const toolRef = useRef<Tool>('pen');
  const colorRef = useRef(COLORS[0]);
  const hlColorRef = useRef(HL_DEFAULT);
  const wIdxRef = useRef(1);
  const eraseLvRef = useRef(1);
  const pageRef = useRef(0);
  const dockRef = useRef<DockSide>('bottom');
  const dockAutoRef = useRef(true);
  const ptrsRef = useRef<Map<number, { x: number; y: number }>>(new Map());
  const modeRef = useRef<Mode>(null);
  const draftRef = useRef<Draft | null>(null);
  const dragRef = useRef<DragInfo | null>(null);
  const panRef = useRef<{ x: number; y: number; sl: number; st: number } | null>(null);
  const pinchRef = useRef<{ d0: number; z0: number; mx: number; my: number; sl: number; st: number } | null>(null);
  const curIRef = useRef(0);
  const suppressedRef = useRef(false);
  const lastPtrRef = useRef<{ x: number; y: number } | null>(null);
  const handlesRef = useRef<Array<{ k: string; x: number; y: number }>>([]);
  const gestureSnapRef = useRef<NoteContent | null>(null);
  const gestureErasedRef = useRef(false);
  const pageLockRef = useRef(0);
  const undoRef = useRef<NoteContent[]>([]);
  const redoRef = useRef<NoteContent[]>([]);
  const revRef = useRef(1);
  const noteRef = useRef<(NoteDetail & { offline?: boolean }) | null>(null);
  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const timerRef = useRef<number | null>(null);
  const readOnlyRef = useRef(false);
  const initIdRef = useRef('');
  const initializedRef = useRef(false);
  const fsRef = useRef(false);
  const gDragRef = useRef<{ dx: number; dy: number } | null>(null);
  const clearArmedAtRef = useRef(0);

  /* ---------------- state ---------------- */
  const [ready, setReady] = useState(false);
  const [content, setContent] = useState<NoteContent>({ version: 1, pages: [] });
  const [tool, setToolState] = useState<Tool>('pen');
  const [color, setColorState] = useState(COLORS[0]);
  const [hlColor, setHlColorState] = useState(HL_DEFAULT);
  const [wIdx, setWIdxState] = useState(1);
  const [eraseLv, setEraseLvState] = useState(1);
  const [zoom, setZoomState] = useState(1);
  const [pageNo, setPageNo] = useState(1);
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
  const [dock, setDockState] = useState<DockSide>('bottom');
  const [dockPos, setDockPos] = useState<{ left: number; top: number } | null>(null);
  const [pop, setPop] = useState<PopKind>(null);
  const [hintOpen, setHintOpen] = useState(true);
  const [clearArmed, setClearArmed] = useState(false);
  const [copying, setCopying] = useState(false);
  const [rvToast, setRvToast] = useState('');
  const rvToastTimer = useRef<number | null>(null);

  const noteId = note.data?.id || '';
  const ownerName = note.data?.owner?.name || '';
  const mine = !!note.data?.mine;

  // 页面内单条提示（替换式，出现时自动收起操作引导，贴近原型体验）
  const showToast = useCallback((msg: string) => {
    setHintOpen(false);
    setRvToast(msg);
    if (rvToastTimer.current) window.clearTimeout(rvToastTimer.current);
    rvToastTimer.current = window.setTimeout(() => setRvToast(''), 1900);
  }, []);

  /* ---------------- 基础辅助（读取 ref，首次渲染的闭包也可安全复用） ---------------- */
  function pageDim(i: number): { w: number; h: number } {
    const p = pagesRef.current[i];
    return { w: p?.width || 1000, h: p?.height || 1414 };
  }

  function getPageC(i: number): PageContent {
    const c = contentRef.current;
    let pg = c.pages[i];
    if (!pg) {
      pg = { pageNo: i + 1, strokes: [], shapes: [], texts: [] };
      c.pages[i] = pg;
    }
    return pg;
  }

  function findObj(sel: Sel): Obj | null {
    if (!sel) return null;
    const pc = contentRef.current.pages[sel.i];
    if (!pc) return null;
    return pc.strokes.find((s) => s.id === sel.id) || pc.shapes.find((s) => s.id === sel.id) || null;
  }

  function syncContent(): void {
    setContent(clone(contentRef.current));
  }

  function replaceInPage(pc: PageContent, next: Obj): void {
    if (isStroke(next)) {
      const idx = pc.strokes.findIndex((s) => s.id === next.id);
      if (idx >= 0) pc.strokes[idx] = next;
    } else {
      const idx = pc.shapes.findIndex((s) => s.id === next.id);
      if (idx >= 0) pc.shapes[idx] = next;
    }
  }

  function handleDefs(o: Obj, b: Bounds): Array<{ k: string; x: number; y: number }> {
    const x0 = b.x;
    const y0 = b.y;
    const x1 = b.x + b.w;
    const y1 = b.y + b.h;
    if (isShape(o) && o.type === 'line') {
      return [
        { k: 'p1', x: o.x1, y: o.y1 },
        { k: 'p2', x: o.x2, y: o.y2 },
      ];
    }
    if (isShape(o) && o.type === 'rect') {
      const rx = o.x ?? 0;
      const ry = o.y ?? 0;
      const rw = o.w ?? 0;
      const rh = o.h ?? 0;
      return [
        { k: 'r0', x: rx, y: ry },
        { k: 'r1', x: rx + rw, y: ry },
        { k: 'r2', x: rx + rw, y: ry + rh },
        { k: 'r3', x: rx, y: ry + rh },
      ];
    }
    const l = [
      { k: 'nw', x: x0, y: y0 },
      { k: 'ne', x: x1, y: y0 },
      { k: 'se', x: x1, y: y1 },
      { k: 'sw', x: x0, y: y1 },
    ];
    const circle = isShape(o) && o.type === 'circle';
    const legacyPara = isShape(o) && o.type === 'parabola' && !isNewParabola(o);
    if (!circle && !legacyPara) l.push({ k: 'rot', x: (x0 + x1) / 2, y: y0 });
    return l;
  }

  /* ---------------- 渲染：覆盖层（选中框 / 手柄 / 橡皮光标） ---------------- */
  const drawOv = useCallback(() => {
    const stage = stageRef.current;
    const octx = octxRef.current;
    if (!stage || !octx) return;
    const r = stage.getBoundingClientRect();
    octx.clearRect(0, 0, r.width, r.height);
    handlesRef.current = [];
    const sel = selRef.current;
    const o = sel ? findObj(sel) : null;
    if (o && sel && toolRef.current === 'select') {
      const pgEl = pgElsRef.current[sel.i];
      if (pgEl) {
        const b = objBounds(o);
        const pr = pgEl.getBoundingClientRect();
        const z = zoomRef.current;
        const pad = 9;
        const X = (x: number) => pr.left - r.left + x * z;
        const Y = (y: number) => pr.top - r.top + y * z;
        const x0 = X(b.x) - pad;
        const y0 = Y(b.y) - pad;
        const x1 = X(b.x + b.w) + pad;
        const y1 = Y(b.y + b.h) + pad;
        octx.save();
        octx.strokeStyle = '#2563EB';
        octx.lineWidth = 1.6;
        octx.setLineDash([6, 4]);
        octx.strokeRect(x0, y0, x1 - x0, y1 - y0);
        octx.setLineDash([]);
        for (const d of handleDefs(o, b)) {
          const hx = X(d.x);
          const hy = d.k === 'rot' ? y0 - 38 : Y(d.y);
          if (d.k === 'rot') {
            octx.beginPath();
            octx.moveTo((x0 + x1) / 2, y0);
            octx.lineTo(hx, hy);
            octx.stroke();
            octx.beginPath();
            octx.arc(hx, hy, 13, 0, 6.3);
            octx.fillStyle = '#f08c00';
            octx.fill();
            octx.lineWidth = 2.5;
            octx.strokeStyle = '#fff';
            octx.stroke();
          } else {
            octx.beginPath();
            octx.arc(hx, hy, 11, 0, 6.3);
            octx.fillStyle = '#fff';
            octx.fill();
            octx.lineWidth = 2.5;
            octx.strokeStyle = '#2563EB';
            octx.stroke();
          }
          handlesRef.current.push({ k: d.k, x: hx + r.left, y: hy + r.top });
        }
        octx.restore();
      }
    }
    if (toolRef.current === 'eraser' && lastPtrRef.current) {
      const rad = ERASE_R[eraseLvRef.current - 1];
      octx.save();
      octx.beginPath();
      octx.arc(lastPtrRef.current.x - r.left, lastPtrRef.current.y - r.top, rad, 0, 6.3);
      octx.fillStyle = 'rgba(255,255,255,.55)';
      octx.fill();
      octx.lineWidth = 1.6;
      octx.strokeStyle = '#1C1B18';
      octx.stroke();
      octx.restore();
    }
  }, []);

  const sizeOv = useCallback(() => {
    const stage = stageRef.current;
    const ov = ovRef.current;
    if (!stage || !ov) return;
    const r = stage.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    ov.style.left = `${r.left}px`;
    ov.style.top = `${r.top}px`;
    ov.style.width = `${r.width}px`;
    ov.style.height = `${r.height}px`;
    ov.width = Math.max(1, Math.round(r.width * dpr));
    ov.height = Math.max(1, Math.round(r.height * dpr));
    const octx = ov.getContext('2d');
    octxRef.current = octx;
    if (octx) octx.setTransform(dpr, 0, 0, dpr, 0, 0);
    drawOv();
  }, [drawOv]);

  /* ---------------- 渲染：每页笔迹画布 ---------------- */
  const renderInk = useCallback((i: number, draft?: Draft | null) => {
    const cv = inkRefs.current[i];
    if (!cv) return;
    const ctx = cv.getContext('2d');
    if (!ctx) return;
    const k = inkKRef.current[i] || 1;
    const { w: W, h: H } = pageDim(i);
    const cw = Math.max(1, Math.round(W * k));
    const ch = Math.max(1, Math.round(H * k));
    if (cv.width !== cw || cv.height !== ch) {
      cv.width = cw;
      cv.height = ch;
    }
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, cw, ch);
    ctx.setTransform(k, 0, 0, k, 0, 0);
    const pc = contentRef.current.pages[i];
    drawPageAnnotations(ctx, pc);
    if (draft && draft.i === i) {
      if (draft.kind === 'stroke') drawStroke(ctx, draft.obj as Stroke);
      else drawShape(ctx, draft.obj as Shape);
    }
  }, []);

  const renderAllInk = useCallback(() => {
    for (let i = 0; i < pagesRef.current.length; i++) renderInk(i);
  }, [renderInk]);

  /* ---------------- 页码 / 缩放 ---------------- */
  const updatePage = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const r = stage.getBoundingClientRect();
    const mid = r.top + r.height * 0.42;
    let best = 0;
    let bd = Infinity;
    pgElsRef.current.forEach((el, i) => {
      if (!el) return;
      const p = el.getBoundingClientRect();
      const d = Math.abs((p.top + p.bottom) / 2 - mid);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    if (Date.now() < pageLockRef.current) return;
    pageRef.current = best;
    setPageNo(best + 1);
  }, []);

  const applyZoom = useCallback(
    (light = false) => {
      const z = zoomRef.current;
      const pagesEl = pagesElRef.current;
      const sizer = sizerRef.current;
      if (!pagesEl || !sizer) return;
      pagesEl.style.transform = `scale(${z})`;
      const maxW = Math.max(...pagesRef.current.map((p) => p.width || 1000), 1);
      const h = pagesEl.offsetHeight || 1;
      sizer.style.width = `${Math.round(maxW * z) + 48}px`;
      sizer.style.height = `${Math.round(h * z) + 48}px`;
      sizer.style.marginBottom = '150px';
      setZoomState(z);
      if (light) {
        sizeOv();
        return;
      }
      const dpr = window.devicePixelRatio || 1;
      const k = clamp(dpr * z, 1, 2.5);
      for (let i = 0; i < pagesRef.current.length; i++) {
        inkKRef.current[i] = k;
        renderInk(i);
      }
      sizeOv();
    },
    [renderInk, sizeOv],
  );

  const setZoom = useCallback(
    (z: number, ax?: number, ay?: number) => {
      const stage = stageRef.current;
      if (!stage) return;
      z = clamp(z, 0.4, 4);
      if (Math.abs(z - zoomRef.current) < 1e-4) return;
      const r = stage.getBoundingClientRect();
      if (ax == null || ay == null) {
        ax = r.left + r.width / 2;
        ay = r.top + r.height / 2;
      }
      const px = ax - r.left;
      const py = ay - r.top;
      const cx = stage.scrollLeft + px;
      const cy = stage.scrollTop + py;
      const k = z / zoomRef.current;
      zoomRef.current = z;
      applyZoom(false);
      stage.scrollLeft = cx * k - px;
      stage.scrollTop = cy * k - py;
      updatePage();
    },
    [applyZoom, updatePage],
  );

  const fitZoom = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    const maxW = Math.max(...pagesRef.current.map((p) => p.width || 1000), 1);
    const avail = stage.clientWidth - 64;
    setZoom(clamp(avail / maxW, 0.4, 1.6));
    stage.scrollTop = 0;
  }, [setZoom]);

  const goPage = useCallback(
    (i: number) => {
      const stage = stageRef.current;
      if (!stage) return;
      const N = pagesRef.current.length;
      if (!N) return;
      i = clamp(i, 0, N - 1);
      if (i === pageRef.current) return;
      pageRef.current = i;
      setPageNo(i + 1);
      pageLockRef.current = Date.now() + 700;
      const el = pgElsRef.current[i];
      if (!el) return;
      const sr = stage.getBoundingClientRect();
      const top = el.getBoundingClientRect().top - sr.top + stage.scrollTop - 14;
      const target = Math.max(0, top);
      try {
        stage.scrollTo({ top: target, behavior: 'smooth' });
      } catch {
        stage.scrollTop = target;
      }
      requestAnimationFrame(() => {
        if (Math.abs(stage.scrollTop - target) > 4) stage.scrollTop = target;
      });
      window.setTimeout(() => updatePage(), 720);
    },
    [updatePage],
  );

  /* ---------------- 自动保存 ---------------- */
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
    const snapshot = clone(contentRef.current);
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

  /* ---------------- 历史 / 工具 ---------------- */
  const pushSnap = useCallback((snap: NoteContent) => {
    undoRef.current.push(snap);
    if (undoRef.current.length > 80) undoRef.current.shift();
    redoRef.current = [];
    setHistTick((t) => t + 1);
  }, []);

  const applyTool = useCallback(
    (k: Tool, quiet = false) => {
      if (readOnlyRef.current) k = 'pan';
      if (toolRef.current === k && !quiet) return;
      toolRef.current = k;
      setToolState(k);
      if (k !== 'select') {
        selRef.current = null;
        setSelectedId(null);
      }
      drawOv();
    },
    [drawOv],
  );

  const loadSnap = useCallback(
    (snap: NoteContent) => {
      contentRef.current = clone(snap);
      selRef.current = null;
      setSelectedId(null);
      setContent(clone(contentRef.current));
      renderAllInk();
      drawOv();
      setHistTick((t) => t + 1);
    },
    [renderAllInk, drawOv],
  );

  const undo = useCallback(() => {
    if (readOnlyRef.current) return;
    const prev = undoRef.current.pop();
    if (!prev) return;
    redoRef.current.push(clone(contentRef.current));
    loadSnap(prev);
    scheduleSave();
    showToast('已撤销');
  }, [loadSnap, scheduleSave, showToast]);

  const redo = useCallback(() => {
    if (readOnlyRef.current) return;
    const next = redoRef.current.pop();
    if (!next) return;
    undoRef.current.push(clone(contentRef.current));
    loadSnap(next);
    scheduleSave();
    showToast('已重做');
  }, [loadSnap, scheduleSave, showToast]);

  /* ---------------- 橡皮 ---------------- */
  const eraseAt = useCallback((i: number, x: number, y: number): boolean => {
    const pc = contentRef.current.pages[i];
    if (!pc) return false;
    const R = ERASE_R[eraseLvRef.current - 1] / zoomRef.current + 2;
    let changed = false;
    for (let k = pc.strokes.length - 1; k >= 0; k--) {
      const s = pc.strokes[k];
      const hitR = R + (s.hl ? s.width * 1.6 : s.width / 2);
      if (!s.points.some((p) => Math.hypot(p[0] - x, p[1] - y) <= hitR)) continue;
      const segs: [number, number][][] = [[]];
      for (const p of s.points) {
        if (Math.hypot(p[0] - x, p[1] - y) <= hitR) {
          if (segs[segs.length - 1].length) segs.push([]);
        } else {
          segs[segs.length - 1].push(p);
        }
      }
      const parts = segs.filter((sg) => sg.length >= 2);
      pc.strokes.splice(k, 1);
      parts.forEach((sg) => pc.strokes.splice(k, 0, { ...s, id: newId('s'), points: sg }));
      if (selRef.current && selRef.current.id === s.id) {
        selRef.current = null;
        setSelectedId(null);
      }
      changed = true;
    }
    for (let k = pc.shapes.length - 1; k >= 0; k--) {
      const sh = pc.shapes[k];
      if (distToObj(sh, x, y) <= R + 3) {
        pc.shapes.splice(k, 1);
        if (selRef.current && selRef.current.id === sh.id) {
          selRef.current = null;
          setSelectedId(null);
        }
        changed = true;
      }
    }
    return changed;
  }, []);

  /* ---------------- 选中条操作 ---------------- */
  const selAction = useCallback(
    (a: string) => {
      const s = selRef.current;
      if (!s || readOnlyRef.current) return;
      const o = findObj(s);
      if (!o) return;
      if (a === 'none') {
        selRef.current = null;
        setSelectedId(null);
        drawOv();
        return;
      }
      const pc = contentRef.current.pages[s.i];
      if (!pc) return;
      const snap = clone(contentRef.current);
      const b = objBounds(o);
      const c: [number, number] = [b.x + b.w / 2, b.y + b.h / 2];
      const D = Math.PI / 12;
      if (a === 'del') {
        if (isStroke(o)) pc.strokes = pc.strokes.filter((x) => x.id !== o.id);
        else pc.shapes = pc.shapes.filter((x) => x.id !== o.id);
        selRef.current = null;
        setSelectedId(null);
      } else if (a === 'copy') {
        const n = clone(o);
        n.id = newId(isStroke(n) ? 's' : 'h');
        if (isShape(n) && n.type === 'rect') n.no = nextErrNo(contentRef.current);
        const moved = transformObj(n, [0, 0], 1, 0, 26, 26);
        if (isStroke(moved)) pc.strokes.push(moved);
        else pc.shapes.push(moved);
        selRef.current = { i: s.i, id: moved.id };
        setSelectedId(moved.id);
      } else {
        let next: Obj | null = null;
        if (a === 'shrink') next = transformObj(o, c, 0.88, 0, 0, 0);
        else if (a === 'grow') next = transformObj(o, c, 1.14, 0, 0, 0);
        else if (a === 'rotl') next = transformObj(o, c, 1, -D, 0, 0);
        else if (a === 'rotr') next = transformObj(o, c, 1, D, 0, 0);
        else if ((a === 'open-' || a === 'open+') && isNewParabolaObj(o)) {
          const sh = o as Shape;
          next = { ...sh, a: clamp((sh.a ?? 0.9) * (a === 'open-' ? 0.84 : 1.19), 0.15, 3) };
        }
        if (!next) return;
        replaceInPage(pc, next);
      }
      pushSnap(snap);
      renderInk(s.i);
      drawOv();
      syncContent();
      scheduleSave();
    },
    [pushSnap, renderInk, drawOv, scheduleSave],
  );

  const nudgeSel = useCallback(
    (dx: number, dy: number) => {
      const s = selRef.current;
      if (!s || readOnlyRef.current) return;
      const o = findObj(s);
      if (!o) return;
      const pc = contentRef.current.pages[s.i];
      if (!pc) return;
      const snap = clone(contentRef.current);
      replaceInPage(pc, transformObj(o, [0, 0], 1, 0, dx, dy));
      pushSnap(snap);
      renderInk(s.i);
      drawOv();
      syncContent();
      scheduleSave();
    },
    [pushSnap, renderInk, drawOv, scheduleSave],
  );

  /* ---------------- 工具坞 / 全屏 ---------------- */
  const setDock = useCallback((side: DockSide, manual: boolean) => {
    dockRef.current = side;
    if (manual) dockAutoRef.current = false;
    setDockPos(null);
    setDockState(side);
  }, []);

  const cycleDock = useCallback(() => {
    const cur = dockRef.current;
    const next: DockSide = cur === 'bottom' ? 'left' : cur === 'left' ? 'right' : 'bottom';
    setDock(next, true);
    showToast(`工具条已靠${DOCK_SHORT[next]}`);
  }, [setDock, showToast]);

  const setFs = useCallback(
    (on: boolean) => {
      fsRef.current = on;
      setFullscreen(on);
      if (on) setHintOpen(false);
      if (dockAutoRef.current) setDock(on ? 'left' : 'bottom', false);
      const el = document.documentElement;
      if (on) {
        if (el.requestFullscreen && !document.fullscreenElement) {
          try {
            const p = el.requestFullscreen();
            if (p && p.catch) p.catch(() => undefined);
          } catch {
            /* ignore */
          }
        }
      } else if (document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => undefined);
      }
      requestAnimationFrame(() => {
        sizeOv();
        updatePage();
      });
    },
    [setDock, sizeOv, updatePage],
  );

  /* ---------------- 初始化 ---------------- */
  useEffect(() => {
    const d = note.data;
    if (!d) return;
    if (initIdRef.current === d.id && initializedRef.current) return;
    initIdRef.current = d.id;
    initializedRef.current = false;
    const pgs = [...d.paper.pages].sort((a, b) => a.pageNo - b.pageNo);
    pagesRef.current = pgs;
    pgElsRef.current = [];
    inkRefs.current = [];
    inkKRef.current = [];
    const norm = normalizeContent(d.content, pgs.length);
    contentRef.current = norm;
    setContent(clone(norm));
    revRef.current = d.rev || 1;
    noteRef.current = d;
    setMeta({ title: d.title, visibility: d.visibility });
    setPageCount(pgs.length);
    readOnlyRef.current = d.readOnly;
    setReadOnlyState(d.readOnly);
    setOffline(!!d.offline);
    pageRef.current = 0;
    setPageNo(1);
    setSavedAt(d.updatedAt);
    setSaveStatus('saved');
    dirtyRef.current = false;
    savingRef.current = false;
    undoRef.current = [];
    redoRef.current = [];
    selRef.current = null;
    setSelectedId(null);
    draftRef.current = null;
    dragRef.current = null;
    panRef.current = null;
    pinchRef.current = null;
    ptrsRef.current.clear();
    gestureSnapRef.current = null;
    zoomRef.current = 1;
    dockRef.current = 'bottom';
    dockAutoRef.current = true;
    setDockState('bottom');
    setDockPos(null);
    setPop(null);
    setHintOpen(!d.readOnly);
    fsRef.current = false;
    setFullscreen(false);
    toolRef.current = d.readOnly ? 'pan' : 'pen';
    setToolState(d.readOnly ? 'pan' : 'pen');
    setHistTick((t) => t + 1);
    initializedRef.current = true;
    setReady(true);
    requestAnimationFrame(() => {
      applyZoom(false);
      fitZoom();
      renderAllInk();
      sizeOv();
      updatePage();
    });
  }, [note.data, applyZoom, fitZoom, renderAllInk, sizeOv, updatePage]);

  useEffect(() => {
    if (note.isError) {
      initializedRef.current = false;
      setReady(false);
    }
  }, [note.isError]);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
      if (rvToastTimer.current) window.clearTimeout(rvToastTimer.current);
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

  // 窗口尺寸变化
  useEffect(() => {
    if (!ready) return;
    const onResize = () => {
      applyZoom(false);
      updatePage();
      setDockPos((p) => {
        if (!p) return p;
        const el = dockElRef.current;
        const w = el?.offsetWidth || 0;
        const h = el?.offsetHeight || 0;
        return {
          left: clamp(p.left, 6, Math.max(6, window.innerWidth - w - 6)),
          top: clamp(p.top, 6, Math.max(6, window.innerHeight - h - 6)),
        };
      });
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, [ready, applyZoom, updatePage]);

  // Ctrl + 滚轮缩放（普通滚轮走原生滚动）
  useEffect(() => {
    if (!ready) return;
    const stage = stageRef.current;
    if (!stage) return;
    const onWheel = (e: WheelEvent) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      e.preventDefault();
      setZoom(zoomRef.current * (e.deltaY < 0 ? 1.1 : 1 / 1.1), e.clientX, e.clientY);
    };
    stage.addEventListener('wheel', onWheel, { passive: false });
    return () => stage.removeEventListener('wheel', onWheel);
  }, [ready, setZoom]);

  // 全屏状态同步
  useEffect(() => {
    const onFsChange = () => {
      const on = !!document.fullscreenElement;
      if (!on && fsRef.current) setFs(false);
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, [setFs]);

  // 操作提示自动消失
  useEffect(() => {
    if (!ready || !hintOpen) return;
    const t = window.setTimeout(() => setHintOpen(false), 14000);
    return () => window.clearTimeout(t);
  }, [ready, hintOpen]);

  // 键盘快捷键
  useEffect(() => {
    if (!ready) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      if (el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable)) return;
      if (metaOpen) return;
      const k = e.key;
      const low = k.toLowerCase();
      const mod = e.ctrlKey || e.metaKey;
      if (mod && low === 'z') {
        e.preventDefault();
        if (readOnlyRef.current) return;
        if (e.shiftKey) redo();
        else undo();
        return;
      }
      if (mod && low === 'y') {
        e.preventDefault();
        if (readOnlyRef.current) return;
        redo();
        return;
      }
      if (mod && low === 's') {
        e.preventDefault();
        void flushSave();
        return;
      }
      if (mod || e.altKey) return;
      const map: Record<string, Tool> = { s: 'select', v: 'pan', b: 'pen', h: 'hl', l: 'line', c: 'circle', p: 'parabola', e: 'eraser', q: 'pick' };
      if (map[low]) {
        if (!readOnlyRef.current) applyTool(map[low]);
        return;
      }
      if (low === 'f') {
        e.preventDefault();
        setFs(!fsRef.current);
        return;
      }
      if (k === 'Escape') {
        if (fsRef.current) setFs(false);
        else if (pop) setPop(null);
        else if (selRef.current) {
          selRef.current = null;
          setSelectedId(null);
          drawOv();
        }
        return;
      }
      if (low === 'd') {
        cycleDock();
        return;
      }
      if (k === '0') {
        fitZoom();
        return;
      }
      if (k === '+' || k === '=') {
        setZoom(zoomRef.current * 1.15);
        return;
      }
      if (k === '-' || k === '_') {
        setZoom(zoomRef.current / 1.15);
        return;
      }
      if (k === 'PageUp') {
        e.preventDefault();
        goPage(pageRef.current - 1);
        return;
      }
      if (k === 'PageDown') {
        e.preventDefault();
        goPage(pageRef.current + 1);
        return;
      }
      const o = selRef.current ? findObj(selRef.current) : null;
      if (!o || toolRef.current !== 'select' || readOnlyRef.current) return;
      if (low === 'r') {
        e.preventDefault();
        selAction(e.shiftKey ? 'rotl' : 'rotr');
        return;
      }
      if (k === 'Delete' || k === 'Backspace') {
        e.preventDefault();
        selAction('del');
        return;
      }
      const st = e.shiftKey ? 10 : 1;
      const mv: Record<string, [number, number]> = { ArrowLeft: [-st, 0], ArrowRight: [st, 0], ArrowUp: [0, -st], ArrowDown: [0, st] };
      if (mv[k]) {
        e.preventDefault();
        nudgeSel(mv[k][0], mv[k][1]);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [ready, metaOpen, pop, undo, redo, flushSave, applyTool, setFs, cycleDock, fitZoom, setZoom, goPage, selAction, nudgeSel, drawOv]);

  /* ---------------- 指针交互 ---------------- */
  function locate(cx: number, cy: number): { i: number; inside: boolean; x: number; y: number } {
    let best = 0;
    let bd = Infinity;
    const els = pgElsRef.current;
    for (let i = 0; i < els.length; i++) {
      const el = els[i];
      if (!el) continue;
      const r = el.getBoundingClientRect();
      const inside = cx >= r.left && cx <= r.right && cy >= r.top && cy <= r.bottom;
      const dx = cx < r.left ? r.left - cx : cx > r.right ? cx - r.right : 0;
      const dy = cy < r.top ? r.top - cy : cy > r.bottom ? cy - r.bottom : 0;
      const d = Math.hypot(dx, dy) + (inside ? 0 : 1000);
      if (d < bd) {
        bd = d;
        best = i;
      }
    }
    const el = els[best];
    if (!el) return { i: 0, inside: false, x: 0, y: 0 };
    const r = el.getBoundingClientRect();
    return { i: best, inside: bd < 1000, x: (cx - r.left) / zoomRef.current, y: (cy - r.top) / zoomRef.current };
  }

  function hitHandle(cx: number, cy: number): { k: string; x: number; y: number } | null {
    for (const h of handlesRef.current) if (Math.hypot(cx - h.x, cy - h.y) <= 22) return h;
    return null;
  }

  function hitObjAt(i: number, x: number, y: number): Obj | null {
    const pc = contentRef.current.pages[i];
    if (!pc) return null;
    const tol = Math.max(12 / zoomRef.current, 5);
    for (let k = pc.shapes.length - 1; k >= 0; k--) {
      const sh = pc.shapes[k];
      if (distToObj(sh, x, y) <= tol + (sh.width || 2) / 2) return sh;
    }
    for (let k = pc.strokes.length - 1; k >= 0; k--) {
      const s = pc.strokes[k];
      if (distToObj(s, x, y) <= tol + (s.hl ? s.width * 1.6 : s.width / 2)) return s;
    }
    return null;
  }

  function setDrawingClass(on: boolean): void {
    rootRef.current?.classList.toggle('is-drawing', on);
  }

  function startPan(e: React.PointerEvent): void {
    const stage = stageRef.current;
    if (!stage) return;
    modeRef.current = 'pan';
    panRef.current = { x: e.clientX, y: e.clientY, sl: stage.scrollLeft, st: stage.scrollTop };
    stage.classList.add('is-down');
  }

  function startPinch(): void {
    const [a, b] = Array.from(ptrsRef.current.values());
    const stage = stageRef.current;
    if (!a || !b || !stage) return;
    pinchRef.current = {
      d0: Math.hypot(a.x - b.x, a.y - b.y) || 1,
      z0: zoomRef.current,
      mx: (a.x + b.x) / 2,
      my: (a.y + b.y) / 2,
      sl: stage.scrollLeft,
      st: stage.scrollTop,
    };
    setDrawingClass(false);
  }

  function movePinch(): void {
    const [a, b] = Array.from(ptrsRef.current.values());
    const pinch = pinchRef.current;
    const stage = stageRef.current;
    if (!a || !b || !pinch || !stage) return;
    const d = Math.hypot(a.x - b.x, a.y - b.y) || 1;
    const mx = (a.x + b.x) / 2;
    const my = (a.y + b.y) / 2;
    const z = clamp((pinch.z0 * d) / pinch.d0, 0.4, 4);
    zoomRef.current = z;
    applyZoom(true);
    stage.scrollLeft = pinch.sl + (pinch.mx - mx);
    stage.scrollTop = pinch.st + (pinch.my - my);
    updatePage();
  }

  function cancelDraft(): void {
    const d = draftRef.current;
    if (d) {
      draftRef.current = null;
      renderInk(d.i);
    }
    modeRef.current = null;
    dragRef.current = null;
    panRef.current = null;
    setDrawingClass(false);
    stageRef.current?.classList.remove('is-down');
  }

  function commitGesture(): void {
    const snap = gestureSnapRef.current;
    gestureSnapRef.current = null;
    if (snap) {
      undoRef.current.push(snap);
      if (undoRef.current.length > 80) undoRef.current.shift();
      redoRef.current = [];
      setHistTick((t) => t + 1);
    }
    syncContent();
    scheduleSave();
  }

  function finishGesture(): void {
    const m = modeRef.current;
    modeRef.current = null;
    panRef.current = null;
    setDrawingClass(false);
    stageRef.current?.classList.remove('is-down');
    if (m === 'draw' || m === 'shape') {
      const d = draftRef.current;
      draftRef.current = null;
      if (!d) return;
      const i = d.i;
      const pc = getPageC(i);
      if (d.kind === 'stroke') {
        pc.strokes.push(d.obj as Stroke);
        commitGesture();
        renderInk(i);
        return;
      }
      const o = d.obj as Shape;
      if (o.type === 'line') {
        if (Math.hypot((o.x2 || 0) - (o.x1 || 0), (o.y2 || 0) - (o.y1 || 0)) < 5) {
          renderInk(i);
          return;
        }
      } else if (o.type === 'circle') {
        const w = Math.abs((o.x2 || 0) - (o.x1 || 0));
        if (w < 8) {
          renderInk(i);
          return;
        }
      } else if (o.type === 'rect') {
        if ((o.w || 0) < 0) {
          o.x = (o.x || 0) + (o.w || 0);
          o.w = -(o.w || 0);
        }
        if ((o.h || 0) < 0) {
          o.y = (o.y || 0) + (o.h || 0);
          o.h = -(o.h || 0);
        }
        if ((o.w || 0) < 30 || (o.h || 0) < 24) {
          renderInk(i);
          return;
        }
        o.x1 = o.x ?? 0;
        o.y1 = o.y ?? 0;
        o.x2 = (o.x ?? 0) + (o.w ?? 0);
        o.y2 = (o.y ?? 0) + (o.h ?? 0);
        pc.shapes.push(o);
        commitGesture();
        renderInk(i);
        showToast(`已加入错题集 · 错题 ${o.no}`);
        return;
      }
      pc.shapes.push(o);
      commitGesture();
      renderInk(i);
      if (o.type === 'parabola') {
        selRef.current = { i, id: o.id };
        setSelectedId(o.id);
        applyTool('select', true);
        drawOv();
        showToast('已选中抛物线 · 可调开口方向与大小 · 按 P 继续画');
      } else if (o.type === 'line' || o.type === 'circle') {
        showToast('按 S 选中图形，可调大小与方向');
      }
      return;
    }
    if (m === 'erase') {
      if (gestureErasedRef.current) {
        gestureErasedRef.current = false;
        commitGesture();
      }
      return;
    }
    if (m === 'drag') {
      const dg = dragRef.current;
      dragRef.current = null;
      if (dg && dg.changed) commitGesture();
    }
  }

  function applyDrag(dg: DragInfo, x: number, y: number): void {
    const orig = dg.orig;
    let next: Obj | null = null;
    if (dg.kind === 'move') {
      const dx = x - dg.sx;
      const dy = y - dg.sy;
      if (!dg.changed && Math.hypot(dx, dy) < 3 / zoomRef.current) return;
      next = transformObj(orig, [0, 0], 1, 0, dx, dy);
    } else if (dg.kind === 'rot') {
      const a = Math.atan2(y - dg.cy, x - dg.cx);
      next = transformObj(orig, [dg.cx, dg.cy], 1, a - dg.a0, 0, 0);
    } else if (dg.kind === 'p1' || dg.kind === 'p2') {
      if (!isShape(orig) || orig.type !== 'line') return;
      next = dg.kind === 'p1' ? { ...orig, x1: x, y1: y } : { ...orig, x2: x, y2: y };
    } else if (dg.kind[0] === 'r') {
      if (!isShape(orig) || orig.type !== 'rect') return;
      const ox = orig.x ?? 0;
      const oy = orig.y ?? 0;
      const ow = orig.w ?? 0;
      const oh = orig.h ?? 0;
      const fx = dg.kind === 'r0' || dg.kind === 'r3' ? ox + ow : ox;
      const fy = dg.kind === 'r0' || dg.kind === 'r1' ? oy + oh : oy;
      const nx = Math.min(fx, x);
      const ny = Math.min(fy, y);
      const nw = Math.abs(x - fx);
      const nh = Math.abs(y - fy);
      next = { ...orig, x: nx, y: ny, w: nw, h: nh, x1: nx, y1: ny, x2: nx + nw, y2: ny + nh };
    } else {
      const d = Math.hypot(x - dg.cx, y - dg.cy);
      const f = dg.d0 > 1 ? clamp(d / dg.d0, 0.06, 20) : 1;
      next = transformObj(orig, [dg.cx, dg.cy], f, 0, 0, 0);
    }
    if (!next) return;
    const pc = contentRef.current.pages[dg.i];
    if (!pc) return;
    replaceInPage(pc, next);
    dg.changed = true;
    renderInk(dg.i);
    drawOv();
  }

  function onPointerDown(e: React.PointerEvent): void {
    if (!ready) return;
    if (e.pointerType === 'mouse' && e.button !== 0 && e.button !== 1) return;
    e.preventDefault();
    const stage = stageRef.current;
    if (!stage) return;
    if (ptrsRef.current.size && !modeRef.current) ptrsRef.current.clear();
    try {
      stage.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    ptrsRef.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    lastPtrRef.current = { x: e.clientX, y: e.clientY };
    if (ptrsRef.current.size === 2) {
      cancelDraft();
      modeRef.current = 'pinch';
      startPinch();
      return;
    }
    if (ptrsRef.current.size > 2) return;
    if (readOnlyRef.current) {
      startPan(e);
      return;
    }
    if (suppressedRef.current) return;
    const t = toolRef.current;
    const pt = locate(e.clientX, e.clientY);
    if (t === 'select') {
      const s = selRef.current;
      const o = findObj(s);
      if (o) {
        const h = hitHandle(e.clientX, e.clientY);
        if (h) {
          const b = objBounds(o);
          const cx = b.x + b.w / 2;
          const cy = b.y + b.h / 2;
          gestureSnapRef.current = clone(contentRef.current);
          dragRef.current = {
            i: s!.i,
            kind: h.k,
            obj: o,
            orig: clone(o),
            cx,
            cy,
            sx: pt.x,
            sy: pt.y,
            d0: Math.hypot(pt.x - cx, pt.y - cy),
            a0: Math.atan2(pt.y - cy, pt.x - cx),
            changed: false,
          };
          modeRef.current = 'drag';
          return;
        }
      }
      const hit = pt.inside ? hitObjAt(pt.i, pt.x, pt.y) : null;
      if (hit) {
        selRef.current = { i: pt.i, id: hit.id };
        setSelectedId(hit.id);
        drawOv();
        gestureSnapRef.current = clone(contentRef.current);
        dragRef.current = { i: pt.i, kind: 'move', obj: hit, orig: clone(hit), cx: 0, cy: 0, sx: pt.x, sy: pt.y, d0: 0, a0: 0, changed: false };
        modeRef.current = 'drag';
        return;
      }
      selRef.current = null;
      setSelectedId(null);
      drawOv();
      startPan(e);
      return;
    }
    if (t === 'pan' || !pt.inside || (e.pointerType === 'mouse' && e.button === 1)) {
      startPan(e);
      return;
    }
    const pc = contentRef.current.pages[pt.i];
    if (!pc) return;
    gestureSnapRef.current = clone(contentRef.current);
    if (t === 'pen' || t === 'hl') {
      const stroke: Stroke = {
        id: newId('s'),
        color: t === 'hl' ? hlColorRef.current : colorRef.current,
        width: WIDTHS[wIdxRef.current],
        hl: t === 'hl' ? true : undefined,
        points: [[pt.x, pt.y]],
      };
      draftRef.current = { i: pt.i, kind: 'stroke', obj: stroke };
      modeRef.current = 'draw';
      curIRef.current = pt.i;
    } else if (t === 'line') {
      const sh: Shape = { id: newId('h'), type: 'line', color: colorRef.current, width: WIDTHS[wIdxRef.current], x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
      draftRef.current = { i: pt.i, kind: 'shape', obj: sh };
      modeRef.current = 'shape';
      curIRef.current = pt.i;
    } else if (t === 'circle') {
      const sh: Shape = { id: newId('h'), type: 'circle', color: colorRef.current, width: WIDTHS[wIdxRef.current], x1: pt.x, y1: pt.y, x2: pt.x, y2: pt.y };
      draftRef.current = { i: pt.i, kind: 'shape', obj: sh, meta: { cx: pt.x, cy: pt.y } };
      modeRef.current = 'shape';
      curIRef.current = pt.i;
    } else if (t === 'parabola') {
      const sh: Shape = {
        id: newId('h'),
        type: 'parabola',
        color: colorRef.current,
        width: WIDTHS[wIdxRef.current],
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        cx: pt.x,
        cy: pt.y,
        len: 320,
        a: 0.9,
        rot: 0,
      };
      draftRef.current = { i: pt.i, kind: 'shape', obj: sh, meta: { sx: pt.x, sy: pt.y, moved: false } };
      modeRef.current = 'shape';
      curIRef.current = pt.i;
    } else if (t === 'pick') {
      const sh: Shape = {
        id: newId('h'),
        type: 'rect',
        color: '#0b7285',
        width: 2.5,
        x1: pt.x,
        y1: pt.y,
        x2: pt.x,
        y2: pt.y,
        x: pt.x,
        y: pt.y,
        w: 0,
        h: 0,
        no: nextErrNo(contentRef.current),
      };
      draftRef.current = { i: pt.i, kind: 'shape', obj: sh };
      modeRef.current = 'shape';
      curIRef.current = pt.i;
    } else if (t === 'eraser') {
      modeRef.current = 'erase';
      curIRef.current = pt.i;
      gestureErasedRef.current = false;
      if (eraseAt(pt.i, pt.x, pt.y)) {
        gestureErasedRef.current = true;
        renderInk(pt.i);
        syncContent();
      }
    }
    if (modeRef.current === 'draw' || modeRef.current === 'shape' || modeRef.current === 'erase') {
      setDrawingClass(true);
    }
  }

  function onPointerMove(e: React.PointerEvent): void {
    if (!ready) return;
    const p = ptrsRef.current.get(e.pointerId);
    if (p) {
      p.x = e.clientX;
      p.y = e.clientY;
    }
    lastPtrRef.current = { x: e.clientX, y: e.clientY };
    if (modeRef.current === 'pinch') {
      movePinch();
      return;
    }
    if (!modeRef.current || !p) {
      if (toolRef.current === 'eraser') drawOv();
      return;
    }
    if (modeRef.current === 'pan') {
      const pan = panRef.current;
      const stage = stageRef.current;
      if (pan && stage) {
        stage.scrollLeft = pan.sl - (e.clientX - pan.x);
        stage.scrollTop = pan.st - (e.clientY - pan.y);
      }
      return;
    }
    const pt = locate(e.clientX, e.clientY);
    const mode = modeRef.current;
    if (mode === 'draw') {
      const d = draftRef.current;
      if (!d) return;
      const s = d.obj as Stroke;
      const l = s.points[s.points.length - 1];
      if (l && Math.hypot(pt.x - l[0], pt.y - l[1]) < 1.4 / zoomRef.current) return;
      s.points.push([pt.x, pt.y]);
      renderInk(d.i, d);
      return;
    }
    if (mode === 'shape') {
      const d = draftRef.current;
      if (!d) return;
      const o = d.obj as Shape;
      if (o.type === 'line') {
        o.x2 = pt.x;
        o.y2 = pt.y;
      } else if (o.type === 'circle') {
        const m = d.meta;
        const r = Math.hypot(pt.x - m.cx, pt.y - m.cy);
        o.x1 = m.cx - r;
        o.y1 = m.cy - r;
        o.x2 = m.cx + r;
        o.y2 = m.cy + r;
      } else if (o.type === 'parabola') {
        const m = d.meta;
        const dx = pt.x - m.sx;
        const dy = pt.y - m.sy;
        const dist = Math.hypot(dx, dy);
        if (dist > 14 / zoomRef.current) m.moved = true;
        if (m.moved) {
          o.len = clamp(dist * 2, 140, 760);
          o.rot = Math.atan2(dy, dx) - Math.PI / 2;
        }
      } else if (o.type === 'rect') {
        o.w = pt.x - (o.x ?? 0);
        o.h = pt.y - (o.y ?? 0);
      }
      renderInk(d.i, d);
      return;
    }
    if (mode === 'erase') {
      if (eraseAt(curIRef.current, pt.x, pt.y)) {
        gestureErasedRef.current = true;
        renderInk(curIRef.current);
        syncContent();
      }
      drawOv();
      return;
    }
    if (mode === 'drag') {
      const dg = dragRef.current;
      if (dg) applyDrag(dg, pt.x, pt.y);
    }
  }

  function onPointerUp(e: React.PointerEvent): void {
    if (!ptrsRef.current.has(e.pointerId)) return;
    ptrsRef.current.delete(e.pointerId);
    try {
      stageRef.current?.releasePointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    if (modeRef.current === 'pinch') {
      if (ptrsRef.current.size < 2) {
        modeRef.current = null;
        suppressedRef.current = ptrsRef.current.size > 0;
        pinchRef.current = null;
        applyZoom(false);
      }
      return;
    }
    if (suppressedRef.current) {
      if (ptrsRef.current.size === 0) suppressedRef.current = false;
      return;
    }
    finishGesture();
  }

  /* ---------------- 错题集浮层 / 更多 ---------------- */
  function jumpToRect(i: number, rid: string): void {
    setPop(null);
    if (i !== pageRef.current) goPage(i);
    selRef.current = { i, id: rid };
    setSelectedId(rid);
    applyTool('select', true);
    drawOv();
    window.setTimeout(() => {
      const stage = stageRef.current;
      const el = pgElsRef.current[i];
      const o = findObj({ i, id: rid });
      if (!stage || !el || !o) return;
      const b = objBounds(o);
      const sr = stage.getBoundingClientRect();
      const pr = el.getBoundingClientRect();
      const yTop = Math.max(0, pr.top - sr.top + stage.scrollTop + b.y * zoomRef.current - 120);
      try {
        stage.scrollTo({ top: yTop, behavior: 'smooth' });
      } catch {
        stage.scrollTop = yTop;
      }
    }, 320);
  }

  function removeRect(i: number, rid: string): void {
    if (readOnlyRef.current) {
      showToast('只读态不可修改错题集');
      return;
    }
    const pc = contentRef.current.pages[i];
    if (!pc) return;
    const snap = clone(contentRef.current);
    pc.shapes = pc.shapes.filter((x) => x.id !== rid);
    if (selRef.current && selRef.current.id === rid) {
      selRef.current = null;
      setSelectedId(null);
    }
    pushSnap(snap);
    renderInk(i);
    drawOv();
    syncContent();
    scheduleSave();
  }

  function clearPage(): void {
    if (readOnlyRef.current) return;
    const now = Date.now();
    if (clearArmed && now - (clearArmedAtRef.current || 0) < 2600) {
      clearArmedAtRef.current = 0;
      setClearArmed(false);
      const i = pageRef.current;
      const pc = contentRef.current.pages[i];
      if (!pc) return;
      if (!pc.strokes.length && !pc.shapes.length && !pc.texts.length) {
        showToast(`第 ${i + 1} 页没有批注`);
        return;
      }
      const snap = clone(contentRef.current);
      pc.strokes = [];
      pc.shapes = [];
      pc.texts = [];
      pushSnap(snap);
      selRef.current = null;
      setSelectedId(null);
      renderInk(i);
      drawOv();
      syncContent();
      scheduleSave();
      showToast(`已清空第 ${i + 1} 页批注`);
    } else {
      clearArmedAtRef.current = now;
      setClearArmed(true);
      showToast(`再点一次「清屏」确认清空第 ${pageRef.current + 1} 页批注`);
      window.setTimeout(() => {
        if (Date.now() - (clearArmedAtRef.current || 0) >= 2500) setClearArmed(false);
      }, 2600);
    }
  }

  /* ---------------- 工具坞拖动 ---------------- */
  function onGripDown(e: React.PointerEvent): void {
    if (dockRef.current !== 'bottom') {
      showToast('先按「靠边」切回底部，才能拖动工具条');
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    try {
      gripRef.current?.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    const dockEl = dockElRef.current;
    if (!dockEl) return;
    const r = dockEl.getBoundingClientRect();
    gDragRef.current = { dx: e.clientX - r.left, dy: e.clientY - r.top };
    setDockPos({ left: r.left, top: r.top });
  }

  function onGripMove(e: React.PointerEvent): void {
    const g = gDragRef.current;
    const dockEl = dockElRef.current;
    if (!g || !dockEl) return;
    const w = dockEl.offsetWidth;
    const h = dockEl.offsetHeight;
    setDockPos({
      left: clamp(e.clientX - g.dx, 6, Math.max(6, window.innerWidth - w - 6)),
      top: clamp(e.clientY - g.dy, 6, Math.max(6, window.innerHeight - h - 6)),
    });
  }

  function onGripUp(): void {
    gDragRef.current = null;
  }

  /* ---------------- 笔记信息 / 另存 / 复制 ---------------- */
  async function saveMeta(): Promise<void> {
    const title = metaDraft.title.trim();
    if (!title) {
      showToast('笔记名称不能为空');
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
      showToast('笔记信息已保存');
    } catch (e) {
      showToast((e as ApiError).message || '保存失败');
    }
  }

  async function saveAsNew(): Promise<void> {
    const title = metaDraft.title.trim();
    if (!title) {
      showToast('请填写新笔记名称');
      return;
    }
    setCopying(true);
    try {
      await flushSave();
      const r = await api<{ id: string }>(`/api/notes/${id}/copy`, { body: { title, visibility: metaDraft.visibility } });
      showToast('已另存为新笔记');
      qc.invalidateQueries({ queryKey: ['docs'] });
      qc.invalidateQueries({ queryKey: ['paper'] });
      setMetaOpen(false);
      nav(`/notes/${r.id}`);
    } catch (e) {
      showToast((e as ApiError).message || '另存失败');
    } finally {
      setCopying(false);
    }
  }

  async function copyFromReadOnly(): Promise<void> {
    setCopying(true);
    try {
      const r = await api<{ id: string }>(`/api/notes/${id}/copy`, {
        body: { title: `${meta.title}（我的副本）`, visibility: 'public' },
      });
      showToast('已基于此笔记新建我的笔记');
      qc.invalidateQueries({ queryKey: ['docs'] });
      qc.invalidateQueries({ queryKey: ['paper'] });
      nav(`/notes/${r.id}`);
    } catch (e) {
      showToast((e as ApiError).message || '新建失败');
    } finally {
      setCopying(false);
    }
  }

  /* ---------------- 派生数据 ---------------- */
  const errRects = useMemo(() => {
    const out: Array<{ i: number; obj: Shape }> = [];
    (content.pages || []).forEach((pg, i) => {
      for (const sh of pg.shapes || []) if (sh.type === 'rect') out.push({ i, obj: sh });
    });
    return out;
  }, [content]);
  const annCount = countAnnotations(content);
  const canUndo = undoRef.current.length > 0;
  const canRedo = redoRef.current.length > 0;
  void histTick;

  const sel = selRef.current;
  const selObj = sel ? findObj(sel) : null;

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

  const pageList = [...note.data.paper.pages].sort((a, b) => a.pageNo - b.pageNo);
  const maxPageW = Math.max(...pageList.map((p) => p.width || 1000), 1);
  const total = pageList.length;

  const saveText =
    saveStatus === 'error'
      ? '保存失败 · 点击重试'
      : saveStatus === 'saving'
        ? '保存中…'
        : saveStatus === 'dirty'
          ? '待保存…'
          : `已保存${savedAt ? ` · ${fmtTime(savedAt)}` : ''}`;

  const propbar =
    !readOnly && tool === 'eraser' ? (
      <div className="rv-bar rv-propbar">
        <span className="rv-lbl">橡皮大小</span>
        <div className="rv-seg">
          {['小', '中', '大'].map((n, i) => (
            <button
              key={n}
              type="button"
              className={eraseLv === i + 1 ? 'on' : ''}
              onClick={() => {
                eraseLvRef.current = i + 1;
                setEraseLvState(i + 1);
                drawOv();
              }}
            >
              {n}
            </button>
          ))}
        </div>
        <i className="rv-vsep" />
        <span className="rv-lbl">只擦批注，不动试卷底图</span>
      </div>
    ) : !readOnly && ['pen', 'hl', 'line', 'circle', 'parabola'].includes(tool) ? (
      <div className="rv-bar rv-propbar">
        <span className="rv-lbl">颜色</span>
        {COLORS.map((c) => (
          <button
            key={c}
            type="button"
            className={`rv-sw ${tool !== 'hl' && color === c ? 'on' : ''}`}
            style={{ background: c }}
            aria-label="颜色"
            onClick={() => {
              colorRef.current = c;
              setColorState(c);
            }}
          />
        ))}
        {tool === 'hl' ? (
          <button
            type="button"
            className={`rv-sw ${hlColor === HL_DEFAULT ? 'on' : ''}`}
            style={{ background: HL_DEFAULT }}
            aria-label="高亮黄"
            onClick={() => {
              hlColorRef.current = HL_DEFAULT;
              setHlColorState(HL_DEFAULT);
            }}
          />
        ) : null}
        <input
          type="color"
          aria-label="自定义颜色"
          value={tool === 'hl' ? hlColor : color}
          onChange={(e) => {
            const c = e.target.value;
            if (tool === 'hl') {
              hlColorRef.current = c;
              setHlColorState(c);
            } else {
              colorRef.current = c;
              setColorState(c);
            }
          }}
        />
        <i className="rv-vsep" />
        <span className="rv-lbl">粗细</span>
        <div className="rv-seg">
          {WIDTH_DOTS.map((d, i) => (
            <button
              key={d}
              type="button"
              className={wIdx === i ? 'on' : ''}
              onClick={() => {
                wIdxRef.current = i;
                setWIdxState(i);
              }}
            >
              <i className="dot" style={{ width: d, height: d }} />
            </button>
          ))}
        </div>
      </div>
    ) : null;

  const selbar =
    !readOnly && tool === 'select' && selObj ? (
      <div className="rv-bar rv-selbar">
        <span className="tag">已选：{typeLabel(selObj)}</span>
        <button type="button" className="rv-sb" onClick={() => selAction('shrink')}>
          <RvIcon k="minus" />
          缩小
        </button>
        <button type="button" className="rv-sb" onClick={() => selAction('grow')}>
          <RvIcon k="plus" />
          放大
        </button>
        {!(isShape(selObj) && selObj.type === 'rect') ? (
          <>
            <button type="button" className="rv-sb" onClick={() => selAction('rotl')}>
              <RvIcon k="rotL" />
              左旋 15°
            </button>
            <button type="button" className="rv-sb" onClick={() => selAction('rotr')}>
              <RvIcon k="rotR" />
              右旋 15°
            </button>
          </>
        ) : null}
        {isNewParabolaObj(selObj) ? (
          <>
            <div className="rv-dir">
              {DIR_LABELS.map((n, i) => (
                <button
                  key={n}
                  type="button"
                  className={dirIndex((selObj as Shape).rot ?? 0) === i ? 'on' : ''}
                  onClick={() => {
                    const s = selRef.current;
                    const o = findObj(s);
                    if (!s || !o || readOnlyRef.current || !isNewParabolaObj(o)) return;
                    const pc = contentRef.current.pages[s.i];
                    if (!pc) return;
                    const snap = clone(contentRef.current);
                    const idx = pc.shapes.findIndex((x) => x.id === o.id);
                    if (idx < 0) return;
                    pc.shapes[idx] = { ...(o as Shape), rot: DIR_ROT[i] };
                    pushSnap(snap);
                    renderInk(s.i);
                    drawOv();
                    syncContent();
                    scheduleSave();
                  }}
                >
                  {n}
                </button>
              ))}
            </div>
            <button type="button" className="rv-sb" onClick={() => selAction('open-')}>
              开口 −
            </button>
            <button type="button" className="rv-sb" onClick={() => selAction('open+')}>
              开口 +
            </button>
          </>
        ) : null}
        <button type="button" className="rv-sb" onClick={() => selAction('copy')}>
          <RvIcon k="copy" />
          复制
        </button>
        <button type="button" className="rv-sb danger" onClick={() => selAction('del')}>
          <RvIcon k="trash" />
          删除
        </button>
        <button type="button" className="rv-sb" onClick={() => selAction('none')}>
          <RvIcon k="close" />
          取消
        </button>
      </div>
    ) : null;

  const dockStyle: React.CSSProperties | undefined = dockPos
    ? { left: dockPos.left, top: dockPos.top, right: 'auto', bottom: 'auto', margin: 0, transform: 'none' }
    : undefined;

  return (
    <div className={`rvapp ${fullscreen ? 'is-fs' : ''} dock-${dock}`} ref={rootRef}>
      <header className="rv-top">
        <Link to="/" className="rv-brand" title="返回工作台">
          <i>
            <RvIcon k="brand" />
          </i>
          <span>试卷讲评系统</span>
        </Link>
        <div className="rv-doc">
          <b title={note.data.paperTitle}>{note.data.paperTitle}</b>
          <span title={meta.title}>
            {meta.title} · {pageCount} 页 ·{' '}
            {mine ? `我的笔记 · ${meta.visibility === 'public' ? '其他人可见' : '仅自己可见'}` : `他人 · ${ownerName} · 只读`}
            {!readOnly ? ` · 批注 ${annCount} 处` : ''}
          </span>
        </div>
        <div className="grow" />
        {readOnly ? (
          <div className="rv-ro">
            <i />
            只读 · 他人笔记
          </div>
        ) : (
          <button
            type="button"
            className={`rv-save ${saveStatus === 'saving' ? 'is-saving' : saveStatus === 'dirty' ? 'is-dirty' : saveStatus === 'error' ? 'is-error' : ''}`}
            title="修改后 1.8 秒自动保存到服务器；点击可立即保存"
            onClick={() => {
              if (saveStatus === 'error') {
                dirtyRef.current = true;
                void doSave();
              } else {
                void flushSave();
              }
            }}
          >
            <i />
            <span>{saveText}</span>
          </button>
        )}
        {readOnly ? (
          <button type="button" className="rv-chip primary" disabled={copying} onClick={() => void copyFromReadOnly()}>
            <RvIcon k="copy" />
            <span>基于此新建我的笔记</span>
          </button>
        ) : null}
        <button type="button" className={`rv-chip ${pop === 'err' ? 'on' : ''}`} onClick={() => setPop(pop === 'err' ? null : 'err')}>
          <RvIcon k="book" />
          <span>错题集</span>
          <b className="n">{errRects.length}</b>
        </button>
        <button type="button" className={`rv-chip ${pop === 'more' ? 'on' : ''}`} onClick={() => setPop(pop === 'more' ? null : 'more')}>
          <RvIcon k="more" />
          <span>更多</span>
        </button>
      </header>

      <main
        className={`rv-stage t-${tool}`}
        ref={stageRef}
        aria-label="试卷画布"
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerUp}
        onContextMenu={(e) => e.preventDefault()}
        onScroll={() => {
          updatePage();
          drawOv();
        }}
      >
        <div className="rv-sizer" ref={sizerRef}>
          <div className="rv-pages" ref={pagesElRef} style={{ width: maxPageW }}>
            {pageList.map((pg, i) => {
              const W = pg.width || 1000;
              const H = pg.height || 1414;
              return (
                <div
                  className="rv-pg"
                  key={pg.pageNo}
                  ref={(el) => {
                    pgElsRef.current[i] = el;
                  }}
                  style={{ width: W, height: H }}
                >
                  <img className="rv-bg" src={pg.imageUrl} alt="" draggable={false} />
                  <canvas
                    className="rv-ink"
                    ref={(el) => {
                      inkRefs.current[i] = el;
                    }}
                    style={{ width: W, height: H }}
                  />
                  <span className="rv-pno">
                    第 {i + 1} 页 / 共 {total} 页
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </main>

      <canvas className="rv-ov" ref={ovRef} />

      <div className="rv-fspill">
        <button type="button" aria-label="上一页" title="上一页 PageUp" onClick={() => goPage(pageRef.current - 1)}>
          <RvIcon k="prev" />
        </button>
        <span>
          {pageNo} / {pageCount || 1}
        </span>
        <button type="button" aria-label="下一页" title="下一页 PageDown" onClick={() => goPage(pageRef.current + 1)}>
          <RvIcon k="next" />
        </button>
        <button type="button" style={{ marginLeft: 6 }} onClick={() => setFs(false)}>
          <RvIcon k="fullscreen" /> 退出全屏
        </button>
      </div>

      <div className={`rv-dock ${dockPos ? 'is-floating' : ''}`} ref={dockElRef} style={dockStyle}>
        {selbar}
        {propbar}
        <div className="rv-bar rv-toolbar">
          <button
            type="button"
            className="rv-grip"
            ref={gripRef}
            title="拖动工具条"
            aria-label="拖动工具条"
            onPointerDown={onGripDown}
            onPointerMove={onGripMove}
            onPointerUp={onGripUp}
            onPointerCancel={onGripUp}
          >
            <RvIcon k="grip" />
          </button>
          <button type="button" className="rv-tb" title={`工具条当前在${DOCK_LABEL[dock]}，点按循环切换（D 键）`} onClick={cycleDock}>
            <RvIcon k={dock === 'bottom' ? 'dockL' : 'dockB'} />
            <span>{DOCK_LABEL[dock]}</span>
          </button>
          <i className="rv-sep" />
          {TOOLS.map((t) => (
            <button
              key={t.k}
              type="button"
              className={`rv-tb ${tool === t.k ? 'on' : ''}`}
              title={t.tip}
              disabled={readOnly && t.k !== 'pan'}
              onClick={() => applyTool(t.k)}
            >
              <RvIcon k={t.k} />
              <span>{t.label}</span>
            </button>
          ))}
          <i className="rv-brk" />
          <i className="rv-sep brk-sep" />
          <button type="button" className="rv-tb" title="撤销 Ctrl+Z" disabled={readOnly || !canUndo} onClick={undo}>
            <RvIcon k="undo" />
            <span>撤销</span>
          </button>
          <button type="button" className="rv-tb" title="重做 Ctrl+Shift+Z" disabled={readOnly || !canRedo} onClick={redo}>
            <RvIcon k="redo" />
            <span>重做</span>
          </button>
          <button type="button" className={`rv-tb ${clearArmed ? 'on' : ''}`} title="清空本页批注（需确认）" disabled={readOnly} onClick={clearPage}>
            <RvIcon k="trash" />
            <span>清屏</span>
          </button>
          <i className="rv-sep" />
          <div className="rv-pgind">
            <button type="button" className="rv-tb" title="上一页 PageUp" aria-label="上一页" disabled={pageNo <= 1} onClick={() => goPage(pageRef.current - 1)}>
              <RvIcon k="prev" />
            </button>
            <span>
              {pageNo} / {pageCount || 1}
            </span>
            <button type="button" className="rv-tb" title="下一页 PageDown" aria-label="下一页" disabled={pageNo >= pageCount} onClick={() => goPage(pageRef.current + 1)}>
              <RvIcon k="next" />
            </button>
          </div>
          <i className="rv-sep" />
          <button type="button" className="rv-tb" title="缩小" onClick={() => setZoom(zoomRef.current / 1.15)}>
            <RvIcon k="minus" />
            <span>缩小</span>
          </button>
          <button type="button" className="rv-tb wide" title="适应窗口（0）" onClick={fitZoom}>
            {Math.round(zoom * 100)}%
          </button>
          <button type="button" className="rv-tb" title="放大" onClick={() => setZoom(zoomRef.current * 1.15)}>
            <RvIcon k="plus" />
            <span>放大</span>
          </button>
          <i className="rv-sep" />
          <button type="button" className={`rv-tb ${fullscreen ? 'on' : ''}`} title="全屏评讲（F）" onClick={() => setFs(!fullscreen)}>
            <RvIcon k="fullscreen" />
            <span>{fullscreen ? '退出' : '全屏'}</span>
          </button>
        </div>
      </div>

      <div className={`rv-toast ${rvToast ? 'on' : ''}`}>{rvToast}</div>

      {hintOpen && !readOnly ? (
        <div className="rv-hint">
          <span>
            <b>单指</b>书写 · <b>双指</b>缩放平移 · 按 <b>S</b> 选中图形可调大小与方向 · <b>F</b> 全屏
          </span>
          <button type="button" onClick={() => setHintOpen(false)}>
            知道了
          </button>
        </div>
      ) : null}

      {offline ? (
        <div className="rv-banner offline">
          <Icon name="warn" size={15} />
          <span>当前网络不可用，正在显示本机缓存的笔记；恢复网络后请重试保存。</span>
        </div>
      ) : null}

      {pop ? <div className="rv-pop-mask" onClick={() => setPop(null)} /> : null}

      {pop === 'err' ? (
        <div className="rv-pop">
          <h4>错题集 · 本份笔记框选的错题</h4>
          {errRects.length === 0 ? (
            <div className="empty">
              用工具条里的「选题」在试卷上框选题目，
              <br />
              框住的原题会加入这里。
            </div>
          ) : (
            errRects.map((x) => (
              <div key={x.obj.id} className="it" onClick={() => jumpToRect(x.i, x.obj.id)}>
                <span>
                  第 {x.i + 1} 页 · 错题 {x.obj.no}
                </span>
                {!readOnly ? (
                  <span
                    className="x"
                    onClick={(e) => {
                      e.stopPropagation();
                      removeRect(x.i, x.obj.id);
                    }}
                  >
                    移除
                  </span>
                ) : null}
              </div>
            ))
          )}
          <Link to="/errbook" className="it" onClick={() => setPop(null)}>
            <RvIcon k="book" />
            去错题集（按题号跨卷组卷）
          </Link>
        </div>
      ) : null}

      {pop === 'more' ? (
        <div className="rv-pop">
          <h4>更多</h4>
          <Link to={`/papers/${note.data.paperId}`} className="it" onClick={() => setPop(null)}>
            <RvIcon k="back" />
            返回试卷
          </Link>
          <Link to="/" className="it" onClick={() => setPop(null)}>
            <RvIcon k="home" />
            返回工作台
          </Link>
          {mine ? (
            <button
              type="button"
              className="it"
              onClick={() => {
                setPop(null);
                setMetaDraft({ title: meta.title, visibility: meta.visibility });
                setMetaOpen(true);
              }}
            >
              <RvIcon k="save" />
              笔记信息 / 另存 / 可见性
            </button>
          ) : (
            <button
              type="button"
              className="it"
              disabled={copying}
              onClick={() => {
                setPop(null);
                void copyFromReadOnly();
              }}
            >
              <RvIcon k="copy" />
              基于此新建我的笔记
            </button>
          )}
          <button type="button" className="it" onClick={() => setPop('keys')}>
            <RvIcon k="keys" />
            快捷键与手势
          </button>
          <button
            type="button"
            className="it"
            onClick={() => {
              setPop(null);
              fitZoom();
            }}
          >
            <RvIcon k="reset" />
            适应窗口
          </button>
          <button
            type="button"
            className="it"
            onClick={() => {
              setPop(null);
              setFs(!fsRef.current);
            }}
          >
            <RvIcon k="fullscreen" />
            {fullscreen ? '退出全屏' : '全屏评讲'}
          </button>
        </div>
      ) : null}

      {pop === 'keys' ? (
        <div className="rv-pop">
          <h4>快捷键与手势</h4>
          <div className="keys">
            {KEY_ROWS.map(([k, v]) => (
              <React.Fragment key={k}>
                <kbd>{k}</kbd>
                <span>{v}</span>
              </React.Fragment>
            ))}
          </div>
        </div>
      ) : null}

      <Modal
        open={metaOpen}
        title="保存笔记"
        onClose={() => setMetaOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => setMetaOpen(false)}>
              取消
            </button>
            <button className="btn" disabled={copying} onClick={() => void saveAsNew()}>
              另存为新笔记
            </button>
            <button className="btn primary" onClick={() => void saveMeta()}>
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
        <div className="hint mt8">
          快捷键：S 选择 · V 浏览 · B 画笔 · H 高亮 · L 直线 · C 圆 · P 抛物线 · E 橡皮 · Q 选题 · F 全屏 · 0 适应窗口 · R / Shift+R 旋转 15° · PageUp/PageDown 翻页 · D 工具条靠边 · Ctrl+Z 撤销
        </div>
      </Modal>
    </div>
  );
}
