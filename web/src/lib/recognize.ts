import type { Question } from '../api';

export type QItem = Required<Pick<Question, 'no' | 'pageNo' | 'bbox' | 'snippet' | 'source'>>;
export type OcrLine = { text: string; x0: number; y0: number; x1: number; y1: number; col?: number };

/** 行首题号解析结果（供二次识别与上传页共用） */
export type LeadNo = { no: number; rest: string };

/**
 * 行首噪声字符：OCR 常在题号前插入引号、圆点、竖线、破折号等。
 * 注意不要把数字或合法分隔符放进去。
 */
const LEAD_NOISE = /^["“”'‘’`。，,、;；:：|｜丨!！?？\-—_~·*\s]+/;

const FULLWIDTH_DIGITS = '０１２３４５６７８９';
const ASCII_DIGITS = '0123456789';

/** 全角数字转半角，去掉零宽字符与多余首尾空白 */
export function normalizeOcrText(raw: string): string {
  let t = String(raw || '').replace(/[\u200b-\u200f\ufeff]/g, '').replace(/\u3000/g, ' ');
  t = t.replace(/[０-９]/g, (c) => ASCII_DIGITS[FULLWIDTH_DIGITS.indexOf(c)] ?? c);
  return t.trim();
}

/**
 * 解析行首题号。
 * 兼容：1. / 1．/ 1、/ 1: / 1) / 1）/ 第1题 / OCR 把 1 认成 l/I/|、0 认成 O，以及红笔圈注导致的 7| 这类分隔符。
 * 排除：（1）小问行、A./B./C./D. 选项行、试卷页脚、小数（3.14）。
 */
export function parseQuestionNo(raw: string): { no: number; rest: string } | null {
  const t = normalizeOcrText(raw);
  if (!t) return null;
  // 小问行：（1）(2) 【1】 等
  if (/^[（(【\[]\s*\d{1,2}\s*[)）】\]]/.test(t)) return null;
  // 选项行：A. / B、/ C) ...
  if (/^[A-DＡ-Ｄa-d]\s*[.．、:：)）]/.test(t)) return null;
  // 页脚：试卷 第 1 页（共 6 页）
  if (/^试卷\s*第/.test(t) || /^第\s*\d+\s*页\s*[（(]?\s*共/.test(t)) return null;
  // 去掉行首误识别的杂符号（如 "| -|"），但保留数字/字母数字混淆字符
  let s = t.replace(/^[|｜丨!！\-—_~·\s]+/, '');
  if (!s) return null;
  // 第 N 题 格式
  const mCn = s.match(/^第\s*([0-9lIO|｜]{1,3})\s*题\s*(.*)$/);
  let tok = '';
  let sep = '';
  let rest = '';
  if (mCn) {
    tok = mCn[1];
    rest = mCn[2] || '';
  } else {
    const m = s.match(/^([0-9lIOo|｜]{1,3})\s*([.．、:：)）|｜丨,，])\s*(.*)$/);
    if (!m) return null;
    tok = m[1];
    sep = m[2];
    rest = m[3] || '';
  }
  // 数字混淆纠正：l/I/| → 1，O/o → 0
  tok = tok.replace(/[lI|｜]/g, '1').replace(/[Oo]/g, '0');
  if (!/^\d{1,3}$/.test(tok)) return null;
  const no = Number(tok);
  if (no < 1 || no > 200) return null;
  // 小数保护：1.5 / 2,5 不是题号
  if (sep && /^[.．,，]/.test(sep) && /^\d/.test(rest)) return null;
  if (!rest.trim()) return null;
  return { no, rest: rest.trim() };
}

