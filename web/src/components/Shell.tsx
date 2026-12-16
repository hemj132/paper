import React from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useQueryClient } from '@tanstack/react-query';
import { api } from '../api';
import { useMe } from '../auth';
import { cacheClear } from '../lib/cache';
import { Icon, toast } from './ui';

export function Brand(): React.ReactElement {
  return (
    <Link to="/" className="brand" style={{ color: 'inherit' }}>
      <i>
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 4h14v16H5z" />
          <path d="M9 9h6M9 13h4" />
        </svg>
      </i>
      试卷讲评系统
    </Link>
  );
}

export function Shell(props: { crumb?: React.ReactNode; children: React.ReactNode; right?: React.ReactNode }): React.ReactElement {
  const me = useMe();
  const nav = useNavigate();
  const qc = useQueryClient();
  const user = me.data;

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
    <div className="shell">
      <header className="topbar">
        <Brand />
        {props.crumb ? <div className="crumb">{props.crumb}</div> : null}
        <span className="grow" />
        {props.right}
        <Link to="/upload" className="btn sm">
          <Icon name="upload" size={14} /> 上传试卷
        </Link>
        <Link to="/errbook" className="btn sm">
          <Icon name="book" size={14} /> 错题集
        </Link>
        <Link to="/account" className="btn sm ghost" title="账号与设置">
          <span className="avatar" style={{ width: 22, height: 22, fontSize: 11 }}>
            {user?.username?.slice(0, 1) || '我'}
          </span>
          {user?.username || '账号'}
        </Link>
        <button className="icon-btn" title="退出登录" onClick={logout}>
          <Icon name="logout" size={15} />
        </button>
      </header>
      <div className="page-body">{props.children}</div>
    </div>
  );
}

export { toast };
