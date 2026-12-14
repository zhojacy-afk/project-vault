#target photoshop
// One PSD per template and size. Process in a new folder with no overwrites.
(function () {
    var csv=File.openDialog("选择头图任务清单", "CSV:*.csv");
    if (!csv) return;
    var output=Folder.selectDialog("选择成品目录");
    if (!output) return;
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
    function safeName(name) {
        return name && !/[\/\\:\*\?"<>|%\x00-\x1f]/.test(name) && !/[ .]$/.test(name) &&
            !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])(\.|$)/i.test(name) && name.charAt(0)!=="~";
    }
    function input(name, pattern) {
        if (!safeName(name) || !pattern.test(name)) throw Error("请检查文件名和扩展名 " + name);
        var f=new File(csv.parent+"/"+name);
        if (!f.exists) throw Error("缺少文件 " + name);
        return f;
    }
    function validate(jobs) {
        var seen={};
        for (var i=0; i<jobs.length; i++) {
            var job=jobs[i], k="$"+job.name.toLowerCase();
            if (!safeName(job.name) || seen[k]) throw Error("输出名非法或重复 " + job.name);
            seen[k]=true;
            job.src=input(job.template,/\.psd$/i);
            job.asset=job.product ? input(job.product,/\.(png|jpe?g|tiff?)$/i) : null;
            if (!/^\d+$/.test(job.width) || !/^\d+$/.test(job.height) || +job.width<1 || +job.height<1)
                throw Error("尺寸必须为正整数 " + job.name);
            job.psd=new File(output+"/"+job.name+".psd");
            job.png=new File(output+"/"+job.name+".png");
            if (job.psd.exists || job.png.exists) throw Error("已有同名成品 " + job.name);
            for (var j=0; j<app.documents.length; j++) {
                var openPath="";
                try { openPath=app.documents[j].fullName.fsName; } catch (e) {}
                if (openPath.toLowerCase()===job.src.fsName.toLowerCase())
                    throw Error("请先保存并关闭模板 " + job.template);
            }
        }
    }
    function slot(doc,name) {
        var found=[];
        function visit(parent) {
            for (var i=0; i<parent.layers.length; i++) {
                var l=parent.layers[i];
                if (l.name===name) found.push(l);
                if (l.typename==="LayerSet") visit(l);
            }
        }
        visit(doc);
        if (found.length!==1) throw Error("需要一个且仅一个同名图层 " + name);
        return found[0];
    }
    function bounds(l) {
        var b=l.bounds;
        return [b[0].as("px"),b[1].as("px"),b[2].as("px"),b[3].as("px")];
    }
    function xy(l,x,y) {
        var b=bounds(l);
        l.translate(UnitValue(x-b[0],"px"),UnitValue(y-b[1],"px"));
    }
    function fit(l,r) {
        var b=bounds(l);
        if (b[2]<=b[0] || b[3]<=b[1] || r[2]<=r[0] || r[3]<=r[1]) throw Error("图片或产品位为空");
        var s=Math.min((r[2]-r[0])/(b[2]-b[0]),(r[3]-r[1])/(b[3]-b[1]))*100;
        l.resize(s,s,AnchorPosition.TOPLEFT);
        b=bounds(l);
        xy(l,(r[0]+r[2]-(b[2]-b[0]))/2,(r[1]+r[3]-(b[3]-b[1]))/2);
    }
    function updateText(doc,name,value) {
        if (!value) return;
        var l=slot(doc,name);
        if (l.typename!=="ArtLayer" || l.kind!==LayerKind.TEXT) throw Error(name+" 必须为可编辑文字");
        var before=bounds(l);
        l.textItem.contents=value.replace(/\r?\n/g,"\r");
        l.name=name;
        var b=bounds(l);
        if (name==="TITLE") xy(l,(doc.width.as("px")-b[2]+b[0])/2,before[1]);
        b=bounds(l);
        if (b[0]<0 || b[1]<0 || b[2]>doc.width.as("px") || b[3]>doc.height.as("px"))
            throw Error(name+" 超出画布，需调整模板");
    }
    function placeProduct(doc,asset) {
        var old=slot(doc,"PRODUCT"), rect=bounds(old);
        if (old.typename!=="ArtLayer" || old.isBackgroundLayer) throw Error("请使用单独的可见占位图层");
        doc.activeLayer=old;
        var d=new ActionDescriptor();
        d.putPath(charIDToTypeID("null"),asset);
        d.putEnumerated(charIDToTypeID("FTcs"),charIDToTypeID("QCSt"),charIDToTypeID("Qcsa"));
        executeAction(charIDToTypeID("Plc "),d,DialogModes.NO);
        var l=doc.activeLayer;
        if (l.id===old.id || l.kind!==LayerKind.SMARTOBJECT) throw Error("置入产品失败");
        l.move(old,ElementPlacement.PLACEBEFORE);
        fit(l,rect);
        l.name="PRODUCT";
        old.name="BACKUP__PRODUCT";
        old.visible=false;
    }
    function build(job) {
        var doc=null, check=null;
        try {
            doc=app.open(job.src);
            if (doc.width.as("px")!==+job.width || doc.height.as("px")!==+job.height)
                throw Error("模板实际尺寸与清单不符");
            if (doc.mode!==DocumentMode.RGB || doc.bitsPerChannel===BitsPerChannelType.THIRTYTWO)
                throw Error("需使用 RGB 8/16 位模板");
            updateText(doc,"TITLE",job.title);
            updateText(doc,"HEADLINE",job.headline);
            updateText(doc,"SPEC",job.spec);
            updateText(doc,"PRICE",job.price);
            if (job.asset) placeProduct(doc,job.asset);
            var ps=new PhotoshopSaveOptions();
            ps.layers=true;
            ps.embedColorProfile=true;
            doc.saveAs(job.psd,ps,true,Extension.LOWERCASE);
            doc.close(SaveOptions.DONOTSAVECHANGES);
            doc=null;
            check=app.open(job.psd);
            if (check.width.as("px")!==+job.width || check.height.as("px")!==+job.height)
                throw Error("重开时尺寸异常");
            var png=new PNGSaveOptions();
            png.compression=6;
            png.interlaced=false;
            check.saveAs(job.png,png,true,Extension.LOWERCASE);
            if (!job.png.exists || !job.png.length) throw Error("导出失败");
        } finally {
            if (check) check.close(SaveOptions.DONOTSAVECHANGES);
            if (doc) doc.close(SaveOptions.DONOTSAVECHANGES);
        }
    }
    var initial=app.documents.length ? app.activeDocument : null;
    var oldUnits=app.preferences.rulerUnits, oldDialogs=app.displayDialogs, completed=0;
    try {
        var jobs=table(csv,["template","name","width","height","title","headline","spec","price","product"]);
        validate(jobs);
        app.preferences.rulerUnits=Units.PIXELS;
        app.displayDialogs=DialogModes.NO;
        for (; completed<jobs.length; completed++) build(jobs[completed]);
        alert("已导出 "+completed+" 组 PSD 和 PNG，请核对内容与版式。\n"+output.fsName);
    } catch (e) {
        alert("已完成 "+completed+" 组。已停止处理，请检查源文件及残留输出。\n"+e);
    } finally {
        app.preferences.rulerUnits=oldUnits;
        app.displayDialogs=oldDialogs;
        if (initial) app.activeDocument=initial;
    }
})();
