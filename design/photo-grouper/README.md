# 产品照片分组

按清单为各组分配照片，保留清单顺序。源文件只读，照片不重新编码。使用 Python 3.11 或更新版本，无第三方依赖。

1. 先核对产品身份。将照片按产品分文件夹，例如 `photos/Sample-A/front.jpg`、`photos/Sample-A/detail.jpg`。也可以保留原目录并在 CSV 中指定路径。
2. 在仓库外复制并编辑 [计划示例](plan.example.csv)，保存为 UTF-8 CSV。每行一个组内位置，`group` 是正整数，`product` 是组内唯一的产品名，`source` 可留空。
3. 在当前脚本目录运行命令，将示例路径换成自己的目录。第一次只预览，第二次写入一个全新目录。

```sh
python group_photos.py ../photos ../plan.csv
python group_photos.py ../photos ../plan.csv --output ../sorted
```

显式指定的相对路径优先预留，空白位置按同名产品文件夹内的路径顺序补齐。SHA-256 相同的文件只用一次。不同编码、不同角度或裁剪过的同一张照片仍需人工判断。

- `groups/01/01_Sample-A.jpg` 等分组目录只放选中的图片。
- `unused/` 集中保存未选中和重复的副本，保留相对路径。
- `report.csv` 列出组号、缺图、重复、未用、输入输出路径及校验值。返回码 1 代表存在缺图或运行异常，请查看终端输出。

分组结果、真实计划和报告均留在本地。脚本不会删除旧组或覆盖目标目录。
