/* Photoshop-only operations. No API credentials or network requests live here. */
const { app, core, imaging, action, constants } = require('photoshop');
const { storage } = require('uxp');
const raster = require('./raster');

const MAX_CAPTURE_SIDE = 4096;
const REQUEST_SIDE = 1024;
const SRGB = 'sRGB IEC61966-2.1';

function checkCancelled(context) {
  if (context.isCancelled) throw new Error('操作已取消。');
}

function findDocument(id) {
  for (let i = 0; i < app.documents.length; i += 1) {
    if (app.documents[i].id === id) return app.documents[i];
  }
  return null;
}

function assertSupportedDocument(doc) {
  if (!doc) throw new Error('请先在 Photoshop 打开一张图片。');
  if (doc.mode !== constants.DocumentMode.RGB ||
      (doc.bitsPerChannel !== constants.BitsPerChannelType.EIGHT &&
       doc.bitsPerChannel !== constants.BitsPerChannelType.SIXTEEN)) {
    throw new Error('第一版支持 RGB 8 位或 16 位文档。请在副本中转换颜色模式后重试。');
  }
}

function unwrapData(value) {
  return value && value.data ? value.data : value;
}

function copyBounds(bounds) {
  return { left: Number(bounds.left), top: Number(bounds.top),
    right: Number(bounds.right), bottom: Number(bounds.bottom) };
}

function validateBounds(bounds) {
  return bounds && ['left', 'top', 'right', 'bottom'].every(k => Number.isFinite(bounds[k])) &&
    bounds.right > bounds.left && bounds.bottom > bounds.top;
}

function validateSnapshot(snapshot) {
  if (!snapshot || !validateBounds(snapshot.bounds)) throw new Error('选区快照已失效，请重新读取选区。');
  const side = snapshot.bounds.right - snapshot.bounds.left;
  if (!Number.isInteger(side) || side < 1 || side > MAX_CAPTURE_SIDE ||
      snapshot.bounds.bottom - snapshot.bounds.top !== side ||
      !snapshot.selectionData || snapshot.selectionData.length !== side * side) {
    throw new Error('选区快照尺寸无效，请重新读取选区。');
  }
  return side;
}

function validateTarget(snapshot) {
  const doc = findDocument(snapshot.documentID);
  if (!doc) throw new Error('生成时的原文档已关闭，请重新读取选区并生成。');
  assertSupportedDocument(doc);
  if (doc.width !== snapshot.documentWidth || doc.height !== snapshot.documentHeight) {
    throw new Error('原文档的画布尺寸已改变。为避免错位，请重新读取选区并生成。');
  }
  return doc;
}

async function readGray(imageData) {
  if (imageData.components !== 1) throw new Error('Photoshop 返回了不支持的选区数据。');
  const values = await imageData.getData({ chunky: true });
  if (imageData.componentSize === 8) return new Uint8Array(values);
  const denominator = imageData.componentSize === 16 ? 32768 : 1;
  const gray = new Uint8Array(values.length);
  for (let i = 0; i < gray.length; i += 1) {
    gray[i] = Math.max(0, Math.min(255, Math.round(values[i] * 255 / denominator)));
  }
  return gray;
}

function toRGBA(data, components) {
  if (components === 4) return new Uint8Array(data);
  if (components !== 3) throw new Error('Photoshop 返回了不支持的颜色数据。');
  const rgba = new Uint8Array(data.length / 3 * 4);
  for (let p = 0, q = 0; p < data.length; p += 3, q += 4) {
    rgba[q] = data[p]; rgba[q + 1] = data[p + 1]; rgba[q + 2] = data[p + 2]; rgba[q + 3] = 255;
  }
  return rgba;
}

function release(imageData) {
  if (imageData) imageData.dispose();
}