/** 清理题干摘要：去掉 OCR 在汉字之间插入的空格、题后分值标注（如「（8 分）」）等 */
export function cleanSnippet(raw: string, maxLen = 60): string {
  let t = normalizeOcrText(raw);
  t = t.replace(/^[（(〈<]\s*\d{1,3}\s*分\s*[)）〉>]\s*/, '');
  for (let k = 0; k < 4; k++) {
    t = t.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1');
    t = t.replace(/([\u4e00-\u9fff])\s+([，。、；：？！）】》”’])/g, '$1$2');
    t = t.replace(/([，。、；：？！（【《“‘])\s+([\u4e00-\u9fff])/g, '$1$2');
    t = t.replace(/([\u4e00-\u9fff])\s+([0-9A-Za-z])/g, '$1$2');
    t = t.replace(/([0-9A-Za-z])\s+([\u4e00-\u9fff])/g, '$1$2');
  }
  t = t.replace(/\s+/g, ' ').trim();
  return t.slice(0, maxLen);
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

function round4(v: number): number {
  return Number(v.toFixed(4));
}

/**
 * 从带坐标的文本行中识别题号并计算每题 bbox。
 * bbox 归一化到整页，x 固定整行宽度（0.04–0.96），y 从本题起始行到下一题起始行（或页脚/页底）。
 */
export function detectQuestionsFromLines(
  lines: OcrLine[],
  pageW: number,
  pageH: number,
  pageNo: number,
  existingNos: Set<number>,
  options: { bottomLimit?: number } = {},
): QItem[] {
  if (!pageW || !pageH || !lines.length) return [];
  const sorted = [...lines].sort((a, b) => a.y0 - b.y0 || a.x0 - b.x0);
  // 页脚位置：试卷 第 N 页（共 M 页）
  let contentBottom = pageH * 0.97;
  for (const l of sorted) {
    const nt = normalizeOcrText(l.text);
    if (/^试卷\s*第/.test(nt) || /^第\s*\d+\s*页\s*[（(]?\s*共/.test(nt)) {
      if (l.y0 > pageH * 0.8) contentBottom = Math.min(contentBottom, l.y0 - pageH * 0.006);
    }
  }
  if (options.bottomLimit) contentBottom = Math.min(contentBottom, options.bottomLimit * pageH);

  const seen = new Set<number>();
  const starts: { no: number; top: number; bottom: number; rest: string }[] = [];
  for (const l of sorted) {
    const r = parseQuestionNo(l.text);
    if (!r) continue;
    if (seen.has(r.no) || existingNos.has(r.no)) continue;
    seen.add(r.no);
    starts.push({ no: r.no, top: l.y0, bottom: l.y1, rest: r.rest });
  }
  // 只保留从上到下题号递增的序列，过滤 OCR 误读出的乱序假题号
  const monotonic: typeof starts = [];
  for (const s of starts) {
    if (monotonic.length === 0) {
      monotonic.push(s);
    } else {
      const prev = monotonic[monotonic.length - 1];
      if (s.no > prev.no) monotonic.push(s);
      else if (s.no < prev.no && prev.no - s.no > 15) continue; // 明显误读
      // 其它重复/回退忽略
    }
  }

  // 大题标题行（一、选择题 / 二、填空题 / （三）解答题）不应计入上一题的 bbox
  const headingTops: number[] = [];
  for (const l of sorted) {
    const nt = normalizeOcrText(l.text);
    if (/^[一二三四五六七八九十]+\s*[、.．]/.test(nt) || /^[（(]\s*[一二三四五六七八九十]+\s*[)）]/.test(nt) || /^第\s*[ⅠⅡⅢIVX]+\s*卷/.test(nt)) {
      headingTops.push(l.y0);
    }
  }

  const out: QItem[] = [];
  for (let i = 0; i < monotonic.length; i++) {
    const cur = monotonic[i];
    const nextTop = i + 1 < monotonic.length ? monotonic[i + 1].top : contentBottom;
    let endLimit = Math.min(nextTop - 4, contentBottom);
    for (const h of headingTops) {
      if (h > cur.bottom && h < endLimit) {
        endLimit = h - 4;
        break;
      }
    }
    const padTop = Math.max(4, (cur.bottom - cur.top) * 0.25);
    const top = clamp(cur.top - padTop, 0, pageH);
    const bottom = clamp(Math.max(top + (cur.bottom - cur.top), endLimit), top + 10, contentBottom);
    const y = clamp(top / pageH, 0, 0.985);
    const h = clamp((bottom - top) / pageH, 0.012, 0.985 - y);
    out.push({
      no: cur.no,
      pageNo,
      bbox: { x: 0.04, y: round4(y), w: 0.92, h: round4(h) },
      snippet: cleanSnippet(cur.rest),
      source: 'auto',
    });
  }
  return out;
}

/**
 * OCR 预处理：放大到约 1900px 宽（Tesseract 在 300DPI 左右更准）、转灰度、1% 截断自动对比度拉伸。
 * 返回新画布；OCR 坐标需乘以 (原宽 / 新宽) 映射回原底图坐标。
 */
export function prepareOcrCanvas(src: HTMLCanvasElement, targetWidth = 1900): HTMLCanvasElement {
  const scale = clamp(targetWidth / Math.max(1, src.width), 1, 2.2);
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(src.width * scale));
  out.height = Math.max(1, Math.round(src.height * scale));
  const ctx = out.getContext('2d', { willReadFrequently: true });
  if (!ctx) return src;
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, out.width, out.height);
  ctx.drawImage(src, 0, 0, out.width, out.height);
  try {
    const img = ctx.getImageData(0, 0, out.width, out.height);
    const d = img.data;
    const hist = new Uint32Array(256);
    for (let i = 0; i < d.length; i += 4) {
      const g = (d[i] * 0.299 + d[i + 1] * 0.587 + d[i + 2] * 0.114) | 0;
      d[i] = d[i + 1] = d[i + 2] = g;
      hist[g]++;
    }
    const total = d.length / 4;
    const cut = Math.floor(total * 0.01);
    let lo = 0;
    let hi = 255;
    let acc = 0;
    for (let v = 0; v < 256; v++) {
      acc += hist[v];
      if (acc > cut) {
        lo = v;
        break;
      }
    }
    acc = 0;
    for (let v = 255; v >= 0; v--) {
      acc += hist[v];
      if (acc > cut) {
        hi = v;
        break;
      }
    }
    if (hi <= lo + 8) {
      lo = 0;
      hi = 255;
    }
    const lut = new Uint8Array(256);
    const span = hi - lo || 1;
    for (let v = 0; v < 256; v++) {
      lut[v] = clamp(Math.round(((v - lo) * 255) / span), 0, 255);
    }
    for (let i = 0; i < d.length; i += 4) {
      const g = lut[d[i]];
      d[i] = g;
      d[i + 1] = g;
      d[i + 2] = g;
    }
    ctx.putImageData(img, 0, 0);
  } catch {
    /* 灰度化失败时保留原图 */
  }
  return out;
}

