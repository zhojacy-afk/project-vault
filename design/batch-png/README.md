# Photoshop 批量转 PNG

在 Photoshop 中通过 **文件 → 脚本 → 浏览** 运行 [batch-png.jsx](batch-png.jsx)，选择包含源图的目录。

- 读取第一层的 PSD、PSB、JPG、JPEG、TIF、TIFF、BMP 和 PNG。
- 在同级 `PNG导出` 子目录写入成品及转换记录，遇到重名追加数字。源图保持原样，已在 Photoshop 中打开的文件跳过。
- 原尺寸导出可见合成结果，保留可见透明区域。PNG 不保留图层。CMYK 等不兼容模式或 32 位图像会记为失败，可在副本中转换为 RGB 8/16 位后重试。

脚本会在 Photoshop 中依次打开并关闭源文件。每批留出独占操作时间，结束后按日志检查失败项与导出结果。
