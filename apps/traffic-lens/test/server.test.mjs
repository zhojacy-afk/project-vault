import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TrafficStore, HttpError } from '../lib/server-store.mjs';
import { createTrafficServer } from '../server.mjs';

const fixedNow = Date.UTC(2026, 10, 13, 4, 20);
const password = crypto.randomUUID();
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'traffic-test-'));
  let time = fixedNow;
  const store = new TrafficStore({ dataDir: dir, password, now: () => time });
  t.after(() => { store.close(); rmSync(dir, { recursive: true, force: true }); });
  const device = store.createDevice('Windows A', 'http://127.0.0.1:8787');
  return { store, device, setTime: v => { time = v; } };
}
const params = entries => new URLSearchParams({ range: 'today', route: 'all', ...entries });
const batch = (overrides = {}) => ({ batchId: 'batch-1', at: fixedNow, status: { connected: true, version: 'v1', startedAt: fixedNow - 60000 }, speed: { upload: 4, download: 20 }, rows: [
  { time: fixedNow, app: 'chrome.exe', host: 'example.com', route: 'proxy', upload: 30, download: 70, connections: 1 },
  { time: fixedNow, app: 'update.exe', host: 'local.example', route: 'direct', upload: 5, download: 15, connections: 1 },
  { time: fixedNow, app: 'chrome.exe', host: 'mystery.example', route: 'unknown', upload: 10, download: 10, connections: 1 }
], observed: { time: fixedNow, upload: 50, download: 110 }, connections: [], ...overrides });

test('session authentication, device token separation, revocation and hashed secret storage', t => {
  const { store, device } = fixture(t);
  assert.throws(() => store.login('owner', 'bad'), e => e.status === 401);
  const session = store.login('owner', password);
  assert.equal(store.authenticateSession(session.token), true);
  assert.equal(store.authenticateSession(device.token), false);
  assert.throws(() => store.authenticateDevice(session.token), e => e.status === 401);
  assert.notEqual(store.db.prepare('SELECT token_hash FROM devices WHERE id=?').get(device.id).token_hash, device.token);
  store.logout(session.token);
  assert.equal(store.authenticateSession(session.token), false);
  store.ingest(device.token, batch());
  store.revokeDevice(device.id);
  assert.throws(() => store.ingest(device.token, batch({ batchId: 'second' })), e => e.status === 401);
  assert.equal(store.dashboard(params()).totals.observedTotal, 160);
  assert.equal(store.dashboard(params()).speed.download, 0);
});

test('idempotent batches, route filters, software/site cross-filtering and unassigned reconciliation', t => {
  const { store, device } = fixture(t);
  assert.deepEqual(store.ingest(device.token, batch()), { ok: true, duplicate: false });
  assert.deepEqual(store.ingest(device.token, batch()), { ok: true, duplicate: true });
  const data = store.dashboard(params());
  assert.deepEqual(data.totals, { upload: 45, download: 95, proxy: 100, direct: 20, unknown: 20, observedTotal: 160, unattributed: 20 });
  assert.equal(data.status.connected, true);
  assert.equal(data.status.error, '');
  assert.equal(data.apps.find(a => a.name === 'chrome.exe').total, 120);
  const filtered = store.dashboard(params({ route: 'proxy', app: 'chrome.exe', host: 'example.com' }));
  assert.equal(filtered.totals.upload + filtered.totals.download, 100);
  assert.equal(filtered.totals.observedTotal, 160);
  assert.equal(filtered.hosts.length, 1);
  assert.equal(store.dashboard(params({ q: '%' })).apps.length, 0);
  assert.equal(store.dashboard(params({ q: 'EXAMPLE' })).apps.length, 2);
});

test('multiple devices aggregate independently; subscriptions use newest cache, never sum', t => {
  const { store, device } = fixture(t);
  const second = store.createDevice('Android', 'http://127.0.0.1:8787');
  store.ingest(device.token, batch({ subscription: { available: true, upload: 100, download: 200, total: 1000, updatedAt: fixedNow - 10000, expire: fixedNow + 10000000, source: 'cache' } }));
  store.ingest(second.token, batch({ subscription: { available: true, upload: 200, download: 300, total: 1000, updatedAt: fixedNow, expire: fixedNow + 10000000, source: 'cache' } }));
  const both = store.dashboard(params());
  assert.equal(both.totals.proxy, 200);
  assert.equal(both.subscription.download, 300);
  assert.equal(both.subscription.total, 1000);
  assert.equal(store.dashboard(params({ device: device.id })).totals.proxy, 100);
  assert.equal(store.dashboard(params({ device: device.id })).subscription.download, 200);
});

test('offline backlog cannot replace newer snapshots or mark an old sample online', t => {
  const { store, device, setTime } = fixture(t);
  store.ingest(device.token, batch());
  store.ingest(device.token, batch({ batchId: 'old', at: fixedNow - 600000, status: { connected: false, error: 'old failure' }, speed: { upload: 999, download: 999 } }));
  assert.equal(store.dashboard(params()).speed.download, 20);
  assert.equal(store.dashboard(params()).status.lastSampleAt, fixedNow);
  setTime(fixedNow + 100000);
  const data = store.dashboard(params());
  assert.equal(data.status.connected, false);
  assert.equal(data.speed.download, 0);
  assert.equal(data.devices[0].online, false);
  store.ingest(device.token, batch({ batchId: 'old-2', at: fixedNow - 1000000 }));
  assert.equal(store.dashboard(params()).devices[0].online, false);
});

