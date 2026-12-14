# Project Vault

个人软件、插件和设计自动化源码库。下表是 12 个项目的入口。各目录可单独使用，依赖和启动方式见对应说明。

## 软件与插件

| 项目 | 可用功能 | 运行环境与说明 |
| --- | --- | --- |
| [留白 AI 画布](apps/liubai-canvas/) | 多模型生图、参考图连线、队列、画布恢复、Claude Agent | 2.4.0 源码。浏览器或 Electron，含 Windows 和 macOS 桌面入口 |
| [流量透镜](apps/traffic-lens/) | 按程序和网站统计流量、筛选时间段、导出 CSV | Windows 客户端、Node.js 采集器和网页面板 |
| [互联输入法](apps/connected-ime/) | 中文输入、自定义设置、安卓与 Windows 双向文字同步 | 测试版。Android 定制文件需叠加到指定上游版本，附 Windows 客户端和自建中继 |
| [Photoshop 选区 AI](plugins/ps-ai-fill/) | 读取选区、生成预览、回填带蒙版的图层 | 0.1.0 开发预览版，使用 UXP Developer Tool 加载 |

## 设计自动化

| 项目 | 从哪里开始 |
| --- | --- |
| [朋友圈花字 Skill](design/skills/product-photo-lettering/SKILL.md) | 从照片、文案和参考图制作排版稿、透明花字和分层文件 |
| [签到图 Skill](design/skills/checkin-posters/SKILL.md) | 匹配表格需求、适配模板、核查导出和归档 |
| [商品主图共享母版 Skill](design/skills/product-psd-master/SKILL.md) | 分离共享图层和独立内容，更新商品信息并核对版式 |
| [会员日头图自动化](design/member-day-headers/) | 用 CSV 选择模板、填充文字和产品图，按画幅批量导出 |
| [PSD 图层整理](design/psd-layers/) | 扫描图层树，按清单在副本中重命名、归档、去重和共享组件 |
| [Photoshop 批量转 PNG](design/batch-png/) | 在 Photoshop 中运行 JSX，按原尺寸转换目录内的图片 |
| [产品照片分组](design/photo-grouper/) | 按清单分组并命名，校验内容哈希，列出未用和缺失项 |
| [花字参考图库管理](design/lettering-references/) | 相同文件去重、随机轮换、预留、确认和更换参考图 |

### 使用顺序

- **软件开发**　从各项目的 README 开始。模型配置示例不含真实地址和密钥。先用本地测试，再按需配置自己的服务。
- **设计助手**　按[安装说明](design/skills/)选择需要的 Skill。将模板、素材和实际表格保存在仓库之外，运行时指定路径。
- **Photoshop**　用副本准备一个样本，核对图层和导出效果后再处理整批。头图和图层脚本使用通用字段，示例 CSV 为虚构数据。
- **照片和参考图**　用 Python 3.11 或更新版本运行。两个工具均使用标准库。分组依赖已识别的文件夹或清单，参考轮换按文件内容去重。

### 离线检查

准备 Python 3.11+ 和 Node.js 24.5+。首次测试 Photoshop 插件前，先在仓库根目录执行 `npm --prefix plugins/ps-ai-fill install` 安装开发依赖，其中包含 PNG 解码测试使用的 pngjs。安装后可在仓库根目录离线执行以下命令。测试使用临时数据，无需输入模型密钥。

```sh
python -B design/test_tools.py
node --test "apps/liubai-canvas/tests/*.test.cjs"
node --test "apps/traffic-lens/test/*.test.mjs"
node --test "plugins/ps-ai-fill/tests/*.test.js"
```

Android、Windows 客户端和 Adobe 宿主的验证步骤分别见各自目录。离线检查不涵盖真机配对、第三方计费接口、桌面签名或 Adobe 原生加载。

### 数据与授权

仅收录通用源码、配置样例、说明、测试和必要的第三方许可。个人设置、服务凭据、历史记录、工作素材、真实清单与编译产物留在本地。通用版使用参数、空配置和合成测试数据，不能用来恢复旧业务数据。

第三方代码及依赖沿用各自的许可。互联输入法的上游版本与许可证见[还原说明](apps/connected-ime/README.md)和[许可目录](apps/connected-ime/docs/licenses/)。