async function capture(paddingPercent = 25) {
  return core.executeAsModal(async context => {
    const doc = app.documents.length ? app.activeDocument : null;
    assertSupportedDocument(doc);
    const selection = doc.selection.bounds;
    if (!selection) throw new Error('请先用套索或选框工具选中需要修改的区域。');
    const selectionBounds = copyBounds(selection);
    if (!validateBounds(selectionBounds)) throw new Error('当前选区无效，请重新选择。');
    // An out-of-canvas selection cannot be restored without resizing the source canvas.
    if (selectionBounds.left < 0 || selectionBounds.top < 0 ||
        selectionBounds.right > doc.width || selectionBounds.bottom > doc.height) {
      throw new Error('当前选区超出画布。第一版请在现有画布内选择要修改的区域。');
    }
    const bounds = raster.planCapture(selectionBounds, doc.width, doc.height, paddingPercent);
    const side = bounds.right - bounds.left;
    if (!Number.isInteger(side) || side > MAX_CAPTURE_SIDE || side < 1) {
      throw new Error('选区加周围参考区域不能超过 4096 像素，请缩小选区或参考范围。');
    }
    let pixels;
    let selected;
    try {
      checkCancelled(context);
      // No targetSize: avoids cache-pyramid coordinates and keeps original mask precision.
      pixels = await imaging.getPixels({ documentID: doc.id, sourceBounds: bounds.clip,
        colorSpace: 'RGB', colorProfile: SRGB, componentSize: 8, applyAlpha: false });
      selected = await imaging.getSelection({ documentID: doc.id, sourceBounds: bounds.clip });
      if (!pixels.imageData || !selected.imageData) throw new Error('无法读取当前图像或选区。');
      if ((pixels.level || 0) !== 0) throw new Error('Photoshop 返回了缩小的缓存图像，请重试。');
      const rgb = await pixels.imageData.getData({ chunky: true });
      const rgba = toRGBA(rgb, pixels.imageData.components);
      const padded = raster.padRaster(rgba, pixels.imageData.width, pixels.imageData.height,
        4, pixels.sourceBounds, bounds);
      const gray = await readGray(selected.imageData);
      const paddedSelection = raster.padRaster(gray, selected.imageData.width, selected.imageData.height,
        1, selected.sourceBounds, bounds);
      const selectionData = new Uint8Array(paddedSelection.data);
      if (!selectionData.some(value => value > 0)) throw new Error('当前选区内没有可编辑的像素。');
      const image = unwrapData(raster.resizeRGBA(padded.data, side, side, REQUEST_SIDE, REQUEST_SIDE));
      const smallGray = unwrapData(raster.resizeGray(selectionData, side, side, REQUEST_SIDE, REQUEST_SIDE));
      if (!smallGray.some(value => value > 0)) {
        throw new Error('选区过细，缩小后已没有可编辑区域。请适当扩大选区或减少周边参考范围。');
      }
      const editMask = new Uint8Array(REQUEST_SIDE * REQUEST_SIDE * 4);
      for (let p = 0, q = 0; p < smallGray.length; p += 1, q += 4) {
        editMask[q] = 255; editMask[q + 1] = 255; editMask[q + 2] = 255;
        editMask[q + 3] = 255 - smallGray[p]; // transparent = edit, opaque = keep
      }
      checkCancelled(context);
      return {
        documentID: doc.id, documentName: doc.name,
        documentWidth: doc.width, documentHeight: doc.height,
        bounds, selectionBounds, selectionData,
        imageBytes: raster.encodePNG(image, REQUEST_SIDE, REQUEST_SIDE),
        maskBytes: raster.encodePNG(editMask, REQUEST_SIDE, REQUEST_SIDE)
      };
    } finally {
      release(pixels && pixels.imageData);
      release(selected && selected.imageData);
    }
  }, { commandName: '读取生成式填充选区' });
}

async function batchPlay(commands) {
  const results = await action.batchPlay(commands, {});
  const error = results.find(result => result && result._obj === 'error');
  if (error) throw new Error(error.message || 'Photoshop 无法创建图层蒙版。');
  return results;
}

