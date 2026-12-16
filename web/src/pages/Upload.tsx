import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import { api, ApiError, DocsResp, Folder } from '../api';
import { Shell } from '../components/Shell';
import { Icon, Spinner, toast } from '../components/ui';
import {
  QItem,
  createOcrWorker,
  createDigitWorker,
  prepareOcrCanvas,
  recognizeLines,
  detectQuestionsTree,
  newTreeCtx,
  cn,
  qLabel,
} from '../lib/qnum';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

const DRAFT_KEY = 'paper_import_draft';

type FileItem = { id: string; file: File; name: string; size: number; kind: 'pdf' | 'image'; mime: string };
type TLine = { y: number; h: number; x1: number; x2: number; text: string };

function buildLines(items: any[], transform: number[]): TLine[] {
  const raw: { x: number; y: number; w: number; h: number; text: string }[] = [];
  for (const it of items) {
    const str = String(it.str || '').trim();
    if (!str) continue;
    const tr = pdfjsLib.Util.transform(transform as any, it.transform);
    const h = Math.hypot(tr[2], tr[3]) || Math.abs(it.height || 12);
    raw.push({ x: tr[4], y: tr[5], w: it.width || str.length * h * 0.6, h, text: str });
  }
  raw.sort((a, b) => a.y - b.y || a.x - b.x);
  const groups: typeof raw[] = [];
  for (const r of raw) {
    const g = groups[groups.length - 1];
    if (g && Math.abs(g[0].y - r.y) <= Math.max(4, r.h * 0.55)) g.push(r);
    else groups.push([r]);
  }
  const lines: TLine[] = groups.map((g) => {
    g.sort((a, b) => a.x - b.x);
    let text = '';
    let lastX2 = -1e9;
    for (const r of g) {
      if (lastX2 > -1e8 && r.x - lastX2 > r.h * 0.7 && /[A-Za-z0-9]/.test(r.text[0] || '') && /[A-Za-z0-9]/.test(text.slice(-1))) {
        text += ' ';
      }
      text += r.text;
      lastX2 = r.x + r.w;
    }
    const top = Math.min(...g.map((r) => r.y - r.h * 0.85));
    const h = Math.max(...g.map((r) => r.h * 1.2));
    const x1 = Math.min(...g.map((r) => r.x));
    const x2 = Math.max(...g.map((r) => r.x + r.w));
    return { y: top, h, x1, x2, text };
  });
  lines.sort((a, b) => a.y - b.y);
  return lines;
}

function detectCrop(canvas: HTMLCanvasElement): { x: number; y: number; w: number; h: number } | null {
  const W = canvas.width;
  const H = canvas.height;
  const sw = Math.min(280, W);
  const sh = Math.max(1, Math.round((H * sw) / W));
  const tmp = document.createElement('canvas');
  tmp.width = sw;
  tmp.height = sh;
  const tctx = tmp.getContext('2d', { willReadFrequently: true });
  if (!tctx) return null;
  tctx.drawImage(canvas, 0, 0, sw, sh);
  const data = tctx.getImageData(0, 0, sw, sh).data;
  let minX = sw, minY = sh, maxX = -1, maxY = -1;
  for (let y = 0; y < sh; y++) {
    for (let x = 0; x < sw; x++) {
      const i = (y * sw + x) * 4;
      const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (lum < 232) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  if (maxX < 0 || maxY < 0) return null;
  const pad = 0.012;
  const sx = Math.max(0, minX / sw - pad);
  const sy = Math.max(0, minY / sh - pad);
  const ex = Math.min(1, (maxX + 1) / sw + pad);
  const ey = Math.min(1, (maxY + 1) / sh + pad);
  if (ex - sx > 0.985 && ey - sy > 0.985) return null;
  const x = Math.round(sx * W);
  const y = Math.round(sy * H);
  const w = Math.max(10, Math.round((ex - sx) * W));
  const h = Math.max(10, Math.round((ey - sy) * H));
  return { x: Math.min(x, W - 10), y: Math.min(y, H - 10), w: Math.min(w, W - x), h: Math.min(h, H - y) };
}

function cropCanvas(src: HTMLCanvasElement, r: { x: number; y: number; w: number; h: number }): HTMLCanvasElement {
  const out = document.createElement('canvas');
  out.width = r.w;
  out.height = r.h;
  const ctx = out.getContext('2d')!;
  ctx.drawImage(src, r.x, r.y, r.w, r.h, 0, 0, r.w, r.h);
  return out;
}

function loadImageEl(url: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('图片解码失败'));
    img.src = url;
  });
}

