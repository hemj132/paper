import React from 'react';
import { create } from 'zustand';

type ToastItem = { id: number; kind: 'ok' | 'err' | 'info'; text: string };
type ToastState = {
  items: ToastItem[];
  push: (kind: ToastItem['kind'], text: string) => void;
  dismiss: (id: number) => void;
};

export const useToast = create<ToastState>((set, get) => ({
  items: [],
  push: (kind, text) => {
    const id = Date.now() + Math.floor(Math.random() * 1000);
    set({ items: [...get().items, { id, kind, text }] });
    setTimeout(() => get().dismiss(id), kind === 'err' ? 5200 : 3200);
  },
  dismiss: (id) => set({ items: get().items.filter((t) => t.id !== id) }),
}));

export function toast(kind: ToastItem['kind'], text: string): void {
  useToast.getState().push(kind, text);
}

export function Toaster(): React.ReactElement {
  const items = useToast((s) => s.items);
  const dismiss = useToast((s) => s.dismiss);
  return (
    <div className="toaster">
      {items.map((t) => (
        <div key={t.id} className={`toast toast-${t.kind}`} onClick={() => dismiss(t.id)}>
          {t.text}
        </div>
      ))}
    </div>
  );
}

export function Spinner({ label }: { label?: string }): React.ReactElement {
  return (
    <div className="spinner-wrap">
      <div className="spinner" />
      {label ? <span className="muted">{label}</span> : null}
    </div>
  );
}

export function Modal(props: {
  open: boolean;
  title?: string;
  onClose: () => void;
  children: React.ReactNode;
  footer?: React.ReactNode;
  width?: number;
}): React.ReactElement | null {
  if (!props.open) return null;
  return (
    <div className="modal-mask" onMouseDown={(e) => e.target === e.currentTarget && props.onClose()}>
      <div className="modal" style={{ maxWidth: props.width || 520 }}>
        <div className="modal-head">
          <b>{props.title}</b>
          <button className="icon-btn" onClick={props.onClose} aria-label="关闭">
            <Icon name="close" />
          </button>
        </div>
        <div className="modal-body">{props.children}</div>
        {props.footer ? <div className="modal-foot">{props.footer}</div> : null}
      </div>
    </div>
  );
}

const PATHS: Record<string, React.ReactNode> = {
  upload: <><path d="M12 16V4m0 0L7 9m5-5 5 5" /><path d="M4 17v3h16v-3" /></>,
  book: <><rect x="4" y="3" width="16" height="18" rx="2" /><path d="M8 8h8M8 12h8M8 16h5" /></>,
  user: <><circle cx="12" cy="8" r="4" /><path d="M4 20c1.5-4 4.5-6 8-6s6.5 2 8 6" /></>,
  folder: <path d="M3 7h7l2 2h9v10H3z" />,
  search: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5" /></>,
  plus: <><path d="M12 5v14M5 12h14" /></>,
  edit: <><path d="M4 20l1-4L16 5a2.1 2.1 0 0 1 3 3L8 19l-4 1z" /><path d="M14.5 7.5l3 3" /></>,
  trash: <><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" /></>,
  close: <><path d="M6 6l12 12M18 6L6 18" /></>,
  back: <><path d="M15 5l-7 7 7 7" /></>,
  save: <><path d="M5 4h11l3 3v13H5z" /><path d="M8 4v5h7V4M8 20v-6h8v6" /></>,
  pen: <><path d="M4 20l1-4L16 5a2.1 2.1 0 0 1 3 3L8 19l-4 1z" /><path d="M14.5 7.5l3 3" /></>,
  marker: <><path d="M9 15l-4 4v-3l8-8 3 3-8 8" /><path d="M14 5l5 5" /><path d="M4 21h16" /></>,
  line: <><path d="M5 19L19 5" /></>,
  circle: <><ellipse cx="12" cy="12" rx="8" ry="6" /></>,
  curve: <><path d="M4 18c3-12 13-12 16 0" /></>,
  eraser: <><path d="M8 20h12" /><path d="M4 15l9-9 6 6-7 7H8z" /></>,
  select: <><path d="M6 3l12 8-5 1.5L11 18z" /></>,
  undo: <><path d="M9 7L4 12l5 5" /><path d="M4 12h10a6 6 0 0 1 0 12" /></>,
  redo: <><path d="M15 7l5 5-5 5" /><path d="M20 12H10a6 6 0 0 0 0 12" /></>,
  zoomin: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5M8 11h6M11 8v6" /></>,
  zoomout: <><circle cx="11" cy="11" r="7" /><path d="M20 20l-3.5-3.5M8 11h6" /></>,
  fit: <><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></>,
  rotate: <><path d="M20 12a8 8 0 1 1-2.3-5.6" /><path d="M20 4v5h-5" /></>,
  fullscreen: <><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></>,
  left: <><path d="M15 5l-7 7 7 7" /></>,
  right: <><path d="M9 5l7 7-7 7" /></>,
  check: <><path d="M5 12l5 5 9-10" /></>,
  warn: <><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /></>,
  eye: <><path d="M2 12s4-7 10-7 10 7 10 7-4 7-10 7S2 12 2 12z" /><circle cx="12" cy="12" r="3" /></>,
  lock: <><rect x="4" y="10" width="16" height="10" rx="2" /><path d="M8 10V7a4 4 0 0 1 8 0v3" /></>,
  download: <><path d="M12 4v12m0 0l-5-5m5 5l5-5" /><path d="M4 20h16" /></>,
  logout: <><path d="M10 4H4v16h6" /><path d="M14 8l4 4-4 4M18 12H9" /></>,
  page: <><path d="M6 3h9l4 4v14H6z" /><path d="M15 3v4h4" /></>,
};

export function Icon({ name, size = 16 }: { name: string; size?: number }): React.ReactElement {
  return (
    <svg className="ic" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round">
      {PATHS[name] || null}
    </svg>
  );
}
