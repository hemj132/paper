import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, DocsResp, Folder, PaperBrief, NoteBrief, fmtTime, relTime } from '../api';
import { Shell } from '../components/Shell';
import { Icon, Modal, Spinner, toast } from '../components/ui';
import { useMe } from '../auth';

type Scope = 'all' | 'mine' | 'others';
type FolderNode = Folder & { depth: number };

export default function Workbench(): React.ReactElement {
  const nav = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const [scope, setScope] = useState<Scope>('all');
  const [q, setQ] = useState('');
  const [qDeb, setQDeb] = useState('');
  const [type, setType] = useState('all');
  const [sort, setSort] = useState('updated');
  const [folderId, setFolderId] = useState('');
  const [folderModal, setFolderModal] = useState<{ mode: 'create' | 'rename'; folder?: Folder; parentId?: string | null } | null>(null);
  const [folderName, setFolderName] = useState('');
  const [delFolder, setDelFolder] = useState<Folder | null>(null);
  const [noteModal, setNoteModal] = useState<{ paper: PaperBrief } | null>(null);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteVis, setNoteVis] = useState<'public' | 'private'>('public');

  useEffect(() => {
    const t = setTimeout(() => setQDeb(q.trim()), 260);
    return () => clearTimeout(t);
  }, [q]);

  const params = new URLSearchParams();
  params.set('scope', scope);
  if (qDeb) params.set('q', qDeb);
  if (type !== 'all') params.set('type', type);
  if (sort !== 'updated') params.set('sort', sort);
  if (folderId) params.set('folderId', folderId);

  const docs = useQuery<DocsResp>({
    queryKey: ['docs', params.toString()],
    queryFn: () => api(`/api/docs?${params.toString()}`),
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ['docs'] });

  const createFolder = useMutation({
    mutationFn: (v: { name: string; parentId: string | null }) => api('/api/folders', { body: v }),
    onSuccess: () => {
      toast('ok', '文件夹已创建');
      setFolderModal(null);
      refresh();
    },
    onError: (e: ApiError) => toast('err', e.message),
  });

  const patchFolder = useMutation({
    mutationFn: ({ id, name }: { id: string; name: string }) => api(`/api/folders/${id}`, { method: 'PATCH', body: { name } }),
    onSuccess: () => {
      toast('ok', '已重命名');
      setFolderModal(null);
      refresh();
    },
    onError: (e: ApiError) => toast('err', e.message),
  });

  const removeFolder = useMutation({
    mutationFn: (id: string) => api(`/api/folders/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('ok', '文件夹已删除，其内存档已回退');
      setDelFolder(null);
      if (folderId === delFolder?.id) setFolderId('');
      refresh();
    },
    onError: (e: ApiError) => toast('err', e.message),
  });

  const createNote = useMutation({
    mutationFn: (v: { paperId: string; title: string; visibility: 'public' | 'private' }) =>
      api<{ id: string }>(`/api/papers/${v.paperId}/notes`, { body: { title: v.title, visibility: v.visibility } }),
    onSuccess: (r) => {
      setNoteModal(null);
      refresh();
      nav(`/notes/${r.id}`);
    },
    onError: (e: ApiError) => toast('err', e.message),
  });

  const copyNote = useMutation({
    mutationFn: (noteId: string) => api<{ id: string }>(`/api/notes/${noteId}/copy`, { body: {} }),
    onSuccess: (r) => {
      toast('ok', '已基于原笔记新建我的笔记');
      refresh();
      nav(`/notes/${r.id}`);
    },
    onError: (e: ApiError) => toast('err', e.message),
  });

  const data = docs.data;
  const papers = data?.papers || [];

  const foldersTree = useMemo<FolderNode[]>(() => {
    const list = data?.folders || [];
    const children = new Map<string, Folder[]>();
    for (const f of list) {
      const k = f.parentId || '';
      if (!children.has(k)) children.set(k, []);
      children.get(k)!.push(f);
    }
    const out: FolderNode[] = [];
    const walk = (pid: string, depth: number) => {
      for (const f of (children.get(pid) || []).slice().sort((a, b) => a.name.localeCompare(b.name, 'zh-CN'))) {
        out.push({ ...f, depth });
        walk(f.id, depth + 1);
      }
    };
    walk('', 0);
    return out;
  }, [data?.folders]);

  const groups = useMemo(() => {
    const filtered = qDeb || type !== 'all' || folderId !== '';
    if (filtered) return [{ folder: null as Folder | null, papers }];
    const byFolder = new Map<string, PaperBrief[]>();
    const root: PaperBrief[] = [];
    for (const p of papers) {
      if (p.folderId) {
        if (!byFolder.has(p.folderId)) byFolder.set(p.folderId, []);
        byFolder.get(p.folderId)!.push(p);
      } else root.push(p);
    }
    const out: { folder: Folder | null; papers: PaperBrief[] }[] = [];
    for (const f of foldersTree) {
      const ps = byFolder.get(f.id);
      if (ps && ps.length) out.push({ folder: f, papers: ps });
    }
    if (root.length) out.push({ folder: null, papers: root });
    return out;
  }, [papers, foldersTree, qDeb, type, folderId]);

  const activeFolder = foldersTree.find((f) => f.id === folderId) || null;

  function openNewNote(paper: PaperBrief) {
    setNoteTitle(`${me.data?.username || '我'} · 讲评笔记`);
    setNoteVis('public');
    setNoteModal({ paper });
  }

  function submitFolder(e: React.FormEvent) {
    e.preventDefault();
    const name = folderName.trim();
    if (!name) {
      toast('err', '请填写文件夹名称');
      return;
    }
    if (folderModal?.mode === 'create') {
      createFolder.mutate({ name, parentId: folderModal.parentId ?? null });
    } else if (folderModal?.mode === 'rename' && folderModal.folder) {
      patchFolder.mutate({ id: folderModal.folder.id, name });
    }
  }

  function renderPaper(p: PaperBrief): React.ReactElement {
    return (
      <div key={p.id} className="paper-block">
        <div className="trow">
          <div className="tt" style={{ cursor: 'pointer' }} onClick={() => nav(`/papers/${p.id}`)}>
            <b>{p.title}</b>
            <span>
              {p.pageCount} 页 · {p.questionCount} 题{p.totalScore != null ? ` · 满分 ${p.totalScore} 分` : ''} · 其下 {p.noteCount} 份笔记 ·{' '}
              {p.mine ? '我' : p.owner.name} 上传于 {fmtTime(p.createdAt)}
            </span>
          </div>
          <div className="tm">
            {p.mine ? <span className="tag mine">我的</span> : <span className="tag">他人 · {p.owner.name}</span>}
            {p.visibility === 'public' ? <span className="tag pub">其他人可见</span> : <span className="tag priv">仅自己可见</span>}
          </div>
          <div className="ta">
            <button className="btn sm" onClick={() => nav(`/papers/${p.id}`)}>
              打开
            </button>
            <button className="btn sm primary" onClick={() => openNewNote(p)}>
              <Icon name="plus" size={13} /> 新建笔记
            </button>
          </div>
        </div>
        {p.notes.map((n: NoteBrief) => (
          <div key={n.id} className="trow sub">
            <div className="tt" style={{ cursor: 'pointer' }} onClick={() => nav(`/notes/${n.id}`)}>
              <b>{n.title}</b>
              <span>
                批注 {n.annotationCount} 处 · {n.mine ? '我的' : `他人 · ${n.owner.name}`} · 最后编辑 {relTime(n.updatedAt)}
              </span>
            </div>
            <div className="tm">
              {n.mine ? <span className="tag mine">我的</span> : <span className="tag">只读</span>}
              {n.visibility === 'public' ? <span className="tag pub">其他人可见</span> : <span className="tag priv">仅自己可见</span>}
            </div>
            <div className="ta">
              {n.mine ? (
                <button className="btn sm" onClick={() => nav(`/notes/${n.id}`)}>
                  继续批注
                </button>
              ) : (
                <>
                  <button className="btn sm" onClick={() => nav(`/notes/${n.id}`)}>
                    查看
                  </button>
                  <button className="btn sm" disabled={copyNote.isPending} onClick={() => copyNote.mutate(n.id)}>
                    基于此新建
                  </button>
                </>
              )}
            </div>
          </div>
        ))}
      </div>
    );
  }

  return (
    <Shell>
      <div className="wb">
        <aside className="rail">
          <div className="rail-h">视图</div>
          {(
            [
              ['all', '全部可见', data?.counts.all],
              ['mine', '我的', data?.counts.mine],
              ['others', '他人可见', data?.counts.others],
            ] as [Scope, string, number | undefined][]
          ).map(([k, label, n]) => (
            <button key={k} className={`navitem ${scope === k ? 'on' : ''}`} onClick={() => setScope(k)}>
              <Icon name={k === 'mine' ? 'user' : k === 'others' ? 'eye' : 'book'} size={15} />
              {label}
              <span className="n">{n ?? '–'}</span>
            </button>
          ))}

          <div className="rail-h">
            文件夹
            <button
              className="icon-btn"
              style={{ width: 22, height: 22 }}
              title="新建文件夹"
              onClick={() => {
                setFolderName('');
                setFolderModal({ mode: 'create', parentId: null });
              }}
            >
              <Icon name="plus" size={14} />
            </button>
          </div>
          {folderId ? (
            <button className="navitem" onClick={() => setFolderId('')}>
              <Icon name="back" size={14} /> 全部文件夹
            </button>
          ) : null}
          {foldersTree.length === 0 ? <div className="dim small" style={{ padding: '4px 10px' }}>还没有文件夹</div> : null}
          {foldersTree.map((f) => (
            <div key={f.id} className={`fnode ${folderId === f.id ? 'on' : ''}`} style={{ paddingLeft: 10 + f.depth * 14 }} role="button" tabIndex={0} onClick={() => setFolderId(f.id)}>
              <Icon name="folder" size={14} />
              <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{f.name}</span>
              <span className="n">{f.paperCount}</span>
              <span className="acts">
                <button
                  title="新建子文件夹"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFolderName('');
                    setFolderModal({ mode: 'create', parentId: f.id });
                  }}
                >
                  <Icon name="plus" size={12} />
                </button>
                <button
                  title="重命名"
                  onClick={(e) => {
                    e.stopPropagation();
                    setFolderName(f.name);
                    setFolderModal({ mode: 'rename', folder: f });
                  }}
                >
                  <Icon name="edit" size={12} />
                </button>
                <button
                  title="删除文件夹"
                  onClick={(e) => {
                    e.stopPropagation();
                    setDelFolder(f);
                  }}
                >
                  <Icon name="trash" size={12} />
                </button>
              </span>
            </div>
          ))}
          {foldersTree.length > 0 ? (
            <button className={`navitem ${folderId === 'root' ? 'on' : ''}`} onClick={() => setFolderId('root')}>
              <Icon name="page" size={14} /> 未归类
            </button>
          ) : null}

          <div style={{ flex: 1 }} />
          <div className="callout small" style={{ margin: '10px 4px' }}>
            文件夹只用于归类，不承载权限；其内存档的可见性各自独立。
          </div>
        </aside>

        <main className="main">
          <div className="toolbar">
            <div className="search">
              <Icon name="search" size={15} />
              <input className="input" placeholder="搜索试卷名 / 笔记名 / 老师名" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <select className="select" style={{ width: 128 }} value={type} onChange={(e) => setType(e.target.value)}>
              <option value="all">类型：全部</option>
              <option value="paper">试卷</option>
              <option value="note">有笔记</option>
            </select>
            <select className="select" style={{ width: 150 }} value={sort} onChange={(e) => setSort(e.target.value)}>
              <option value="updated">排序：最近编辑</option>
              <option value="name">按名称</option>
              <option value="type">按类型</option>
            </select>
            <span className="grow" />
            <Link to={folderId && folderId !== 'root' ? `/upload?folderId=${folderId}` : '/upload'} className="btn sm primary">
              <Icon name="upload" size={14} /> 上传试卷
            </Link>
          </div>

          {activeFolder ? (
            <div className="row" style={{ marginBottom: 12 }}>
              <Icon name="folder" size={15} />
              <b style={{ fontSize: 14 }}>{activeFolder.name}</b>
              <span className="muted small">
                文件夹 · {activeFolder.paperCount} 份试卷 · {activeFolder.noteCount} 份笔记
              </span>
              <span className="grow" />
              <button
                className="btn sm"
                onClick={() => {
                  setFolderName('');
                  setFolderModal({ mode: 'create', parentId: activeFolder.id });
                }}
              >
                <Icon name="plus" size={13} /> 新建子文件夹
              </button>
              <button
                className="btn sm"
                onClick={() => {
                  setFolderName(activeFolder.name);
                  setFolderModal({ mode: 'rename', folder: activeFolder });
                }}
              >
                <Icon name="edit" size={13} /> 重命名
              </button>
            </div>
          ) : null}

          {docs.isLoading ? (
            <Spinner label="正在从共享服务同步存档…" />
          ) : docs.isError ? (
            <div className="empty">
              <b>无法加载存档树</b>
              <span>{(docs.error as ApiError)?.message || '请稍后重试'}</span>
              <div className="mt12">
                <button className="btn sm" onClick={() => docs.refetch()}>
                  重试
                </button>
              </div>
            </div>
          ) : papers.length === 0 ? (
            <div className="empty">
              <b>{qDeb || type !== 'all' || folderId ? '没有符合条件的存档' : '还没有任何试卷'}</b>
              <span>
                {qDeb || type !== 'all' || folderId
                  ? '换个筛选条件或关键词试试'
                  : '上传一份 PDF 或图片试卷，系统会自动裁边、提取文字、识别题号，之后就可以在它上面批注讲评。'}
              </span>
              {!qDeb && type === 'all' && !folderId ? (
                <div className="mt16">
                  <Link to="/upload" className="btn primary">
                    <Icon name="upload" size={15} /> 上传第一份试卷
                  </Link>
                </div>
              ) : null}
            </div>
          ) : (
            <div className="tree">
              {groups.map((g, i) => (
                <div key={g.folder?.id || `root-${i}`} className="folder-group">
                  {!folderId && !qDeb && type === 'all' ? (
                    <div className="folder-head">
                      <Icon name="folder" size={14} />
                      <span>{g.folder ? g.folder.name : '未归类'}</span>
                      <span className="n">
                        {g.papers.length} 份试卷 · {g.papers.reduce((s, p) => s + p.noteCount, 0)} 份笔记
                      </span>
                      <span className="grow" />
                      {g.folder ? (
                        <>
                          <button className="btn xs" onClick={() => nav(`/upload?folderId=${g.folder!.id}`)}>
                            上传到此
                          </button>
                          <button
                            className="btn xs"
                            onClick={() => {
                              setFolderName('');
                              setFolderModal({ mode: 'create', parentId: g.folder!.id });
                            }}
                          >
                            新建子文件夹
                          </button>
                        </>
                      ) : null}
                    </div>
                  ) : null}
                  {g.papers.map(renderPaper)}
                </div>
              ))}
            </div>
          )}
        </main>
      </div>

      <Modal
        open={!!folderModal}
        title={folderModal?.mode === 'create' ? (folderModal.parentId ? '新建子文件夹' : '新建文件夹') : '重命名文件夹'}
        onClose={() => setFolderModal(null)}
        footer={
          <>
            <button className="btn" onClick={() => setFolderModal(null)}>
              取消
            </button>
            <button className="btn primary" type="submit" form="folder-form" disabled={createFolder.isPending || patchFolder.isPending}>
              确定
            </button>
          </>
        }
      >
        <form id="folder-form" onSubmit={submitFolder}>
          <div className="field">
            <label>
              <b>文件夹名称</b>
              <span className="req">必填</span>
            </label>
            <input className="input" autoFocus maxLength={60} value={folderName} onChange={(e) => setFolderName(e.target.value)} placeholder="例如：阶段检测" />
          </div>
        </form>
      </Modal>

      <Modal
        open={!!delFolder}
        title="删除文件夹"
        onClose={() => setDelFolder(null)}
        footer={
          <>
            <button className="btn" onClick={() => setDelFolder(null)}>
              取消
            </button>
            <button className="btn danger" disabled={removeFolder.isPending} onClick={() => delFolder && removeFolder.mutate(delFolder.id)}>
              删除文件夹
            </button>
          </>
        }
      >
        <p style={{ fontSize: 13.5 }}>
          删除文件夹「<b>{delFolder?.name}</b>」只会删除文件夹与归类关系，<b>不会删除其中的试卷或笔记</b>
          ；其内存档会回退到父文件夹（无父则回到根层级）。
        </p>
      </Modal>

      <Modal
        open={!!noteModal}
        title="新建我的笔记"
        onClose={() => setNoteModal(null)}
        footer={
          <>
            <button className="btn" onClick={() => setNoteModal(null)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={createNote.isPending}
              onClick={() => {
                if (!noteModal) return;
                const title = noteTitle.trim();
                if (!title) {
                  toast('err', '请填写笔记名称');
                  return;
                }
                createNote.mutate({ paperId: noteModal.paper.id, title, visibility: noteVis });
              }}
            >
              创建并开始批注
            </button>
          </>
        }
      >
        {noteModal ? (
          <>
            <div className="callout" style={{ marginBottom: 14 }}>
              共享这份试卷的底图，不复制底图；新笔记归属我，可见性默认「其他人可见」。
            </div>
            <div className="field">
              <label>
                <b>笔记名称</b>
                <span className="req">必填</span>
              </label>
              <input className="input" autoFocus maxLength={200} value={noteTitle} onChange={(e) => setNoteTitle(e.target.value)} />
            </div>
            <div className="field" style={{ marginBottom: 0 }}>
              <label>
                <b>谁能看到这份笔记</b>
              </label>
              <div className="col" style={{ gap: 8 }}>
                <label className="checkline">
                  <input type="radio" checked={noteVis === 'public'} onChange={() => setNoteVis('public')} />
                  其他人可见（可被查看、可被基于新建，但不能修改）
                </label>
                <label className="checkline">
                  <input type="radio" checked={noteVis === 'private'} onChange={() => setNoteVis('private')} />
                  仅自己可见
                </label>
              </div>
            </div>
          </>
        ) : null}
      </Modal>
    </Shell>
  );
}
