export class ApiError extends Error {
  status: number;
  code: string;
  details: any;
  constructor(status: number, code: string, message: string, details?: any) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

type Opts = {
  method?: string;
  body?: any;
  raw?: BodyInit;
  contentType?: string;
  signal?: AbortSignal;
};

export async function api<T = any>(path: string, opts: Opts = {}): Promise<T> {
  const headers: Record<string, string> = { 'x-paper-client': '1' };
  let body: BodyInit | undefined;
  if (opts.raw !== undefined) {
    body = opts.raw;
    if (opts.contentType) headers['content-type'] = opts.contentType;
  } else if (opts.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  let res: Response;
  try {
    res = await fetch(path, {
      method: opts.method || (body !== undefined ? 'POST' : 'GET'),
      headers,
      body,
      credentials: 'same-origin',
      signal: opts.signal,
    });
  } catch (e: any) {
    if (e?.name === 'AbortError') throw e;
    throw new ApiError(0, 'NETWORK', '网络不可用或服务未响应');
  }
  if (res.status === 204) return undefined as T;
  const ct = res.headers.get('content-type') || '';
  let data: any = null;
  if (ct.includes('application/json')) {
    try {
      data = await res.json();
    } catch {
      data = null;
    }
  }
  if (!res.ok) {
    const code = data?.error?.code || `HTTP_${res.status}`;
    const message = data?.error?.message || `请求失败（${res.status}）`;
    if (res.status === 401 && !path.startsWith('/api/auth/') && !location.pathname.startsWith('/login') && !location.pathname.startsWith('/register')) {
      const next = encodeURIComponent(location.pathname + location.search);
      location.assign(`/login?next=${next}`);
    }
    throw new ApiError(res.status, code, message, data?.error?.details);
  }
  return data as T;
}

export type User = {
  id: string;
  username: string;
  email: string;
  className: string | null;
  grade: string | null;
  role: string;
  createdAt?: string;
  inviteCode?: string | null;
};

export type NoteBrief = {
  id: string;
  title: string;
  owner: { id: string; name: string };
  mine: boolean;
  visibility: 'public' | 'private';
  readOnly: boolean;
  annotationCount: number;
  updatedAt: string;
};

export type PaperBrief = {
  id: string;
  title: string;
  owner: { id: string; name: string };
  mine: boolean;
  visibility: 'public' | 'private';
  pageCount: number;
  questionCount: number;
  totalScore: number | null;
  folderId: string | null;
  noteCount: number;
  createdAt: string;
  updatedAt: string;
  notes: NoteBrief[];
};

export type Folder = { id: string; name: string; parentId: string | null; paperCount: number; noteCount: number };

export type DocsResp = {
  counts: { all: number; mine: number; others: number };
  folders: Folder[];
  papers: PaperBrief[];
};

export type PaperPage = { pageNo: number; width: number; height: number; imageUrl: string };

export type PaperPermissions = {
  canEditPaper: boolean;
  canChangeVisibility: boolean;
  canDelete: boolean;
  deleteLocked: boolean;
  lockReason: string | null;
  canCreateNote: boolean;
  canExportQuestions: boolean;
};

export type PaperDetail = {
  id: string;
  title: string;
  owner: { id: string; name: string };
  mine: boolean;
  visibility: 'public' | 'private';
  sourceType: string;
  sourceFilename: string | null;
  pageCount: number;
  questionCount: number;
  totalScore: number | null;
  grade: string | null;
  sourceMeta: any;
  folderId: string | null;
  createdAt: string;
  updatedAt: string;
  pages: PaperPage[];
  permissions: PaperPermissions;
  notes: NoteBrief[];
};

export type Stroke = {
  id: string;
  color: string;
  width: number;
  hl?: boolean;
  points: [number, number][];
};
export type Shape = {
  id: string;
  type: 'line' | 'circle' | 'parabola' | 'rect';
  color: string;
  width: number;
  x1: number;
  y1: number;
  x2: number;
  y2: number;
  /** 抛物线（新模型：顶点 + 开口方向/宽度/曲率） */
  cx?: number;
  cy?: number;
  len?: number;
  a?: number;
  rot?: number;
  /** 错题框（rect）：左上角 + 宽高 + 错题序号 */
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  no?: number;
};
export type PageContent = { pageNo: number; strokes: Stroke[]; shapes: Shape[]; texts: any[] };
export type NoteContent = { version: number; pages: PageContent[] };

export type NoteDetail = {
  id: string;
  paperId: string;
  paperTitle: string;
  owner: { id: string; name: string };
  mine: boolean;
  readOnly: boolean;
  title: string;
  visibility: 'public' | 'private';
  annotationCount: number;
  rev: number;
  createdAt: string;
  updatedAt: string;
  paper: { pageCount: number; pages: PaperPage[] };
  content: NoteContent;
};

export type Question = {
  id?: string;
  section: number;
  sectionLabel: string;
  no: number;
  pageNo: number;
  bbox: { x: number; y: number; w: number; h: number };
  snippet: string;
  source: 'auto' | 'manual';
};

export function fmtTime(iso?: string | null): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (isNaN(d.getTime())) return '';
  const now = new Date();
  const sameDay = d.toDateString() === now.toDateString();
  const p = (n: number) => String(n).padStart(2, '0');
  if (sameDay) return `${p(d.getHours())}:${p(d.getMinutes())}`;
  return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

export function relTime(iso?: string | null): string {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (isNaN(t)) return '';
  const diff = Date.now() - t;
  if (diff < 60_000) return '刚刚';
  if (diff < 3600_000) return `${Math.floor(diff / 60_000)} 分钟前`;
  if (diff < 86400_000) return `${Math.floor(diff / 3600_000)} 小时前`;
  if (diff < 7 * 86400_000) return `${Math.floor(diff / 86400_000)} 天前`;
  return fmtTime(iso);
}

export function newId(prefix = 'x'): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 10)}`;
}
