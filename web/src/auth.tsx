import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import { api, ApiError, User } from './api';
import { setCacheUser } from './lib/cache';

export function useMe() {
  return useQuery<User>({
    queryKey: ['me'],
    queryFn: async () => {
      const r = await api<{ user: User }>('/api/auth/me');
      setCacheUser(r.user.id);
      return r.user;
    },
    retry: false,
    staleTime: 5 * 60_000,
    refetchOnWindowFocus: false,
  });
}

export function RequireAuth({ children }: { children: React.ReactElement }): React.ReactElement {
  const me = useMe();
  const loc = useLocation();
  if (me.isLoading) {
    return (
      <div className="spinner-wrap" style={{ height: '100%' }}>
        <div className="spinner" />
      </div>
    );
  }
  if (me.isError) {
    const e = me.error as ApiError;
    if (e?.code === 'NETWORK') {
      return (
        <div className="empty" style={{ paddingTop: 120 }}>
          <b>无法连接服务</b>
          <span>网络不可用或服务正在重启，请稍后刷新重试</span>
        </div>
      );
    }
    return <Navigate to={`/login?next=${encodeURIComponent(loc.pathname + loc.search)}`} replace />;
  }
  return children;
}
