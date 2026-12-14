import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Tracker, routeOf, scalar, field, discoverController, readSubscription } from '../collector.mjs';

const snapshot = (upload, download, connections = []) => ({ uploadTotal: upload, downloadTotal: download, connections });
const connection = (id, upload, download, start = 1500, overrides = {}) => ({
  id, upload, download, start: new Date(start).toISOString(),
  metadata: { process: 'browser.exe', host: 'Example.COM', network: 'tcp', sourcePort: '50000' },
  chains: ['示例节点', '自动选择', 'PROXY'], ...overrides,
});
function temp(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'clashtraffic-collector-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}
function profile({ uid, name = 'Example', updated = 10, total = 1000, upload = 10, download = 20, url = 'https://subscription.example/subscription?example_parameter=1', extra = true }) {
  return `- uid: ${uid}\n  type: remote\n  name: ${name}\n  url: '${url}'\n  updated: ${updated}\n${extra ? `  extra:\n    upload: ${upload}\n    download: ${download}\n    total: ${total}\n    expire: 2000000000\n` : ''}`;
}

test('first observation establishes a baseline without importing pre-monitor history', () => {
  const t = new Tracker();
  assert.deepEqual(t.sample(snapshot(10000, 90000, [connection('old', 500, 5000, 500)]), 1000), { reset: true, upload: 0, download: 0 });
  const batch = t.drain(1100);
  assert.deepEqual(batch.rows, []);
  assert.equal(batch.observed.upload + batch.observed.download, 0);
  assert.equal(t.active.length, 1);
});

test('existing connection contributes only increases and repeating a snapshot contributes nothing', () => {
  const t = new Tracker();
  t.sample(snapshot(1000, 2000, [connection('a', 100, 200, 500)]), 1000);
  t.sample(snapshot(1030, 2050, [connection('a', 130, 250, 500)]), 2000);
  t.sample(snapshot(1030, 2050, [connection('a', 130, 250, 500)]), 2500);
  const batch = t.drain(2600);
  assert.equal(batch.rows.length, 1);
  assert.equal(batch.rows[0].upload, 30);
  assert.equal(batch.rows[0].download, 50);
  assert.equal(batch.rows[0].host, 'example.com');
  assert.equal(batch.observed.upload, 30);
  assert.equal(batch.observed.download, 50);
});

test('new connection created after monitoring starts contributes its observed bytes', () => {
  const t = new Tracker();
  t.sample(snapshot(100, 200), 1000);
  t.sample(snapshot(140, 280, [connection('new', 40, 80)]), 2000);
  const { rows } = t.drain(2100);
  assert.equal(rows[0].upload, 40);
  assert.equal(rows[0].download, 80);
  assert.equal(rows[0].connections, 1);
});

test('first appearance of an older connection does not import its unknown history', () => {
  const t = new Tracker();
  t.sample(snapshot(1000, 2000), 1000);
  t.sample(snapshot(1010, 2020, [connection('old', 600, 900, 500)]), 2000);
  assert.deepEqual(t.drain(2100).rows, []);
  t.sample(snapshot(1020, 2040, [connection('old', 610, 920, 500)]), 3000);
  assert.equal(t.drain(3100).rows[0].download, 20);
});

test('kernel restart establishes fresh counters without negative or duplicated usage', () => {
  const t = new Tracker();
  t.sample(snapshot(1000, 2000), 1000);
  t.sample(snapshot(1100, 2200, [connection('a', 100, 200)]), 2000);
  assert.equal(t.sample(snapshot(5, 10, [connection('b', 5, 10, 2500)]), 3000).reset, true);
  t.sample(snapshot(15, 30, [connection('b', 15, 30, 2500)]), 4000);
  const b = t.drain(4100);
  assert.equal(b.observed.upload, 110);
  assert.equal(b.observed.download, 220);
  assert.equal(b.rows.reduce((n, r) => n + r.download, 0), 220);
});

test('a per-connection counter rollback is rebaselined while global usage remains visible', () => {
  const t = new Tracker();
  t.sample(snapshot(1000, 1000, [connection('a', 100, 100, 500)]), 1000);
  t.sample(snapshot(1010, 1020, [connection('a', 2, 3, 500)]), 2000);
  t.sample(snapshot(1015, 1027, [connection('a', 7, 10, 500)]), 3000);
  const b = t.drain(3100);
  assert.equal(b.rows[0].upload, 5);
  assert.equal(b.rows[0].download, 7);
  assert.equal(b.observed.download, 27);
});

test('unseen short connections increase observed totals without fabricated attribution', () => {
  const t = new Tracker();
  t.sample(snapshot(1000, 1000), 1000);
  t.sample(snapshot(1100, 1300), 2000);
  const b = t.drain(2100);
  assert.deepEqual(b.rows, []);
  assert.equal(b.observed.upload, 100);
  assert.equal(b.observed.download, 300);
});

test('disconnect excludes the unobserved gap and preserves data already gathered', () => {
  const t = new Tracker();
  t.sample(snapshot(1000, 1000), 1000);
  t.sample(snapshot(1010, 1020, [connection('a', 10, 20)]), 2000);
  t.disconnect();
  t.sample(snapshot(8000, 9000, [connection('a', 7000, 8000)]), 5000);
  t.sample(snapshot(8005, 9007, [connection('a', 7005, 8007)]), 6000);
  const b = t.drain(6100);
  assert.equal(b.observed.upload, 15);
  assert.equal(b.observed.download, 27);
});

test('long connections and observed totals keep separate minute buckets across midnight', () => {
  const midnight = Date.parse('2026-11-13T00:00:00+08:00');
  const t = new Tracker();
  t.sample(snapshot(1000, 1000, [connection('a', 10, 20, midnight - 5000)]), midnight - 2000);
  t.sample(snapshot(1010, 1020, [connection('a', 20, 40, midnight - 5000)]), midnight - 1000);
  t.sample(snapshot(1030, 1060, [connection('a', 40, 80, midnight - 5000)]), midnight + 1000);
  const b = t.drain(midnight + 2000);
  assert.deepEqual(b.observedBuckets, [
    { time: midnight - 60000, upload: 10, download: 20 },
    { time: midnight, upload: 20, download: 40 },
  ]);
  assert.deepEqual(b.rows.map(r => [r.time, r.upload, r.download]), [[midnight - 60000, 10, 20], [midnight, 20, 40]]);
  assert.deepEqual(t.drain(midnight + 3000).observedBuckets, []);
});

test('route classification uses exit at the beginning of the Mihomo chain', () => {
  assert.equal(routeOf({ chains: ['DIRECT', '自动选择', 'PROXY'] }), 'direct');
  assert.equal(routeOf({ chains: ['东京', '自动选择', 'GLOBAL'] }), 'proxy');
  assert.equal(routeOf({ chains: ['REJECT', '拒绝'] }), 'unknown');
  assert.equal(routeOf({ chains: [] }), 'unknown');
});

test('software identity preserves Android package names and never borrows TCP ownership for UDP', () => {
  const t = new Tracker();
  const ports = new Map([['127.0.0.1|50000', 'chrome.exe']]);
  t.sample(snapshot(1, 1, [
    connection('android', 0, 0, 0, { metadata: { process: 'com.example.player', network: 'udp' } }),
    connection('udp', 0, 0, 0, { metadata: { sourcePort: '50000', network: 'udp', uid: 10123 } }),
    connection('tcp', 0, 0, 0, { metadata: { sourceIP:'::ffff:127.0.0.1',sourcePort: '50000', network: 'tcp' } }),
    connection('path', 0, 0, 0, { metadata: { processPath: 'example\\player.exe' } }),
    connection('other-device', 0, 0, 0, { metadata: { sourceIP:'192.0.2.8',sourcePort:'50000',network:'tcp' } }),
  ]), 1000, ports);
  assert.deepEqual(t.active.map(c => c.app), ['com.example.player', 'UID 10123', 'chrome.exe', 'player.exe','未识别软件']);
});

test('a confirmed connection owner survives missing port snapshots but kernel metadata can correct it', () => {
  const t = new Tracker();
  const metadata = { sourceIP: '127.0.0.1', sourcePort: '50000', network: 'tcp', host: 'same.example' };
  const ports = new Map([['127.0.0.1|50000', 'player.exe']]);
  t.sample(snapshot(100, 100, [connection('a', 10, 10, 500, { metadata })]), 1000, ports);
  t.sample(snapshot(110, 130, [connection('a', 20, 40, 500, { metadata })]), 2000);
  assert.equal(t.active[0].app, 'player.exe');
  assert.equal(t.drain(2100).rows[0].app, 'player.exe');
  t.sample(snapshot(120, 150, [connection('a', 30, 60, 500, { metadata: { ...metadata, process: 'correct.exe' } })]), 3000);
  assert.equal(t.active[0].app, 'correct.exe');
  t.sample(snapshot(130, 160, [connection('a', 40, 70, 500, { metadata })]), 4000, ports);
  assert.equal(t.active[0].app, 'correct.exe');
});

test('connection identity cache does not cross source endpoints, protocols, starts, reconnects or kernel resets', () => {
  const metadata = { sourceIP: '127.0.0.1', sourcePort: '50000', network: 'tcp' };
  const ports = new Map([['127.0.0.1|50000', 'player.exe']]);
  for (const change of [
    { metadata: { ...metadata, sourcePort: '50001' } },
    { metadata: { ...metadata, sourceIP: '192.0.2.8' } },
    { metadata: { ...metadata, network: 'udp' } },
    { start: new Date(1500).toISOString(), metadata },
  ]) {
    const t = new Tracker();
    t.sample(snapshot(100, 100, [connection('a', 10, 10, 500, { metadata })]), 1000, ports);
    t.sample(snapshot(110, 130, [connection('a', 20, 40, 500, change)]), 2000);
    assert.equal(t.active[0].app, '未识别软件');
  }
  for (const reset of ['disconnect', 'kernel']) {
    const t = new Tracker();
    t.sample(snapshot(100, 100, [connection('a', 10, 10, 500, { metadata })]), 1000, ports);
    if (reset === 'disconnect') t.disconnect();
    t.sample(snapshot(1, 1, [connection('a', 1, 1, 500, { metadata })]), 2000);
    assert.equal(t.active[0].app, '未识别软件');
  }
});

test('late process identification labels new usage without relabelling already gathered unknown bytes', () => {
  const t = new Tracker();
  const metadata = { sourceIP: '127.0.0.1', sourcePort: '50000', network: 'tcp' };
  t.sample(snapshot(100, 100, [connection('a', 10, 10, 500, { metadata })]), 1000);
  t.sample(snapshot(110, 130, [connection('a', 20, 40, 500, { metadata })]), 2000);
  t.sample(snapshot(120, 150, [connection('a', 30, 60, 500, { metadata })]), 3000, new Map([['127.0.0.1|50000', 'player.exe']]));
  const batch = t.drain(3100);
  assert.equal(t.active[0].app, 'player.exe');
  assert.deepEqual(batch.rows.map(r => [r.app, r.upload, r.download]), [['未识别软件', 10, 30], ['player.exe', 10, 20]]);
});

test('YAML scalar keeps quoted hashes, escaped quotes, and Windows named pipes', () => {
  assert.equal(scalar("'O''Brien # device'"), "O'Brien # device");
  assert.equal(scalar('"key#literal"'), 'key#literal');
  assert.equal(field(String.raw`external-controller-pipe: '\\.\pipe\verge-mihomo'`, 'external-controller-pipe'), String.raw`\\.\pipe\verge-mihomo`);
  assert.equal(field('secret: plain # comment\r\n', 'secret'), 'plain');
});

test('quoted YAML values with trailing comments do not corrupt controller credentials', () => {
  assert.equal(scalar('"test-key" # controller key'), 'test-key');
  assert.equal(scalar("'test-key' # controller key"), 'test-key');
  assert.equal(field(String.raw`external-controller-pipe: '\\.\pipe\verge-mihomo' # local IPC`, 'external-controller-pipe'), String.raw`\\.\pipe\verge-mihomo`);
});

test('explicit controller only accepts loopback endpoints', () => {
  assert.equal(discoverController({ controller: { url: 'http://127.0.0.1:9090', secret: crypto.randomUUID() } }).url, 'http://127.0.0.1:9090');
  assert.throws(() => discoverController({ controller: { url: 'http://192.0.2.10:9090' } }), /回环/);
  assert.throws(() => discoverController({ controller: { url: 'https://127.0.0.1.attacker.example' } }), /回环/);
});

test('Windows autodiscovery reads a single-quoted named pipe without rewriting it', { skip: process.platform !== 'win32' }, t => {
  const dir = temp(t);
  fs.writeFileSync(path.join(dir, 'clash-verge.yaml'), String.raw`external-controller-pipe: '\\.\pipe\fixture-mihomo'` + '\nsecret: fixture\n');
  assert.equal(discoverController({ clashDir: dir }).socketPath, String.raw`\\.\pipe\fixture-mihomo`);
});

test('subscription cache chooses the active account even if another matching cache is newer', t => {
  const dir = temp(t);
  fs.writeFileSync(path.join(dir, 'profiles.yaml'), 'current: active\nitems:\n' + profile({ uid: 'inactive', total: 9999, updated: 20 }) + profile({ uid: 'active', total: 3000, updated: 10 }));
  const p = readSubscription(dir);
  assert.equal(p.available, true);
  assert.equal(p.total, 3000);
  assert.equal(p.activeProfileMatches, true);
  assert.equal(p.updatedAt, 10000);
  assert.equal(JSON.stringify(p).includes('example_parameter=1'), false);
});

test('a cached different profile is explicitly marked unverified and missing quota stays unavailable', t => {
  const dir = temp(t);
  fs.writeFileSync(path.join(dir, 'profiles.yaml'), 'current: other\nitems:\n' + profile({ uid: 'cached' }));
  const p = readSubscription(dir);
  assert.equal(p.activeProfileMatches, false);
  assert.equal(p.available, false);
  assert.equal(p.total, undefined);
  assert.notEqual(p.error, '');
  fs.writeFileSync(path.join(dir, 'profiles.yaml'), 'current: active\nitems:\n' + profile({ uid: 'active', extra: false }));
  assert.equal(readSubscription(dir).available, false);
});

test('valid indented profile sequences still select the active subscription', t => {
  const dir = temp(t);
  const entry = profile({ uid: 'active', total: 4567 }).split('\n').map(line => line ? '  ' + line : line).join('\n');
  fs.writeFileSync(path.join(dir, 'profiles.yaml'), 'current: active\nitems:\n' + entry);
  assert.equal(readSubscription(dir).total, 4567);
});

test('a transiently omitted connection UUID cannot contribute its full lifetime twice', () => {
  const t = new Tracker();
  t.sample(snapshot(100, 100), 1000);
  t.sample(snapshot(110, 120, [connection('a', 10, 20)]), 2000);
  t.sample(snapshot(110, 120), 3000);
  t.sample(snapshot(115, 127, [connection('a', 15, 27)]), 4000);
  const b = t.drain(4100);
  assert.equal(b.rows.reduce((n, r) => n + r.upload, 0), 15);
  assert.equal(b.rows.reduce((n, r) => n + r.download, 0), 27);
});
