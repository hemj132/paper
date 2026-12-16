import type { PageContent, Shape, Stroke } from '../api';

export function drawStroke(ctx: CanvasRenderingContext2D, s: Stroke): void {
  const pts = s.points;
  if (!pts || pts.length === 0) return;
  ctx.save();
  ctx.globalAlpha = s.hl ? 0.34 : 1;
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

export function parabolaPoints(sh: Shape): [number, number][] {
  const midX = (sh.x1 + sh.x2) / 2;
  const halfW = Math.abs(sh.x2 - sh.x1) / 2;
  const topY = Math.min(sh.y1, sh.y2);
  const bottomY = Math.max(sh.y1, sh.y2);
  const out: [number, number][] = [];
  const N = 40;
  for (let i = 0; i <= N; i++) {
    const t = -1 + (2 * i) / N;
    out.push([midX + t * halfW, topY + (bottomY - topY) * t * t]);
  }
  return out;
}

export function drawShape(ctx: CanvasRenderingContext2D, sh: Shape): void {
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
    ctx.moveTo(pts[0][0], pts[0][1]);
    for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i][0], pts[i][1]);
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

function distToSeg(px: number, py: number, x1: number, y1: number, x2: number, y2: number): number {
  const dx = x2 - x1;
  const dy = y2 - y1;
  const len2 = dx * dx + dy * dy;
  if (len2 === 0) return Math.hypot(px - x1, py - y1);
  let t = ((px - x1) * dx + (py - y1) * dy) / len2;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(px - (x1 + t * dx), py - (y1 + t * dy));
}

export function hitStroke(s: Stroke, x: number, y: number, tol: number): boolean {
  const t = tol + s.width / 2;
  const pts = s.points;
  if (!pts || pts.length === 0) return false;
  if (pts.length === 1) return Math.hypot(x - pts[0][0], y - pts[0][1]) <= t;
  for (let i = 0; i < pts.length - 1; i++) {
    if (distToSeg(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) <= t) return true;
  }
  return false;
}

export function hitShape(sh: Shape, x: number, y: number, tol: number): boolean {
  const t = tol + sh.width / 2;
  if (sh.type === 'line') {
    return distToSeg(x, y, sh.x1, sh.y1, sh.x2, sh.y2) <= t;
  }
  if (sh.type === 'circle') {
    const cx = (sh.x1 + sh.x2) / 2;
    const cy = (sh.y1 + sh.y2) / 2;
    const rx = Math.max(Math.abs(sh.x2 - sh.x1) / 2, 0.5);
    const ry = Math.max(Math.abs(sh.y2 - sh.y1) / 2, 0.5);
    const nx = (x - cx) / rx;
    const ny = (y - cy) / ry;
    const r = Math.hypot(nx, ny);
    // 点到椭圆的近似距离：沿径向缩放后换算
    const approx = Math.abs(r - 1) * Math.min(rx, ry);
    return approx <= t || r < 0.15;
  }
  if (sh.type === 'parabola') {
    const pts = parabolaPoints(sh);
    for (let i = 0; i < pts.length - 1; i++) {
      if (distToSeg(x, y, pts[i][0], pts[i][1], pts[i + 1][0], pts[i + 1][1]) <= t) return true;
    }
  }
  return false;
}

export function translateStroke(s: Stroke, dx: number, dy: number): Stroke {
  return { ...s, points: s.points.map(([x, y]) => [x + dx, y + dy] as [number, number]) };
}

export function translateShape(sh: Shape, dx: number, dy: number): Shape {
  return { ...sh, x1: sh.x1 + dx, y1: sh.y1 + dy, x2: sh.x2 + dx, y2: sh.y2 + dy };
}
