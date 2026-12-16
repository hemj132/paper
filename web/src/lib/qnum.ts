/**
 * 两级题号（章/大题 + 章内题号）工具与识别。
 *
 * 数据模型：
 *   section     一级序号（1,2,3...），按章/大题在卷内出现顺序递增
 *   sectionLabel 一级标题原文（如「一、选择题」「第一章 数与式」），可手动改
 *   no          二级题号，章内从 1 开始
 * 唯一键：section:no
 *
 * 说明：原 recognize.ts 提供 OCR worker 与底层文本清洗，本模块在其之上
 * 实现「章节识别 + 章内题号」逻辑，不修改受保护文件。
 */
import { createOcrWorker, createDigitWorker, prepareOcrCanvas, recognizeLines, parseLeadNumber } from './recognize';
export { createOcrWorker, createDigitWorker, prepareOcrCanvas, recognizeLines, parseLeadNumber };

export type BBox = { x: number; y: number; w: number; h: number };

export type QItem = {
  section: number;
  sectionLabel: string;
  no: number;
  pageNo: number;
  bbox: BBox;
  snippet: string;
  source: 'auto' | 'manual';
};

export type SecMark = { section: number; label: string; top: number; bottom: number };

type Line = { text: string; x0: number; y0: number; x1: number; y1: number; col?: number };

/** 阅读顺序：按栏优先（左→右），栏内自上而下 */
function readingOrder(a: Line, b: Line): number {
  const ca = a.col ?? 0;
  const cb = b.col ?? 0;
  if (ca !== cb) return ca - cb;
  return a.y0 - b.y0 || a.x0 - b.x0;
}

const DIGITS = '0123456789';
const FULLWIDTH = '０１２３４５６７８９';
const CN = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];

export function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
export function round4(n: number): number {
  return Number(n.toFixed(4));
}

/** 数字转中文序号：1→一, 10→十, 11→十一, 21→二十一, 100→一百 */
export function cn(n: number): string {
  n = Math.max(1, Math.floor(n) || 1);
  if (n < 10) return CN[n];
  if (n === 10) return '十';
  if (n < 20) return '十' + CN[n - 10];
  if (n < 100) return CN[Math.floor(n / 10)] + '十' + (n % 10 ? CN[n % 10] : '');
  return String(n);
}

/** 中文数字/阿拉伯数字转数值（用于识别章节序号） */
function toNum(s: string): number {
  s = String(s || '').trim();
  if (/^\d+$/.test(s)) return Number(s);
  if (s === '十') return 10;
  if (s.startsWith('十')) return 10 + (CN.indexOf(s.slice(1)) >= 0 ? CN.indexOf(s.slice(1)) : 0);
  if (s.includes('十')) {
    const [a, b] = s.split('十');
    return (CN.indexOf(a) >= 0 ? CN.indexOf(a) : Number(a) || 0) * 10 + (b ? CN.indexOf(b) >= 0 ? CN.indexOf(b) : Number(b) || 0 : 0);
  }
  return CN.indexOf(s) >= 0 ? CN.indexOf(s) : 0;
}

/** 清洗 OCR 文本：去零宽、全角数字转半角、合并汉字间多余空格 */
export function cleanText(raw: string): string {
  let s = String(raw || '')
    .replace(/[\u200b-\u200f\ufeff]/g, '')
    .replace(/\u3000/g, ' ');
  s = s.replace(/[０-９]/g, (c) => DIGITS[FULLWIDTH.indexOf(c)] ?? c);
  return s.trim();
}

/** 解析行首二级题号，返回 {no, rest}；排除小问、选项、页脚、小数、图注，兼容 OCR 误识别 */
export function parseQuestionNo(raw: string): { no: number; rest: string } | null {
  return parseLeadNumber(raw);
}

/** 题干摘要清洗 */
export function cleanSnippet(raw: string, max = 60): string {
  let s = cleanText(raw).replace(/^[（(〈<]\s*\d{1,3}\s*分\s*[)）〉>]\s*/, '');
  for (let i = 0; i < 4; i++) {
    s = s.replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1');
    s = s.replace(/([\u4e00-\u9fff])\s+([，。、；：？！）】》”’])/g, '$1$2');
    s = s.replace(/([，。、；：？！（【《“‘])\s+([\u4e00-\u9fff])/g, '$1$2');
    s = s.replace(/([\u4e00-\u9fff])\s+([0-9A-Za-z])/g, '$1$2');
    s = s.replace(/([0-9A-Za-z])\s+([0-9A-Za-z])/g, '$1$2');
  }
  return s.replace(/\s+/g, ' ').trim().slice(0, max);
}

