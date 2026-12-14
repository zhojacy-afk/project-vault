const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const raster = require('../plugin/raster');

function fixture(options = {}) {
  const calls = [];
  const constants = { DocumentMode: { RGB: 'RGBColorMode' }, BitsPerChannelType: { EIGHT: 8, SIXTEEN: 16 }, ElementPlacement: { PLACEBEFORE: 'placeBefore' } };
  const target = {
    id: 7, name: 'original.psd', width: 100, height: 80, mode: 'RGBColorMode', bitsPerChannel: 8,
    selection: { bounds: { left: 10, top: 10, right: 12, bottom: 12 } },
    layers: [{ id: 11, name: 'source' }],
    async createPixelLayer(settings) {
      const layer = { id: 99, ...settings, async move(relative, placement) { calls.push(['move', relative.id, placement]); } };
      this.layers.push(layer); calls.push(['create', settings]); return layer;
    }
  };
  const unrelated = { id: 8, name: 'unrelated.psd', width: 5, height: 5 };
  const app = { documents: [target, unrelated], activeDocument: options.otherActive ? unrelated : target };
  let nextPixels;
  const imageData = (data, width, height, components, componentSize = 8) => ({
    width, height, components, componentSize,
    async getData() { return data; },
    dispose() { calls.push(['dispose']); }
  });
  const hostControl = {
    async registerAutoCloseDocument(id) { calls.push(['register', id]); },
    async unregisterAutoCloseDocument(id) { calls.push(['unregister', id]); },
    async suspendHistory({ documentID }) { calls.push(['suspend', documentID]); return { documentID }; },
    async resumeHistory(id, commit) {
      calls.push(['resume', id.documentID, commit]);
      if (!commit) target.layers = target.layers.filter(layer => layer.id !== 99);
    }
  };
  const core = { async executeAsModal(callback) {
    if (options.beforeModal) options.beforeModal(target, app);
    return callback({ hostControl, isCancelled: false });
  } };
  app.open = async () => {
    calls.push(['open']);
    const temp = { id: 20, width: options.resultWidth || 4, height: options.resultHeight || 4,
      async resizeImage(w, h) { calls.push(['resize', w, h]); this.width = w; this.height = h; },
      async closeWithoutSaving() { calls.push(['close']); app.documents = app.documents.filter(doc => doc.id !== this.id); }
    };
    app.documents.push(temp); app.activeDocument = temp; return temp;
  };
  const imaging = {
    async getPixels(settings) {
      calls.push(['getPixels', settings]);
      if (nextPixels) return nextPixels;
      const b = settings.sourceBounds;
      const w = b.right - b.left, h = b.bottom - b.top;
      return { sourceBounds: b, level: 0, imageData: imageData(new Uint8Array(w * h * 4).fill(200), w, h, 4) };
    },
    async getSelection(settings) {
      calls.push(['getSelection', settings]);
      // Intentionally trimmed by the host: the capture must preserve the actual offset.
      return { sourceBounds: { left: 10, top: 10, right: 12, bottom: 12 },
        imageData: imageData(new Uint8Array([0, 64, 128, 255]), 2, 2, 1) };
    },
    async createImageDataFromBuffer(data, settings) { calls.push(['createImageData', settings, data]); return imageData(data, settings.width, settings.height, settings.components); },
    async putPixels(settings) { calls.push(['putPixels', settings]); },
    async putLayerMask(settings) {
      calls.push(['putLayerMask', settings]);
      if (options.failMask) throw new Error('mask failed');
    }
  };
  const action = { async batchPlay(commands) { calls.push(['batchPlay', commands]); return commands.map(() => ({})); } };
  const file = { async write(bytes) { calls.push(['write', bytes.byteLength]); }, async delete() { calls.push(['deleteFile']); } };
  const storage = { formats: { binary: 'binary' }, localFileSystem: {
    async getTemporaryFolder() { calls.push(['tempFolder']); return { async createFile(name) { calls.push(['createFile', name]); return file; } }; }
  } };
  const sandbox = { module: { exports: {} }, Uint8Array, Uint16Array, ArrayBuffer,
    require(name) {
      if (name === 'photoshop') return { app, constants, core, imaging, action };
      if (name === 'uxp') return { storage };
      if (name === './raster') return options.raster || raster;
      throw new Error(`unexpected module ${name}`);
    }
  };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '../plugin/host.js'), 'utf8'), sandbox);
  const snapshot = { documentID: 7, documentName: target.name, documentWidth: 100, documentHeight: 80,
    bounds: { left: 8, top: 8, right: 12, bottom: 12, side: 4 }, selectionData: new Uint8Array(16).fill(255) };
  return { host: sandbox.module.exports, target, app, calls, snapshot,
    setPixels(value) { nextPixels = value; }, imageData };
}

