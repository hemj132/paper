import { all, get, run, tx } from './db.js';
import { hashPassword } from './auth.js';
import { nowIso, uid } from './util.js';
import { stats } from './seed.js';

const [cmd, ...rest] = process.argv.slice(2);

function usage(): void {
  console.log(`试卷讲评系统 · 运维 CLI
用法：
  node dist/cli.js invite list
  node dist/cli.js invite add <code> [maxUses=5] [note]
  node dist/cli.js invite disable <code>          （把 max_uses 设为 used_count，停止放行）
  node dist/cli.js passwd <用户名或邮箱> <新密码>   （重置密码并撤销该用户全部会话）
  node dist/cli.js user add <用户名> <邮箱> <密码> [admin|user]
  node dist/cli.js stats`);
}

try {
  if (cmd === 'invite' && rest[0] === 'list') {
    console.table(all('SELECT code, max_uses, used_count, note, created_at FROM invite_codes ORDER BY code'));
  } else if (cmd === 'invite' && rest[0] === 'add') {
    const code = rest[1];
    const maxUses = Number(rest[2] || 5);
    const note = rest.slice(3).join(' ') || null;
    if (!code) throw new Error('缺少邀请码');
    run('INSERT INTO invite_codes (code, max_uses, used_count, created_at, note) VALUES (?,?,0,?,?)', code, maxUses, nowIso(), note);
    console.log(`已新增邀请码 ${code}，名额 ${maxUses}`);
  } else if (cmd === 'invite' && rest[0] === 'disable') {
    const code = rest[1];
    const r = run('UPDATE invite_codes SET max_uses = used_count WHERE code = ?', code);
    console.log(r.changes ? `已停止放行 ${code}` : '未找到该邀请码');
  } else if (cmd === 'passwd') {
    const [ident, pw] = rest;
    if (!ident || !pw) throw new Error('用法：passwd <用户名或邮箱> <新密码>');
    if (pw.length < 8) throw new Error('密码至少 8 位');
    const u = get('SELECT * FROM users WHERE username = ? OR email = ?', ident, ident);
    if (!u) throw new Error('用户不存在');
    tx(() => {
      run('UPDATE users SET password_hash = ?, updated_at = ? WHERE id = ?', hashPassword(pw), nowIso(), u.id);
      run('UPDATE sessions SET revoked_at = ? WHERE user_id = ? AND revoked_at IS NULL', nowIso(), u.id);
    });
    console.log(`已重置 ${u.username} 的密码，并撤销其全部会话`);
  } else if (cmd === 'user' && rest[0] === 'add') {
    const [username, email, pw, role] = rest.slice(1);
    if (!username || !email || !pw) throw new Error('用法：user add <用户名> <邮箱> <密码> [admin|user]');
    if (pw.length < 8) throw new Error('密码至少 8 位');
    const id = uid('u', 4);
    const now = nowIso();
    run(
      `INSERT INTO users (id, username, email, password_hash, role, created_at, updated_at) VALUES (?,?,?,?,?,?,?)`,
      id,
      username,
      email,
      hashPassword(pw),
      role === 'admin' ? 'admin' : 'user',
      now,
      now,
    );
    console.log(`已创建用户 ${username}（${id}）`);
  } else if (cmd === 'stats') {
    console.log(JSON.stringify(stats(), null, 2));
  } else {
    usage();
    process.exitCode = 1;
  }
} catch (e: any) {
  console.error('错误：' + (e?.message || e));
  process.exitCode = 1;
}
