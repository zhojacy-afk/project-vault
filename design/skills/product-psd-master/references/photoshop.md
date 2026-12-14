# Photoshop执行与检查

用于Windows本机Photoshop原生PSD/PSB任务。优先使用当前环境可用的原生Photoshop能力；不要把本机PSD改交给不支持分层语义的云端图片接口。运行前确认实际安装位置。

## 读取与运行

- Windows上可通过 Photoshop 的 `-r` 参数运行UTF-8 JSX。使用 `Start-Process -WindowStyle Hidden`；每次只运行一个Photoshop脚本，避免活动文档竞争。启动返回不等于脚本完成，读取脚本写出的成功/失败标记。
- 不依赖COM必须可用。ExtendScript可能没有标准JSON对象，附带只读检查脚本自带序列化器。JSX使用ES3兼容语法。
- 在工具执行环境中正确处理桌面访问与写入权限。授权来自本次用户任务；本技能本身不扩大对其他项目的权限。
- UTF-8中文脚本使用当前支持UTF-8的PowerShell执行；不要交给会把无BOM文件当成旧代码页的Windows PowerShell。不要拼接未经转义的shell代码。
- 修改前核对文档完整路径，不能只用同名文件。记录 `doc.saved`，尊重未保存的用户编辑；读写工具不得关闭并丢弃这些内容。

### 附带的只读检查脚本

先打开需要检查的指定PSD；在本次工作目录创建一个小包装JSX，将本技能目录与 source.psd 放在该脚本旁，或调整以下相对路径：

```javascript
var task = new File($.fileName).parent;
var PSD_MASTER_INSPECT = {
  sourcePath: new File(task + '/source.psd').fsName,
  outputPath: new File(task + '/inspection.json').fsName
};
$.evalFile(new File(task + '/product-psd-master/scripts/inspect_document.jsx'));
```

输出目录必须已存在，输出文件及其 `.error.json` 必须是本次唯一文件。脚本只检查指定的已打开文档，读取图层树、文字、位置、透明度、剪贴、画板矩形及智能对象身份；不保存或改动设计。它还原原活动文档、单位和弹窗设置。生成的JSON提供结构线索，仍需查看原生渲染。

## 编辑时的已知细节

- `layer.bounds`是文档坐标。对画板 `[L,T,R,B]`，标题可见边界 `[l,t,r,b]` 的水平偏移为 `(L+R)/2 - (l+r)/2`。只移动整个标题实例，不改其共享内部内容来补偿单个实例的位置。
- 标题由多个图层构成时计算其有效可见边界的并集。忽略无关隐藏元素和大块透明占位；保留用户明确要求的光学对齐。更换内容前后都测量，不能沿用旧标题的位置假设。
- 必要时用Action Manager按图层ID选中图层，再访问 `app.activeDocument.activeLayer`；结构发生变化后重新获取引用。不要为每个ID反复遍历整份大文件，建立一次映射或直接按ID选中。
- 组间移动可能破坏剪贴链及混合效果；有些组不能直接按 `PLACEATEND` 移入目标组，使用合法的兄弟锚点并立即复核。透明度、蒙版和混合模式是设计的一部分，不能为整理图层而重置。
- 一个智能对象单独放在透明背景上可能与其原上下文的渲染不同（如挖空、混合或剪贴效果）。对齐和视觉检查以原画板完整合成及最终成品为准，不以孤立图层预览代替。

## 按画板导出

优先使用保留画板边界与颜色设置的原生导出。已验证的替代方法是：选择指定画板矩形，`selection.copy(true)`，粘贴到同尺寸、位深、分辨率、颜色配置的新临时文档，导出，再不保存关闭临时文档。检查粘贴后的实际位置与边缘；不要把任意选区默认当成有效的完整画板。

PNG可用 `PNGSaveOptions`，`compression=6`、`interlaced=false`；临时导出文档可清除不必要的XMP。原文档无颜色配置时保留无配置状态，已验证枚举是 `ColorProfile.NONE`，不是 `ColorProfileType`。不要修改源文档颜色设置来解决导出副本问题。

实际画板与要求相差1像素也应记录并处理；没有授权时不擅自裁切。不同尺寸分别排版或按已确认的适配方式处理，不拉伸商品来填满。

## 自动复核帮助程序

`scripts/verify_exports.py` 读取本次JSON清单，输出报告，任一检查失败时退出码为1。依赖Pillow（在当前可用Python环境中发现，不写死某个运行时版本）。路径可为绝对路径或相对清单文件。例：

```json
{
  "images": [{
    "path": "after/item.png",
    "width": 800,
    "height": 800,
    "max_bytes": 10000000,
    "before": "before/item.png",
    "allowed_change_rects": [[240, 35, 560, 90]],
    "alignments": [{
      "name": "品牌与活动标题整组",
      "bounds": [244, 43, 556, 81],
      "frame": [0, 0, 800, 800],
      "axis": "x",
      "tolerance": 0.5
    }]
  }]
}
```

```text
python scripts/verify_exports.py task/checks.json --report task/validation.json
```

`max_bytes`仅在本任务有上限时填写。`before`只用于预期保留区域的比较；填入它时必须明确 `allowed_change_rects`（半开区间 `[left,top,right,bottom]`），空列表表示全图不得变化。默认逐像素严格比较并核对颜色配置；确有依据时才显式设置 `pixel_tolerance`。`alignments`的数据应来自本次测量，不是期望值或历史日志；该程序只核算这些数据，不自动识别图片中的标题。

报告不证明SKU正确、文字准确或视觉美观。完成这些自动检查后，仍逐张视觉核对；任何额外未列入清单的成品不能以该报告宣称验证通过。
