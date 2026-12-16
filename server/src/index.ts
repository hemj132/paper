import Fastify from 'fastify';
import cookie from '@fastify/cookie';
import { ZodError } from 'zod';
import { ApiError } from './errors.js';
import { seed } from './seed.js';
import { authRoutes } from './routes/auth.js';
import { docsRoutes } from './routes/docs.js';
import { importRoutes } from './routes/imports.js';
import { paperRoutes } from './routes/papers.js';
import { noteRoutes } from './routes/notes.js';
import { miscRoutes } from './routes/misc.js';
import { all, run } from './db.js';
import { gcBlob } from './blobs.js';

const HOST = process.env.HOST || '127.0.0.1';
const PORT = Number(process.env.PORT || 8177);
const BINARY_TYPES = ['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'image/jpg'];

const app = Fastify({
  logger: { level: process.env.LOG_LEVEL || 'info' },
  trustProxy: true,
  bodyLimit: 12 * 1024 * 1024,
});

await app.register(cookie);

app.addContentTypeParser(BINARY_TYPES, { parseAs: 'buffer', bodyLimit: 104 * 1024 * 1024 }, (_req, body, done) => {
  done(null, body);
});

// CSRF：写请求若带 Origin，必须与当前 Host 一致（同源）
app.addHook('onRequest', async (req) => {
  if (req.method === 'GET' || req.method === 'HEAD' || req.method === 'OPTIONS') return;
  const origin = req.headers.origin;
  if (!origin) return;
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '');
  let oh = '';
  try {
    oh = new URL(origin).host;
  } catch {
    oh = '';
  }
  if (!oh || oh !== host) throw new ApiError(403, 'FORBIDDEN', '跨站请求被拒绝');
});

app.setErrorHandler((error: any, req, reply) => {
  if (error instanceof ApiError) {
    if (error.retryAfter) reply.header('Retry-After', String(error.retryAfter));
    return reply.code(error.status).send({
      error: { code: error.code, message: error.message, details: error.details || {} },
    });
  }
  if (error instanceof ZodError) {
    const first = error.issues[0];
    const msg = first ? `${first.path.join('.') || '参数'}：${first.message}` : '字段缺失或格式错误';
    return reply.code(400).send({
      error: {
        code: 'VALIDATION_ERROR',
        message: msg,
        details: { issues: error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) },
      },
    });
  }
  const code = String(error?.code || '');
  if (error?.statusCode === 413 || code === 'FST_ERR_CTP_BODY_TOO_LARGE') {
    return reply.code(413).send({ error: { code: 'PAYLOAD_TOO_LARGE', message: '请求内容超出大小限制', details: {} } });
  }
  if (code === 'FST_ERR_CTP_INVALID_MEDIA_TYPE') {
    return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '不支持的 Content-Type', details: {} } });
  }
  if (error?.statusCode === 400) {
    return reply.code(400).send({ error: { code: 'VALIDATION_ERROR', message: '请求格式错误', details: {} } });
  }
  req.log.error({ err: error }, 'unhandled error');
  return reply.code(500).send({ error: { code: 'INTERNAL_ERROR', message: '服务器内部错误', details: {} } });
});

app.get('/api/health', async () => ({ ok: true, app: 'paper', time: new Date().toISOString() }));

await app.register(authRoutes);
await app.register(docsRoutes);
await app.register(importRoutes);
await app.register(paperRoutes);
await app.register(noteRoutes);
await app.register(miscRoutes);

// 启动时：播种 + 清理超过 24 小时的导入草稿
seed();
try {
  const cutoff = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
  const stale = all("SELECT id, source_sha256 FROM imports WHERE status = 'draft' AND updated_at < ?", cutoff);
  for (const imp of stale) {
    const shas = all('SELECT blob_sha256 FROM import_pages WHERE import_id = ?', imp.id).map((r: any) => r.blob_sha256);
    run('DELETE FROM import_pages WHERE import_id = ?', imp.id);
    run("UPDATE imports SET status = 'expired', questions = NULL, source_sha256 = NULL WHERE id = ?", imp.id);
    for (const s of shas) gcBlob(s);
    if (imp.source_sha256) gcBlob(imp.source_sha256);
  }
} catch (e) {
  app.log.warn({ err: e }, '清理过期导入草稿失败');
}

try {
  await app.listen({ host: HOST, port: PORT });
  app.log.info(`paper server listening on http://${HOST}:${PORT}`);
} catch (e) {
  app.log.error(e);
  process.exit(1);
}