/** 创建 OCR worker（自托管 worker/core/语言包，避免依赖境外 CDN） */
export async function createOcrWorker(onStatus?: (status: string, progress: number) => void): Promise<any> {
  const mod: any = await import('tesseract.js');
  const createWorker = mod.createWorker || mod.default?.createWorker;
  return createWorker('chi_sim+eng', 1, {
    workerPath: '/ocr/worker.min.js',
    corePath: '/ocr',
    langPath: '/ocr/lang',
    gzip: false,
    workerBlobURL: false,
    logger: (m: any) => {
      if (m?.status && onStatus) onStatus(String(m.status), Number(m.progress) || 0);
    },
  });
}

/**
 * 从行首解析题号；兼容 OCR 常见误识别（工/T/丁→1、引号与圆点噪声），
 * 排除小问 / 选项 / 页脚 /「第 N 题图」。供二次识别与上传页共用。
 */
export function parseLeadNumber(raw: string): LeadNo | null {
  const s = normalizeOcrText(raw);
  if (!s) return null;
  if (/^[（(【\[]\s*\d{1,2}\s*[)）】\]]/.test(s)) return null;
  if (/^[A-DＡ-Ｄa-d]\s*[.．、:：)）]/.test(s)) return null;
  if (/^试卷\s*第/.test(s)) return null;
  if (/^第\s*\d+\s*页\s*[（(]?\s*共/.test(s)) return null;
  if (/^第\s*\d+\s*题\s*图/.test(s)) return null; // 「第9题图」是图注，不是题号
  let t = s.replace(LEAD_NOISE, '');
  if (!t) return null;
  const sec = t.match(/^第\s*([0-9lIO|｜工Tt丁]{1,3})\s*题\s*(.*)$/);
  let num = '';
  let sep = '';
  let rest = '';
  if (sec) {
    num = sec[1];
    rest = sec[2] || '';
  } else {
    const m = t.match(/^([0-9lIOo|｜工Tt丁]{1,3})\s*([.．、:：)）|｜丨,，])\s*(.*)$/);
    if (!m) return null;
    num = m[1];
    sep = m[2];
    rest = m[3] || '';
  }
  num = num.replace(/[lI|｜工Tt丁]/g, '1').replace(/[Oo]/g, '0');
  if (!/^\d{1,3}$/.test(num)) return null;
  const no = Number(num);
  if (no < 1 || no > 200) return null;
  if (sep && /^[.．,，]/.test(sep) && /^\d/.test(rest)) return null; // 小数 1.5
  if (!rest.trim()) return null;
  return { no, rest: rest.trim() };
}

