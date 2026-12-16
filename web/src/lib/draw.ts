import type { PageContent, Shape, Stroke } from '../api';

export type Pt = [number, number];
export type Obj = Stroke | Shape;

export function isStroke(o: Obj): o is Stroke {
  return Array.isArray((o as Stroke).points);
}

export function isShape(o: Obj): o is Shape {
  return !isStroke(o);
}

/** 新抛物线模型：顶点 (cx,cy) + 开口长度 len + 曲率 a + 旋转 rot（0 = 开口向上） */
export function isNewParabola(sh: Shape): boolean {
  return sh.type === 'parabola' && typeof sh.cx === 'number' && typeof sh.len === 'number';
}

export function isNewParabolaObj(o: Obj): boolean {
  return isShape(o) && isNewParabola(o);
}

export function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke): void {
  const pts = s.points;
  if (!pts || pts.length === 0) return;
  ctx.save();
  ctx.globalAlpha = s.hl ? 0.36 : 1;
  ctx.strokeStyle = s.color;
  ctx.lineWidth = s.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  if (pts.length === 1) {
    ctx.fillStyle = s.color;
    ctx.beginPath();
    ctx.arc(pts[0][0], pts[0][1], Math.max(0.8, s.width / 2), 0, Math.PI * 2);
    ctx.fill();
  } else {
    ctx.beginPath();
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length - 1; i++) {
      const mx = (pts[i][0] + pts[i + 1][0]) / 2;
      const my = (pts[i][1] + pts[i + 1][1]) / 2;
      ctx.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
    }
    const last = pts[pts.length - 1];
    ctx.lineTo(last[0], last[1]);
    ctx.stroke();
  }
  ctx.restore();
}

/**
 * 抛物线采样点。
 * - 新模型：顶点 (cx,cy)，len 为开口总跨度，a 为曲率，rot 为开口方向（0 上、π 下、-π/2 左、π/2 右）
 * - 旧模型（兼容历史笔记）：x1,y1,x2,y2 为外接矩形，开口向下、顶点在上边中点
 */
export function parabolaPoints(sh: Shape): Pt[] {
  if (isNewParabola(sh)) {
    const n = 44;
    const half = (sh.len || 300) / 2;
    const a = sh.a ?? 0.9;
    const rot = sh.rot ?? 0;
    const cx = sh.cx as number;
    const cy = sh.cy as number;
    const cs = Math.cos(rot);
    const sn = Math.sin(rot);
    const out: Pt[] = [];
    for (let i = 0; i <= n; i++) {
      const u = -1 + (2 * i) / n;
      const lx = u * half;
      const ly = (a * lx * lx) / half; // ly>0 朝开口方向
      const px = lx;
      const py = -ly; // 屏幕 y 轴向下
      out.push([cx + px * cs - py * sn, cy + px * sn + py * cs]);
    }
    return out;
  }
  const midX = (sh.x1 + sh.x2) / 2;
  const halfW = Math.abs(sh.x2 - sh.x1) / 2;
  const topY = Math.min(sh.y1, sh.y2);
  const bottomY = Math.max(sh.y1, sh.y2);
  const out: Pt[] = [];
  const N = 40;
  for (let i = 0; i <= N; i++) {
    const t = -1 + (2 * i) / N;
    out.push([midX + t * halfW, topY + (bottomY - topY) * t * t]);
  }
  return out;
}

export function shapeGeom(sh: Shape): Pt[] {
  if (sh.type === 'line') {
    return [
      [sh.x1 || 0, sh.y1 || 0],
      [sh.x2 || 0, sh.y2 || 0],
    ];
  }
  if (sh.type === 'circle') {
    const cx = ((sh.x1 || 0) + (sh.x2 || 0)) / 2;
    const cy = ((sh.y1 || 0) + (sh.y2 || 0)) / 2;
    const rx = Math.max(Math.abs((sh.x2 || 0) - (sh.x1 || 0)) / 2, 0.5);
    const ry = Math.max(Math.abs((sh.y2 || 0) - (sh.y1 || 0)) / 2, 0.5);
    const out: Pt[] = [];
    for (let i = 0; i <= 72; i++) {
      const t = (i / 72) * Math.PI * 2;
      out.push([cx + rx * Math.cos(t), cy + ry * Math.sin(t)]);
    }
    return out;
  }
  if (sh.type === 'parabola') return parabolaPoints(sh);
  if (sh.type === 'rect') {
    const x = sh.x ?? 0;
    const y = sh.y ?? 0;
    const w = sh.w ?? 0;
    const h = sh.h ?? 0;
    return [
      [x, y],
      [x + w, y],
      [x + w, y + h],
      [x, y + h],
      [x, y],
    ];
  }
  return [];
}