async function apply(snapshot, bytes, prompt) {
  const side = validateSnapshot(snapshot);
  validateTarget(snapshot); // reject stale jobs before writing temporary files
  if (!(bytes instanceof Uint8Array) || bytes.length === 0) throw new Error('没有可以应用的生成图片。');
  const tempFolder = await storage.localFileSystem.getTemporaryFolder();
  const isWebP = bytes.length >= 12 && bytes[0] === 82 && bytes[1] === 73 && bytes[2] === 70 && bytes[3] === 70 &&
    bytes[8] === 87 && bytes[9] === 69 && bytes[10] === 66 && bytes[11] === 80;
  const extension = bytes[0] === 0xff && bytes[1] === 0xd8 ? 'jpg' : isWebP ? 'webp' : 'png';
  const file = await tempFolder.createFile(`selection-ai-${Date.now()}-${Math.random().toString(16).slice(2)}.${extension}`, { overwrite: false });
  try {
    // Write the exact view, not unrelated bytes from a larger backing buffer.
    await file.write(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength), { format: storage.formats.binary });
    return await core.executeAsModal(async context => {
      const doc = validateTarget(snapshot); // re-check after queued modal acquisition
      let temporaryDoc;
      let temporaryDocID;
      let readResult;
      let layerPixels;
      let maskPixels;
      let suspension;
      try {
        checkCancelled(context);
        temporaryDoc = await app.open(file);
        temporaryDocID = temporaryDoc.id;
        await context.hostControl.registerAutoCloseDocument(temporaryDocID);
        if (temporaryDoc.width < 1 || temporaryDoc.height < 1 ||
            Math.abs(temporaryDoc.width / temporaryDoc.height - 1) > 0.02) {
          throw new Error('中转站返回的图片不是方形，无法准确对齐选区。请将输出尺寸设为 1024×1024。');
        }
        await temporaryDoc.resizeImage(side, side);
        readResult = await imaging.getPixels({ documentID: temporaryDoc.id,
          sourceBounds: { left: 0, top: 0, right: side, bottom: side },
          colorSpace: 'RGB', colorProfile: SRGB, componentSize: 8, applyAlpha: false });
        if ((readResult.level || 0) !== 0 || !readResult.imageData) throw new Error('无法完整读取生成图片。');
        const raw = await readResult.imageData.getData({ chunky: true });
        const rgba = toRGBA(raw, readResult.imageData.components);
        const padded = raster.padRaster(rgba, readResult.imageData.width, readResult.imageData.height,
          4, readResult.sourceBounds, { left: 0, top: 0, right: side, bottom: side });
        layerPixels = await imaging.createImageDataFromBuffer(padded.data,
          { width: side, height: side, components: 4, colorSpace: 'RGB', colorProfile: SRGB });
        maskPixels = await imaging.createImageDataFromBuffer(snapshot.selectionData,
          { width: side, height: side, components: 1, colorSpace: 'Grayscale', colorProfile: 'Gray Gamma 2.2' });
        checkCancelled(context);
        app.activeDocument = doc;
        suspension = await context.hostControl.suspendHistory({ documentID: doc.id, name: 'AI 选区填充' });
        const label = String(prompt || '生成式填充').replace(/[\r\n]+/g, ' ').slice(0, 80);
        const layer = await doc.createPixelLayer({ name: `AI · ${label}` });
        // A layer created while a hidden/nested group is selected must be visible at the root.
        const topLayer = doc.layers[0];
        if (topLayer && topLayer.id !== layer.id) {
          await layer.move(topLayer, constants.ElementPlacement.PLACEBEFORE);
        }
        layer.visible = true;
        await imaging.putPixels({ documentID: doc.id, layerID: layer.id, imageData: layerPixels,
          replace: true, targetBounds: { left: snapshot.bounds.left, top: snapshot.bounds.top } });
        await batchPlay([
          { _obj: 'select', _target: [{ _ref: 'layer', _id: layer.id }], makeVisible: false,
            _options: { dialogOptions: 'dontDisplay' } },
          { _obj: 'make', new: { _class: 'channel' },
            at: { _ref: 'channel', _enum: 'channel', _value: 'mask' },
            using: { _enum: 'userMaskEnabled', _value: 'hideAll' },
            _options: { dialogOptions: 'dontDisplay' } }
        ]);
        // Begin with a full black mask; a partial replace must never expose pixels outside the snapshot.
        await imaging.putLayerMask({ documentID: doc.id, layerID: layer.id, imageData: maskPixels,
          replace: false, targetBounds: { left: snapshot.bounds.left, top: snapshot.bounds.top } });
        checkCancelled(context);
        await context.hostControl.resumeHistory(suspension, true);
        suspension = null;
        return layer.id;
      } catch (error) {
        // Leaving a suspension outstanding on cancellation rolls it back automatically.
        if (suspension && !context.isCancelled) {
          await context.hostControl.resumeHistory(suspension, false);
          suspension = null;
        }
        throw error;
      } finally {
        release(readResult && readResult.imageData);
        release(layerPixels);
        release(maskPixels);
        if (temporaryDoc && !context.isCancelled) {
          try {
            await temporaryDoc.closeWithoutSaving();
            await context.hostControl.unregisterAutoCloseDocument(temporaryDocID);
          } catch (_) { /* Auto-close registration remains as the cleanup fallback. */ }
        }
        if (!context.isCancelled && findDocument(snapshot.documentID)) app.activeDocument = doc;
      }
    }, { commandName: '应用 AI 选区填充' });
  } finally {
    try { await file.delete(); } catch (_) { /* UXP also owns and cleans its temporary folder. */ }
  }
}

module.exports = { capture, apply };