/** 检测页面是否为双栏：在中部 34%–66% 宽度内找足够宽的空白竖带，返回切点 x；单栏返回 null */
export function detectColumnSplit(canvas: HTMLCanvasElement): number | null {
  const W = canvas.width;
  const H = canvas.height;
  if (W < 600 || H < 600) return null;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = canvas.getContext('2d', { willReadFrequently: true });
  } catch {
    return null;
  }
  if (!ctx) return null;
  let img: ImageData;
  try {
    img = ctx.getImageData(0, 0, W, H);
  } catch {
    return null;
  }
  const d = img.data;
  const colInk = new Uint32Array(W);
  const yStart = Math.floor(H * 0.06);
  const yEnd = Math.floor(H * 0.94);
  for (let y = yStart; y < yEnd; y += 3) {
    const row = y * W;
    for (let x = 0; x < W; x++) {
      const i = (row + x) * 4;
      const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
      if (g < 180) colInk[x]++;
    }
  }
  const lo = Math.floor(W * 0.30);
  const hi = Math.floor(W * 0.70);
  // 中缝是「低墨迹带」而非纯白：允许每行有约 2% 的采样列带墨迹
  const threshold = Math.max(1, Math.floor(((yEnd - yStart) / 3) * 0.02));
  let bestStart = -1;
  let bestLen = 0;
  let curStart = -1;
  let curLen = 0;
  for (let x = lo; x <= hi; x++) {
    if (colInk[x] <= threshold) {
      if (curStart < 0) curStart = x;
      curLen++;
    } else {
      if (curLen > bestLen) {
        bestLen = curLen;
        bestStart = curStart;
      }
      curStart = -1;
      curLen = 0;
    }
  }
  if (curLen > bestLen) {
    bestLen = curLen;
    bestStart = curStart;
  }
  if (bestStart < 0 || bestLen < Math.floor(W * 0.008)) return null;
  return bestStart + bestLen / 2;
}

function cropCanvas(src: HTMLCanvasElement, x: number, y: number, w: number, h: number): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = Math.max(1, Math.round(w));
  out.height = Math.max(1, Math.round(h));
  const ctx = out.getContext('2d');
  if (ctx) {
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, out.width, out.height);
    ctx.drawImage(src, x, y, w, h, 0, 0, out.width, out.height);
  }
  return out;
}

/**
 * 裁出行首题号数字区域（单位数/两位数都支持），用列投影 + 字形高度区分数字与分隔符：
 * - 连续墨迹段中，高度与数字相近、间距小的段视为题号数字（1~2 位）；
 * - 明显高出数字的竖线「|」视为分隔符，截断不纳入（避免被数字引擎认成 1，导致 7 → 71）。
 */