export function drawShape(ctx: CanvasRenderingContext2D, sh: Shape): void {
  if (sh.type === 'rect') {
    const x = Math.min(sh.x ?? 0, (sh.x ?? 0) + (sh.w ?? 0));
    const y = Math.min(sh.y ?? 0, (sh.y ?? 0) + (sh.h ?? 0));
    const w = Math.abs(sh.w ?? 0);
    const h = Math.abs(sh.h ?? 0);
    ctx.save();
    ctx.setLineDash([10, 7]);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = '#0b7285';
    ctx.fillStyle = 'rgba(11,114,133,.06)';
    ctx.fillRect(x, y, w, h);
    ctx.strokeRect(x, y, w, h);
    ctx.setLineDash([]);
    if (sh.no) {
      ctx.fillStyle = '#0b7285';
      ctx.font = '600 17px "Noto Sans SC","PingFang SC","Microsoft YaHei",sans-serif';
      ctx.textBaseline = 'alphabetic';
      const label = `错题 ${sh.no}`;
      const tw = ctx.measureText(label).width;
      const ly = y < 36 ? y + 4 : y - 30; // 贴顶时标签放进框内，避免被页边裁掉
      ctx.fillRect(x, ly, tw + 14, 24);
      ctx.fillStyle = '#fff';
      ctx.fillText(label, x + 7, ly + 18);
    }
    ctx.restore();
    return;
  }
  ctx.save();
  ctx.strokeStyle = sh.color;
  ctx.lineWidth = sh.width;
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.beginPath();
  if (sh.type === 'line') {
    ctx.moveTo(sh.x1, sh.y1);
    ctx.lineTo(sh.x2, sh.y2);
  } else if (sh.type === 'circle') {
    const cx = (sh.x1 + sh.x2) / 2;
    const cy = (sh.y1 + sh.y2) / 2;
    const rx = Math.abs(sh.x2 - sh.x1) / 2;
    const ry = Math.abs(sh.y2 - sh.y1) / 2;
    ctx.ellipse(cx, cy, Math.max(rx, 0.5), Math.max(ry, 0.5), 0, 0, Math.PI * 2);
  } else if (sh.type === 'parabola') {
    const pts = parabolaPoints(sh);
    if (pts.length) {
      ctx.moveTo(pts[0][0], pts[0][1]);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
    }
  }
  ctx.stroke();
  ctx.restore();
}

export function drawPageAnnotations(ctx: CanvasRenderingContext2D, page: PageContent | undefined): void {
  if (!page) return;
  for (const s of page.strokes || []) drawStroke(ctx, s);
  for (const sh of page.shapes || []) drawShape(ctx, sh);
}

export function countAnnotations(content: { pages?: PageContent[] } | null | undefined): number {
  let c = 0;
  for (const pg of content?.pages || []) {
    c += (pg.strokes || []).length + (pg.shapes || []).length + (pg.texts || []).length;
  }
  return c;
}

/* ---------------- 包围盒 ---------------- */

export function strokeBounds(s: Stroke): { x: number; y: number; w: number; h: number } {
  const pts = s.points || [];
  if (pts.length === 0) return { x: 0, y: 0, w: 0, h: 0 };
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const [x, y] of pts) {
    if (x < x1) x1 = x;
    if (y < y1) y1 = y;
    if (x > x2) x2 = x;
    if (y > y2) y2 = y;
  }
  const pad = (s.width || 2) / 2;
  return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
}

export function shapeBounds(sh: Shape): { x: number; y: number; w: number; h: number } {
  const g = shapeGeom(sh);
  let x1 = Infinity;
  let y1 = Infinity;
  let x2 = -Infinity;
  let y2 = -Infinity;
  for (const [x, y] of g) {
    if (x < x1) x1 = x;
    if (y < y1) y1 = y;
    if (x > x2) x2 = x;
    if (y > y2) y2 = y;
  }
  if (!isFinite(x1)) return { x: 0, y: 0, w: 0, h: 0 };
  const pad = (sh.width || 2) / 2;
  return { x: x1 - pad, y: y1 - pad, w: x2 - x1 + pad * 2, h: y2 - y1 + pad * 2 };
}

export function objBounds(o: Obj): { x: number; y: number; w: number; h: number } {
  return isStroke(o) ? strokeBounds(o) : shapeBounds(o);
}

/* ---------------- 距离 / 命中 ---------------- */

function distToSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

function distToPolyline(g: Pt[], x: number, y: number): number {
  if (!g.length) return Infinity;
  if (g.length === 1) return Math.hypot(x - g[0][0], y - g[0][1]);
  let d = Infinity;
  for (let i = 0; i < g.length - 1; i++) {
    d = Math.min(d, distToSeg(x, y, g[i][0], g[i][1], g[i + 1][0], g[i + 1][1]));
  }
  return d;
}

