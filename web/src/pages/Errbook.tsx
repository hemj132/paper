import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError, DocsResp, NoteContent, PaperBrief } from '../api';
import { Shell } from '../components/Shell';
import { Icon, Spinner, toast } from '../components/ui';
import { drawPageAnnotations } from '../lib/draw';
import { cn, qLabel, qFullLabel } from '../lib/qnum';

type ErrItem = {
  paperId: string;
  paperTitle: string;
  section: number;
  sectionLabel: string;
  no: number;
  pageNo: number;
  pageWidth: number | null;
  pageHeight: number | null;
  bbox: { x: number; y: number; w: number; h: number };
  snippet: string;
  source: string;
  imageUrl: string;
};

type Crop = { canvas: HTMLCanvasElement; item: ErrItem };

const PAPERS_KEY = 'paper_errbook_papers';
const OPTS_KEY = 'paper_errbook_opts';

function stamp(): string {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`;
}

function escXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function downloadBlob(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 3000);
}

function dataUrlToBytes(dataUrl: string): Uint8Array {
  const bin = atob(dataUrl.split(',')[1] || '');
  const arr = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) arr[i] = bin.charCodeAt(i);
  return arr;
}

async function loadImageForCrop(url: string): Promise<{ src: CanvasImageSource; w: number; h: number }> {
  const res = await fetch(url, { credentials: 'same-origin' });
  if (!res.ok) throw new Error(`底图加载失败（${res.status}）`);
  const blob = await res.blob();
  try {
    const bmp = await createImageBitmap(blob);
    return { src: bmp, w: bmp.width, h: bmp.height };
  } catch {
    const objUrl = URL.createObjectURL(blob);
    try {
      const img = await new Promise<HTMLImageElement>((resolve, reject) => {
        const im = new Image();
        im.onload = () => resolve(im);
        im.onerror = () => reject(new Error('底图解码失败'));
        im.src = objUrl;
      });
      return { src: img, w: img.naturalWidth, h: img.naturalHeight };
    } finally {
      URL.revokeObjectURL(objUrl);
    }
  }
}

async function renderCrop(item: ErrItem, noteContent?: NoteContent | null): Promise<HTMLCanvasElement> {
  const { src, w: iw, h: ih } = await loadImageForCrop(item.imageUrl);
  const W = item.pageWidth || iw;
  const H = item.pageHeight || ih;
  const sx = Math.max(0, Math.round(item.bbox.x * W));
  const sy = Math.max(0, Math.round(item.bbox.y * H));
  const sw = Math.max(1, Math.min(W - sx, Math.round(item.bbox.w * W)));
  const sh = Math.max(1, Math.min(H - sy, Math.round(item.bbox.h * H)));
  const canvas = document.createElement('canvas');
  canvas.width = sw;
  canvas.height = sh;
  const ctx = canvas.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, sw, sh);
  const scaleX = iw / W;
  const scaleY = ih / H;
  ctx.drawImage(src, sx * scaleX, sy * scaleY, sw * scaleX, sh * scaleY, 0, 0, sw, sh);
  if (noteContent) {
    const pc = noteContent.pages.find((p) => p.pageNo === item.pageNo);
    if (pc) {
      ctx.save();
      ctx.translate(-sx, -sy);
      drawPageAnnotations(ctx, pc);
      ctx.restore();
    }
  }
  return canvas;
}

function makeLabelCanvas(text: string): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = 1600;
  c.height = 64;
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, c.width, c.height);
  ctx.fillStyle = '#333333';
  ctx.font = '600 30px "Microsoft YaHei", "PingFang SC", sans-serif';
  ctx.textBaseline = 'middle';
  ctx.fillText(text, 8, 34, c.width - 16);
  return c;
}

function CropPreview({ item, noteContent }: { item: ErrItem; noteContent?: NoteContent | null }): React.ReactElement {
  const [url, setUrl] = useState('');
  useEffect(() => {
    let alive = true;
    renderCrop(item, noteContent)
      .then((c) => {
        if (alive) setUrl(c.toDataURL('image/jpeg', 0.82));
      })
      .catch(() => {
        if (alive) setUrl('');
      });
    return () => {
      alive = false;
    };
  }, [item.paperId, item.no, item.pageNo, item.imageUrl, noteContent]);
  return (
    <div className="crop-preview">
      {url ? <img src={url} alt={`${qLabel(item)} 题`} /> : <div className="dim small">预览加载中…</div>}
    </div>
  );
}

export default function Errbook(): React.ReactElement {
  const [sp] = useSearchParams();
  const paperParam = sp.get('paperId') || '';

  const [selectedPapers, setSelectedPapers] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(PAPERS_KEY);
      const arr = raw ? JSON.parse(raw) : [];
      return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string') : [];
    } catch {
      return [];
    }
  });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [collapsedSections, setCollapsedSections] = useState<Set<number>>(new Set());
  const [opts, setOpts] = useState<{ format: 'pdf' | 'docx'; paper: 'A4' | 'A5'; answerSpace: boolean; includeMyAnnotations: boolean }>(() => {
    try {
      const raw = localStorage.getItem(OPTS_KEY);
      const o = raw ? JSON.parse(raw) : null;
      return {
        format: o?.format === 'docx' ? 'docx' : 'pdf',
        paper: o?.paper === 'A5' ? 'A5' : 'A4',
        answerSpace: o?.answerSpace !== false,
        includeMyAnnotations: !!o?.includeMyAnnotations,
      };
    } catch {
      return { format: 'pdf', paper: 'A4', answerSpace: true, includeMyAnnotations: false };
    }
  });
  const [exporting, setExporting] = useState(false);
  const [exportMsg, setExportMsg] = useState('');
  const [noteContents, setNoteContents] = useState<Record<string, NoteContent>>({});
  const fetchedNotesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    localStorage.setItem(PAPERS_KEY, JSON.stringify(selectedPapers));
  }, [selectedPapers]);
  useEffect(() => {
    localStorage.setItem(OPTS_KEY, JSON.stringify(opts));
  }, [opts]);

  useEffect(() => {
    if (paperParam && !selectedPapers.includes(paperParam)) {
      setSelectedPapers((ps) => [...ps, paperParam]);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [paperParam]);

  const docs = useQuery<DocsResp>({
    queryKey: ['docs', 'errbook-papers'],
    queryFn: () => api('/api/docs?scope=all'),
  });
  const papers: PaperBrief[] = docs.data?.papers || [];

  // 清理已不可见的试卷勾选
  useEffect(() => {
    if (!docs.data) return;
    const valid = new Set(papers.map((p) => p.id));
    setSelectedPapers((ps) => {
      const next = ps.filter((id) => valid.has(id));
      return next.length === ps.length ? ps : next;
    });
  }, [docs.data]);

  const summary = useQuery<any>({
    queryKey: ['errbook-summary', selectedPapers.join(',')],
    queryFn: () => api('/api/errbook/summary', { body: { paperIds: selectedPapers } }),
    enabled: selectedPapers.length > 0,
  });

  useEffect(() => {
    const s = summary.data;
    if (!s) return;
    const valid = new Set<string>();
    for (const n of s.numbers || [])
      for (const it of n.items || []) valid.add(`${it.paperId}:${n.section || 1}:${n.no}`);
    setSelected((prev) => {
      const next = new Set<string>();
      for (const k of prev) if (valid.has(k)) next.add(k);
      return next.size === prev.size ? prev : next;
    });
  }, [summary.data]);

  const selectionList = useMemo(
    () =>
      Array.from(selected)
        .map((k) => {
          const parts = k.split(':');
          const no = Number(parts[parts.length - 1]);
          const section = Number(parts[parts.length - 2]) || 1;
          const paperId = parts.slice(0, parts.length - 2).join(':');
          return { paperId, section, no };
        })
        .sort((a, b) => a.section - b.section || a.no - b.no || a.paperId.localeCompare(b.paperId)),
    [selected],
  );
  const selectionKey = selectionList.map((s) => `${s.paperId}:${s.section}:${s.no}`).join(',');

  const items = useQuery<any>({
    queryKey: ['errbook-items', selectedPapers.join(','), selectionKey, opts.includeMyAnnotations],
    queryFn: () =>
      api('/api/errbook/items', {
        body: {
          paperIds: selectedPapers,
          selection: selectionList.map((s) => ({ paperId: s.paperId, section: s.section, no: s.no })),
          includeMyAnnotations: opts.includeMyAnnotations,
        },
      }),
    enabled: selectionList.length > 0,
  });

  useEffect(() => {
    if (!opts.includeMyAnnotations || !items.data?.myNotes) return;
    for (const mn of items.data.myNotes) {
      if (fetchedNotesRef.current.has(mn.noteId)) continue;
      fetchedNotesRef.current.add(mn.noteId);
      api<any>(`/api/notes/${mn.noteId}`)
        .then((nd) => {
          setNoteContents((m) => ({ ...m, [mn.paperId]: nd.content }));
        })
        .catch(() => undefined);
    }
  }, [items.data, opts.includeMyAnnotations]);

  function togglePaper(id: string) {
    setSelectedPapers((ps) => (ps.includes(id) ? ps.filter((x) => x !== id) : [...ps, id]));
  }

  function toggleNumber(section: number, no: number) {
    const entry = (summary.data?.numbers || []).find((n: any) => n.section === section && n.no === no);
    if (!entry) return;
    setSelected((prev) => {
      const next = new Set(prev);
      const keys = entry.items.map((it: any) => `${it.paperId}:${section}:${no}`);
      const allOn = keys.every((k: string) => next.has(k));
      for (const k of keys) {
        if (allOn) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }
  function toggleSectionGroup(section: number) {
    const entries = (summary.data?.numbers || []).filter((n: any) => n.section === section);
    const keys = entries.flatMap((n: any) => n.items.map((it: any) => `${it.paperId}:${section}:${n.no}`));
    if (!keys.length) return;
    setSelected((prev) => {
      const next = new Set(prev);
      const allOn = keys.every((k: string) => next.has(k));
      for (const k of keys) {
        if (allOn) next.delete(k);
        else next.add(k);
      }
      return next;
    });
  }

  function toggleItem(key: string) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  function clearSelection() {
    setSelected(new Set());
  }

  async function exportPdf(crops: Crop[]): Promise<void> {
    const mod: any = await import('jspdf');
    const jsPDF = mod.jsPDF || mod.default?.jsPDF || mod.default;
    const [pw, ph] = opts.paper === 'A5' ? [148, 210] : [210, 297];
    const doc = new jsPDF({ unit: 'mm', format: opts.paper.toLowerCase() });
    const margin = 12;
    const contentW = pw - margin * 2;
    const answerH = opts.answerSpace ? (opts.paper === 'A5' ? 26 : 34) : 0;
    let y = margin;
    for (const { canvas, item } of crops) {
      const ratio = canvas.height / canvas.width;
      let drawW = contentW;
      let drawH = drawW * ratio;
      const maxH = ph - margin * 2 - 12;
      if (drawH > maxH) {
        drawH = maxH;
        drawW = drawH / ratio;
      }
      const labelText = `${qFullLabel(item)} 题 · ${item.paperTitle}（第 ${item.pageNo} 页）`;
      const lc = makeLabelCanvas(labelText);
      const lh = 5.6;
      const lw = Math.min(contentW, lh * (lc.width / lc.height));
      const need = lh + 1.5 + drawH + answerH + 5;
      if (y + need > ph - margin) {
        doc.addPage();
        y = margin;
      }
      doc.addImage(lc.toDataURL('image/png'), 'PNG', margin, y, lw, lh);
      y += lh + 1.5;
      const x = margin + (contentW - drawW) / 2;
      doc.addImage(canvas.toDataURL('image/jpeg', 0.92), 'JPEG', x, y, drawW, drawH);
      y += drawH + 2;
      if (opts.answerSpace) {
        doc.setDrawColor(205);
        doc.setLineWidth(0.2);
        doc.line(margin, y + answerH - 5, pw - margin, y + answerH - 5);
        y += answerH;
      }
      y += 4;
    }
    doc.save(`错题卷-${stamp()}.pdf`);
  }

  async function exportDocx(crops: Crop[]): Promise<void> {
    const mod: any = await import('jszip');
    const JSZip = mod.default || mod;
    const zip = new JSZip();
    const pageWmm = opts.paper === 'A5' ? 148 : 210;
    const contentWEmu = Math.round(((pageWmm - 24) / 25.4) * 914400);
    const rels: string[] = [];
    const body: string[] = [];
    let relIdx = 0;
    let picId = 1;
    for (const { canvas, item } of crops) {
      relIdx++;
      const imgName = `image${relIdx}.jpeg`;
      const dataUrl = canvas.toDataURL('image/jpeg', 0.9);
      zip.file(`word/media/${imgName}`, dataUrlToBytes(dataUrl));
      rels.push(
        `<Relationship Id="rId${relIdx}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="media/${imgName}"/>`,
      );
      const cx = contentWEmu;
      const cy = Math.round(cx * (canvas.height / canvas.width));
      const label = `${qFullLabel(item)} 题 · ${item.paperTitle}（第 ${item.pageNo} 页）`;
      body.push(
        `<w:p><w:pPr><w:spacing w:after="80"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:eastAsia="Microsoft YaHei" w:hAnsi="Microsoft YaHei"/><w:b/><w:sz w:val="22"/></w:rPr><w:t xml:space="preserve">${escXml(label)}</w:t></w:r></w:p>`,
      );
      body.push(
        `<w:p><w:pPr><w:jc w:val="center"/><w:spacing w:after="120"/></w:pPr><w:r><w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${picId}" name="Picture ${picId}"/><wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr><a:graphic xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:nvPicPr><pic:cNvPr id="${picId}" name="${imgName}"/><pic:cNvPicPr/></pic:nvPicPr><pic:blipFill><a:blip r:embed="rId${relIdx}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill><pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r></w:p>`,
      );
      picId++;
      if (opts.answerSpace) {
        body.push(
          `<w:p><w:pPr><w:spacing w:before="240" w:after="240"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Microsoft YaHei" w:eastAsia="Microsoft YaHei"/><w:sz w:val="20"/><w:color w:val="888888"/></w:rPr><w:t xml:space="preserve">作答区：</w:t></w:r></w:p>`,
        );
      }
    }
    const pgWtw = opts.paper === 'A5' ? 8391 : 11906;
    const pgHtw = opts.paper === 'A5' ? 11906 : 16838;
    const documentXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing"><w:body>${body.join('')}<w:sectPr><w:pgSz w:w="${pgWtw}" w:h="${pgHtw}"/><w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134" w:header="720" w:footer="720" w:gutter="0"/></w:sectPr></w:body></w:document>`;
    zip.file(
      '[Content_Types].xml',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="jpeg" ContentType="image/jpeg"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>`,
    );
    zip.file(
      '_rels/.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`,
    );
    zip.file(
      'word/_rels/document.xml.rels',
      `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${rels.join('')}</Relationships>`,
    );
    zip.file('word/document.xml', documentXml);
    const blob = await zip.generateAsync({ type: 'blob', compression: 'DEFLATE' });
    downloadBlob(blob, `错题卷-${stamp()}.docx`);
  }

  async function doExport() {
    if (selectionList.length === 0) {
      toast('err', '请先按题号勾选要导出的题目');
      return;
    }
    setExporting(true);
    setExportMsg('正在准备…');
    try {
      const res = await api<any>('/api/errbook/items', {
        body: {
          paperIds: selectedPapers,
          selection: selectionList.map((s) => ({ paperId: s.paperId, section: s.section, no: s.no })),
          includeMyAnnotations: opts.includeMyAnnotations,
        },
      });
      const list: ErrItem[] = res.items || [];
      if (list.length === 0) throw new Error('没有可导出的题目');
      const notesMap: Record<string, NoteContent> = { ...noteContents };
      if (opts.includeMyAnnotations) {
        for (const mn of res.myNotes || []) {
          if (notesMap[mn.paperId]) continue;
          try {
            const nd = await api<any>(`/api/notes/${mn.noteId}`);
            notesMap[mn.paperId] = nd.content;
          } catch {
            /* ignore */
          }
        }
      }
      const crops: Crop[] = [];
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        setExportMsg(`正在裁剪第 ${i + 1} / ${list.length} 题…`);
        const canvas = await renderCrop(it, opts.includeMyAnnotations ? notesMap[it.paperId] : null);
        crops.push({ canvas, item: it });
      }
      setExportMsg(opts.format === 'pdf' ? '正在生成 PDF…' : '正在生成 Word…');
      if (opts.format === 'pdf') await exportPdf(crops);
      else await exportDocx(crops);
      toast('ok', `已导出 ${list.length} 题（${opts.format === 'pdf' ? 'PDF' : 'Word'}）`);
    } catch (e: any) {
      toast('err', (e as ApiError)?.message || e?.message || '导出失败');
    } finally {
      setExporting(false);
      setExportMsg('');
    }
  }

  const summaryData = summary.data;
  const numbers: any[] = summaryData?.numbers || [];
  const maxNo: number = summaryData?.maxNo || 0;
  const sectionGroups = useMemo(() => {
    const m = new Map<number, { section: number; label: string; entries: any[] }>();
    for (const n of numbers) {
      const s = n.section || 1;
      if (!m.has(s)) m.set(s, { section: s, label: n.sectionLabel || '', entries: [] });
      m.get(s)!.entries.push(n);
    }
    return Array.from(m.values()).sort((a, b) => a.section - b.section);
  }, [numbers]);

  function toggleSection(section: number) {
    setCollapsedSections((prev) => {
      const next = new Set(prev);
      if (next.has(section)) next.delete(section);
      else next.add(section);
      return next;
    });
  }

  const previewItems: ErrItem[] = (items.data?.items || []).slice(0, 12);
  const selectedPaperCount = new Set(selectionList.map((s) => s.paperId)).size;

  return (
    <Shell crumb={<><Link to="/">工作台</Link> / <b>错题集</b></>}>
      <div className="wrap-page" style={{ maxWidth: 1160 }}>
        <div className="row wrap" style={{ marginBottom: 14 }}>
          <h1 style={{ fontSize: 19, fontWeight: 600 }}>错题集 · 跨卷组卷</h1>
          <span className="tag mine">已选 {selectionList.length} 题</span>
          <span className="tag">来自 {selectedPaperCount} 套试卷</span>
          <span className="grow" />
          <button className="btn sm" onClick={clearSelection} disabled={selectionList.length === 0}>
            清空已选
          </button>
        </div>

        <div className="err-grid">
          <div>
            <div className="card">
              <h3>勾选试卷</h3>
              <div className="hint" style={{ marginBottom: 8 }}>
                勾选状态可跨卷组卷；他人可见试卷的题目也允许勾选导出（只取底图原题，不含他人批注）。
              </div>
              {docs.isLoading ? (
                <Spinner />
              ) : papers.length === 0 ? (
                <div className="dim small">还没有可见的试卷</div>
              ) : (
                <div className="sel-list" style={{ maxHeight: 320 }}>
                  {papers.map((p) => {
                    const on = selectedPapers.includes(p.id);
                    return (
                      <label key={p.id} className="sel-item" style={{ cursor: 'pointer', alignItems: 'flex-start' }}>
                        <input type="checkbox" checked={on} onChange={() => togglePaper(p.id)} style={{ marginTop: 3, accentColor: 'var(--accent)' }} />
                        <span style={{ minWidth: 0 }}>
                          <b style={{ display: 'block', fontWeight: 500, fontSize: 12.5, lineHeight: 1.4 }}>{p.title}</b>
                          <span className="dim" style={{ fontSize: 11.5 }}>
                            {p.pageCount} 页 · {p.questionCount} 题 · {p.mine ? '我的' : `他人（${p.owner.name}）`} ·{' '}
                            {p.visibility === 'public' ? '他人可见' : '仅自己可见'}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
              {selectedPapers.length > 0 ? (
                <div className="row mt12">
                  <button className="btn xs" onClick={() => setSelectedPapers(papers.map((p) => p.id))}>
                    全选试卷
                  </button>
                  <button className="btn xs" onClick={() => { setSelectedPapers([]); clearSelection(); }}>
                    取消全选
                  </button>
                </div>
              ) : null}
            </div>

            <div className="card">
              <h3>导出设置</h3>
              <div className="field">
                <label>
                  <b>格式</b>
                </label>
                <select className="select" value={opts.format} onChange={(e) => setOpts({ ...opts, format: e.target.value as 'pdf' | 'docx' })}>
                  <option value="pdf">PDF（jsPDF）</option>
                  <option value="docx">Word（.docx）</option>
                </select>
              </div>
              <div className="field">
                <label>
                  <b>纸张</b>
                </label>
                <select className="select" value={opts.paper} onChange={(e) => setOpts({ ...opts, paper: e.target.value as 'A4' | 'A5' })}>
                  <option value="A4">A4</option>
                  <option value="A5">A5</option>
                </select>
              </div>
              <div className="col" style={{ gap: 9 }}>
                <label className="checkline">
                  <input type="checkbox" checked={opts.answerSpace} onChange={(e) => setOpts({ ...opts, answerSpace: e.target.checked })} />
                  每题后留作答区
                </label>
                <label className="checkline">
                  <input
                    type="checkbox"
                    checked={opts.includeMyAnnotations}
                    onChange={(e) => setOpts({ ...opts, includeMyAnnotations: e.target.checked })}
                  />
                  附上我的批注（默认关闭）
                </label>
              </div>
              <div className="callout mt12 small">
                只导原题，不含他人手写批注（取自试卷底图）；1:1 像素裁剪，不降到逻辑宽度；按整行宽度裁剪，保留配图与几何图形。
              </div>
              <button className="btn primary block mt12" disabled={exporting || selectionList.length === 0} onClick={doExport}>
                {exporting ? exportMsg || '导出中…' : `导出 ${opts.format === 'pdf' ? 'PDF' : 'Word'}（${selectionList.length} 题）`}
              </button>
            </div>
          </div>

          <div>
            <div className="card">
              <div className="row wrap" style={{ marginBottom: 10 }}>
                <h3 style={{ margin: 0 }}>按题号选题</h3>
                <span className="hint">
                  题号右上角 ×N 表示该题号在已勾选试卷中出现的次数；点一次即「一键选中同一题号」（跨页同题号一并汇总）
                </span>
              </div>
              {selectedPapers.length === 0 ? (
                <div className="empty" style={{ padding: '30px 12px' }}>
                  <b>先在左侧勾选试卷</b>
                  <span>勾选后这里会按题号汇总出现次数，点击题号即可跨卷组卷。</span>
                </div>
              ) : summary.isLoading ? (
                <Spinner label="正在汇总题号…" />
              ) : summary.isError ? (
                <div className="callout bad">{(summary.error as ApiError)?.message || '汇总失败'}</div>
              ) : maxNo === 0 ? (
                <div className="empty" style={{ padding: '26px 12px' }}>
                  <b>这些试卷里还没有题号</b>
                  <span>导入时未识别到题号、也未手动补入的试卷不会出现在题号网格中。</span>
                </div>
              ) : (
                <>
                  {sectionGroups.map((grp) => {
                    const collapsed = collapsedSections.has(grp.section);
                    const allKeys = grp.entries.flatMap((n: any) => n.items.map((it: any) => `${it.paperId}:${grp.section}:${n.no}`));
                    const grpOn = allKeys.length > 0 && allKeys.every((k: string) => selected.has(k));
                    return (
                      <div key={grp.section} className="qsec-group">
                        <div className="qsec-head" onClick={() => toggleSection(grp.section)}>
                          <Icon name={collapsed ? 'right' : 'down'} size={13} />
                          <b>{cn(grp.section)}、{grp.label || '大题'}</b>
                          <span className="tag">{grp.entries.length} 题</span>
                          <span className="qsec-tree-hint">共 {allKeys.filter((k: string) => selected.has(k)).length}/{allKeys.length} 已选</span>
                          <span className="grow" />
                          <button
                            className="btn xs"
                            onClick={(e) => {
                              e.stopPropagation();
                              toggleSectionGroup(grp.section);
                            }}
                          >
                            {grpOn ? '取消全选' : '全选本章'}
                          </button>
                        </div>
                        {!collapsed ? (
                          <div className="qsec-body">
                            <div className="numgrid">
                              {grp.entries
                                .slice()
                                .sort((a: any, b: any) => a.no - b.no)
                                .map((entry: any) => {
                                  const keys = entry.items.map((it: any) => `${it.paperId}:${grp.section}:${entry.no}`);
                                  const selCount = keys.filter((k: string) => selected.has(k)).length;
                                  const allOn = selCount === keys.length && keys.length > 0;
                                  return (
                                    <button
                                      key={`${grp.section}:${entry.no}`}
                                      className={`numbtn ${allOn ? 'on' : selCount > 0 ? 'part' : ''}`}
                                      title={`${cn(grp.section)}、${entry.no} 出现 ${entry.count} 次 · 点击${allOn ? '取消' : '选中'}同章同题号`}
                                      onClick={() => toggleNumber(grp.section, entry.no)}
                                    >
                                      {entry.no}
                                      <span className="x">×{entry.count}</span>
                                    </button>
                                  );
                                })}
                            </div>
                          </div>
                        ) : null}
                      </div>
                    );
                  })}
                  {summaryData?.skipped?.length ? (
                    <div className="callout warn small mt12">
                      已跳过 {summaryData.skipped.length} 份不可见或已删除的试卷。
                    </div>
                  ) : null}
                </>
              )}
            </div>

            {selectionList.length > 0 ? (
              <div className="card mt16">
                <div className="row wrap" style={{ marginBottom: 10 }}>
                  <h3 style={{ margin: 0 }}>已选题目（{selectionList.length}）</h3>
                  <span className="hint">点击可移除单题</span>
                </div>
                <div className="sel-list" style={{ maxHeight: 150 }}>
                  {selectionList.map((s) => {
                    const k = `${s.paperId}:${s.section}:${s.no}`;
                    const paper = papers.find((p) => p.id === s.paperId);
                    return (
                      <div key={k} className="sel-item">
                        <b style={{ width: 56 }}>{qLabel(s)} 题</b>
                        <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {paper?.title || s.paperId}
                        </span>
                        <button className="icon-btn" style={{ width: 20, height: 20 }} title="移除" onClick={() => toggleItem(k)}>
                          <Icon name="close" size={12} />
                        </button>
                      </div>
                    );
                  })}
                </div>
              </div>
            ) : null}

            {selectionList.length > 0 ? (
              <div className="card mt16">
                <h3>导出预览（{items.data?.items?.length ?? selectionList.length} 题）</h3>
                {items.isLoading ? (
                  <Spinner label="正在计算裁剪范围…" />
                ) : (
                  <div className="preview-grid">
                    {previewItems.map((it) => (
                      <div key={`${it.paperId}:${it.section}:${it.no}`} className="preview-item">
                        <div className="pi-head">
                          <b>{qFullLabel(it)} 题</b>
                          <span>
                            {it.paperTitle} · 第 {it.pageNo} 页 · 整行宽度
                          </span>
                        </div>
                        <CropPreview item={it} noteContent={opts.includeMyAnnotations ? noteContents[it.paperId] : null} />
                      </div>
                    ))}
                  </div>
                )}
                {(items.data?.items?.length || 0) > 12 ? (
                  <div className="hint mt8">其余 {(items.data?.items?.length || 0) - 12} 题在导出文件中按「试卷勾选顺序 + 题号升序」排列。</div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    </Shell>
  );
}
