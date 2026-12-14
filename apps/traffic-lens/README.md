# 流量透镜 · ClashTraffic

记录本机 Clash Verge / Mihomo 的流量，按软件、网站、路由、设备和日期筛选，显示实时速率、历史趋势并导出 CSV。包含 Windows 原生客户端、网页面板、采集器和 SQLite 账本服务。

## 先运行网页面板

使用带 `node:sqlite` 的 Node.js 24，无需安装 npm 包。在本目录执行以下命令。

```powershell
node --test
node server.mjs
```

访问 [本机面板](http://127.0.0.1:8787)，初始用户名为 `owner`，首次运行自动生成的密码保存在 `data/initial-password.txt`。仅启动服务不会采集流量。

如需单独运行采集器，在面板添加设备，将生成的配置保存到 `collector.config.json`，格式见 [采集配置示例](collector.config.example.json)。启动 Clash Verge 后在另一终端执行 `node collector.mjs`。仅在自己管理的设备上启用采集，记录中可能包含网站域名和程序名。Windows 自动查找本机控制接口，其他平台需自行设置回环控制地址和密钥。

## Windows 桌面版

需要 64 位 Windows、.NET Framework 4.8、Node.js 24 和 PowerShell。请在本机可写的独立工作副本中执行，先停止手动启动的服务和采集器，避免端口冲突或重复采集。

```powershell
if (-not (Test-Path -LiteralPath '.\windows-settings.json')) {
    Copy-Item -LiteralPath '.\windows-settings.example.json' -Destination '.\windows-settings.json'
}
New-Item -ItemType Directory -Path '.\runtime' -Force | Out-Null
Copy-Item -LiteralPath (Get-Command node.exe).Source -Destination '.\runtime\node.exe' -Force
./desktop/build.ps1
.\windows-start.ps1
```

桌面启动器自动创建本机账本和设备配置并启动采集。默认端口为 8787，可在初次运行前调整 `windows-settings.json`。关闭窗口后采集进程仍在运行。执行 `.\windows-stop.ps1` 停止后台服务，待其退出后再备份 `data/`。

## 源码与部署

| 入口 | 作用 |
| --- | --- |
| `desktop/`、`windows-host.mjs` | C# WinForms 客户端与 Windows 后台进程 |
| `server.mjs`、`lib/server-store.mjs` | 登录、设备令牌、账本持久化、统计和 CSV |
| `collector.mjs` | 本机采样、进程归属、离线缓存与补传 |
| `public/`、`test/` | 网页界面与 Node.js 测试 |
| `Dockerfile`、`compose.yaml`、`Caddyfile` | 可选服务端容器部署，需配置自己的 `DOMAIN`、`ADMIN_PASSWORD`，可选 `ADMIN_USER` |
| [手机接入](手机接入.md) | Android 使用 Termux 和 CMFA 的可选方案，尚未完成真机验证 |

采样可能遗漏短连接，套餐用量取自当前活动订阅的本地缓存。归档版删除了原服务商名称与账户入口，改为读取任意当前活动的远程订阅。桌面程序只使用本目录的配置，以免误连其他安装副本。

本次整理在独立副本编译通过 Windows 客户端，采集器与账本的 35 项本地测试通过。未接入实际流量、运行联网测试或部署服务。真实配置、访问令牌、运行库、图标、程序文件及账本均未收录。请勿提交本地数据和凭据。

原工程未声明公开分发许可。本目录保留供项目维护使用的源码，未新增公共授权。Node.js、.NET Framework、Caddy 等独立依赖遵循各自许可。
