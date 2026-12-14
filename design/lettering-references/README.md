# 花字参考图库管理

使用 Python 3.11 或更新版本。将自有参考图放到仓库外的目录。工具递归读取图片并以 SHA-256 去重，SQLite 数据库只存相对路径、哈希、组名、编号、轮次和状态。没有网络请求。

```sh
python references.py ../gallery ../library.sqlite scan
python references.py ../gallery ../library.sqlite reserve set-01 4
python references.py ../gallery ../library.sqlite show set-01
python references.py ../gallery ../library.sqlite confirm set-01 1
python references.py ../gallery ../library.sqlite replace set-01 3
```

- `reserve` 为新组抽取指定数量。输出依次为位置、状态、轮次、哈希前缀和文件名。用 `show` 取回同一组，不会重复抽取。
- `confirm` 在人工核对排版稿后，按位置将 pending 改为 verified。若参考图已被替换成不同内容，则拒绝确认。
- `replace` 为指定位置换图，旧记录保留为 replaced。可替换待确认或已确认的位置。
- 已分配的图片按轮次随机轮换，同组、最近两组及其他组未确认的图片不重复。修改旧组时也避开它前后两组。可以选择的图不足时整笔回滚并报告缺口。及时确认完成的任务。
- 同图另存、裁剪或布局相近的不同文件需要手动复核。数据库存放在仓库外，备份图库时一起备份数据库。
