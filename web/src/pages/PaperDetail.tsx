import React, { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, ApiError, DocsResp, Folder, NoteBrief, PaperDetail as PaperDetailT, fmtTime, relTime } from '../api';
import { Shell } from '../components/Shell';
import { Icon, Modal, Spinner, toast } from '../components/ui';
import { useMe } from '../auth';

export default function PaperDetail(): React.ReactElement {
  const { id = '' } = useParams();
  const nav = useNavigate();
  const qc = useQueryClient();
  const me = useMe();
  const [lightbox, setLightbox] = useState<number | null>(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [title, setTitle] = useState('');
  const [folderOpen, setFolderOpen] = useState(false);
  const [folderSel, setFolderSel] = useState<string>('');
  const [delOpen, setDelOpen] = useState(false);
  const [delNote, setDelNote] = useState<NoteBrief | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const [noteTitle, setNoteTitle] = useState('');
  const [noteVis, setNoteVis] = useState<'public' | 'private'>('public');

  const paper = useQuery<PaperDetailT>({
    queryKey: ['paper', id],
    queryFn: () => api(`/api/papers/${id}`),
    retry: false,
  });

  const docs = useQuery<DocsResp>({
    queryKey: ['docs', 'all-folders'],
    queryFn: () => api('/api/docs?scope=all'),
  });

  const refresh = () => {
    qc.invalidateQueries({ queryKey: ['paper', id] });
    qc.invalidateQueries({ queryKey: ['docs'] });
  };

  const patchPaper = useMutation({
    mutationFn: (body: any) => api<PaperDetailT>(`/api/papers/${id}`, { method: 'PATCH', body }),
    onSuccess: (data) => {
      qc.setQueryData(['paper', id], data);
      qc.invalidateQueries({ queryKey: ['docs'] });
      setRenameOpen(false);
      setFolderOpen(false);
    },
    onError: (e: ApiError) => toast('err', e.message),
  });

  const deletePaper = useMutation({
    mutationFn: () => api(`/api/papers/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('ok', '试卷已删除');
      qc.invalidateQueries({ queryKey: ['docs'] });
      qc.removeQueries({ queryKey: ['paper', id] });
      nav('/', { replace: true });
    },
    onError: (e: ApiError) => {
      setDelOpen(false);
      toast('err', e.message);
      refresh();
    },
  });

  const createNote = useMutation({
    mutationFn: (v: { title: string; visibility: 'public' | 'private' }) =>
      api<{ id: string }>(`/api/papers/${id}/notes`, { body: v }),
    onSuccess: (r) => {
      setNoteOpen(false);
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

  const patchNote = useMutation({
    mutationFn: ({ noteId, visibility }: { noteId: string; visibility: 'public' | 'private' }) =>
      api(`/api/notes/${noteId}`, { method: 'PATCH', body: { visibility } }),
    onSuccess: () => {
      toast('ok', '笔记可见性已更新');
      refresh();
    },
    onError: (e: ApiError) => toast('err', e.message),
  });

  const removeNote = useMutation({
    mutationFn: (noteId: string) => api(`/api/notes/${noteId}`, { method: 'DELETE' }),
    onSuccess: () => {
      toast('ok', '笔记已删除');
      setDelNote(null);
      refresh();
    },
    onError: (e: ApiError) => toast('err', e.message),
  });

  const p = paper.data;
  const folders = useMemo(() => docs.data?.folders || [], [docs.data]);

  const folderName = useMemo(() => {
    if (!p?.folderId) return '';
    const f = folders.find((x) => x.id === p.folderId);
    return f?.name || '';
  }, [p, folders]);

  const err = paper.error as ApiError | null;

  if (paper.isLoading) {
    return (
      <Shell crumb={<><Link to="/">工作台</Link> / <b>试卷</b></>}>
        <div className="wrap-page">
          <Spinner label="正在加载试卷…" />
        </div>
      </Shell>
    );
  }

  if (!p) {
    return (
      <Shell crumb={<><Link to="/">工作台</Link> / <b>试卷</b></>}>
        <div className="wrap-page">
          <div className="empty" style={{ paddingTop: 90 }}>
            <b>{err?.status === 410 ? '这份试卷已被删除' : err?.status === 403 ? '无权查看这份试卷' : '试卷不存在'}</b>
            <span>{err?.message || '可能已被归属者删除或设为仅自己可见'}</span>
            <div className="mt16">
              <Link to="/" className="btn">
                返回工作台
              </Link>
            </div>
          </div>
        </div>
      </Shell>
    );
  }

  const perm = p.permissions;
  const myNote = p.notes.find((n) => n.mine);

  return (
    <Shell
      crumb={
        <>
          <Link to="/">工作台</Link>
          {folderName ? (
            <>
              {' / '}
              <span>{folderName}</span>
            </>
          ) : null}
          {' / '}
          <b style={{ maxWidth: 360, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{p.title}</b>
        </>
      }
    >
      <div className="wrap-page">
        <div className="card">
          <div className="row wrap" style={{ alignItems: 'flex-start' }}>
            <div style={{ minWidth: 0, flex: 1 }}>
              <h1 style={{ fontSize: 19, fontWeight: 600, marginBottom: 8, lineHeight: 1.4 }}>{p.title}</h1>
              <div className="row wrap small muted">
                <span>
                  {p.pageCount} 页 · {p.questionCount} 题{p.totalScore != null ? ` · 满分 ${p.totalScore} 分` : ''}
                </span>
                <span>·</span>
                <span>
                  {p.mine ? '我' : p.owner.name} 上传于 {fmtTime(p.createdAt)}
                </span>
                {p.sourceType ? (
                  <>
                    <span>·</span>
                    <span>导入自 {p.sourceType === 'pdf' ? 'PDF' : '图片'}</span>
                  </>
                ) : null}
              </div>
              <div className="row wrap" style={{ marginTop: 10 }}>
                {p.mine ? <span className="tag mine">我的试卷</span> : <span className="tag">他人 · {p.owner.name}</span>}
                {p.visibility === 'public' ? <span className="tag pub">其他人可见</span> : <span className="tag priv">仅自己可见</span>}
                <span className="tag">其下 {p.notes.length} 份笔记</span>
                <span className="tag">底图只读共享</span>
              </div>
            </div>
            <div className="row wrap" style={{ justifyContent: 'flex-end' }}>
              <button
                className="btn primary"
                onClick={() => {
                  setNoteTitle(`${me.data?.username || '我'} · 讲评笔记`);
                  setNoteVis('public');
                  setNoteOpen(true);
                }}
              >
                <Icon name="plus" size={14} /> 新建我的笔记
              </button>
              {perm.canEditPaper ? (
                <>
                  <button
                    className="btn"
                    onClick={() => {
                      setTitle(p.title);
                      setRenameOpen(true);
                    }}
                  >
                    重命名
                  </button>
                  <button
                    className="btn"
                    onClick={() => {
                      setFolderSel(p.folderId || '');
                      setFolderOpen(true);
                    }}
                  >
                    移动到文件夹
                  </button>
                  {p.visibility === 'public' ? (
                    <button
                      className="btn"
                      disabled={!perm.canChangeVisibility || patchPaper.isPending}
                      title={!perm.canChangeVisibility ? perm.lockReason || '其下已有他人笔记，不可隐藏' : ''}
                      onClick={() => patchPaper.mutate({ visibility: 'private' })}
                    >
                      <Icon name="lock" size={13} /> 改为仅自己可见
                    </button>
                  ) : (
                    <button className="btn" disabled={patchPaper.isPending} onClick={() => patchPaper.mutate({ visibility: 'public' })}>
                      <Icon name="eye" size={13} /> 改为其他人可见
                    </button>
                  )}
                  <button
                    className="btn danger"
                    disabled={!perm.canDelete}
                    title={perm.deleteLocked ? perm.lockReason || '其下已有他人笔记' : ''}
                    onClick={() => setDelOpen(true)}
                  >
                    <Icon name="trash" size={13} /> {perm.deleteLocked ? '删除试卷（已锁定）' : '删除试卷'}
                  </button>
                </>
              ) : null}
            </div>
          </div>
          {perm.deleteLocked ? (
            <div className="callout warn" style={{ marginTop: 14 }}>
              <Icon name="warn" size={15} />
              <span>
                其下已有他人笔记，这份试卷<b>不可删除、不可隐藏</b>，防止他人笔记失去底图。（仅当他人笔记非空且近 30 天内有编辑时才锁定）
              </span>
            </div>
          ) : null}
          {!p.mine ? (
            <div className="callout" style={{ marginTop: 14 }}>
              <Icon name="eye" size={15} />
              <span>
                这是 {p.owner.name} 的试卷，底图只读共享。你可以在它上面新建自己的笔记，或基于他人可见笔记复制新建，但无法修改或删除这份试卷。
              </span>
            </div>
          ) : null}
        </div>

        <div className="detail-grid mt16">
          <div>
            <div className="card">
              <h3>试卷底图（{p.pages.length} 页）</h3>
              <div className="pagegrid">
                {p.pages.map((pg) => (
                  <button key={pg.pageNo} className="pagethumb" onClick={() => setLightbox(pg.pageNo)} title={`第 ${pg.pageNo} 页`}>
                    <img src={pg.imageUrl} alt={`第 ${pg.pageNo} 页`} loading="lazy" />
                    <span>第 {pg.pageNo} 页</span>
                  </button>
                ))}
              </div>
              <div className="row mt12">
                <Link to={`/errbook?paperId=${p.id}`} className="btn sm">
                  <Icon name="book" size={13} /> 用这份试卷组错题卷
                </Link>
                {myNote ? (
                  <Link to={`/notes/${myNote.id}`} className="btn sm primary">
                    <Icon name="pen" size={13} /> 继续批注我的笔记
                  </Link>
                ) : null}
              </div>
            </div>
          </div>

          <div>
            <div className="card">
              <h3>基本信息</h3>
              <dl className="kv">
                <dt>归属</dt>
                <dd>
                  {p.owner.name}
                  {p.mine ? '（我）' : ''} · 账号 ID 不可变
                </dd>
                <dt>可见性</dt>
                <dd>{p.visibility === 'public' ? '其他人可见（可随时修改）' : '仅自己可见'}</dd>
                <dt>文件夹</dt>
                <dd>{folderName || '未归类（根层级）'}</dd>
                <dt>页数 / 题数</dt>
                <dd>
                  {p.pageCount} 页 · {p.questionCount} 题
                </dd>
                {p.grade ? (
                  <>
                    <dt>年级</dt>
                    <dd>{p.grade}</dd>
                  </>
                ) : null}
                {p.sourceFilename ? (
                  <>
                    <dt>源文件</dt>
                    <dd style={{ wordBreak: 'break-all' }}>{p.sourceFilename}</dd>
                  </>
                ) : null}
                <dt>创建时间</dt>
                <dd>{fmtTime(p.createdAt)}</dd>
                <dt>最后更新</dt>
                <dd>{fmtTime(p.updatedAt)}</dd>
              </dl>
            </div>

            <div className="card mt16">
              <h3>这份试卷下的笔记（{p.notes.length}）</h3>
              {p.notes.length === 0 ? (
                <div className="dim small">还没有笔记，点击「新建我的笔记」开始批注。</div>
              ) : (
                <div className="notelist">
                  {p.notes.map((n) => (
                    <div key={n.id} className="noteitem">
                      <span className="avatar">{n.owner.name.slice(0, 1)}</span>
                      <div className="tt" style={{ cursor: 'pointer' }} onClick={() => nav(`/notes/${n.id}`)}>
                        <b>{n.title}</b>
                        <span>
                          批注 {n.annotationCount} 处 · {n.mine ? '我的' : `他人 · ${n.owner.name}`} · {relTime(n.updatedAt)}
                        </span>
                      </div>
                      <div className="row" style={{ gap: 4 }}>
                        {n.mine ? (
                          <>
                            <button className="btn xs" onClick={() => nav(`/notes/${n.id}`)}>
                              继续批注
                            </button>
                            <button
                              className="btn xs"
                              title={n.visibility === 'public' ? '改为仅自己可见' : '改为其他人可见'}
                              onClick={() => patchNote.mutate({ noteId: n.id, visibility: n.visibility === 'public' ? 'private' : 'public' })}
                            >
                              {n.visibility === 'public' ? '隐藏' : '公开'}
                            </button>
                            <button className="btn xs danger" onClick={() => setDelNote(n)}>
                              删除
                            </button>
                          </>
                        ) : (
                          <>
                            <button className="btn xs" onClick={() => nav(`/notes/${n.id}`)}>
                              查看
                            </button>
                            <button className="btn xs" disabled={copyNote.isPending} onClick={() => copyNote.mutate(n.id)}>
                              基于此新建
                            </button>
                          </>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>
      </div>

      {/* 重命名 */}
      <Modal
        open={renameOpen}
        title="重命名试卷"
        onClose={() => setRenameOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => setRenameOpen(false)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={patchPaper.isPending}
              onClick={() => {
                const t = title.trim();
                if (!t) {
                  toast('err', '试卷名称不能为空');
                  return;
                }
                patchPaper.mutate({ title: t });
              }}
            >
              保存
            </button>
          </>
        }
      >
        <div className="field" style={{ marginBottom: 0 }}>
          <label>
            <b>试卷名称</b>
          </label>
          <input className="input" autoFocus maxLength={200} value={title} onChange={(e) => setTitle(e.target.value)} />
        </div>
      </Modal>

      {/* 移动文件夹 */}
      <Modal
        open={folderOpen}
        title="移动到文件夹"
        onClose={() => setFolderOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => setFolderOpen(false)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={patchPaper.isPending}
              onClick={() => patchPaper.mutate({ folderId: folderSel || null })}
            >
              保存
            </button>
          </>
        }
      >
        <div className="field" style={{ marginBottom: 0 }}>
          <label>
            <b>文件夹</b>
            <span className="opt">文件夹是每账号私有视图，不承载权限</span>
          </label>
          <select className="select" value={folderSel} onChange={(e) => setFolderSel(e.target.value)}>
            <option value="">未归类（根层级）</option>
            {folders.map((f: Folder) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </select>
        </div>
      </Modal>

      {/* 删除试卷 */}
      <Modal
        open={delOpen}
        title="删除试卷"
        onClose={() => setDelOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => setDelOpen(false)}>
              取消
            </button>
            <button className="btn danger" disabled={deletePaper.isPending} onClick={() => deletePaper.mutate()}>
              确认删除
            </button>
          </>
        }
      >
        <div className="callout bad" style={{ marginBottom: 12 }}>
          删除后，这份试卷及其下<b>所有笔记</b>（含他人的）都会写入删除墓碑，所有设备上都将无法再访问，且<b>不可恢复</b>。
        </div>
        <p style={{ fontSize: 13.5 }}>
          确定要删除「<b>{p.title}</b>」吗？
        </p>
      </Modal>

      {/* 删除笔记 */}
      <Modal
        open={!!delNote}
        title="删除笔记"
        onClose={() => setDelNote(null)}
        footer={
          <>
            <button className="btn" onClick={() => setDelNote(null)}>
              取消
            </button>
            <button className="btn danger" disabled={removeNote.isPending} onClick={() => delNote && removeNote.mutate(delNote.id)}>
              确认删除
            </button>
          </>
        }
      >
        <p style={{ fontSize: 13.5 }}>
          删除笔记「<b>{delNote?.title}</b>」后不可恢复；不影响试卷与其他笔记，已派生的副本也不受影响。
        </p>
      </Modal>

      {/* 新建笔记 */}
      <Modal
        open={noteOpen}
        title="新建我的笔记"
        onClose={() => setNoteOpen(false)}
        footer={
          <>
            <button className="btn" onClick={() => setNoteOpen(false)}>
              取消
            </button>
            <button
              className="btn primary"
              disabled={createNote.isPending}
              onClick={() => {
                const t = noteTitle.trim();
                if (!t) {
                  toast('err', '请填写笔记名称');
                  return;
                }
                createNote.mutate({ title: t, visibility: noteVis });
              }}
            >
              创建并开始批注
            </button>
          </>
        }
      >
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
              其他人可见
            </label>
            <label className="checkline">
              <input type="radio" checked={noteVis === 'private'} onChange={() => setNoteVis('private')} />
              仅自己可见
            </label>
          </div>
        </div>
      </Modal>

      {/* 底图查看 */}
      <Modal
        open={lightbox != null}
        title={lightbox != null ? `第 ${lightbox} 页` : ''}
        onClose={() => setLightbox(null)}
        width={960}
        footer={
          <div className="row" style={{ width: '100%', justifyContent: 'space-between' }}>
            <button className="btn" disabled={(lightbox || 1) <= 1} onClick={() => setLightbox((n) => Math.max(1, (n || 1) - 1))}>
              <Icon name="left" size={14} /> 上一页
            </button>
            <span className="muted small">
              {lightbox} / {p.pages.length}
            </span>
            <button className="btn" disabled={(lightbox || 1) >= p.pages.length} onClick={() => setLightbox((n) => Math.min(p.pages.length, (n || 1) + 1))}>
              下一页 <Icon name="right" size={14} />
            </button>
          </div>
        }
      >
        {lightbox != null && p.pages[lightbox - 1] ? (
          <img src={p.pages[lightbox - 1].imageUrl} alt={`第 ${lightbox} 页`} style={{ width: '100%', borderRadius: 8, display: 'block' }} />
        ) : null}
      </Modal>
    </Shell>
  );
}