test('a fresh unavailable subscription clears old quota and old backlog cannot restore it', t => {
  const { store, device } = fixture(t);
  const oldQuota = { available:true, upload:100, download:200, total:1000, updatedAt:fixedNow-10000, source:'cache' };
  store.ingest(device.token,batch({at:fixedNow-2000,subscription:oldQuota}));
  store.ingest(device.token,batch({batchId:'invalid-now',subscription:{available:false,error:'当前订阅不可验证'}}));
  assert.equal(store.dashboard(params()).subscription.available,false);
  assert.equal(store.dashboard(params()).subscription.total,null);
  store.ingest(device.token,batch({batchId:'older-backlog',at:fixedNow-1000,subscription:oldQuota}));
  assert.equal(store.dashboard(params()).subscription.available,false);
});

test('a revoked device cannot supply the displayed airport quota', t => {
  const { store, device } = fixture(t);
  store.ingest(device.token,batch({subscription:{available:true,upload:1,download:2,total:100,updatedAt:fixedNow}}));
  store.revokeDevice(device.id);
  assert.equal(store.dashboard(params()).subscription.available,false);
});

test('Shanghai date boundaries and offline history upload retain correct dates', t => {
  const { store, device } = fixture(t);
  const yesterday = Date.UTC(2026, 10, 12, 15, 59, 30); // 23:59 Shanghai
  store.ingest(device.token, batch({ at: yesterday, rows: [{ time: yesterday, app: 'a', host: 'h', route: 'proxy', upload: 1, download: 2 }], observed: { time: yesterday, upload: 1, download: 2 } }));
  assert.equal(store.dashboard(params()).totals.observedTotal, 0);
  assert.equal(store.dashboard(params({ range: '7d' })).totals.observedTotal, 3);
  assert.equal(store.dashboard(params()).meta.rangeStart, Date.UTC(2026, 10, 12, 16));
});

test('validation rejects invalid amounts and limits without partial writes; CSV formula neutralization', t => {
  const { store, device } = fixture(t);
  assert.throws(() => store.ingest(device.token, batch({ rows: [{ ...batch().rows[0], download: -1 }] })), e => e instanceof HttpError && e.status === 400);
  assert.equal(store.dashboard(params()).totals.observedTotal, 0);
  assert.throws(() => store.ingest(device.token, batch({ rows: Array(2001).fill(batch().rows[0]) })), e => e.status === 400);
  store.ingest(device.token, batch({ rows: [{ ...batch().rows[0], app: '=HYPERLINK("bad")', host: '+BAD' }] }));
  const csv = store.exportCsv(params());
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"\'=HYPERLINK(""bad"")"'));
  assert.ok(csv.includes('"\'+BAD"'));
});

test('HTTP contract: authentication, origin checks, bearer write only, logout and export', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'traffic-http-'));
  const publicUrl = 'http://127.0.0.1:8787';
  const { server } = createTrafficServer({ dataDir: dir, password, publicUrl });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await new Promise(resolve => server.close(resolve)); rmSync(dir, { recursive: true, force: true }); });
  const req = (path, options = {}) => fetch(base + path, options);
  const post = (body, extra = {}) => ({ method: 'POST', headers: { 'Content-Type': 'application/json', Origin: publicUrl, ...extra }, body: JSON.stringify(body) });
  assert.equal((await req('/api/health')).status, 200);
  assert.equal((await req('/api/dashboard')).status, 401);
  assert.equal((await req('/api/login', post({ username: 'owner', password }, { Origin: 'https://evil.example' }))).status, 403);
  const login = await req('/api/login', post({ username: 'owner', password }));
  assert.equal(login.status, 200);
  const cookie = login.headers.get('set-cookie').split(';')[0];
  assert.match(login.headers.get('set-cookie'), /HttpOnly; SameSite=Strict/);
  const created = await req('/api/devices', post({ name: 'Test PC' }, { Cookie: cookie }));
  assert.equal(created.status, 201);
  const device = await created.json();
  assert.equal((await req('/api/dashboard', { headers: { Authorization: `Bearer ${device.token}` } })).status, 401);
  const actual = Date.now();
  const ingestion = batch({ at: actual, status: { connected: true, startedAt: actual }, rows: [], observed: { time: actual, upload: 2, download: 3 } });
  assert.equal((await req('/api/ingest', { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${device.token}` }, body: JSON.stringify(ingestion) })).status, 200);
  assert.equal((await req('/api/me', { headers: { Cookie: cookie } })).status, 200);
  assert.equal((await req('/api/export.csv', { headers: { Cookie: cookie } })).headers.get('content-type'), 'text/csv; charset=utf-8');
  assert.equal((await req('/api/logout', post({}, { Cookie: cookie }))).status, 200);
  assert.equal((await req('/api/dashboard', { headers: { Cookie: cookie } })).status, 401);
});