function cropLeadingDigit(src: HTMLCanvasElement, l: OcrLine): HTMLCanvasElement | null {
  const W = src.width;
  const H = src.height;
  let ctx: CanvasRenderingContext2D | null = null;
  try {
    ctx = src.getContext('2d', { willReadFrequently: true });
  } catch {
    return null;
  }
  if (!ctx) return null;
  const y0 = Math.max(0, Math.round(l.y0) - 4);
  const y1 = Math.min(H, Math.round(l.y1) + 4);
  const x0 = Math.max(0, Math.round(l.x0) - 4);
  const x1 = Math.min(W, x0 + 200);
  const w = x1 - x0;
  const h = y1 - y0;
  if (w < 6 || h < 6) return null;
  let img: ImageData;
  try {
    img = ctx.getImageData(x0, y0, w, h);
  } catch {
    return null;
  }
  const d = img.data;
  const colInk = new Uint32Array(w);
  const colTop = new Int16Array(w).fill(-1);
  const colBot = new Int16Array(w).fill(-1);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const g = (d[i] * 299 + d[i + 1] * 587 + d[i + 2] * 114) / 1000;
      if (g < 140) {
        colInk[x]++;
        if (colTop[x] < 0) colTop[x] = y;
        colBot[x] = y;
      }
    }
  }
  // 找出所有连续墨迹段及其垂直范围
  type Run = { x0: number; x1: number; top: number; bot: number };
  const runs: Run[] = [];
  let cur: Run | null = null;
  for (let x = 0; x < w; x++) {
    if (colInk[x] > 0) {
      if (!cur) cur = { x0: x, x1: x, top: colTop[x], bot: colBot[x] };
      else {
        cur.x1 = x;
        if (colTop[x] >= 0 && (cur.top < 0 || colTop[x] < cur.top)) cur.top = colTop[x];
        if (colBot[x] > cur.bot) cur.bot = colBot[x];
      }
    } else if (cur) {
      runs.push(cur);
      cur = null;
    }
  }
  if (cur) runs.push(cur);
  if (!runs.length) return null;

  // 首个墨迹段视为数字基准，记录其高度；只纳入高度相近、间距小的连续数字段
  const ref = runs[0];
  const refH = Math.max(1, ref.bot - ref.top + 1);
  let lastX1 = ref.x1;
  let lastIncluded = ref;
  for (let i = 1; i < runs.length && i <= 3; i++) {
    const r = runs[i];
    const rh = Math.max(1, r.bot - r.top + 1);
    const gap = r.x0 - lastX1;
    // 间距过大或高度明显超出（分隔符竖线/标点）则停止
    if (gap > Math.max(6, refH * 0.6)) break;
    if (rh > refH * 1.45) break;
    if (rh < refH * 0.45) break; // 点号等小标点
    lastIncluded = r;
    lastX1 = r.x1;
  }
  const pad = 4;
  const cx0 = Math.max(0, x0 + ref.x0 - pad);
  const cx1 = Math.min(W, x0 + lastIncluded.x1 + 1 + pad);
  const cropW = cx1 - cx0;
  if (cropW < 4) return null;
  return cropCanvas(src, cx0, y0, cropW, h);
}

function linesFromBlocks(data: any): OcrLine[] {
  const lines: OcrLine[] = [];
  for (const b of data?.blocks || []) {
    for (const p of b.paragraphs || []) {
      for (const l of p.lines || []) {
        const text = normalizeOcrText(l.text || '');
        if (!text) continue;
        const bb = l.bbox || {};
        lines.push({
          text,
          x0: Number(bb.x0) || 0,
          y0: Number(bb.y0) || 0,
          x1: Number(bb.x1) || 0,
          y1: Number(bb.y1) || 0,
        });
      }
    }
  }
  return lines;
}

/** 创建数字专用 worker，仅用于行首题号二次识别（懒加载、复用） */
export async function createDigitWorker(): Promise<any> {
  const mod: any = await import('tesseract.js');
  const createWorker = mod.createWorker || mod.default?.createWorker;
  const w = await createWorker('eng', 1, {
    workerPath: '/ocr/worker.min.js',
    corePath: '/ocr',
    langPath: '/ocr/lang',
    gzip: false,
    workerBlobURL: false,
  });
  await w.setParameters({ tessedit_char_whitelist: '0123456789.．、)）', tessedit_pageseg_mode: '7' });
  return w;
}

