import { all, get, run, tx } from './db.js';
import { hashPassword } from './auth.js';
import { nowIso, uid } from './util.js';

export function seed(): void {
  tx(() => {
    if (all('SELECT code FROM invite_codes').length === 0) {
      const now = nowIso();
      run(
        "INSERT INTO invite_codes (code, max_uses, used_count, created_at, note) VALUES ('PAPER-2026-A', 5, 1, ?, '首批邀请码 A')",
        now,
      );
      run(
        "INSERT INTO invite_codes (code, max_uses, used_count, created_at, note) VALUES ('PAPER-2026-B', 5, 0, ?, '首批邀请码 B')",
        now,
      );
    }
    if (all('SELECT id FROM users LIMIT 1').length === 0) {
      const pw = process.env.PAPER_ADMIN_PASSWORD || 'admin12345';
      const now = nowIso();
      run(
        `INSERT INTO users (id, username, email, password_hash, class_name, grade, role, invite_code, created_at, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
        uid('u', 4),
        'admin',
        'admin@tingting.best',
        hashPassword(pw),
        null,
        null,
        'admin',
        'PAPER-2026-A',
        now,
        now,
      );
      console.log('[seed] 已创建管理员账号 admin / admin@tingting.best（密码来自 PAPER_ADMIN_PASSWORD）');
    }
  });
}

export function stats(): any {
  return {
    users: (get('SELECT COUNT(*) AS c FROM users') as any).c,
    papers: (get('SELECT COUNT(*) AS c FROM papers WHERE deleted_at IS NULL') as any).c,
    notes: (get('SELECT COUNT(*) AS c FROM notes WHERE deleted_at IS NULL') as any).c,
    tombstones: (get('SELECT COUNT(*) AS c FROM tombstones') as any).c,
    invites: all('SELECT code, max_uses, used_count FROM invite_codes ORDER BY code'),
  };
}