test('capture keeps trimmed selection coordinates and antialiased gray values', async () => {
  const f = fixture();
  const snapshot = await f.host.capture(50); // 2px selection + 1px padding each side
  assert.equal(snapshot.bounds.side, 4);
  assert.deepEqual(Array.from(snapshot.selectionData), [0, 0, 0, 0, 0, 0, 64, 0, 0, 128, 255, 0, 0, 0, 0, 0]);
  const pixelOptions = f.calls.find(call => call[0] === 'getPixels')[1];
  assert.equal(pixelOptions.documentID, 7);
  assert.equal(pixelOptions.componentSize, 8);
  assert.equal(pixelOptions.colorProfile, 'sRGB IEC61966-2.1');
  assert.equal(pixelOptions.targetSize, undefined);
  assert.equal(f.target.layers.length, 1);
  assert.equal(f.calls.filter(call => call[0] === 'suspend').length, 0);
});

test('no selection and unsupported color mode reject without reading pixels', async () => {
  const f = fixture(); f.target.selection.bounds = null;
  await assert.rejects(f.host.capture(), /先用套索/);
  f.target.mode = 'CMYKColorMode';
  await assert.rejects(f.host.capture(), /RGB 8 位/);
  assert.equal(f.calls.some(call => call[0] === 'getPixels'), false);
});

test('selection that disappears at request resolution is rejected before generation', async () => {
  const f = fixture({ raster: { ...raster, resizeGray(data, w, h, tw, th) { return new Uint8Array(tw * th); } } });
  await assert.rejects(f.host.capture(), /选区过细/);
  assert.equal(f.calls.some(call => call[0] === 'create'), false);
});

test('closed source document rejects before creating any temporary file', async () => {
  const f = fixture(); f.app.documents = [];
  await assert.rejects(f.host.apply(f.snapshot, new Uint8Array([137, 80]), 'test'), /已关闭/);
  assert.equal(f.calls.length, 0);
});

test('canvas resize before modal acquisition rejects without opening or changing documents', async () => {
  const f = fixture({ beforeModal(target) { target.width = 101; } });
  await assert.rejects(f.host.apply(f.snapshot, new Uint8Array([137, 80]), 'test'), /画布尺寸已改变/);
  assert.equal(f.calls.some(call => call[0] === 'open' || call[0] === 'create'), false);
  assert.equal(f.calls.some(call => call[0] === 'deleteFile'), true);
});

test('result applies to captured document by ID, with full black mask and a single undo', async () => {
  const f = fixture({ otherActive: true });
  const id = await f.host.apply(f.snapshot, new Uint8Array([137, 80, 78, 71]), '一棵树');
  assert.equal(id, 99);
  assert.equal(f.app.activeDocument.id, 7);
  assert.equal(f.target.layers[0].name, 'source');
  assert.deepEqual(f.calls.find(call => call[0] === 'move'), ['move', 11, 'placeBefore']);
  const put = f.calls.find(call => call[0] === 'putPixels')[1];
  assert.equal(put.documentID, 7);
  assert.equal(put.targetBounds.left, 8);
  assert.equal(put.targetBounds.top, 8);
  const batch = f.calls.find(call => call[0] === 'batchPlay')[1];
  assert.equal(batch[1].using._value, 'hideAll');
  const mask = f.calls.find(call => call[0] === 'putLayerMask')[1];
  assert.equal(mask.replace, false);
  assert.equal(mask.documentID, 7);
  assert.deepEqual(f.calls.filter(call => call[0] === 'resume'), [['resume', 7, true]]);
  assert.equal(f.calls.some(call => call[0] === 'close'), true);
  assert.equal(f.calls.some(call => call[0] === 'deleteFile'), true);
});

test('non-square result rejects before new layer, and closes its temporary document', async () => {
  const f = fixture({ resultWidth: 8, resultHeight: 4 });
  await assert.rejects(f.host.apply(f.snapshot, new Uint8Array([137, 80]), 'test'), /不是方形/);
  assert.equal(f.calls.some(call => call[0] === 'create'), false);
  assert.equal(f.calls.some(call => call[0] === 'close'), true);
  assert.equal(f.target.layers.length, 1);
});

test('mask write failure rolls back the new layer, restores focus, and deletes temp file', async () => {
  const f = fixture({ failMask: true });
  await assert.rejects(f.host.apply(f.snapshot, new Uint8Array([137, 80]), 'test'), /mask failed/);
  assert.equal(f.target.layers.length, 1);
  assert.equal(f.app.activeDocument.id, 7);
  assert.deepEqual(f.calls.filter(call => call[0] === 'resume'), [['resume', 7, false]]);
  assert.equal(f.calls.some(call => call[0] === 'deleteFile'), true);
});

test('WebP response keeps its real extension for Photoshop decoding', async () => {
  const f = fixture();
  const bytes = new Uint8Array([82, 73, 70, 70, 8, 0, 0, 0, 87, 69, 66, 80]);
  await f.host.apply(f.snapshot, bytes, 'test');
  assert.match(f.calls.find(call => call[0] === 'createFile')[1], /\.webp$/);
});