/** 显示标签：一、1 */
export function qLabel(q: { section: number; no: number }): string {
  return `${cn(q.section)}、${q.no}`;
}
/** 完整标签（带章节名）：一、选择题 · 1 */
export function qFullLabel(q: { section: number; sectionLabel?: string; no: number }): string {
  const c = cn(q.section);
  const l = (q.sectionLabel || '').trim();
  return l ? `${c}、${l.replace(/^[一二三四五六七八九十\d]+\s*[、．.]\s*/, '')} · ${q.no}` : `${c}、${q.no}`;
}
/** 唯一键：section:no */
export function qKey(q: { section: number; no: number }, paperId = ''): string {
  return paperId ? `${paperId}:${q.section}:${q.no}` : `${q.section}:${q.no}`;
}

/** 解析一级标题行（章/大题标记），返回 {序, 标题}；非标题返回 null */
export function parseSectionHeading(raw: string): { no: number; label: string } | null {
  // OCR 常把汉字间插入空格且把「题」误识为「顾/愿」，先合并空格
  let s = cleanSnippet(raw, 80);
  if (!s) return null;
  // 标题总在行首括号前，截掉《(（：:后的说明文字（书名号/括号都常见）
  s = s.split(/[（(《〈：:]/)[0].trim();
  if (!s || s.length > 60) return null;
  // 第X章 / 第X讲 / 第X节 / 第X部分：教辅资料常见，OCR 可能带前缀噪声，非行首匹配
  let m = s.match(/第\s*([0-9一二三四五六七八九十]+)\s*([章讲节篇部])\s*(.*)$/);
  if (m) {
    const n = toNum(m[1]);
    const name = m[3] ? `${m[1]}${m[2]} ${m[3]}` : `${m[1]}${m[2]}`;
    return n > 0 ? { no: n, label: cleanSnippet(name, 30) } : null;
  }
  // 一、选择题 / 二．填空题 / 三.解答题（大题标记）
  m = s.match(/^([一二三四五六七八九十]+)\s*[、．.]\s*(.{1,24})$/);
  if (m) {
    const rest = m[2];
    // 题常被 OCR 读成「顾/愿/題」，选择题→选择顾等；放宽到含"题类"字样或短语
    if (/题|顾|願|願|选择|填空|解答|判断|证明|计算|应用|综合|基础|提升|拓展|考点|方法|实验|探究/.test(rest) || rest.length <= 8) {
      const n = toNum(m[1]);
      return n > 0 ? { no: n, label: cleanSnippet(`${m[1]}、${rest.split(/[（(：:]/)[0]}`, 30) } : null;
    }
  }
  // （一）... / (一)...
  m = s.match(/^[（(]\s*([一二三四五六七八九十]+)\s*[)）]\s*(.{1,20})$/);
  if (m) {
    const n = toNum(m[1]);
    const rest = m[2];
    if (n > 0 && (/题|选择|填空|解答|部分/.test(rest) || rest.length <= 8)) {
      return { no: n, label: cleanSnippet(`（${m[1]}）${rest}`, 30) };
    }
  }
  return null;
}

/**
 * 从文本行中识别一级标题的位置与序号。
 * section 直接使用标题里的原始章号（一→1、二→2、第一章→1），
 * 这样即使某页标题漏识别，题号也能靠章号归位。
 * ctx 跨页持有 lastRawNo，避免同一标题跨页重复计数。
 */
export function detectSectionMarks(
  lines: Line[],
  H: number,
  ctx: { lastRawNo: number },
): SecMark[] {
  const marks: SecMark[] = [];
  const sorted = [...lines].sort(readingOrder);
  for (const l of sorted) {
    if (l.y0 < H * 0.04) continue; // 页眉
    const h = parseSectionHeading(l.text);
    if (!h) continue;
    if (h.no === ctx.lastRawNo) continue; // 同一章节标题跨页重复
    ctx.lastRawNo = h.no;
    marks.push({ section: h.no, label: h.label, top: l.y0, bottom: l.y1 });
  }
  return marks;
}

/**
 * 两级题号识别：在每页文本行上识别章节标记与章内题号，输出带 section 的题目。
 * @param ctx 跨页上下文：章节编号、当前章、已用键
 */
export function detectQuestionsTree(
  rawLines: Line[],
  W: number,
  H: number,
  pageNo: number,
  ctx: { lastRawNo: number; section: number; sectionLabel: string; seen: Set<string> },
): { questions: QItem[]; marks: SecMark[] } {
  if (!W || !H || !rawLines.length) return { questions: [], marks: [] };
  const lines = [...rawLines].sort(readingOrder);

  // 1) 本页章节标记
  const marks = detectSectionMarks(lines, H, ctx);

  // 2) 页脚下边界
  let bottom = H * 0.97;
  for (const l of lines) {
    const t = cleanText(l.text);
    if ((/^试卷\s*第/.test(t) || /^第\s*\d+\s*页\s*[（(]?\s*共/.test(t)) && l.y0 > H * 0.8) {
      bottom = Math.min(bottom, l.y0 - H * 0.006);
    }
  }

  // 3) 题号候选（本页），每个候选带上其所处的章节标记
  //    排除首页「注意事项 / 考生须知」等说明性编号，防止抢占真题题号
  const NOTICE_RE = /答卷前|作答时|考试结束|答题卡|注意事项|考生须知|务必将|请在.*卡上|考号|准考证/;
  type Cand = { no: number; rest: string; top: number; bottom: number; mark?: SecMark };
  const cands: Cand[] = [];
  for (const l of lines) {
    const q = parseQuestionNo(l.text);
    if (!q) continue;
    if (NOTICE_RE.test(cleanSnippet(q.rest, 80))) continue; // 须知条目，不是题目
    const keySection = ctx.section || 1;
    if (ctx.seen.has(`${keySection}:${q.no}`)) continue;
    let mark: SecMark | undefined;
    for (const m of marks) if (l.y0 >= m.top) mark = m;
    cands.push({ no: q.no, rest: q.rest, top: l.y0, bottom: l.y1, mark });
  }

  // 4) 章内单调递增过滤；遇章节标记则重置（下一题属于新章）
  const kept: Cand[] = [];
  let lastNo = 0;
  for (const c of cands) {
    const targetSection = c.mark ? c.mark.section : ctx.section || 1;
    if (c.mark) lastNo = 0; // 新章重置
    if (c.no > lastNo) {
      kept.push(c);
      lastNo = c.no;
    } else if (c.no < lastNo && lastNo - c.no > 15) {
      continue; // 明显误读
    }
  }

  // 5) 计算 bbox
  const out: QItem[] = [];
  for (let i = 0; i < kept.length; i++) {
    const c = kept[i];
    const next = kept[i + 1];
    const mark = c.mark;
    const section = mark ? mark.section : ctx.section || 1;
    const sectionLabel = mark ? mark.label : ctx.sectionLabel || '';
    // 更新跨页当前章上下文（按阅读顺序）
    if (mark) {
      ctx.section = mark.section;
      ctx.sectionLabel = mark.label;
    }
    const key = `${section}:${c.no}`;
    if (ctx.seen.has(key)) continue;
    ctx.seen.add(key);

    let endY = next ? next.top : bottom;
    let limit = Math.min(endY - 4, bottom);
    // 章/大题标题作为下边界
    for (const m of marks) {
      if (m.bottom > c.bottom && m.top < limit) {
        limit = m.top - 4;
        break;
      }
    }
    const pad = Math.max(4, (c.bottom - c.top) * 0.25);
    const top = clamp(c.top - pad, 0, H);
    const bot = clamp(Math.max(top + (c.bottom - c.top), limit), top + 10, bottom);
    const y = clamp(top / H, 0, 0.985);
    const h = clamp((bot - top) / H, 0.012, 0.985 - y);
    out.push({
      section,
      sectionLabel,
      no: c.no,
      pageNo,
      bbox: { x: 0.04, y: round4(y), w: 0.92, h: round4(h) },
      snippet: cleanSnippet(c.rest),
      source: 'auto',
    });
  }
  return { questions: out, marks };
}

/** 新建整卷识别上下文 */
export function newTreeCtx(): {
  lastRawNo: number;
  section: number;
  sectionLabel: string;
  seen: Set<string>;
} {
  return { lastRawNo: -1, section: 1, sectionLabel: '', seen: new Set() };
}
