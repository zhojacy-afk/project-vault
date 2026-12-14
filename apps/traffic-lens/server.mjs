import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { TrafficStore, HttpError } from './lib/server-store.mjs';

const root = dirname(fileURLToPath(import.meta.url));
const maxBody = 1024 * 1024;
const cookieToken = req => (req.headers.cookie || '').split(';').map(s => s.trim()).find(s => s.startsWith('traffic_session='))?.slice('traffic_session='.length);
const bearer = req => /^Bearer ([A-Za-z0-9_-]{20,256})$/.exec(req.headers.authorization || '')?.[1];
const headers = { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff', 'X-Frame-Options': 'DENY', 'Referrer-Policy': 'no-referrer', 'Content-Security-Policy': "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; font-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'" };
async function jsonBody(req) {
  if (!String(req.headers['content-type'] || '').toLowerCase().startsWith('application/json')) throw new HttpError(415, '请使用 application/json');
  if (Number(req.headers['content-length'] || 0) > maxBody) throw new HttpError(413, '上传内容超过 1 MB');
  const chunks = []; let size = 0;
  for await (const chunk of req) { size += chunk.length; if (size > maxBody) throw new HttpError(413, '上传内容超过 1 MB'); chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'JSON 格式不正确'); }
}

export function createTrafficServer(options = {}) {
  const port = Number(options.port ?? process.env.PORT ?? 8787);
  const publicUrl = options.publicUrl || process.env.PUBLIC_URL || `http://127.0.0.1:${port}`;
  const origin = new URL(publicUrl).origin;
  if (!['http:', 'https:'].includes(new URL(publicUrl).protocol)) throw new Error('PUBLIC_URL 必须使用 http 或 https。');
  const store = new TrafficStore({ dataDir: options.dataDir || process.env.DATA_DIR || join(root, 'data'), username: options.username || process.env.ADMIN_USER || 'owner', password: options.password ?? process.env.ADMIN_PASSWORD, now: options.now });
  const loginAttempts = new Map();
  const json = (res, code, value, extra = {}) => { res.writeHead(code, { ...headers, 'Content-Type': 'application/json; charset=utf-8', ...extra }); res.end(JSON.stringify(value)); };
  const sessionCookie = (value, age) => `traffic_session=${value}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${age}${origin.startsWith('https:') ? '; Secure' : ''}`;
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, origin), pathname = url.pathname, method = req.method;
      // Only the explicitly configured origin is accepted for browser writes.
      const mutation = !['GET', 'HEAD', 'OPTIONS'].includes(method);
      if (mutation && pathname !== '/api/ingest' && req.headers.origin !== origin) throw new HttpError(403, '请求来源不匹配，请使用配置的面板地址打开');
      if (pathname === '/api/health' && method === 'GET') return json(res, 200, { ok: true });
      if (pathname === '/api/login' && method === 'POST') {
        const ip = req.socket.remoteAddress || 'local', now = Date.now();
        for (const [key, value] of loginAttempts) if (value.until <= now) loginAttempts.delete(key);
        const attempts = loginAttempts.get(ip) || { count: 0, until: now + 15 * 60000 };
        if (attempts.count >= 10) throw new HttpError(429, '登录尝试过多，请 15 分钟后重试');
        const body = await jsonBody(req); attempts.count++; loginAttempts.set(ip, attempts);
        const session = store.login(body?.username, body?.password); loginAttempts.delete(ip);
        return json(res, 200, { ok: true, user: store.username }, { 'Set-Cookie': sessionCookie(session.token, 7 * 86400) });
      }
      if (pathname === '/api/ingest' && method === 'POST') {
        if (req.headers.origin && req.headers.origin !== origin) throw new HttpError(403, '请求来源不匹配');
        store.authenticateDevice(bearer(req));
        return json(res, 200, store.ingest(bearer(req), await jsonBody(req)));
      }
      if (pathname.startsWith('/api/')) {
        if (!store.authenticateSession(cookieToken(req))) throw new HttpError(401, '请先登录共享账本');
        if (pathname === '/api/me' && method === 'GET') return json(res, 200, { authenticated: true, user: store.username, accountName: '我的流量账本', providerUrl: '' });
        if (pathname === '/api/logout' && method === 'POST') { store.logout(cookieToken(req)); return json(res, 200, { ok: true }, { 'Set-Cookie': sessionCookie('', 0) }); }
        if (pathname === '/api/devices' && method === 'GET') return json(res, 200, { devices: store.devices() });
        if (pathname === '/api/devices' && method === 'POST') return json(res, 201, store.createDevice((await jsonBody(req))?.name, origin));
        if (/^\/api\/devices\/[^/]+$/.test(pathname) && method === 'DELETE') { store.revokeDevice(decodeURIComponent(pathname.split('/').at(-1))); return json(res, 200, { ok: true }); }
        if (pathname === '/api/dashboard' && method === 'GET') return json(res, 200, store.dashboard(url.searchParams));
        if (pathname === '/api/export.csv' && method === 'GET') { res.writeHead(200, { ...headers, 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="traffic.csv"' }); return res.end(store.exportCsv(url.searchParams)); }
        throw new HttpError(404, '接口不存在');
      }
      const assets = { '/': ['index.html', 'text/html; charset=utf-8'], '/index.html': ['index.html', 'text/html; charset=utf-8'], '/app.js': ['app.js', 'text/javascript; charset=utf-8'], '/styles.css': ['styles.css', 'text/css; charset=utf-8'] };
      if (!['GET', 'HEAD'].includes(method) || !assets[pathname]) throw new HttpError(404, '页面不存在');
      const [file, mime] = assets[pathname];
      const content = await readFile(join(root, 'public', file));
      res.writeHead(200, { ...headers, 'Content-Type': mime }); res.end(method === 'HEAD' ? undefined : content);
    } catch (error) {
      if (!res.headersSent) json(res, error.status || 500, { error: error.status ? error.message : '服务器暂时无法处理请求，请查看服务日志' });
      else res.end();
      if (!error.status) console.error('Server error:', error.code || error.name);
    }
  });
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  server.on('close', () => store.close());
  return { server, store, origin, port };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const { server, origin, port } = createTrafficServer();
    server.on('error', error => { console.error(error.code === 'EADDRINUSE' ? '端口已被占用，请关闭已有服务或设置 PORT。' : `无法启动服务：${error.code || error.name}`); process.exitCode = 1; });
    server.listen(port, process.env.HOST || '127.0.0.1', () => {
      console.log(`流量透镜已启动：${origin}`);
      console.log('初次登录：用户名 owner（或 ADMIN_USER），密码见 data/initial-password.txt（或 ADMIN_PASSWORD）。');
      console.log('统计保存在 data/traffic.sqlite。关闭服务会停止接收设备数据。');
    });
    for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => server.close(() => process.exit(0)));
  } catch (e) { console.error(`启动失败：${e.message}`); process.exitCode = 1; }
}
