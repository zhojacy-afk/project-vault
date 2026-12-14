#target photoshop

// Photoshop: 文件 > 脚本 > 浏览，选择本脚本。
// 处理所选文件夹第一层；保留原尺寸，保留可见透明区域。
// 不覆盖已有文件，不保存对源文件的更改；已打开的源文件会跳过。
(function () {
    var source = Folder.selectDialog("选择要转 PNG 的文件夹（PSD、PSB、JPG、TIFF、BMP、PNG）");
    if (!source) return;
    var files = source.getFiles(function (f) {
        return f instanceof File && /\.(psd|psb|jpg|jpeg|tif|tiff|bmp|png)$/i.test(f.name);
    });
    if (!files.length) { alert("此文件夹中没有支持的图片文件。"); return; }
    var output = new Folder(source.fsName + "/PNG导出");
    if (!output.exists && !output.create()) { alert("无法创建 PNG导出 文件夹。"); return; }

    function label(file) {
        try { return decodeURI(file.name); } catch (e) { return file.name; }
    }
    function uniqueFile(base, extension) {
        var candidate = new File(output.fsName + "/" + base + extension);
        var n = 2;
        while (candidate.exists) {
            candidate = new File(output.fsName + "/" + base + "_" + n + extension);
            n++;
        }
        return candidate;
    }
    function isOpen(file) {
        for (var j = 0; j < app.documents.length; j++) {
            try {
                if (app.documents[j].fullName.fsName.toLowerCase() === file.fsName.toLowerCase()) return true;
            } catch (e) {}
        }
        return false;
    }

    var oldDialogs = app.displayDialogs;
    var previous = app.documents.length ? app.activeDocument : null;
    var success = 0;
    var messages = [];
    try {
        app.displayDialogs = DialogModes.NO;
        for (var i = 0; i < files.length; i++) {
            var file = files[i];
            var doc = null;
            if (isOpen(file)) {
                messages.push("跳过（已在 Photoshop 打开，请关闭后重试）：" + label(file));
                continue;
            }
            try {
                doc = app.open(file);
                // 为避免擅自改变颜色或位深，不自动转换不受 PNG 支持的模式。
                if (doc.mode !== DocumentMode.RGB && doc.mode !== DocumentMode.GRAYSCALE && doc.mode !== DocumentMode.INDEXEDCOLOR) {
                    throw new Error("颜色模式不支持直接导出，请在副本中转换为 RGB 后重试");
                }
                if (doc.bitsPerChannel === BitsPerChannelType.THIRTYTWO) {
                    throw new Error("32 位图片需在副本中转换为 8 或 16 位后重试");
                }
                var destination = uniqueFile(label(file).replace(/\.[^.]+$/, ""), ".png");
                var options = new PNGSaveOptions();
                options.interlaced = false;
                doc.saveAs(destination, options, true, Extension.LOWERCASE);
                success++;
                messages.push("成功：" + label(file) + " -> " + label(destination));
            } catch (e) {
                messages.push("失败：" + label(file) + " — " + e.message);
            } finally {
                if (doc) doc.close(SaveOptions.DONOTSAVECHANGES);
            }
        }
    } finally {
        app.displayDialogs = oldDialogs;
        if (previous) { try { app.activeDocument = previous; } catch (e) {} }
    }
    var log = uniqueFile("转换记录", ".txt");
    log.encoding = "UTF8";
    var logSaved = log.open("w");
    if (logSaved) { log.write(messages.join("\r\n")); log.close(); }
    alert("完成：" + success + "/" + files.length + " 张。\n输出：" + output.fsName +
        (logSaved ? "\n跳过或失败原因见转换记录.txt。" : "\n" + messages.join("\n")));
})();
