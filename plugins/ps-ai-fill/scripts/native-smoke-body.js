/* Included in native-smoke.psjs. Never operates on a pre-existing document. */
const ps = nativeRequire('photoshop');
const uxp = nativeRequire('uxp');
const checks = [];
const report = { startedAt: new Date().toISOString(), photoshopVersion: ps.app.version, checks };
const originalIds = Array.from(ps.app.documents).map(doc => doc.id);
const originalActiveId = originalIds.length ? ps.app.activeDocument.id : null;
const ownedIds = [];
let testDoc;
function expect(condition, description) {
  checks.push({ description, pass: !!condition });
  if (!condition) throw new Error(description);
}
function equalBytes(a, b) {
  return a.length === b.length && a.every((value, index) => value === b[index]);
}
async function pixels(documentID, layerID) {
  const got = await ps.imaging.getPixels({ documentID, layerID, colorSpace: 'RGB', colorProfile: 'sRGB IEC61966-2.1', componentSize: 8,
    sourceBounds: { left: 0, top: 0, right: 100, bottom: 80 } });
  try { return new Uint8Array(await got.imageData.getData({ chunky: true })); }
  finally { got.imageData.dispose(); }
}
try {
  let sourceLayerID;
  const wantedMask = new Uint8Array(100 * 80);
  await ps.core.executeAsModal(async context => {
    testDoc = await ps.app.createDocument({ name: 'Selection AI - disposable native test', width: 100, height: 80, mode: 'RGBColorMode', fill: 'transparent' });
    ownedIds.push(testDoc.id);
    await uxp.script.executionContext.hostControl.registerAutoCloseDocument(testDoc.id);
    testDoc.bitsPerChannel = ps.constants.BitsPerChannelType.EIGHT;
    const layer = testDoc.layers[0] || await testDoc.createPixelLayer({ name: 'source-test' });
    sourceLayerID = layer.id;
    const source = new Uint8Array(100 * 80 * 4);
    for (let y = 0; y < 80; y++) for (let x = 0; x < 100; x++) {
      const p = (y * 100 + x) * 4;
      source[p] = x * 2; source[p + 1] = y * 3; source[p + 2] = 90; source[p + 3] = 255;
      const distance = Math.hypot(x - 35, y - 30);
      wantedMask[y * 100 + x] = distance <= 13 ? 255 : distance <= 14 ? 128 : 0;
    }
    const sourceData = await ps.imaging.createImageDataFromBuffer(source, { width: 100, height: 80, components: 4, colorSpace: 'RGB', colorProfile: 'sRGB IEC61966-2.1' });
    const selectionData = await ps.imaging.createImageDataFromBuffer(wantedMask, { width: 100, height: 80, components: 1, colorSpace: 'Grayscale', colorProfile: 'Gray Gamma 2.2' });
    try {
      await ps.imaging.putPixels({ documentID: testDoc.id, layerID: sourceLayerID, imageData: sourceData });
      await ps.imaging.putSelection({ documentID: testDoc.id, imageData: selectionData });
    } finally { sourceData.dispose(); selectionData.dispose(); }
  }, { commandName: 'Selection AI: prepare temporary smoke document' });
  const baseline = await pixels(testDoc.id, sourceLayerID);
  const beforeLayers = testDoc.layers.length;
  const snapshot = await hostModule.exports.capture(25);
  expect(snapshot.documentID === testDoc.id, 'capture uses only the disposable document');
  expect(snapshot.selectionData.some(value => value === 128), 'capture preserves antialiased selection pixels');
  const generated = new Uint8Array(64 * 64 * 4);
  for (let i = 0; i < generated.length; i += 4) { generated[i] = 230; generated[i + 1] = 40; generated[i + 2] = 30; generated[i + 3] = 255; }
  const bytes = rasterModule.exports.encodePNG(generated, 64, 64);
  const layerID = await hostModule.exports.apply(snapshot, bytes, 'native smoke, simulated response');
  expect(testDoc.layers.length === beforeLayers + 1, 'apply adds exactly one top-level layer');
  expect(testDoc.layers[0].id === layerID && !testDoc.layers[0].parent, 'generated layer is top-level and on top');
  expect(equalBytes(baseline, await pixels(testDoc.id, sourceLayerID)), 'source layer pixels remain identical');
  const mask = await ps.imaging.getLayerMask({ documentID: testDoc.id, layerID,
    sourceBounds: { left: 0, top: 0, right: 100, bottom: 80 } });
  try {
    const readMask = await mask.imageData.getData({ chunky: true });
    const padded = rasterModule.exports.padRaster(readMask, mask.imageData.width, mask.imageData.height, 1,
      mask.sourceBounds, { left: 0, top: 0, right: 100, bottom: 80 }).data;
    expect(equalBytes(padded, wantedMask), 'layer mask equals original irregular selection, including external black pixels');
  } finally { mask.imageData.dispose(); }
  await ps.core.executeAsModal(async () => {
    ps.app.activeDocument = testDoc;
    const r = await ps.action.batchPlay([{ _obj: 'undo', _options: { dialogOptions: 'dontDisplay' } }], {});
    if (r.some(item => item._obj === 'error')) throw new Error('Photoshop undo failed');
  }, { commandName: 'Selection AI: verify undo on disposable document' });
  expect(testDoc.layers.length === beforeLayers, 'one undo removes the complete generated layer and mask');
  expect(equalBytes(baseline, await pixels(testDoc.id, sourceLayerID)), 'undo preserves original source pixels');
  report.pass = true;
} catch (error) {
  report.pass = false;
  report.error = String(error && error.message || error);
  report.stack = error && error.stack || '';
} finally {
  await ps.core.executeAsModal(async () => {
    for (let i = ps.app.documents.length - 1; i >= 0; i--) {
      const doc = ps.app.documents[i];
      if (ownedIds.includes(doc.id) && !originalIds.includes(doc.id)) {
        const disposableID = doc.id;
        await doc.closeWithoutSaving();
        await uxp.script.executionContext.hostControl.unregisterAutoCloseDocument(disposableID);
      }
    }
    for (let i = 0; i < ps.app.documents.length; i++) {
      if (ps.app.documents[i].id === originalActiveId) ps.app.activeDocument = ps.app.documents[i];
    }
  }, { commandName: 'Selection AI: close disposable test document' });
  report.originalDocumentsStillOpen = originalIds.every(id => Array.from(ps.app.documents).some(doc => doc.id === id));
  report.finishedAt = new Date().toISOString();
  const serialized = JSON.stringify(report, null, 2);
  {
    const temp = await uxp.storage.localFileSystem.getTemporaryFolder();
    const output = await temp.createFile('selection-ai-native-smoke-result.json', { overwrite: true });
    await output.write(serialized);
    report.resultPath = output.nativePath;
  }
  if (typeof uxp.script.setResult === 'function') uxp.script.setResult(JSON.stringify(report));
  console.log(JSON.stringify(report));
}
