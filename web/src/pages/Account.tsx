import React, { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, User } from '../api';
import { Shell } from '../components/Shell';
import { Icon, toast } from '../components/ui';
import { useMe } from '../auth';
import { cacheClear, cacheStats } from '../lib/cache';

function fmtBytes(n: number): string {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export default function Account(): React.ReactElement {
  const me = useMe();
  const qc = useQueryClient();
  const nav = useNavigate();
  const user = me.data;

  const [profile, setProfile] = useState({ username: '', email: '', className: '', grade: '' });
  const [savingProfile, setSavingProfile] = useState(false);

  const [pw, setPw] = useState({ cur: '', next: '', confirm: '' });
  const [savingPw, setSavingPw] = useState(false);
  const [pwErr, setPwErr] = useState('');

  const [cache, setCache] = useState<{ count: number; bytes: number } | null>(null);

  useEffect(() => {
    if (!user) return;
    setProfile({
      username: user.username || '',
      email: user.email || '',
      className: user.className || '',
      grade: user.grade || '',
    });
  }, [user]);

  async function refreshCache() {
    setCache(await cacheStats());
  }
  useEffect(() => {
    void refreshCache();
  }, []);

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    const username = profile.username.trim();
    const email = profile.email.trim();
    if (username.length < 2) {
      toast('err', '用户名至少 2 个字符');
      return;
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      toast('err', '邮箱格式不正确');
      return;
    }
    setSavingProfile(true);
    try {
      const r = await api<{ user: User }>('/api/me', {
        method: 'PATCH',
        body: { username, email, className: profile.className.trim() || null, grade: profile.grade || null },
      });
      qc.setQueryData(['me'], r.user);
      toast('ok', '资料已保存');
    } catch (e2) {
      const ae = e2 as ApiError;
      toast('err', ae.code === 'ACCOUNT_CONFLICT' ? '邮箱或用户名已被占用' : ae.message || '保存失败');
    } finally {
      setSavingProfile(false);
    }
  }

  async function savePassword(e: React.FormEvent) {
    e.preventDefault();
    setPwErr('');
    if (!pw.cur || !pw.next) {
      setPwErr('请填写当前密码与新密码');
      return;
    }
    if (pw.next.length < 8) {
      setPwErr('新密码至少 8 位');
      return;
    }
    if (pw.next !== pw.confirm) {
      setPwErr('两次输入的新密码不一致');
      return;
    }
    setSavingPw(true);
    try {
      await api('/api/me/password', { method: 'POST', body: { currentPassword: pw.cur, newPassword: pw.next } });
      setPw({ cur: '', next: '', confirm: '' });
      toast('ok', '密码已更新，其他设备上的会话已失效');
    } catch (e2) {
      const ae = e2 as ApiError;
      setPwErr(ae.code === 'INVALID_PASSWORD' ? '当前密码不正确' : ae.message || '修改失败');
    } finally {
      setSavingPw(false);
    }
  }

  async function clearCache() {
    await cacheClear();
    await refreshCache();
    toast('ok', '本机缓存已清理');
  }

  async function logout() {
    try {
      await api('/api/auth/logout', { method: 'POST' });
    } catch {
      /* ignore */
    }
    await cacheClear();
    qc.clear();
    nav('/login', { replace: true });
  }

  return (
    <Shell crumb={<><Link to="/">工作台</Link> / <b>账号与设置</b></>}>
      <div className="wrap-page" style={{ maxWidth: 860 }}>
        <div className="row" style={{ marginBottom: 14 }}>
          <h1 style={{ fontSize: 19, fontWeight: 600 }}>账号与设置</h1>
          <span className="grow" />
          <button className="btn sm" onClick={logout}>
            <Icon name="logout" size={13} /> 退出登录
          </button>
        </div>

        <div className="card">
          <div className="row" style={{ gap: 14 }}>
            <span className="avatar" style={{ width: 46, height: 46, fontSize: 18 }}>
              {(user?.username || '我').slice(0, 1)}
            </span>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: 16, fontWeight: 600 }}>{user?.username || '…'}</div>
              <div className="muted small">
                {user?.email}
                {user?.className ? ` · ${user.className}` : ''}
                {user?.grade ? ` · ${user.grade}` : ''}
              </div>
              <div className="dim small mt8">
                账号 ID：<span className="mono">{user?.id || '–'}</span>（注册时生成，不可变） · 角色：{user?.role === 'admin' ? '管理员' : '普通用户'}
                {user?.inviteCode ? ` · 邀请码 ${user.inviteCode}` : ''}
              </div>
            </div>
            <span className="tag pub">已登录</span>
          </div>
        </div>

        <div className="card mt16">
          <h3>个人资料</h3>
          <form onSubmit={saveProfile}>
            <div className="two">
              <div className="field">
                <label>
                  <b>用户名</b>
                  <span className="req">必填 · 全局唯一</span>
                </label>
                <input className="input" value={profile.username} maxLength={20} onChange={(e) => setProfile({ ...profile, username: e.target.value })} />
              </div>
              <div className="field">
                <label>
                  <b>邮箱</b>
                  <span className="req">必填 · 仅作登录标识</span>
                </label>
                <input className="input" value={profile.email} maxLength={120} onChange={(e) => setProfile({ ...profile, email: e.target.value })} />
              </div>
            </div>
            <div className="two">
              <div className="field">
                <label>
                  <b>班级</b>
                  <span className="opt">选填 · 仅数字，如 3</span>
                </label>
                <input
                  className="input"
                  inputMode="numeric"
                  pattern="[0-9]*"
                  maxLength={4}
                  value={profile.className}
                  onChange={(e) => setProfile({ ...profile, className: e.target.value.replace(/\D/g, '').slice(0, 4) })}
                  placeholder="如 3"
                />
              </div>
              <div className="field">
                <label>
                  <b>年级</b>
                  <span className="opt">选填</span>
                </label>
                <select className="select" value={profile.grade} onChange={(e) => setProfile({ ...profile, grade: e.target.value })}>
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
            <div className="row">
              <span className="hint">账号 ID 在注册时生成且不可变，改名不影响存档归属。</span>
              <span className="grow" />
              <button className="btn primary" type="submit" disabled={savingProfile}>
                {savingProfile ? '保存中…' : '保存资料'}
              </button>
            </div>
          </form>
        </div>

        <div className="card mt16">
          <h3>修改密码</h3>
          <form onSubmit={savePassword}>
            {pwErr ? (
              <div className="callout bad" style={{ marginBottom: 12 }}>
                {pwErr}
              </div>
            ) : null}
            <div className="two">
              <div className="field">
                <label>
                  <b>当前密码</b>
                </label>
                <input className="input" type="password" autoComplete="current-password" value={pw.cur} onChange={(e) => setPw({ ...pw, cur: e.target.value })} />
              </div>
              <div className="field">
                <label>
                  <b>新密码</b>
                  <span className="opt">不少于 8 位</span>
                </label>
                <input className="input" type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} />
              </div>
            </div>
            <div className="two">
              <div className="field">
                <label>
                  <b>确认新密码</b>
                </label>
                <input className="input" type="password" autoComplete="new-password" value={pw.confirm} onChange={(e) => setPw({ ...pw, confirm: e.target.value })} />
              </div>
              <div className="field" style={{ justifyContent: 'flex-end' }}>
                <div className="row" style={{ justifyContent: 'flex-end' }}>
                  <button className="btn primary" type="submit" disabled={savingPw}>
                    {savingPw ? '更新中…' : '更新密码'}
                  </button>
                </div>
              </div>
            </div>
            <div className="hint">密码加盐哈希存储，任何位置（含日志与接口响应）不出现明文。修改成功后其他设备上的会话将立即失效。</div>
          </form>
        </div>

        <div className="card mt16">
          <h3>数据与备份</h3>
          <p className="hint" style={{ marginBottom: 12 }}>
            把名下所有试卷与笔记打包下载（含底图与笔迹），用于本地留存或迁移。备份能力不依赖管理员特权，每个用户都能导出自己的全部存档。
          </p>
          <div className="row wrap">
            <a className="btn" href="/api/me/export?format=zip">
              <Icon name="download" size={14} /> 导出我的存档（.zip）
            </a>
            <a className="btn" href="/api/me/export?format=json">
              <Icon name="download" size={14} /> 仅导出笔记笔迹（.json）
            </a>
          </div>
        </div>

        <div className="card mt16">
          <h3>本机缓存</h3>
          <div className="row wrap">
            <span className="muted">
              {cache ? `已缓存 ${cache.count} 项 · 约 ${fmtBytes(cache.bytes)}` : '读取中…'}
            </span>
            <span className="grow" />
            <button className="btn sm" onClick={refreshCache}>
              刷新统计
            </button>
            <button className="btn sm danger" onClick={clearCache}>
              清理本机缓存
            </button>
          </div>
          <div className="callout mt12 small">
            缓存按账号 ID 隔离存储（IndexedDB），退出登录时会清除本机缓存，避免下一位登录者读到上一位的私有笔记。存档树与所有读取入口始终以服务端为准。
          </div>
        </div>

        <div className="card mt16">
          <h3>关于与快捷键</h3>
          <dl className="kv">
            <dt>产品</dt>
            <dd>试卷讲评系统 · v1.0（React + Fastify + SQLite）</dd>
            <dt>自动保存</dt>
            <dd>讲评画布变更后 1.8 秒写入服务端；失败时保留本机副本并可点击重试</dd>
            <dt>共用</dt>
            <dd>支持多位老师共用同一链接，同一试卷各写各的笔记，互不覆盖</dd>
            <dt>快捷键</dt>
            <dd>讲评页：S 选择 · P 画笔 · M 高亮 · E 橡皮 · F 全屏 · 0 适应窗口 · R / Shift+R 旋转 15° · PageUp/PageDown 翻页 · Ctrl+Z 撤销 · Delete 删除选中</dd>
            <dt>忘记密码</dt>
            <dd>系统不验证邮箱真实性，没有自助找回；请联系系统管理员或运维重置密码。</dd>
          </dl>
        </div>
      </div>
    </Shell>
  );
}
