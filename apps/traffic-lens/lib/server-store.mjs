import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomUUID, scryptSync, timingSafeEqual } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';

export class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export const tokenHash = value => createHash('sha256').update(value).digest('hex');
const n = (v, name) => {
  if (!Number.isSafeInteger(v) || v < 0 || v > 1e15) throw new HttpError(400, `${name} 必须是非负整数`);
  return v;
};
const str = (v, max, fallback = '') => {
  if (v == null) return fallback;
  if (typeof v !== 'string' || v.length > max || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v)) throw new HttpError(400, '文本字段格式或长度不正确');
  return v;
};
const timestamp = (v, now, field = '时间') => {
  n(v, field);
  if (v < Date.UTC(2020, 0, 1) || v > now + 300000) throw new HttpError(400, `${field} 超出允许范围`);
  return v;
};
const parse = (s, fallback = null) => { try { return JSON.parse(s) ?? fallback; } catch { return fallback; } };
const day = 86400000;
const numeric = row => Object.fromEntries(Object.entries(row || {}).map(([k, v]) => [k, v ?? 0]));

export class TrafficStore {
  constructor({ dataDir, username = 'owner', password, now = () => Date.now() }) {
    this.now = now;
    this.username = username;
    mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(join(dataDir, 'traffic.sqlite'));
    this.db.exec(`PRAGMA journal_mode=WAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;
      CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, created_at INTEGER NOT NULL, revoked INTEGER NOT NULL DEFAULT 0, last_seen INTEGER, sample_at INTEGER, status TEXT, speed TEXT, connections TEXT, subscription TEXT);
      CREATE TABLE IF NOT EXISTS batches (device_id TEXT NOT NULL REFERENCES devices(id), batch_id TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(device_id,batch_id));
      CREATE TABLE IF NOT EXISTS traffic (device_id TEXT NOT NULL REFERENCES devices(id), time INTEGER NOT NULL, app TEXT NOT NULL, host TEXT NOT NULL, route TEXT NOT NULL, upload INTEGER NOT NULL, download INTEGER NOT NULL, connections INTEGER NOT NULL, PRIMARY KEY(device_id,time,app,host,route));
      CREATE INDEX IF NOT EXISTS traffic_time ON traffic(time);
      CREATE TABLE IF NOT EXISTS observed (device_id TEXT NOT NULL REFERENCES devices(id), time INTEGER NOT NULL, upload INTEGER NOT NULL, download INTEGER NOT NULL, PRIMARY KEY(device_id,time));
      CREATE INDEX IF NOT EXISTS observed_time ON observed(time);
    `);
    const old = this.db.prepare('SELECT value FROM settings WHERE key=?').get('password');
    if (password != null && password.length < 16) throw new Error('ADMIN_PASSWORD 至少需要 16 个字符。');
    if (!old || password != null) {
      if (!password) {
        const initialFile = join(dataDir, 'initial-password.txt');
        password = existsSync(initialFile) ? readFileSync(initialFile, 'utf8').trim() : randomBytes(24).toString('base64url');
        if (password.length < 16) throw new Error('初始密码文件太短，请使用至少 16 个字符。');
        if (!existsSync(initialFile)) writeFileSync(initialFile, password + '\n', { mode: 0o600, flag: 'wx' });
      }
      const salt = randomBytes(16).toString('hex');
      this.db.prepare('INSERT OR REPLACE INTO settings VALUES (?,?)').run('password', JSON.stringify({ salt, hash: scryptSync(password, salt, 64).toString('hex') }));
      // A password change invalidates every previously issued browser session.
      this.db.prepare('DELETE FROM sessions').run();
    }
    this.db.prepare('DELETE FROM sessions WHERE expires < ?').run(this.now());
  }
  close() { this.db.close(); }
  login(username, password) {
    const saved = parse(this.db.prepare('SELECT value FROM settings WHERE key=?').get('password').value);
    const candidate = scryptSync(typeof password === 'string' ? password.slice(0, 1024) : '', saved.salt, 64);
    if (typeof password !== 'string' || password.length > 1024 || !timingSafeEqual(candidate, Buffer.from(saved.hash, 'hex')) || username !== this.username) throw new HttpError(401, '用户名或密码不正确');
    const token = randomBytes(32).toString('base64url');
    const expires = this.now() + 7 * day;
    this.db.prepare('INSERT INTO sessions VALUES (?,?)').run(tokenHash(token), expires);
    return { token, expires };
  }
  authenticateSession(token) {
    if (!token || token.length > 256) return false;
    return !!this.db.prepare('SELECT 1 FROM sessions WHERE hash=? AND expires>?').get(tokenHash(token), this.now());
  }
  logout(token) { if (token) this.db.prepare('DELETE FROM sessions WHERE hash=?').run(tokenHash(token)); }
  devices() {
    return this.db.prepare('SELECT id,name,created_at,last_seen,revoked,status FROM devices ORDER BY created_at').all().map(d => ({ id: d.id, name: d.name, createdAt: d.created_at, lastSeen: d.last_seen, online: !d.revoked && !!d.last_seen && this.now() - d.last_seen < 90000 && parse(d.status, {}).connected === true, revoked: !!d.revoked }));
  }
  createDevice(name, serverUrl) {
    name = str(name, 80).trim();
    if (!name) throw new HttpError(400, '请填写设备名称');
    if (this.db.prepare('SELECT COUNT(*) AS n FROM devices WHERE revoked=0').get().n >= 30) throw new HttpError(400, '最多可接入 30 台设备');
    const id = randomUUID(), token = randomBytes(32).toString('base64url');
    this.db.prepare('INSERT INTO devices(id,name,token_hash,created_at) VALUES(?,?,?,?)').run(id, name, tokenHash(token), this.now());
    return { id, token, collectorConfig: { serverUrl, deviceId: id, token } };
  }
  revokeDevice(id) {
    const result = this.db.prepare('UPDATE devices SET revoked=1 WHERE id=?').run(id);
    if (!result.changes) throw new HttpError(404, '设备不存在');
  }
  authenticateDevice(token) {
    if (!token || token.length > 256) throw new HttpError(401, '设备令牌无效');
    const d = this.db.prepare('SELECT * FROM devices WHERE token_hash=? AND revoked=0').get(tokenHash(token));
    if (!d) throw new HttpError(401, '设备令牌无效或已撤销');
    return d;
  }
  ingest(token, input) {
    const device = this.authenticateDevice(token), now = this.now();
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new HttpError(400, '上传内容必须是对象');
    const batchId = str(input.batchId, 120);
    if (!batchId) throw new HttpError(400, '缺少 batchId');
    // Retry requests are safe, even after local queue reordering.
    if (this.db.prepare('SELECT 1 FROM batches WHERE device_id=? AND batch_id=?').get(device.id, batchId)) return { ok: true, duplicate: true };
    const at = timestamp(input.at, now);
    if (!Array.isArray(input.rows) || input.rows.length > 2000) throw new HttpError(400, 'rows 最多 2000 条');
    const rows = input.rows.map(r => {
      if (!r || !['proxy', 'direct', 'unknown'].includes(r.route)) throw new HttpError(400, '路由分类无效');
      return [device.id, Math.floor(timestamp(r.time, now) / 60000) * 60000, str(r.app, 256, '未识别软件') || '未识别软件', str(r.host, 512, '未识别网站') || '未识别网站', r.route, n(r.upload, 'upload'), n(r.download, 'download'), n(r.connections ?? 0, 'connections')];
    });
    const observed = input.observed == null ? null : [device.id, Math.floor(timestamp(input.observed.time, now) / 60000) * 60000, n(input.observed.upload, 'observed.upload'), n(input.observed.download, 'observed.download')];
    const status = {
      connected: input.status?.connected === true,
      error: str(input.status?.error, 500, ''), version: str(input.status?.version, 80, ''),
      transport: str(input.status?.transport, 80, ''), processMode: str(input.status?.processMode, 80, ''),
      startedAt: input.status?.startedAt ? timestamp(input.status.startedAt, now, 'startedAt') : null,
      intervalMs: n(input.status?.intervalMs ?? 1000, 'intervalMs')
    };
    const speed = { upload: n(Math.round(input.speed?.upload ?? 0), 'speed.upload'), download: n(Math.round(input.speed?.download ?? 0), 'speed.download') };
    if (!Array.isArray(input.connections ?? []) || (input.connections?.length ?? 0) > 1000) throw new HttpError(400, '当前连接最多 1000 条');
    const connections = (input.connections || []).map(c => ({
      id: str(c.id, 128), app: str(c.app, 256, '未识别软件'), host: str(c.host, 512, '未识别网站'), ip: str(c.ip, 80),
      route: ['proxy', 'direct', 'unknown'].includes(c.route) ? c.route : 'unknown', node: str(c.node, 256),
      upload: n(c.upload ?? 0, 'connection.upload'), download: n(c.download ?? 0, 'connection.download'), start: c.start ? timestamp(c.start, now, 'connection.start') : null,
      deviceId: device.id, deviceName: device.name
    }));
    let subscription = null;
    if (input.subscription != null) {
      const s = input.subscription;
      subscription = { name: str(s.name, 200, '当前订阅'), available: s.available === true,
        upload: s.upload == null ? null : n(s.upload, 'subscription.upload'), download: s.download == null ? null : n(s.download, 'subscription.download'), total: s.total == null ? null : n(s.total, 'subscription.total'),
        expire: s.expire == null ? null : n(s.expire, 'subscription.expire'), updatedAt: s.updatedAt == null ? null : timestamp(s.updatedAt, now, 'subscription.updatedAt'),
        source: str(s.source, 250, '设备缓存'), error: str(s.error, 500, '') };
    }
    this.db.exec('BEGIN IMMEDIATE');
    try {
      this.db.prepare('INSERT INTO batches VALUES (?,?,?)').run(device.id, batchId, at);
      const insert = this.db.prepare('INSERT INTO traffic VALUES (?,?,?,?,?,?,?,?) ON CONFLICT(device_id,time,app,host,route) DO UPDATE SET upload=upload+excluded.upload,download=download+excluded.download,connections=connections+excluded.connections');
      for (const r of rows) insert.run(...r);
      if (observed) this.db.prepare('INSERT INTO observed VALUES (?,?,?,?) ON CONFLICT(device_id,time) DO UPDATE SET upload=upload+excluded.upload,download=download+excluded.download').run(...observed);
      const oldSub = parse(device.subscription);
      const nextSub = subscription && (!device.sample_at || at >= device.sample_at) ? subscription : oldSub;
      // Offline backlog may update historical traffic, but must not replace a newer live snapshot.
      if (!device.sample_at || at >= device.sample_at) this.db.prepare('UPDATE devices SET last_seen=?,sample_at=?,status=?,speed=?,connections=?,subscription=? WHERE id=?').run(at, at, JSON.stringify(status), JSON.stringify(speed), JSON.stringify(connections), JSON.stringify(nextSub), device.id);
      else this.db.prepare('UPDATE devices SET subscription=? WHERE id=?').run(JSON.stringify(nextSub), device.id);
      this.db.exec('COMMIT');
    } catch (e) { this.db.exec('ROLLBACK'); throw e; }
    return { ok: true, duplicate: false };
  }
  filter(params) {
    const now = this.now(), range = params.get('range') || 'today', device = params.get('device') || 'all', route = params.get('route') || 'proxy';
    if (!['today', '7d', '30d', 'all'].includes(range) || !['proxy', 'direct', 'unknown', 'all'].includes(route)) throw new HttpError(400, '筛选参数无效');
    const today = Math.floor((now + 8 * 3600000) / day) * day - 8 * 3600000;
    const start = range === 'all' ? 0 : today - ({ today: 0, '7d': 6, '30d': 29 }[range]) * day;
    const app = str(params.get('app'), 256), host = str(params.get('host'), 512), q = str(params.get('q'), 512);
    const base = ['time>=?', 'time<?'], bindings = [start, now + 1];
    if (device !== 'all') { base.push('device_id=?'); bindings.push(device); }
    const clauses = [...base], args = [...bindings];
    if (route !== 'all') { clauses.push('route=?'); args.push(route); }
    if (app) { clauses.push('app=?'); args.push(app); }
    if (host) { clauses.push('host=?'); args.push(host); }
    if (q) { clauses.push('(instr(lower(app),lower(?))>0 OR instr(lower(host),lower(?))>0)'); args.push(q, q); }
    return { where: clauses.join(' AND '), args, base: base.join(' AND '), bindings, start, end: now, device, route, app, host, q, range };
  }
  dashboard(params) {
    const f = this.filter(params), now = this.now();
    const allDevices = this.devices(), devices = allDevices.filter(d => f.device === 'all' || d.id === f.device);
    const snapshots = this.db.prepare('SELECT * FROM devices').all().filter(d => f.device === 'all' || d.id === f.device);
    const live = snapshots.filter(d => !d.revoked && d.last_seen && now - d.last_seen < 90000 && d.sample_at && now - d.sample_at < 90000 && parse(d.status, {}).connected);
    const total = numeric(this.db.prepare(`SELECT SUM(upload) upload,SUM(download) download FROM traffic WHERE ${f.where}`).get(...f.args));
    const routes = this.db.prepare(`SELECT route,SUM(upload+download) total FROM traffic WHERE ${f.base} GROUP BY route`).all(...f.bindings);
    const routeTotals = { proxy: 0, direct: 0, unknown: 0 };
    for (const r of routes) routeTotals[r.route] = r.total;
    const observed = this.db.prepare(`SELECT SUM(upload+download) total FROM observed WHERE ${f.base}`).get(...f.bindings).total || 0;
    const group = column => this.db.prepare(`SELECT ${column} name,SUM(upload) upload,SUM(download) download,SUM(upload+download) total,SUM(connections) connections FROM traffic WHERE ${f.where} GROUP BY ${column} ORDER BY total DESC LIMIT 500`).all(...f.args);
    const bucket = f.range === 'today' ? 3600000 : day;
    const offset = f.range === 'today' ? 0 : 8 * 3600000;
    const series = this.db.prepare(`SELECT (CAST((time+${offset})/${bucket} AS INTEGER)*${bucket}-${offset}) time,SUM(upload) upload,SUM(download) download FROM traffic WHERE ${f.where} GROUP BY 1 ORDER BY 1`).all(...f.args);
    const speed = live.reduce((a, d) => { const s = parse(d.speed, {}); a.upload += s.upload || 0; a.download += s.download || 0; return a; }, { upload: 0, download: 0 });
    const latest = [...snapshots].sort((a, b) => (b.sample_at || 0) - (a.sample_at || 0))[0];
    const latestStatus = parse(latest?.status, {});
    const subscriptions = snapshots.filter(d => !d.revoked).map(d => parse(d.subscription)).filter(Boolean).sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    const metadata = this.db.prepare(`SELECT MIN(time) first,MAX(time) last FROM observed WHERE ${f.device === 'all' ? '1=1' : 'device_id=?'}`).get(...(f.device === 'all' ? [] : [f.device]));
    const match = c => (f.route === 'all' || c.route === f.route) && (!f.app || c.app === f.app) && (!f.host || c.host === f.host) && (!f.q || (c.app + ' ' + c.host).toLowerCase().includes(f.q.toLowerCase()));
    return {
      status: { connected: live.length > 0, error: live.length > 0 ? '' : (latestStatus.error || (devices.length ? '等待设备上报' : '请添加第一台设备')), version: latestStatus.version || '', transport: latestStatus.transport || '', startedAt: latestStatus.startedAt || null, lastSampleAt: latest?.sample_at || null, processMode: latestStatus.processMode || '', intervalMs: latestStatus.intervalMs || 1000 },
      totals: { ...total, ...routeTotals, observedTotal: observed, unattributed: Math.max(0, observed - routeTotals.proxy - routeTotals.direct - routeTotals.unknown) },
      speed, apps: group('app'), hosts: group('host'), series,
      connections: live.flatMap(d => parse(d.connections, [])).filter(match).sort((a, b) => (b.upload + b.download) - (a.upload + a.download)).slice(0, 500),
      subscription: subscriptions[0] || { name: '当前订阅', available: false, upload: null, download: null, total: null, expire: null, updatedAt: null, source: '尚未提供', error: '等待设备上传机场订阅用量缓存' },
      devices: allDevices,
      meta: { firstRecordedAt: metadata.first, lastRecordedAt: metadata.last, rangeStart: f.start, rangeEnd: f.end, timezone: 'Asia/Shanghai' }
    };
  }
  exportCsv(params) {
    const f = this.filter(params);
    const rows = this.db.prepare(`SELECT device_id,app,host,route,SUM(upload) upload,SUM(download) download,SUM(upload+download) total FROM traffic WHERE ${f.where} GROUP BY device_id,app,host,route ORDER BY total DESC`).all(...f.args);
    const names = new Map(this.devices().map(d => [d.id, d.name]));
    const quote = value => {
      let s = String(value ?? '');
      if (/^[\s]*[=+@-]/.test(s) || /^[\t\r\n]/.test(s)) s = "'" + s;
      return '"' + s.replaceAll('"', '""') + '"';
    };
    return '\uFEFF' + [['设备', '软件', '网站', '路由', '上传字节', '下载字节', '合计字节'], ...rows.map(r => [names.get(r.device_id), r.app, r.host, r.route, r.upload, r.download, r.total])].map(r => r.map(quote).join(',')).join('\r\n') + '\r\n';
  }
}
