#target photoshop
app.bringToFront();

(function () {
    if (!app.documents.length) { alert("请先在 Photoshop 中打开要分析的 PSD。"); return; }

    var doc = app.activeDocument;
    var oldDialogs = app.displayDialogs;
    var parent = Folder.selectDialog("选择本地分析目录，结果含图层文字和链接信息");
    if (!parent) return;
    var thumbnails = confirm("是否另外导出合成预览和最多 200 个图层缩略图？大型文档可选取消，仅导出 JSON 和 CSV。");
    app.displayDialogs = DialogModes.NO;
    try {

    function safe(v, fallback) { try { return v; } catch (e) { return fallback; } }
    function esc(s) { return String(s == null ? "" : s).replace(/\\/g,"\\\\").replace(/\"/g,'\\\"').replace(/\r/g,"\\r").replace(/\n/g,"\\n").replace(/\t/g,"\\t"); }
    function json(v, indent) {
        indent = indent || "";
        if (v === null) return "null";
        if (typeof v === "string") return '"' + esc(v) + '"';
        if (typeof v === "number" || typeof v === "boolean") return String(v);
        var i, out = [];
        if (v instanceof Array) {
            for (i=0; i<v.length; i++) out.push(indent + "  " + json(v[i], indent + "  "));
            return "[\n" + out.join(",\n") + "\n" + indent + "]";
        }
        for (i in v) if (v.hasOwnProperty(i)) out.push(indent + "  \"" + esc(i) + "\": " + json(v[i], indent + "  "));
        return "{\n" + out.join(",\n") + "\n" + indent + "}";
    }
    function writeText(file, text, bom) {
        file.encoding = "UTF8"; if (!file.open("w")) throw Error("无法写入 " + file.fsName);
        if (bom) file.write("\uFEFF");
        try { if (!file.write(text)) throw Error("写入失败 " + file.fsName); } finally { file.close(); }
    }
    function csv(v) { return '"' + String(v == null ? "" : v).replace(/"/g,'""').replace(/\r?\n/g," ") + '"'; }
    // Photoshop ExtendScript 是旧版 JavaScript，不能依赖 Array.map。
    function csvRow(values) {
        var parts=[];
        for(var ci=0;ci<values.length;ci++) parts.push(csv(values[ci]));
        return parts.join(",");
    }
    function px(v) { try { return Math.round(v.as("px") * 100) / 100; } catch(e) { return null; } }
    function getId(layer) { try { return layer.id; } catch(e) { return null; } }
    function layerKind(layer) {
        if (layer.typename === "LayerSet") return "group";
        try {
            var k = layer.kind;
            if (k === LayerKind.TEXT) return "text";
            if (k === LayerKind.SMARTOBJECT) return "smart_object";
            if (k === LayerKind.SOLIDFILL) return "solid_fill";
            if (k === LayerKind.GRADIENTFILL) return "gradient_fill";
            if (k === LayerKind.PATTERNFILL) return "pattern_fill";
            if (k === LayerKind.NORMAL) return "pixel_or_normal";
            return "adjustment_or_special:" + k;
        } catch(e) { return "unknown"; }
    }
    function smartInfo(layer) {
        var o = null;
        try {
            if (layer.kind !== LayerKind.SMARTOBJECT) return null;
            o = {linked:null, link:null};
            var ref = new ActionReference();
            ref.putIdentifier(charIDToTypeID("Lyr "), layer.id);
            var d = executeActionGet(ref), key = stringIDToTypeID("smartObject");
            if (d.hasKey(key)) {
                var so = d.getObjectValue(key);
                var lk = stringIDToTypeID("linked");
                if (so.hasKey(lk)) o.linked = so.getBoolean(lk);
                var fp = stringIDToTypeID("link");
                if (so.hasKey(fp)) { try { o.link = so.getPath(fp).fsName; } catch(ignore) {} }
            }
        } catch(e) { o = {error:String(e)}; }
        return o;
    }
    function textInfo(layer) {
        try {
            if (layer.kind !== LayerKind.TEXT) return null;
            return {content:layer.textItem.contents, font:safe(layer.textItem.font,""), size_px:px(layer.textItem.size), color:safe(layer.textItem.color.rgb.hexValue,"")};
        } catch(e) { return {error:String(e)}; }
    }
    function adjustmentInfo(layer) {
        try {
            if (layer.typename !== "ArtLayer") return null;
            if (layer.kind === LayerKind.NORMAL || layer.kind === LayerKind.TEXT || layer.kind === LayerKind.SMARTOBJECT) return null;
            return {photoshop_kind:String(layer.kind)};
        } catch(e) { return null; }
    }

    var flat = [], thumbCandidates = [];
    function scan(container, parentPath, parentVisible, depth) {
        var nodes = [], layers = container.layers;
        for (var i=0; i<layers.length; i++) {
            var L = layers[i], path = parentPath ? parentPath + "/" + L.name : L.name;
            var b = null, w = 0, h = 0;
            try { b=[px(L.bounds[0]),px(L.bounds[1]),px(L.bounds[2]),px(L.bounds[3])]; w=Math.max(0,b[2]-b[0]); h=Math.max(0,b[3]-b[1]); } catch(e) {}
            var effectiveVisible = parentVisible && safe(L.visible,false);
            var n = {
                index:i, layer_id:getId(L), name:L.name, path:path, depth:depth,
                node_type:L.typename, kind:layerKind(L), visible:safe(L.visible,false),
                effective_visible:effectiveVisible, opacity:safe(L.opacity,null), blend_mode:String(safe(L.blendMode,"")),
                bounds_px:b, width_px:w, height_px:h, area_px:Math.round(w*h),
                text:textInfo(L), smart_object:smartInfo(L), adjustment:adjustmentInfo(L), children:[]
            };
            flat.push(n); nodes.push(n);
            if (effectiveVisible && w >= 16 && h >= 16 && n.kind.indexOf("adjustment") !== 0 && n.kind !== "group") thumbCandidates.push({layer:L,node:n});
            if (L.typename === "LayerSet") n.children = scan(L, path, effectiveVisible, depth+1);
        }
        return nodes;
    }

    var tree;
    try { tree = scan(doc, "", true, 0); }
    catch (fatal) { app.displayDialogs=oldDialogs; alert("读取图层失败：" + fatal); return; }

    var base = doc.name.replace(/\.[^.]+$/, "") + "_PSD_图层分析包";
    var out = new Folder(parent + "/" + base), seq = 1;
    while (out.exists) out = new Folder(parent + "/" + base + "_" + seq++);
    if (!out.create()) throw Error("无法创建分析目录");
    var thumbs = new Folder(out + "/thumbnails");
    if (thumbnails && !thumbs.create()) throw Error("无法创建预览目录");

    var meta = {schema_version:"1.0", generated_at:(new Date()).toUTCString(), source_name:doc.name,
        document:{width_px:px(doc.width),height_px:px(doc.height),resolution:doc.resolution,color_mode:String(doc.mode),bits_per_channel:String(doc.bitsPerChannel),layer_count:flat.length}, layers:tree};
    writeText(new File(out + "/layer_tree.json"), json(meta), false);

    var rows=["layer_id,path,depth,node_type,kind,visible,effective_visible,opacity,bounds_left,bounds_top,bounds_right,bounds_bottom,width_px,height_px,text_content,smart_object_link,new_name,category,action,master_id"];
    for (var r=0;r<flat.length;r++) {
        var x=flat[r], bb=x.bounds_px||["","","",""], tx=x.text?x.text.content:"", sl=x.smart_object?x.smart_object.link:"";
        rows.push(csvRow([x.layer_id,x.path,x.depth,x.node_type,x.kind,x.visible,x.effective_visible,x.opacity,bb[0],bb[1],bb[2],bb[3],x.width_px,x.height_px,tx,sl,"","","",""]));
    }
    writeText(new File(out + "/layer_list.csv"), rows.join("\r\n"), true);

    var exported = 0;
    if (thumbnails) {
    // 整图预览：只操作副本。
    try {
        var preview = doc.duplicate();
        preview.flatten();
        var maxSide=2000, scale=Math.min(1,maxSide/Math.max(px(preview.width),px(preview.height)));
        if (scale<1) preview.resizeImage(UnitValue(Math.round(px(preview.width)*scale),"px"),UnitValue(Math.round(px(preview.height)*scale),"px"),null,ResampleMethod.BICUBICSHARPER);
        preview.bitsPerChannel=BitsPerChannelType.EIGHT;
        var jo=new JPEGSaveOptions(); jo.quality=8; preview.saveAs(new File(out+"/composite_preview.jpg"),jo,true,Extension.LOWERCASE);
    } catch(ePreview) { $.writeln(ePreview); }
    finally {
        if (preview) try { preview.close(SaveOptions.DONOTSAVECHANGES); } catch (e) {}
        app.activeDocument=doc;
    }

    // 最多导出 200 个可见、非空的主要图层；优先面积较大者。
    thumbCandidates.sort(function(a,b){return b.node.area_px-a.node.area_px;});
    var limit=Math.min(200,thumbCandidates.length);
    for (var t=0;t<limit;t++) {
        var td = null;
        try {
            var src=thumbCandidates[t].layer, bn=src.bounds, tw=Math.max(1,px(bn[2])-px(bn[0])), th=Math.max(1,px(bn[3])-px(bn[1]));
            td=app.documents.add(UnitValue(tw,"px"),UnitValue(th,"px"),72,"thumb",NewDocumentMode.RGB,DocumentFill.TRANSPARENT);
            app.activeDocument=doc; var cp=src.duplicate(td,ElementPlacement.PLACEATBEGINNING); app.activeDocument=td;
            cp.translate(-px(cp.bounds[0]),-px(cp.bounds[1]));
            var ms=640, sc=Math.min(1,ms/Math.max(px(td.width),px(td.height)));
            if(sc<1) td.resizeImage(UnitValue(Math.round(px(td.width)*sc),"px"),UnitValue(Math.round(px(td.height)*sc),"px"),null,ResampleMethod.BICUBICSHARPER);
            var po=new PNGSaveOptions(), fn=("0000"+(t+1)).slice(-4)+"_id"+(thumbCandidates[t].node.layer_id==null?"na":thumbCandidates[t].node.layer_id)+".png";
            td.saveAs(new File(thumbs+"/"+fn),po,true,Extension.LOWERCASE); exported++;
        } catch(eThumb) { $.writeln(eThumb); }
        finally {
            if (td) try { td.close(SaveOptions.DONOTSAVECHANGES); } catch (e) {}
            app.activeDocument=doc;
        }
    }
    }
    alert("分析包已生成：\n"+out.fsName+"\n\n共读取 "+flat.length+" 个图层，导出 "+exported+" 张缩略图。");
    } catch(e) { alert("分析失败：" + e); }
    finally { app.displayDialogs=oldDialogs; app.activeDocument=doc; }
})();
