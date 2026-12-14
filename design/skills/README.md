# 设计工作流

每个子目录都是一份独立的 Skill。把需要的整个目录复制到本机 Codex 的技能目录，在新的会话中调用对应的名称，并提供本次任务涉及的文件。保留 `agents`、`references` 和 `scripts` 等配套目录。安装前备份已有同名技能，避免覆盖本地定制。

| 工作流 | 输入 | 输出 |
| --- | --- | --- |
| [朋友圈花字](product-photo-lettering/SKILL.md) | 按批次整理的产品照片、文案表、参考图 | 排版稿、透明花字、可编辑 PSD、按组交付的成品 |
| [签到图](checkin-posters/SKILL.md) | 当周 Excel、海报及 AI 模板 | 默认 900 × 1300 的海报、校验结果和 ZIP |
| [商品主图共享母版](product-psd-master/SKILL.md) | PSD 或 PSB、变体清单、对应素材 | 共享组件、独立产品槽位、分层母版和导出文件 |

这些工作流由支持 Skill 的助手执行。照片花字需要可用的图像生成与编辑能力，分层合成需 Photoshop，AI 模板排版需 Illustrator。跨设备使用时重新指定素材和输出位置。仓库仅含规则与辅助工具，不包含品牌素材、实际使用台账、客户文件或软件本体。

## 独立运行辅助脚本

在对应技能目录安装 Python 3 和 Pillow 后，按各自的清单格式运行脚本。可用 `python -m pip install -r requirements.txt` 安装依赖。

- [签到图清单格式](checkin-posters/references/local-workflow.md#成品检查脚本) 支持尺寸、文件大小、复制哈希和无损转换检查。
- [母版清单格式](product-psd-master/references/photoshop.md#自动复核帮助程序) 支持指定允许变化区域、颜色配置、图层边界和居中偏移。

```sh
python scripts/verify_exports.py manifest.json --report report.json
```

两种清单中的图片路径都相对清单文件解析。检查失败时退出码非零。检查报告可能包含本机绝对路径，需要保存在本地。

母版另附 [Photoshop 文档检查脚本](product-psd-master/scripts/inspect_document.jsx)，其包装脚本示例见[使用方法](product-psd-master/references/photoshop.md#附带的只读检查脚本)。
