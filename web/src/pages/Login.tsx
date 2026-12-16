import React, { useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, User } from '../api';
import { Brand } from '../components/Shell';
import { setCacheUser } from '../lib/cache';

export function AuthAside(): React.ReactElement {
  return (
    <aside className="auth-side">
      <Brand />
      <div className="auth-hero">
        <h1>
          把试卷搬上大屏，
          <br />
          把讲评留在本子上。
        </h1>
        <p>导入试卷 → 手写批注与几何图形 → 全屏投屏讲评 → 按题号抽错题组卷导出。同一个试卷，多位老师各写各的笔记。</p>
        <div className="auth-feats">
          <span>
            <b>PDF / 图片</b>导入，自动裁边、提取文本层、识别题号
          </span>
          <span>
            批注与卷面<b>分层</b>，橡皮只擦批注
          </span>
          <span>
            <b>全屏讲评态</b>，变更后 1.8 秒自动保存
          </span>
          <span>
            一份试卷挂<b>多份独立笔记</b>，可见即可复制新建
          </span>
        </div>
      </div>
      <div className="auth-meta">
        <span>HTTPS · 全站加密</span>
        <span>支持 10 人以上共用</span>
        <span>笔迹矢量存储 · 按需重绘</span>
      </div>
    </aside>
  );
}

export default function Login(): React.ReactElement {
  const nav = useNavigate();
  const [sp] = useSearchParams();
  const qc = useQueryClient();
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [remember, setRemember] = useState(true);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!identifier.trim() || !password) {
      setErr('请填写邮箱或用户名与密码');
      return;
    }
    setBusy(true);
    setErr('');
    try {
      const r = await api<{ user: User }>('/api/auth/login', {
        body: { identifier: identifier.trim(), password, rememberDevice: remember },
      });
      setCacheUser(r.user.id);
      qc.setQueryData(['me'], r.user);
      const next = sp.get('next');
      nav(next && next.startsWith('/') ? next : '/', { replace: true });
    } catch (e2) {
      const ae = e2 as ApiError;
      setErr(ae.code === 'RATE_LIMITED' ? '尝试过于频繁，请稍后再试' : ae.message || '登录失败');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <AuthAside />
      <main className="auth-main">
        <form className="form" onSubmit={submit}>
          <h2>登录</h2>
          <p className="sub">邮箱或用户名都可以作为登录标识</p>
          {err ? (
            <div className="callout bad" style={{ marginBottom: 14 }}>
              {err}
            </div>
          ) : null}
          <div className="field">
            <label>
              <b>邮箱或用户名</b>
              <span className="req">必填</span>
            </label>
            <input
              className="input"
              value={identifier}
              onChange={(e) => setIdentifier(e.target.value)}
              autoComplete="username"
              autoFocus
              placeholder="zhang@school.edu.cn 或 张老师"
            />
          </div>
          <div className="field">
            <label>
              <b>密码</b>
              <span className="req">必填</span>
            </label>
            <input
              className="input"
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete="current-password"
              placeholder="请输入密码"
            />
          </div>
          <div className="row" style={{ justifyContent: 'space-between', marginBottom: 16 }}>
            <label className="checkline">
              <input type="checkbox" checked={remember} onChange={(e) => setRemember(e.target.checked)} />
              记住这台设备（30 天）
            </label>
          </div>
          <button className="btn primary lg" type="submit" disabled={busy}>
            {busy ? '登录中…' : '登录'}
          </button>
          <div className="foot">
            没有账号？<Link to="/register" className="link">凭邀请码注册</Link>
          </div>
          <div className="callout" style={{ marginTop: 18 }}>
            忘记密码无法自助找回，请联系系统管理员或运维重置密码。
          </div>
        </form>
      </main>
    </div>
  );
}
