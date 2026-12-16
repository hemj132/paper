import React, { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api, ApiError, User } from '../api';
import { AuthAside } from './Login';
import { setCacheUser } from '../lib/cache';

export default function Register(): React.ReactElement {
  const nav = useNavigate();
  const qc = useQueryClient();
  const [email, setEmail] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [inviteCode, setInviteCode] = useState('');
  const [className, setClassName] = useState('');
  const [grade, setGrade] = useState('九年级');
  const [err, setErr] = useState('');
  const [inviteErr, setInviteErr] = useState(false);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setErr('');
    setInviteErr(false);
    if (!email.trim() || !username.trim() || !password || !inviteCode.trim()) {
      setErr('请填写邮箱、用户名、密码与邀请码');
      return;
    }
    if (password.length < 8) {
      setErr('密码不少于 8 位');
      return;
    }
    setBusy(true);
    try {
      const r = await api<{ user: User }>('/api/auth/register', {
        body: {
          email: email.trim(),
          username: username.trim(),
          password,
          inviteCode: inviteCode.trim(),
          className: className.trim() || null,
          grade: grade || null,
        },
      });
      setCacheUser(r.user.id);
      qc.setQueryData(['me'], { ...r.user, createdAt: new Date().toISOString() });
      nav('/', { replace: true });
    } catch (e2) {
      const ae = e2 as ApiError;
      if (ae.code === 'INVITE_INVALID') {
        setInviteErr(true);
        setErr('邀请码无效或名额已用尽');
      } else if (ae.code === 'RATE_LIMITED') {
        setErr('注册过于频繁，请稍后再试');
      } else {
        setErr(ae.message || '注册失败');
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="auth">
      <main className="auth-main">
        <form className="form" onSubmit={submit}>
          <h2>注册</h2>
          <p className="sub">凭邀请码创建账号，一个邀请码最多放行 5 人</p>
          {err ? (
            <div className="callout bad" style={{ marginBottom: 14 }}>
              {err}
            </div>
          ) : null}
          <div className="field">
            <label>
              <b>邮箱</b>
              <span className="req">必填</span>
              <span className="opt">仅作登录标识，不能用于找回密码</span>
            </label>
            <input className="input" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="li@school.edu.cn" autoComplete="email" />
          </div>
          <div className="field">
            <label>
              <b>用户名</b>
              <span className="req">必填</span>
              <span className="opt">全局唯一 · 2–20 个字符</span>
            </label>
            <input className="input" value={username} onChange={(e) => setUsername(e.target.value)} placeholder="李老师" autoComplete="nickname" />
          </div>
          <div className="field">
            <label>
              <b>密码</b>
              <span className="req">必填</span>
              <span className="opt">不少于 8 位</span>
            </label>
            <input className="input" type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder="至少 8 位" autoComplete="new-password" />
          </div>
          <div className="field">
            <label>
              <b>邀请码</b>
              <span className="req">必填</span>
            </label>
            <input
              className={`input ${inviteErr ? 'err' : ''}`}
              value={inviteCode}
              onChange={(e) => setInviteCode(e.target.value)}
              placeholder="PAPER-2026-A"
            />
            {inviteErr ? <div className="hint bad">邀请码无效或名额已用尽（不区分具体原因）</div> : null}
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
                value={className}
                onChange={(e) => setClassName(e.target.value.replace(/\D/g, '').slice(0, 4))}
                placeholder="如 3"
              />
            </div>
            <div className="field">
              <label>
                <b>年级</b>
                <span className="opt">选填</span>
              </label>
              <select className="select" value={grade} onChange={(e) => setGrade(e.target.value)}>
                <option value="九年级">九年级</option>
                <option value="八年级">八年级</option>
                <option value="七年级">七年级</option>
                <option value="">不填</option>
              </select>
            </div>
          </div>
          <button className="btn primary lg" type="submit" disabled={busy}>
            {busy ? '注册中…' : '注册并进入'}
          </button>
          <div className="foot">
            已有账号？<Link to="/login" className="link">去登录</Link>
          </div>
          <div className="callout" style={{ marginTop: 18 }}>
            邀请码是唯一的注册门槛：一旦外泄，任何人都能注册。请勿转发到公开群。
          </div>
        </form>
      </main>
      <AuthAside />
    </div>
  );
}