function fmtSize(n: number): string {
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(0)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

function BBoxPicker(props: {
  url?: string;
  bbox: { x: number; y: number; w: number; h: number };
  onChange: (b: { x: number; y: number; w: number; h: number }) => void;
}): React.ReactElement {
  const boxRef = useRef<HTMLDivElement>(null);
  const [drag, setDrag] = useState<{ x0: number; y0: number; x1: number; y1: number } | null>(null);

  function norm(e: React.PointerEvent): [number, number] {
    const r = boxRef.current!.getBoundingClientRect();
    return [Math.max(0, Math.min(1, (e.clientX - r.left) / r.width)), Math.max(0, Math.min(1, (e.clientY - r.top) / r.height))];
  }

  const b = drag
    ? { x: Math.min(drag.x0, drag.x1), y: Math.min(drag.y0, drag.y1), w: Math.abs(drag.x1 - drag.x0), h: Math.abs(drag.y1 - drag.y0) }
    : props.bbox;

  return (
    <div>
      {props.url ? (
        <div
          className="bbox-wrap"
          ref={boxRef}
          onPointerDown={(e) => {
            const [x, y] = norm(e);
            setDrag({ x0: x, y0: y, x1: x, y1: y });
            (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
          }}
          onPointerMove={(e) => {
            if (!drag) return;
            const [x, y] = norm(e);
            setDrag({ ...drag, x1: x, y1: y });
          }}
          onPointerUp={(e) => {
            if (!drag) return;
            const [x, y] = norm(e);
            const nb = {
              x: Number(Math.min(drag.x0, x).toFixed(4)),
              y: Number(Math.min(drag.y0, y).toFixed(4)),
              w: Number(Math.abs(x - drag.x0).toFixed(4)),
              h: Number(Math.abs(y - drag.y0).toFixed(4)),
            };
            setDrag(null);
            if (nb.w > 0.01 && nb.h > 0.01) props.onChange(nb);
          }}
        >
          <img src={props.url} alt="页面预览" draggable={false} />
          <div
            className="bbox-rect"
            style={{ left: `${b.x * 100}%`, top: `${b.y * 100}%`, width: `${b.w * 100}%`, height: `${b.h * 100}%` }}
          />
        </div>
      ) : (
        <div className="callout small">断点恢复的草稿不保留本地页面预览，可直接填写下方归一化坐标（x / y / w / h，0–1）。</div>
      )}
      <div className="bbox-inputs">
        {(['x', 'y', 'w', 'h'] as const).map((k) => (
          <label key={k}>
            <span>{k}</span>
            <input
              className="input"
              type="number"
              step="0.01"
              min="0"
              max="1"
              value={props.bbox[k]}
              onChange={(e) => {
                const v = Math.max(0, Math.min(1, Number(e.target.value) || 0));
                props.onChange({ ...props.bbox, [k]: v });
              }}
            />
          </label>
        ))}
      </div>
    </div>
  );
}

export default function Upload(): React.ReactElement {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [sp] = useSearchParams();
  const queryFolder = sp.get('folderId') || '';

  const [step, setStep] = useState(1);
  const [files, setFiles] = useState<FileItem[]>([]);
  const [hover, setHover] = useState(false);
  const [options, setOptions] = useState({ autoCrop: true, textLayer: true, ocr: true });
  const [importId, setImportId] = useState('');
  const [running, setRunning] = useState(false);
  const [busy, setBusy] = useState(false);
  const [logs, setLogs] = useState<string[]>([]);
  const [progress, setProgress] = useState({ done: 0, total: 0, textPages: 0, ocrPages: 0, qCount: 0, note: '' });
  const [pages, setPages] = useState<{ pageNo: number; width: number; height: number }[]>([]);
  const [pageUrls, setPageUrls] = useState<Record<number, string>>({});
  const [questions, setQuestions] = useState<QItem[]>([]);
  const [title, setTitle] = useState('');
  const [folderId, setFolderId] = useState(queryFolder);
  const [visibility, setVisibility] = useState<'public' | 'private'>('public');
  const [totalScore, setTotalScore] = useState('');
  const [grade, setGrade] = useState('九年级');
  const [resume, setResume] = useState<any>(null);
  const [addOpen, setAddOpen] = useState(false);
  const [collapsedSections, setCollapsedSections] = useState<Set<number>>(new Set());
  const [addSection, setAddSection] = useState('1');
  const [addSectionLabel, setAddSectionLabel] = useState('');
  const [addNo, setAddNo] = useState('');
  const [addPage, setAddPage] = useState(1);
  const [addSnippet, setAddSnippet] = useState('');
  const [addBbox, setAddBbox] = useState({ x: 0.04, y: 0.1, w: 0.92, h: 0.15 });
  const logEndRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const docs = useQuery<DocsResp>({
    queryKey: ['docs', 'all-folders'],
    queryFn: () => api('/api/docs?scope=all'),
  });
  const folders = docs.data?.folders || [];

  useEffect(() => {
    (async () => {
      try {
        const raw = localStorage.getItem(DRAFT_KEY);
        if (!raw) return;
        const d = JSON.parse(raw);
        if (!d?.importId || Date.now() - (d.at || 0) > 24 * 3600 * 1000) {
          localStorage.removeItem(DRAFT_KEY);
          return;
        }
        const info = await api<any>(`/api/imports/${d.importId}`);
        if (info.status === 'draft' && info.pages?.length) setResume(info);
        else localStorage.removeItem(DRAFT_KEY);
      } catch {
        localStorage.removeItem(DRAFT_KEY);
      }
    })();
  }, []);

  useEffect(() => {
    if (logEndRef.current) logEndRef.current.scrollTop = logEndRef.current.scrollHeight;
  }, [logs]);

  function log(msg: string) {
    const t = new Date();
    const p = (n: number) => String(n).padStart(2, '0');
    setLogs((ls) => [...ls.slice(-120), `[${p(t.getHours())}:${p(t.getMinutes())}:${p(t.getSeconds())}] ${msg}`]);
  }

  function addFiles(list: FileList | File[]) {
    const arr = Array.from(list);
    const next: FileItem[] = [];
    for (const f of arr) {
      const isPdf = f.type === 'application/pdf' || /\.pdf$/i.test(f.name);
      const isImg = /^image\//.test(f.type) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name);
      if (!isPdf && !isImg) {
        toast('err', `不支持的文件类型：${f.name}`);
        continue;
      }
      next.push({
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
        file: f,
        name: f.name,
        size: f.size,
        kind: isPdf ? 'pdf' : 'image',
        mime: isPdf ? 'application/pdf' : f.type || (f.name.toLowerCase().endsWith('.png') ? 'image/png' : 'image/jpeg'),
      });
    }
    if (next.length) setFiles((fs) => [...fs, ...next]);
  }

  function removeFile(id: string) {
    setFiles((fs) => fs.filter((f) => f.id !== id));
  }

  function defaultTitleFromFiles(fs: FileItem[]): string {
    const f = fs[0];
    if (!f) return '';
    return f.name.replace(/\.(pdf|png|jpe?g|webp|bmp)$/i, '').slice(0, 120);
  }

  async function startParse() {
    if (files.length === 0) {
      toast('err', '请先选择 PDF 或图片文件');
      return;
    }
    setStep(2);
    setRunning(true);
    setLogs([]);
    setPages([]);
    setQuestions([]);
    setPageUrls({});
    setProgress({ done: 0, total: 0, textPages: 0, ocrPages: 0, qCount: 0, note: '正在读取文件…' });
    const startedAt = Date.now();
    let ocrWorker: any = null;
    let digitWorker: any = null;
    try {
      const pdfDocs: { file: FileItem; doc: any }[] = [];
      const imgs: FileItem[] = [];
      for (const f of files) {
        if (f.kind === 'pdf') {
          log(`读取 PDF：${f.name}（${fmtSize(f.size)}）`);
          const buf = new Uint8Array(await f.file.arrayBuffer());
          const doc = await pdfjsLib.getDocument({ data: buf }).promise;
          log(`  ${f.name}：共 ${doc.numPages} 页`);
          pdfDocs.push({ file: f, doc });
        } else {
          imgs.push(f);
        }
      }
      let total = imgs.length;
      for (const p of pdfDocs) total += p.doc.numPages;
      const first = files[0];
      const joinedName = files.map((f) => f.name).join('、').slice(0, 240);
      const draft = await api<{ importId: string }>('/api/imports', {
        body: {
          sourceType: pdfDocs.length ? 'pdf' : 'image',
          fileName: joinedName,
          fileSize: files.reduce((s, f) => s + f.size, 0),
          pageCount: Math.max(1, total),
          options,
        },
      });
      const impId = draft.importId;
      setImportId(impId);
      localStorage.setItem(DRAFT_KEY, JSON.stringify({ importId: impId, fileName: joinedName, at: Date.now() }));
      log(`已创建导入草稿 ${impId}`);
      setProgress((p) => ({ ...p, total, note: `共 ${total} 页待解析` }));

      // 原始文件备份（可选）
      if (first && first.size <= 100 * 1024 * 1024) {
        try {
          await api(`/api/imports/${impId}/source`, { method: 'PUT', raw: first.file, contentType: first.mime });
          log(`原始文件已上传备份：${first.name}`);
        } catch (e: any) {
          log(`原始文件备份失败（不影响导入）：${e?.message || e}`);
        }
      }

      let pageNo = 0;
      const allQuestions: QItem[] = [];
      const treeCtx = newTreeCtx();
      const newPages: { pageNo: number; width: number; height: number }[] = [];
      let textPages = 0;
      let ocrPages = 0;
      let ocrLabel = '';
      let ocrLastStatus = '';
      let ocrLastAt = 0;
      const ensureOcrWorker = async () => {
        if (ocrWorker) return ocrWorker;
        setProgress((p) => ({ ...p, note: '正在加载 OCR 引擎（首次约需数秒）…' }));
        log('加载 OCR 引擎（chi_sim+eng，本地资源）…');
        ocrWorker = await createOcrWorker((status, prog) => {
          const now = Date.now();
          if (status === ocrLastStatus && now - ocrLastAt < 250 && prog < 1) return;
          ocrLastStatus = status;
          ocrLastAt = now;
          const label = ocrLabel || 'OCR';
          setProgress((p) => ({ ...p, note: `${label}：${status} ${Math.round(prog * 100)}%` }));
        });
        // 数字专用 worker（行首题号二次识别），失败不影响主流程
        try {
          digitWorker = await createDigitWorker();
        } catch (e) {
          log(`数字识别引擎加载失败（不影响主识别）：${e?.message || e}`);
        }
        return ocrWorker;
      };

      const processCanvas = async (canvas: HTMLCanvasElement, lines: TLine[] | null, hadTextLayer: boolean) => {
        pageNo++;
        let out = canvas;
        let offX = 0;
        let offY = 0;
        if (options.autoCrop) {
          const crop = detectCrop(canvas);
          if (crop) {
            out = cropCanvas(canvas, crop);
            offX = crop.x;
            offY = crop.y;
          }
        }
        const W = out.width;
        const H = out.height;
        let qs: QItem[] = [];
        if (lines && lines.length) {
          const adjusted = lines.map((l) => ({ ...l, y: l.y - offY, x1: l.x1 - offX, x2: l.x2 - offX }));
          const ocrLines = adjusted.map((l) => ({
            text: l.text,
            x0: Math.max(0, l.x1),
            y0: Math.max(0, l.y),
            x1: Math.min(W, Math.max(0, l.x2)),
            y1: Math.min(H, Math.max(0, l.y + l.h)),
          }));
          const res = detectQuestionsTree(ocrLines, W, H, pageNo, treeCtx);
          qs = res.questions;
          qs.forEach((q) => allQuestions.push(q));
          if (res.marks.length) log(`第 ${pageNo} 页识别到 ${res.marks.length} 个章节：${res.marks.map((m) => `${cn(m.section)}、${m.label}`).join('；')}`);
          if (qs.length) log(`第 ${pageNo} 页文本层识别出 ${qs.length} 个题号：${qs.map((q) => qLabel(q)).join('、')}`);
        }
        if (options.ocr && qs.length === 0) {
          try {
            log(`第 ${pageNo} 页未从文本层识别到题号，开始 OCR（chi_sim+eng）…`);
            const worker = await ensureOcrWorker();
            ocrLabel = `第 ${pageNo}/${total} 页 OCR`;
            setProgress((p) => ({ ...p, note: `${ocrLabel}：准备中…` }));
            const ocrCanvas = prepareOcrCanvas(out);
            const rawLines = await recognizeLines(worker, ocrCanvas, digitWorker, (s, p) => {
              setProgress((prev) => ({ ...prev, note: `${ocrLabel}：${s} ${Math.round(p * 100)}%` }));
            });
            const sx = W / ocrCanvas.width;
            const sy = H / ocrCanvas.height;
            const mapped = rawLines.map((l) => ({
              text: l.text,
              x0: l.x0 * sx,
              y0: l.y0 * sy,
              x1: l.x1 * sx,
              y1: l.y1 * sy,
              col: l.col,
            }));
            const res = detectQuestionsTree(mapped, W, H, pageNo, treeCtx);
            const ocrQs = res.questions;
            ocrQs.forEach((q) => allQuestions.push(q));
            qs = ocrQs;
            ocrPages++;
            if (res.marks.length) log(`第 ${pageNo} 页识别到 ${res.marks.length} 个章节：${res.marks.map((m) => `${cn(m.section)}、${m.label}`).join('；')}`);
            log(`第 ${pageNo} 页 OCR 识别 ${mapped.length} 行文本，题号 ${ocrQs.length} 个：${ocrQs.map((q) => qLabel(q)).join('、') || '无'}`);
          } catch (e: any) {
            log(`第 ${pageNo} 页 OCR 失败（可稍后手动补入题号）：${e?.message || e}`);
          }
        }
        const blob = await new Promise<Blob | null>((res) => out.toBlob(res, 'image/jpeg', 0.82));
        if (!blob) throw new Error('页面图像编码失败');
        await api(`/api/imports/${impId}/pages/${pageNo}?width=${W}&height=${H}`, {
          method: 'PUT',
          raw: blob,
          contentType: 'image/jpeg',
        });
        newPages.push({ pageNo, width: W, height: H });
        const url = URL.createObjectURL(blob);
        setPageUrls((prev) => ({ ...prev, [pageNo]: url }));
        if (hadTextLayer) textPages++;
        setProgress((p) => ({
          ...p,
          done: pageNo,
          textPages,
          ocrPages,
          qCount: allQuestions.length,
          note: `已完成第 ${pageNo} / ${total} 页`,
        }));
        await new Promise((r) => setTimeout(r, 0));
      };

      for (const { doc } of pdfDocs) {
        for (let p = 1; p <= doc.numPages; p++) {
          const page = await doc.getPage(p);
          const base = page.getViewport({ scale: 1 });
          const scale = Math.min(1400 / base.width, 2.4);
          const viewport = page.getViewport({ scale });
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.floor(viewport.width));
          canvas.height = Math.max(1, Math.floor(viewport.height));
          const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          await page.render({ canvasContext: ctx, viewport } as any).promise;
          let lines: TLine[] | null = null;
          let hadText = false;
          if (options.textLayer) {
            try {
              const tc = await page.getTextContent();
              lines = buildLines(tc.items as any[], viewport.transform as any);
              hadText = lines.length > 0;
            } catch {
              lines = null;
            }
          }
          await processCanvas(canvas, lines, hadText);
          try {
            page.cleanup();
          } catch {
            /* ignore */
          }
        }
        try {
          doc.destroy();
        } catch {
          /* ignore */
        }
      }

      for (const f of imgs) {
        const url = URL.createObjectURL(f.file);
        try {
          const img = await loadImageEl(url);
          const scale = Math.min(1400 / img.naturalWidth, 2.4);
          const canvas = document.createElement('canvas');
          canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
          const ctx = canvas.getContext('2d', { willReadFrequently: true })!;
          ctx.fillStyle = '#ffffff';
          ctx.fillRect(0, 0, canvas.width, canvas.height);
          ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
          await processCanvas(canvas, null, false);
        } finally {
          URL.revokeObjectURL(url);
        }
      }

      if (digitWorker) {
        try {
          await digitWorker.terminate();
        } catch {
          /* ignore */
        }
        digitWorker = null;
      }
      if (ocrWorker) {
        try {
          await ocrWorker.terminate();
        } catch {
          /* ignore */
        }
        ocrWorker = null;
      }
      await api(`/api/imports/${impId}/questions`, { method: 'PUT', body: { questions: allQuestions } });
      setPages(newPages);
      setQuestions(allQuestions);
      setTitle(defaultTitleFromFiles(files));
      setProgress((p) => ({ ...p, done: pageNo, textPages, ocrPages, qCount: allQuestions.length, note: '解析完成' }));
      log(`解析完成：共 ${pageNo} 页，命中文本层 ${textPages} 页，识别题号 ${allQuestions.length} 个，用时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);
      if (allQuestions.length === 0) log('未识别到题号：可在下一步「手动补入题号」，或换更清晰的扫描件重试');
      setRunning(false);
      setStep(3);
    } catch (e: any) {
      if (digitWorker) {
        try {
          await digitWorker.terminate();
        } catch {
          /* ignore */
        }
        digitWorker = null;
      }
      if (ocrWorker) {
        try {
          await ocrWorker.terminate();
        } catch {
          /* ignore */
        }
        ocrWorker = null;
      }
      const ae = e as ApiError;
      log(`解析失败：${ae?.message || e}`);
      toast('err', ae?.message || '解析失败');
      setRunning(false);
    }
  }

  async function cancelImport() {
    if (importId) {
      try {
        await api(`/api/imports/${importId}`, { method: 'DELETE' });
      } catch {
        /* ignore */
      }
    }
    localStorage.removeItem(DRAFT_KEY);
    nav('/');
  }

  async function continueResume() {
    if (!resume) return;
    setImportId(resume.importId);
    setPages(resume.pages || []);
    setQuestions((resume.questions || []).map((q: any) => ({ ...q, section: q.section || 1, sectionLabel: q.sectionLabel || '', snippet: q.snippet || '', source: q.source || 'auto' })));
    setTitle(String(resume.fileName || '').replace(/\.(pdf|png|jpe?g|webp|bmp)$/i, '').slice(0, 120));
    setProgress((p) => ({ ...p, done: resume.pages?.length || 0, total: resume.pageCount || resume.pages?.length || 0, qCount: resume.questions?.length || 0 }));
    setResume(null);
    setStep(3);
  }

  async function discardResume() {
    if (!resume) return;
    try {
      await api(`/api/imports/${resume.importId}`, { method: 'DELETE' });
    } catch {
      /* ignore */
    }
    localStorage.removeItem(DRAFT_KEY);
    setResume(null);
  }

  async function saveQuestionsAndNext() {
    if (!importId) return;
    if (questions.length === 0) {
      toast('err', '请至少保留或补入 1 个题号');
      return;
    }
    const seen = new Set<string>();
    for (const q of questions) {
      if (!Number.isInteger(q.no) || q.no < 1) {
        toast('err', '题号必须为正整数');
        return;
      }
      const sec = q.section || 1;
      const key = `${sec}:${q.no}`;
      if (seen.has(key)) {
        toast('err', `${cn(sec)}、${q.no} 重复`);
        return;
      }
      seen.add(key);
      if (!pages.some((p) => p.pageNo === q.pageNo)) {
        toast('err', `${cn(sec)}、${q.no} 的页码 ${q.pageNo} 不存在`);
        return;
      }
    }
    setBusy(true);
    try {
      const sorted = [...questions].sort((a, b) => (a.section || 1) - (b.section || 1) || a.no - b.no);
      await api(`/api/imports/${importId}/questions`, { method: 'PUT', body: { questions: sorted } });
      setQuestions(sorted);
      if (!title) setTitle(defaultTitleFromFiles(files) || '未命名试卷');
      setStep(4);
    } catch (e: any) {
      toast('err', (e as ApiError)?.message || '保存题号失败');
    } finally {
      setBusy(false);
    }
  }

  async function commit() {
    if (!importId) return;
    const t = title.trim();
    if (!t) {
      toast('err', '请填写试卷名称');
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ paperId: string }>(`/api/imports/${importId}/commit`, {
        method: 'POST',
        body: {
          title: t,
          visibility,
          folderId: folderId || null,
          totalScore: totalScore === '' ? null : Number(totalScore),
          grade: grade || null,
          sourceMeta: {
            textLayerPages: progress.textPages,
            ocrPages: progress.ocrPages,
            autoCrop: options.autoCrop,
          },
        },
      });
      localStorage.removeItem(DRAFT_KEY);
      toast('ok', '试卷导入完成');
      qc.invalidateQueries({ queryKey: ['docs'] });
      nav(`/papers/${r.paperId}`);
    } catch (e: any) {
      toast('err', (e as ApiError)?.message || '导入失败');
    } finally {
      setBusy(false);
    }
  }

  function updateQuestion(idx: number, patch: Partial<QItem>) {
    setQuestions((qs) => qs.map((q, i) => (i === idx ? { ...q, ...patch } : q)));
  }

  function openAdd() {
    const maxSec = questions.reduce((m, q) => Math.max(m, q.section || 1), 0);
    const sec = maxSec || 1;
    setAddSection(String(sec));
    setAddSectionLabel(questions.find((q) => (q.section || 1) === sec)?.sectionLabel || '');
    const used = new Set(questions.filter((q) => (q.section || 1) === sec).map((q) => q.no));
    let next = 1;
    while (used.has(next)) next++;
    setAddNo(String(next));
    setAddPage(pages[0]?.pageNo || 1);
    setAddSnippet('');
    setAddBbox({ x: 0.04, y: 0.1, w: 0.92, h: 0.15 });
    setAddOpen(true);
  }

  function submitAdd() {
    const no = Number(addNo);
    const sec = Number(addSection);
    if (!Number.isInteger(no) || no < 1) {
      toast('err', '题号必须为正整数');
      return;
    }
    if (!Number.isInteger(sec) || sec < 1) {
      toast('err', '章序号必须为正整数');
      return;
    }
    if (questions.some((q) => (q.section || 1) === sec && q.no === no)) {
      toast('err', `${cn(sec)}、${no} 已存在`);
      return;
    }
    if (!pages.some((p) => p.pageNo === addPage)) {
      toast('err', '页码不存在');
      return;
    }
    if (addBbox.w <= 0 || addBbox.h <= 0) {
      toast('err', '请设置有效的框选范围');
      return;
    }
    const q: QItem = {
      section: sec,
      sectionLabel: addSectionLabel.trim().slice(0, 30),
      no,
      pageNo: addPage,
      bbox: addBbox,
      snippet: addSnippet.trim().slice(0, 60),
      source: 'manual',
    };
    setQuestions((qs) => {
      const next = [...qs, q].sort((a, b) => (a.section || 1) - (b.section || 1) || a.no - b.no);
      // 若该章此前没有标题，用补入时填的标题回填同章其他题
      if (q.sectionLabel) {
        return next.map((x) => (x.section === q.section && !x.sectionLabel ? { ...x, sectionLabel: q.sectionLabel } : x));
      }
      return next;
    });
    setAddOpen(false);
  }

  const autoCount = useMemo(() => questions.filter((q) => q.source === 'auto').length, [questions]);
  const manualCount = questions.length - autoCount;
  const addPageUrl = pageUrls[addPage];

  const groupedQuestions = useMemo(() => {
    const m = new Map<number, { section: number; label: string; items: { q: QItem; idx: number }[] }>();
    questions.forEach((q, idx) => {
      const sec = q.section || 1;
      if (!m.has(sec)) m.set(sec, { section: sec, label: q.sectionLabel || '', items: [] });
      m.get(sec)!.items.push({ q, idx });
    });
    return Array.from(m.values()).sort((a, b) => a.section - b.section);
  }, [questions]);

  function toggleSection(sec: number) {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(sec)) next.delete(sec);
      else next.add(sec);
      return next;
    });
  }

  return (
    <Shell crumb={<><Link to="/">工作台</Link> / <b>上传试卷</b></>}>
      <div className="wrap-page" style={{ maxWidth: 980 }}>
        <div className="row" style={{ marginBottom: 14 }}>
          <h1 style={{ fontSize: 19, fontWeight: 600 }}>上传试卷</h1>
          <span className="grow" />
          <button className="btn sm" onClick={cancelImport} disabled={running}>
            取消并返回
          </button>
        </div>

        <div className="steps">
          {['选择文件', '解析与切题', '校对题号', '归属与可见性'].map((label, i) => (
            <div key={label} className={`step ${step === i + 1 ? 'on' : step > i + 1 ? 'done' : ''}`}>
              <i>{step > i + 1 ? '✓' : i + 1}</i>
              {label}
            </div>
          ))}
        </div>

        {/* ---------------- 第 1 步 ---------------- */}
        {step === 1 ? (
          <>
            {resume ? (
              <div className="callout warn" style={{ marginBottom: 14, alignItems: 'center' }}>
                <Icon name="warn" size={15} />
                <span style={{ flex: 1 }}>
                  检测到未完成的导入草稿：<b>{resume.fileName}</b>（已上传 {resume.pages?.length || 0} / {resume.pageCount || '?'} 页，题号{' '}
                  {resume.questions?.length || 0} 个）
                </span>
                <button className="btn sm primary" onClick={continueResume}>
                  继续校对
                </button>
                <button className="btn sm" onClick={discardResume}>
                  放弃草稿
                </button>
              </div>
            ) : null}

            <div
              className={`drop ${hover ? 'hover' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setHover(true);
              }}
              onDragLeave={() => setHover(false)}
              onDrop={(e) => {
                e.preventDefault();
                setHover(false);
                if (e.dataTransfer.files?.length) addFiles(e.dataTransfer.files);
              }}
              onClick={() => inputRef.current?.click()}
              style={{ cursor: 'pointer' }}
            >
              <input
                ref={inputRef}
                type="file"
                accept="application/pdf,image/*"
                multiple
                style={{ display: 'none' }}
                onChange={(e) => {
                  if (e.target.files?.length) addFiles(e.target.files);
                  e.target.value = '';
                }}
              />
              <Icon name="upload" size={28} />
              <div style={{ fontSize: 15, fontWeight: 500, margin: '10px 0 4px' }}>把 PDF 或图片拖到这里，或点击选择文件</div>
              <div className="hint">支持 PDF 与常见图片格式；大试卷会逐页解码并限制画布宽度，不会一次塞满内存</div>
            </div>

            {files.length > 0 ? (
              <div className="tree mt16">
                {files.map((f) => (
                  <div key={f.id} className="trow">
                    <Icon name="page" size={16} />
                    <div className="tt">
                      <b>{f.name}</b>
                      <span>
                        {fmtSize(f.size)} · {f.kind === 'pdf' ? 'PDF 文档' : '图片'}
                      </span>
                    </div>
                    <button className="btn xs" onClick={() => removeFile(f.id)} disabled={running}>
                      移除
                    </button>
                  </div>
                ))}
              </div>
            ) : null}

            <div className="card mt16">
              <h3>导入选项</h3>
              <div className="col" style={{ gap: 10 }}>
                <label className="checkline">
                  <input type="checkbox" checked={options.autoCrop} onChange={(e) => setOptions({ ...options, autoCrop: e.target.checked })} />
                  自动裁边 —— 裁去页面空白边，不损伤正文与配图
                </label>
                <label className="checkline">
                  <input type="checkbox" checked={options.textLayer} onChange={(e) => setOptions({ ...options, textLayer: e.target.checked })} />
                  提取文本层 —— 含文本层的 PDF 直接取字，用于识别题号与题干摘要
                </label>
                <label className="checkline">
                  <input type="checkbox" checked={options.ocr} onChange={(e) => setOptions({ ...options, ocr: e.target.checked })} />
                  OCR 识别（按需）—— 文本层识别不到题号的页面自动走 Tesseract.js（chi_sim + eng），语言包已内置，无需联网
                </label>
              </div>
              <div className="row mt16">
                <span className="hint">已选择 {files.length} 个文件</span>
                <span className="grow" />
                <button className="btn primary" disabled={files.length === 0} onClick={startParse}>
                  <Icon name="check" size={14} /> 开始解析
                </button>
              </div>
            </div>
          </>
        ) : null}

        {/* ---------------- 第 2 步 ---------------- */}
        {step === 2 ? (
          <div className="card">
            <div className="row">
              <Spinner label={running ? progress.note || '正在解析…' : '解析结束'} />
              <span className="grow" />
              {running ? <span className="hint">解析期间请勿关闭页面</span> : null}
            </div>
            <div className="progress" style={{ margin: '8px 0 14px' }}>
              <i style={{ width: `${progress.total ? Math.round((progress.done / progress.total) * 100) : 4}%` }} />
            </div>
            <div className="parse-stats">
              <div>
                <b>{progress.done} / {progress.total || '?'}</b>
                <span>页面已解码并上传底图</span>
              </div>
              <div>
                <b>{progress.textPages}</b>
                <span>页命中文本层</span>
              </div>
              <div>
                <b>{progress.qCount}</b>
                <span>个题号已识别</span>
              </div>
              <div>
                <b>{progress.ocrPages}</b>
                <span>页走了 OCR</span>
              </div>
            </div>
            <div className="logbox mt12" ref={logEndRef as any} style={{ maxHeight: 220 }}>
              {logs.length === 0 ? '等待开始…' : logs.join('\n')}
            </div>
            {!running ? (
              <div className="row mt16" style={{ justifyContent: 'flex-end' }}>
                <button className="btn" onClick={() => setStep(1)}>
                  上一步
                </button>
                {pages.length > 0 ? (
                  <button className="btn primary" onClick={() => setStep(3)}>
                    下一步：校对题号
                  </button>
                ) : (
                  <button className="btn primary" onClick={() => setStep(1)}>
                    返回重新选择
                  </button>
                )}
              </div>
            ) : null}
          </div>
        ) : null}

        {/* ---------------- 第 3 步 ---------------- */}
        {step === 3 ? (
          <>
            <div className="card">
              <div className="row wrap" style={{ marginBottom: 10 }}>
                <h3 style={{ margin: 0 }}>题号识别结果</h3>
                <span className="tag pub">{autoCount} 题自动识别</span>
                <span className="tag">{manualCount} 题手动补入</span>
                <span className="tag">共 {pages.length} 页底图</span>
                <span className="grow" />
                <button className="btn sm" onClick={openAdd}>
                  <Icon name="plus" size={13} /> 手动补入题号
                </button>
              </div>
              {questions.length === 0 ? (
                <div className="empty" style={{ padding: '28px 12px' }}>
                  <b>还没有识别到题号</b>
                  <span>
                    扫描件可能没有文本层：可以点击「手动补入题号」逐题框选范围；也可以返回上一步勾选 OCR 重新解析。
                  </span>
                </div>
              ) : (
                <div style={{ maxHeight: 470, overflow: 'auto' }}>
                  {groupedQuestions.map((grp) => {
                    const collapsed = collapsedSections.has(grp.section);
                    const firstIdx = grp.items[0]?.idx;
                    return (
                      <div key={grp.section} className="qgroup">
                        <div className="qgroup-head">
                          <button className="qgroup-toggle" onClick={() => toggleSection(grp.section)} title={collapsed ? '展开' : '折叠'}>
                            <Icon name={collapsed ? 'right' : 'down'} size={13} />
                          </button>
                          <b className="qgroup-title">{cn(grp.section)}、{grp.label || '大题'}</b>
                          <span className="tag">{grp.items.length} 题</span>
                          <span className="grow" />
                          {firstIdx !== undefined ? (
                            <input
                              className="input qgroup-label-input"
                              value={grp.label}
                              maxLength={30}
                              placeholder="章节名称（可改）"
                              onChange={(e) => {
                                const v = e.target.value;
                                setQuestions((qs) => qs.map((q) => (q.section === grp.section ? { ...q, sectionLabel: v } : q)));
                              }}
                            />
                          ) : null}
                        </div>
                        {!collapsed ? (
                          <table className="qtable qtable-tree">
                            <thead>
                              <tr>
                                <th style={{ width: 100 }}>题号</th>
                                <th style={{ width: 108 }}>页码</th>
                                <th>题干摘要</th>
                                <th style={{ width: 66 }}>来源</th>
                                <th style={{ width: 52 }}>操作</th>
                              </tr>
                            </thead>
                            <tbody>
                              {grp.items.map(({ q, idx }) => (
                                <tr key={`${q.section}_${q.no}_${idx}`}>
                                  <td>
                                    <div className="qno-cell">
                                      <span className="qno-prefix">{cn(grp.section)}、</span>
                                      <input
                                        className="input qno-input"
                                        type="number"
                                        min={1}
                                        max={200}
                                        value={q.no}
                                        onChange={(e) => updateQuestion(idx, { no: Number(e.target.value) })}
                                      />
                                    </div>
                                  </td>
                                  <td>
                                    <select className="select" value={q.pageNo} onChange={(e) => updateQuestion(idx, { pageNo: Number(e.target.value) })}>
                                      {pages.map((p) => (
                                        <option key={p.pageNo} value={p.pageNo}>
                                          第 {p.pageNo} 页
                                        </option>
                                      ))}
                                    </select>
                                  </td>
                                  <td>
                                    <input
                                      className="input"
                                      value={q.snippet}
                                      maxLength={60}
                                      placeholder="题干摘要（用于错题集展示）"
                                      onChange={(e) => updateQuestion(idx, { snippet: e.target.value })}
                                    />
                                  </td>
                                  <td>
                                    {q.source === 'auto' ? <span className="tag pub">自动</span> : <span className="tag ro">手动</span>}
                                  </td>
                                  <td>
                                    <button className="icon-btn" title="删除该题号" onClick={() => setQuestions((qs) => qs.filter((_, i) => i !== idx))}>
                                      <Icon name="trash" size={15} />
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        ) : null}
                      </div>
                    );
                  })}
                </div>
              )}
              <div className="callout mt12 small">
                题号采用「章 / 大题 → 章内题号」两级结构：自动识别「一、选择题」「第一章」等标题作为一级，题号在各章内从 1 开始；可手动修改章名、题号或补入。每题裁剪范围为该题起始行到下一题起始行，按整行宽度保留配图。
              </div>
            </div>
            <div className="row mt16" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setStep(2)} disabled={busy}>
                上一步
              </button>
              <button className="btn primary" onClick={saveQuestionsAndNext} disabled={busy || questions.length === 0}>
                {busy ? '保存中…' : '下一步：归属与可见性'}
              </button>
            </div>
          </>
        ) : null}

        {/* ---------------- 第 4 步 ---------------- */}
        {step === 4 ? (
          <>
            <div className="card">
              <h3>归属与可见性</h3>
              <div className="field">
                <label>
                  <b>试卷名称</b>
                  <span className="req">必填</span>
                </label>
                <input className="input" maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="例如：2026 学年第一学期 九年级数学阶段检测" />
              </div>
              <div className="two">
                <div className="field">
                  <label>
                    <b>放到哪个文件夹</b>
                    <span className="opt">可留空，留在根层级</span>
                  </label>
                  <select className="select" value={folderId} onChange={(e) => setFolderId(e.target.value)}>
                    <option value="">（不归入文件夹）</option>
                    {folders.map((f: Folder) => (
                      <option key={f.id} value={f.id}>
                        {f.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="field">
                  <label>
                    <b>年级</b>
                    <span className="opt">选填</span>
                  </label>
                  <select className="select" value={grade} onChange={(e) => setGrade(e.target.value)}>
                    <option value="">不指定</option>
                    <option value="七年级">七年级</option>
                    <option value="八年级">八年级</option>
                    <option value="九年级">九年级</option>
                    <option value="高一">高一</option>
                    <option value="高二">高二</option>
                    <option value="高三">高三</option>
                  </select>
                </div>
              </div>
              <div className="field">
                <label>
                  <b>满分</b>
                  <span className="opt">选填</span>
                </label>
                <input
                  className="input"
                  type="number"
                  min={0}
                  max={1000}
                  style={{ maxWidth: 160 }}
                  value={totalScore}
                  onChange={(e) => setTotalScore(e.target.value)}
                  placeholder="如 120"
                />
              </div>
              <div className="field">
                <label>
                  <b>谁能看到这份试卷</b>
                  <span className="req">必选</span>
                </label>
                <div className="col" style={{ gap: 10 }}>
                  <label className="checkline">
                    <input type="radio" checked={visibility === 'public'} onChange={() => setVisibility('public')} />
                    <span>
                      <b>其他人可见</b>（默认）—— 所有已登录用户可在存档树中看到并打开，可以查看底图、在它上面新建自己的笔记，但不能修改或删除你的试卷。
                    </span>
                  </label>
                  <label className="checkline">
                    <input type="radio" checked={visibility === 'private'} onChange={() => setVisibility('private')} />
                    <span>
                      <b>仅自己可见</b> —— 只有你自己的账号能看到；别人在存档树里看不到它，也无法在它上面新建笔记。
                    </span>
                  </label>
                </div>
              </div>
              <div className="callout">
                上传的试卷归属当前账号；文件夹只做归类，不承载权限。导入完成后可以直接在这份试卷上新建笔记，也可以先回工作台，稍后再批注。
              </div>
            </div>

            <div className="card mt16">
              <h3>导入小结</h3>
              <dl className="kv">
                <dt>底图</dt>
                <dd>
                  {pages.length} 页（{pages[0]?.width || '-'} × {pages[0]?.height || '-'} px 起，已裁边：{options.autoCrop ? '是' : '否'}）
                </dd>
                <dt>题号</dt>
                <dd>
                  {questions.length} 题（{autoCount} 自动 + {manualCount} 手动补入）
                </dd>
                <dt>文本层</dt>
                <dd>
                  {progress.textPages} 页命中{progress.ocrPages > 0 ? ` · ${progress.ocrPages} 页走 OCR` : ''}
                </dd>
                <dt>可见性</dt>
                <dd>{visibility === 'public' ? '其他人可见（可随时修改）' : '仅自己可见'}</dd>
                <dt>文件夹</dt>
                <dd>{folders.find((f: Folder) => f.id === folderId)?.name || '未归类（根层级）'}</dd>
              </dl>
            </div>

            <div className="row mt16" style={{ justifyContent: 'flex-end' }}>
              <button className="btn" onClick={() => setStep(3)} disabled={busy}>
                上一步
              </button>
              <button className="btn primary" onClick={commit} disabled={busy}>
                {busy ? '正在导入…' : '完成导入'}
              </button>
            </div>
          </>
        ) : null}
      </div>

      {addOpen ? (
        <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && setAddOpen(false)}>
          <div className="modal" style={{ maxWidth: 560 }}>
            <div className="modal-head">
              <b>手动补入题号</b>
              <button className="icon-btn" onClick={() => setAddOpen(false)}>
                <Icon name="close" />
              </button>
            </div>
            <div className="modal-body">
              <div className="col" style={{ gap: 10 }}>
                <div className="two">
                  <div className="field">
                    <label>
                      <b>章序号</b>
                      <span className="req">必填</span>
                    </label>
                    <input className="input" type="number" min={1} max={100} value={addSection} onChange={(e) => setAddSection(e.target.value)} />
                  </div>
                  <div className="field">
                    <label>
                      <b>章名称</b>
                      <span className="opt">选填</span>
                    </label>
                    <input className="input" maxLength={30} value={addSectionLabel} onChange={(e) => setAddSectionLabel(e.target.value)} placeholder="如：选择题 / 第一章" />
                  </div>
                </div>
                <div className="two">
                  <div className="field">
                    <label>
                      <b>章内题号</b>
                      <span className="req">必填</span>
                    </label>
                    <input className="input" type="number" min={1} max={200} value={addNo} onChange={(e) => setAddNo(e.target.value)} />
                  </div>
                  <div className="field">
                    <label>
                      <b>页码</b>
                    </label>
                    <select className="select" value={addPage} onChange={(e) => setAddPage(Number(e.target.value))}>
                      {pages.map((p) => (
                        <option key={p.pageNo} value={p.pageNo}>
                          第 {p.pageNo} 页
                        </option>
                      ))}
                    </select>
                  </div>
                </div>
              </div>
              <div className="field">
                <label>
                  <b>题干摘要</b>
                  <span className="opt">选填</span>
                </label>
                <input className="input" maxLength={60} value={addSnippet} onChange={(e) => setAddSnippet(e.target.value)} placeholder="如：抛物线综合" />
              </div>
              <div className="field" style={{ marginBottom: 0 }}>
                <label>
                  <b>框选范围</b>
                  <span className="opt">在页面预览上拖动框出该题范围（整行宽度）</span>
                </label>
                <BBoxPicker url={addPageUrl} bbox={addBbox} onChange={setAddBbox} />
              </div>
            </div>
            <div className="modal-foot">
              <button className="btn" onClick={() => setAddOpen(false)}>
                取消
              </button>
              <button className="btn primary" onClick={submitAdd}>
                补入题号
              </button>
            </div>
          </div>
        </div>
      ) : null}
    </Shell>
  );
}