/** 点到批注对象的距离（页面逻辑坐标）；错题框内部视为 0，方便点选 */
export function distToObj(o: Obj, x: number, y: number): number {
  if (isStroke(o)) return distToPolyline(o.points || [], x, y);
  if (o.type === 'rect') {
    const rx = Math.min(o.x ?? 0, (o.x ?? 0) + (o.w ?? 0));
    const ry = Math.min(o.y ?? 0, (o.y ?? 0) + (o.h ?? 0));
    const rw = Math.abs(o.w ?? 0);
    const rh = Math.abs(o.h ?? 0);
    if (x >= rx && x <= rx + rw && y >= ry && y <= ry + rh) return 0;
  }
  return distToPolyline(shapeGeom(o), x, y);
}

export function hitStroke(s: Stroke, x: number, y: number, tol: number): boolean {
  const extra = s.hl ? s.width * 1.2 : s.width / 2;
  return distToObj(s, x, y) <= tol + extra;
}

export function hitShape(sh: Shape, x: number, y: number, tol: number): boolean {
  return distToObj(sh, x, y) <= tol + (sh.width || 2) / 2;
}

/* ---------------- 相似变换（绕 c 缩放 k、旋转 dth、平移 dx,dy） ---------------- */

function makeP(c: Pt, k: number, dth: number, dx: number, dy: number): (x: number, y: number) => Pt {
  const cs = Math.cos(dth);
  const sn = Math.sin(dth);
  return (x: number, y: number): Pt => {
    const px = (x - c[0]) * k;
    const py = (y - c[1]) * k;
    return [c[0] + px * cs - py * sn + dx, c[1] + px * sn + py * cs + dy];
  };
}

export function xformStroke(s: Stroke, c: Pt, k: number, dth: number, dx: number, dy: number): Stroke {
  const P = makeP(c, k, dth, dx, dy);
  return { ...s, points: (s.points || []).map(([x, y]) => P(x, y)) };
}

export function xformShape(sh: Shape, c: Pt, k: number, dth: number, dx: number, dy: number): Shape {
  const P = makeP(c, k, dth, dx, dy);
  if (sh.type === 'line') {
    const a = P(sh.x1, sh.y1);
    const b = P(sh.x2, sh.y2);
    return { ...sh, x1: a[0], y1: a[1], x2: b[0], y2: b[1] };
  }
  if (sh.type === 'circle') {
    const cx = (sh.x1 + sh.x2) / 2;
    const cy = (sh.y1 + sh.y2) / 2;
    const rx = (Math.abs(sh.x2 - sh.x1) / 2) * k;
    const ry = (Math.abs(sh.y2 - sh.y1) / 2) * k;
    const p = P(cx, cy);
    return { ...sh, x1: p[0] - rx, y1: p[1] - ry, x2: p[0] + rx, y2: p[1] + ry };
  }
  if (sh.type === 'parabola' && isNewParabola(sh)) {
    const p = P(sh.cx as number, sh.cy as number);
    return { ...sh, cx: p[0], cy: p[1], len: (sh.len || 300) * k, a: (sh.a ?? 0.9) * k, rot: (sh.rot ?? 0) + dth };
  }
  // 旧抛物线 / 错题框：按外接矩形变换
  const isRect = sh.type === 'rect';
  const x0 = isRect ? sh.x ?? 0 : sh.x1;
  const y0 = isRect ? sh.y ?? 0 : sh.y1;
  const w = isRect ? sh.w ?? 0 : sh.x2 - sh.x1;
  const h = isRect ? sh.h ?? 0 : sh.y2 - sh.y1;
  const a = P(x0, y0);
  const b = P(x0 + w, y0 + h);
  const nx = Math.min(a[0], b[0]);
  const ny = Math.min(a[1], b[1]);
  const nw = Math.abs(b[0] - a[0]);
  const nh = Math.abs(b[1] - a[1]);
  if (isRect) return { ...sh, x: nx, y: ny, w: nw, h: nh, x1: nx, y1: ny, x2: nx + nw, y2: ny + nh };
  return { ...sh, x1: nx, y1: ny, x2: nx + nw, y2: ny + nh };
}

export function transformObj(o: Obj, c: Pt, k: number, dth: number, dx: number, dy: number): Obj {
  return isStroke(o) ? xformStroke(o, c, k, dth, dx, dy) : xformShape(o, c, k, dth, dx, dy);
}

export function translateStroke(s: Stroke, dx: number, dy: number): Stroke {
  return xformStroke(s, [0, 0], 1, 0, dx, dy);
}

export function translateShape(sh: Shape, dx: number, dy: number): Shape {
  return xformShape(sh, [0, 0], 1, 0, dx, dy);
}
