#target photoshop
// Apply a reviewed layer plan to a duplicate, keeping the original document intact.
(function () {
    if (!app.documents.length) { alert("请先打开分析时使用的 PSD/PSB。"); return; }
    var source=app.activeDocument, mapFile=File.openDialog("选择填好的 layer_list.csv", "CSV:*.csv");
    if (!mapFile) return;
    var folder=Folder.selectDialog("选择新母版的输出目录");
    if (!folder) return;
    function parseCSV(text) {
        text=text.replace(/^\uFEFF/,""); var rows=[], row=[], cell="", quoted=false;
        for(var i=0;i<text.length;i++) { var c=text.charAt(i), n=text.charAt(i+1);
            if(quoted && c==='"' && n==='"'){cell+='"';i++;}
            else if(c==='"'){quoted=!quoted;}
            else if(!quoted && c===','){row.push(cell);cell="";}
            else if(!quoted && (c==='\n'||c==='\r')){if(c==='\r'&&n==='\n')i++;row.push(cell);if(row.join("")!=="")rows.push(row);row=[];cell="";}
            else cell+=c;
        }
        if (quoted) throw Error("CSV 引号未闭合");
        row.push(cell); if(row.join("")!=="")rows.push(row); return rows;
    }

    function table(file, fields) {
        file.encoding="UTF8";
        if (!file.open("r")) throw Error("无法读取清单");
        var all;
        try { all=parseCSV(file.read()); } finally { file.close(); }
        if (all.length < 2) throw Error("清单为空");
        var index={}, result=[], i, j, key, row;
        for (i=0; i<all[0].length; i++) {
            key="$"+all[0][i];
            if (index[key] !== undefined) throw Error("重复的列名 " + all[0][i]);
            index[key]=i;
        }
        for (j=0; j<fields.length; j++)
            if (index["$"+fields[j]] === undefined) throw Error("缺少列 " + fields[j]);
        for (i=1; i<all.length; i++) {
            if (all[i].length !== all[0].length) throw Error("第 "+(i+1)+" 行列数不符");
            row={};
            for (j=0; j<fields.length; j++) row[fields[j]]=all[i][index["$"+fields[j]]];
            result.push(row);
        }
        return result;
    }
    function indexLayers(doc, result, prefix) {
        for (var i=0; i<doc.layers.length; i++) {
            var layer=doc.layers[i], path=prefix ? prefix+"/"+layer.name : layer.name;
            result.push({path:path, layer:layer});
            if (layer.typename === "LayerSet") indexLayers(layer,result,path);
        }
    }
    function csvPath(path) { return path.replace(/\r?\n/g," "); }
    function getPlan(rows, original) {
        var plan=[], ids={}, seen={}, i, key, row;
        for (i=0; i<original.length; i++) ids["$"+original[i].layer.id]=i;
        for (i=0; i<rows.length; i++) {
            row=rows[i];
            if (!(row.new_name || row.category || row.action || row.master_id)) continue;
            key="$"+row.layer_id;
            if (seen[key] || ids[key] === undefined || csvPath(original[ids[key]].path)!==row.path)
                throw Error("图层重复或与清单不符，请重新分析。ID " + row.layer_id);
            seen[key]=true;
            row.slot=ids[key];
            if (!/^(|archive|drop|share)$/.test(row.action)) throw Error("无法识别操作 " + row.action);
            if (row.master_id && row.action!=="share") throw Error("master_id 只适用于 share");
            if (row.action==="share") {
                row.master=ids["$"+row.master_id];
                if (row.master===undefined || row.master===row.slot ||
                    original[row.master].layer.typename!=="ArtLayer" ||
                    original[row.master].layer.kind!==LayerKind.SMARTOBJECT ||
                    original[row.slot].layer.typename!=="ArtLayer")
                    throw Error("共享源必须为另一智能对象，目标为普通图层或智能对象。ID " + row.layer_id);
            }
            plan.push(row);
        }
        if (!plan.length) throw Error("清单没有标记操作或新名称");
        for (i=0; i<plan.length; i++) {
            row=plan[i];
            for (var j=0; j<plan.length; j++) {
                if (!plan[j].action) continue;
                var prefix=plan[j].path+"/";
                if (row.path.indexOf(prefix)===0 || (row.master!==undefined &&
                    (row.master===plan[j].slot || csvPath(original[row.master].path).indexOf(prefix)===0)))
                    throw Error("分组、子层或共享源的操作冲突，请分批处理。ID " + row.layer_id);
            }
        }
        return plan;
    }
    function share(master, old, name) {
        var left=old.bounds[0].as("px"), top=old.bounds[1].as("px");
        var cp=master.duplicate(old,ElementPlacement.PLACEBEFORE), p=cp.bounds;
        cp.translate(UnitValue(left-p[0].as("px"),"px"),UnitValue(top-p[1].as("px"),"px"));
        cp.name=name;
        cp.visible=old.visible;
        old.name="BACKUP__"+old.name;
        old.visible=false;
    }
    var work=null, dialogs=app.displayDialogs;
    try {
        var fields=["layer_id","path","new_name","category","action","master_id"];
        var original=[], copy=[], i, count=0;
        indexLayers(source,original,"");
        var plan=getPlan(table(mapFile,fields),original);
        for (i=0; i<plan.length; i++) if (plan[i].action==="drop") count++;
        if (!confirm("源文件 " + source.name + "\n在副本中处理 " + plan.length + " 项，含明确标记删除的 " + count +
            " 项（组内子层随组删除）。\n原图保持不变。确认已核对清单并继续？")) return;
        app.displayDialogs=DialogModes.NO;
        var stem=source.name.replace(/\.[^.]+$/,"");
        work=source.duplicate(stem+"_organized",false);
        app.activeDocument=work;
        indexLayers(work,copy,"");
        if (copy.length!==original.length) throw Error("副本图层数量改变");
        for (i=0; i<copy.length; i++) {
            if (copy[i].path!==original[i].path || copy[i].layer.typename!==original[i].layer.typename)
                throw Error("副本图层顺序改变");
        }
        for (i=0; i<plan.length; i++) {
            var row=plan[i], layer=copy[row.slot].layer;
            var name=(row.category ? row.category+"__" : "") + (row.new_name || layer.name);
            if (row.action==="share") share(copy[row.master].layer,layer,name);
            else if (row.action==="drop") layer.remove();
            else {
                if (row.action==="archive") { layer.visible=false; name="ARCHIVE__"+name; }
                layer.name=name;
            }
        }
        var psb=/\.psb$/i.test(source.name), ext=psb?".psb":".psd";
        var output=new File(folder+"/"+stem+"_organized"+ext), n=1;
        while (output.exists) output=new File(folder+"/"+stem+"_organized_"+(n++)+ext);
        var options=psb ? new LargeDocumentFormatSaveOptions() : new PhotoshopSaveOptions();
        options.layers=true;
        if (!psb) { options.embedColorProfile=true; options.maximizeCompatibility=true; }
        work.saveAs(output, options, true, Extension.LOWERCASE);
        if (!output.exists || output.length<1) throw Error("新文件未写入");
        alert("完成 " + plan.length + " 项。请检查成品的图层、剪贴关系和整体视觉。\n" + output.fsName);
    } catch(e) { alert("未能完成，请检查清单和源文件。\n" + e); }
    finally {
        if (work) try { work.close(SaveOptions.DONOTSAVECHANGES); } catch(e) {}
        app.activeDocument=source;
        app.displayDialogs=dialogs;
    }
})();
