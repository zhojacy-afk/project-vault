(function () {
    function json(v) {
        if (v === null || typeof v === 'undefined') return 'null';
        if (typeof v === 'string') return '"' + v.replace(/[\\"\x00-\x1f]/g, function (c) {
            if (c === '\\') return '\\\\';
            if (c === '"') return '\\"';
            var h = c.charCodeAt(0).toString(16);
            return '\\u' + ('0000' + h).slice(-4);
        }) + '"';
        if (typeof v === 'number') return isFinite(v) ? String(v) : 'null';
        if (typeof v === 'boolean') return String(v);
        var a = [], k;
        if (v instanceof Array) {
            for (k = 0; k < v.length; k++) a.push(json(v[k]));
            return '[' + a.join(',') + ']';
        }
        for (k in v) if (v.hasOwnProperty(k)) a.push(json(k) + ':' + json(v[k]));
        return '{' + a.join(',') + '}';
    }
    function write(path, value) {
        var f = new File(path);
        if (f.exists) throw new Error('Inspection output already exists: ' + f.fsName);
        if (!f.parent.exists) throw new Error('Output folder does not exist');
        f.encoding = 'UTF8';
        if (!f.open('w')) throw new Error('Cannot write inspection: ' + f.error);
        f.write(json(value)); f.close();
    }
    function descriptor(layer) {
        var r = new ActionReference();
        r.putIdentifier(charIDToTypeID('Lyr '), layer.id);
        return executeActionGet(r);
    }
    function box(layer) {
        try {
            var b = layer.bounds;
            return [b[0].as('px'), b[1].as('px'), b[2].as('px'), b[3].as('px')];
        } catch (e) { return null; }
    }
    function artboardRect(d) {
        var key = stringIDToTypeID('artboard');
        if (!d.hasKey(key)) return null;
        var r = d.getObjectValue(key).getObjectValue(stringIDToTypeID('artboardRect'));
        return [r.getDouble(stringIDToTypeID('left')), r.getDouble(stringIDToTypeID('top')),
                r.getDouble(stringIDToTypeID('right')), r.getDouble(stringIDToTypeID('bottom'))];
    }
    var layerCount = 0;
    function inspect(layer, parentVisible, frame) {
        layerCount++;
        var o = { id: layer.id, name: layer.name, type: layer.typename, visible: layer.visible,
                  effectiveVisible: parentVisible && layer.visible, opacity: layer.opacity,
                  blendMode: String(layer.blendMode), bounds: box(layer) }, d, k, i;
        try { o.locked = layer.allLocked; } catch (e) {}
        if (layer.typename === 'LayerSet') {
            d = descriptor(layer);
            o.artboardRect = artboardRect(d);
            if (o.artboardRect) frame = o.artboardRect;
        } else {
            o.kind = String(layer.kind);
            try { o.clipped = layer.grouped; } catch (e) {}
            if (layer.kind === LayerKind.TEXT) {
                o.text = { content: layer.textItem.contents };
                try { o.text.sampleFont = layer.textItem.font; } catch (e) {}
                try { o.text.sampleSize = layer.textItem.size.as('pt'); } catch (e) {}
            }
            if (layer.kind === LayerKind.SMARTOBJECT) {
                d = descriptor(layer); o.smartObject = {};
                k = stringIDToTypeID('smartObjectMore');
                if (d.hasKey(k)) {
                    var more = d.getObjectValue(k), idKey = stringIDToTypeID('ID');
                    if (more.hasKey(idKey)) o.smartObject.sharedId = more.getString(idKey);
                }
                k = stringIDToTypeID('smartObject');
                if (d.hasKey(k)) {
                    var so = d.getObjectValue(k), linked = stringIDToTypeID('linked');
                    if (so.hasKey(linked)) o.smartObject.linked = so.getBoolean(linked);
                    try { o.smartObject.linkPath = so.getPath(stringIDToTypeID('link')).fsName; } catch (e) {}
                    try { o.smartObject.fileReference = so.getString(stringIDToTypeID('fileReference')); } catch (e) {}
                }
            }
        }
        if (frame && o.bounds) o.relativeBounds = [o.bounds[0]-frame[0], o.bounds[1]-frame[1], o.bounds[2]-frame[0], o.bounds[3]-frame[1]];
        if (layer.typename === 'LayerSet') {
            o.children = [];
            for (i = 0; i < layer.layers.length; i++) o.children.push(inspect(layer.layers[i], o.effectiveVisible, frame));
        }
        return o;
    }
    var config = typeof PSD_MASTER_INSPECT !== 'undefined' ? PSD_MASTER_INSPECT : null;
    var original = app.documents.length ? app.activeDocument : null;
    var units = app.preferences.rulerUnits, dialogs = app.displayDialogs;
    try {
        if (!config || !config.sourcePath || !config.outputPath) throw new Error('Set sourcePath and outputPath in PSD_MASTER_INSPECT');
        if (new File(config.outputPath).exists || new File(config.outputPath + '.error.json').exists) throw new Error('Use a fresh inspection output path');
        app.preferences.rulerUnits = Units.PIXELS; app.displayDialogs = DialogModes.NO;
        var target = new File(config.sourcePath).fsName.toLowerCase(), doc = null, i;
        for (i = 0; i < app.documents.length; i++) {
            try { if (app.documents[i].fullName.fsName.toLowerCase() === target) doc = app.documents[i]; } catch (e) {}
        }
        if (!doc) throw new Error('Specified document is not open in Photoshop');
        app.activeDocument = doc;
        var result = { ok: true, path: doc.fullName.fsName, documentId: doc.id, name: doc.name,
            savedBefore: doc.saved, width: doc.width.as('px'), height: doc.height.as('px'),
            resolution: doc.resolution, mode: String(doc.mode), bits: String(doc.bitsPerChannel), layers: [] };
        try { result.profile = doc.colorProfileName; } catch (e) { result.profile = null; }
        for (i = 0; i < doc.layers.length; i++) result.layers.push(inspect(doc.layers[i], true, null));
        result.layerCount = layerCount; result.savedAfter = doc.saved;
        write(config.outputPath, result);
    } catch (e) {
        if (config && config.outputPath && !new File(config.outputPath + '.error.json').exists) {
            try { write(config.outputPath + '.error.json', { ok: false, error: String(e), line: e.line }); } catch (ignored) {}
        }
        $.writeln('PSD inspection failed: ' + e);
    } finally {
        if (original) app.activeDocument = original;
        app.preferences.rulerUnits = units; app.displayDialogs = dialogs;
    }
})();