/**
 * 用 OCR worker 识别画布，返回带像素坐标的文本行。
 * - 双栏页按中缝切成左右两栏分别识别，避免左右栏文字被拼到同一行、题号被挤到行中间；
 * - 对「疑似题号但首字符被误认」的行，用数字 worker 做行首窄条二次识别；
 * - 行统一带 col（0 单栏/左栏，1 右栏），供上层按栏内顺序解析题号。
 */
export async function recognizeLines(
  worker: any,
  canvas: HTMLCanvasElement,
  digitWorker?: any,
  onStatus?: (status: string, progress: number) => void,
): Promise<OcrLine[]> {
  const W = canvas.width;
  const H = canvas.height;
  const split = detectColumnSplit(canvas);
  let lines: OcrLine[] = [];

  if (split !== null) {
    const pad = Math.max(8, Math.round(W * 0.004));
    const left = cropCanvas(canvas, 0, 0, split + pad, H);
    const rightX = Math.max(0, split - pad);
    const right = cropCanvas(canvas, rightX, 0, W - rightX, H);
    if (onStatus) onStatus('双栏分栏识别', 0);
    const rL = await worker.recognize(left, {}, { blocks: true, text: true });
    const lL = linesFromBlocks(rL?.data || {});
    lL.forEach((l) => { l.col = 0; });
    if (onStatus) onStatus('双栏分栏识别', 0.5);
    const rR = await worker.recognize(right, {}, { blocks: true, text: true });
    const lR = linesFromBlocks(rR?.data || {});
    lR.forEach((l) => {
      l.x0 += rightX;
      l.x1 += rightX;
      l.col = 1;
    });
    // 阅读顺序：左栏自上而下，再右栏自上而下（保证题号单调递增）
    lines = [...lL.sort((a, b) => a.y0 - b.y0), ...lR.sort((a, b) => a.y0 - b.y0)];
  } else {
    const res = await worker.recognize(canvas, {}, { blocks: true, text: true });
    lines = linesFromBlocks(res?.data || {});
    lines.forEach((l) => { l.col = 0; });
    if (lines.length === 0 && res?.data?.text) {
      const raw = String(res.data.text)
        .split(/\r?\n/)
        .map((s) => normalizeOcrText(s))
        .filter(Boolean);
      raw.forEach((text, i) => {
        lines.push({ text, x0: 0, x1: W, y0: (i / raw.length) * H, y1: ((i + 1) / raw.length) * H, col: 0 });
      });
    }
  }

  // 行首题号二次识别：仅对疑似行处理（数量少），避免整体拖慢
  if (digitWorker) {
    for (const l of lines) {
      if (parseLeadNumber(l.text)) continue; // 已能解析，跳过
      const s = normalizeOcrText(l.text);
      // 疑似题号行：OCR 把题号数字认错/认丢的常见形态
      // - 工/丁/T/t 开头（1 的误识别）
      // - 引号后跟数字
      // - 噪声符号（?| 等）后直接跟汉字（数字 7 被认成 ? 等）
      const suspect =
        /^[工丁Tt]\s+[\u4e00-\u9fff]/.test(s) ||
        /^["“”']\s*\d/.test(s) ||
        /^[?？|｜丨!！]+\s*[\u4e00-\u9fff]/.test(s);
      if (!suspect) continue;
      try {
        const strip = cropLeadingDigit(canvas, l) || cropCanvas(
          canvas,
          Math.max(0, Math.round(l.x0) - 3),
          Math.max(0, Math.round(l.y0) - 4),
          130,
          Math.max(14, Math.round(l.y1 - l.y0) + 8),
        );
        const r = await digitWorker.recognize(strip);
        // 裁掉竖线分隔符后，结果应是 1~2 位数字
        const m = String(r?.data?.text || '').match(/(\d{1,2})/);
        if (m) l.text = `${m[1]}. ${s.replace(LEAD_NOISE, '')}`;
      } catch {
        /* 二次识别失败则保留原文本 */
      }
    }
  }

  return lines;
}
