# 留白 AI 画布 2.4.0

本目录包含可直接运行的网页前端、Node.js 本地服务和 Electron 桌面入口。支持图片节点、最多十张参考图、用 @图N 选择参考图、批量生成队列、任务恢复和 Claude Agent 工作区。界面源文件位于 ui/，无需编译前端。

## 快速启动

使用 Node.js 24.5 或以上版本。只运行网页版无需安装依赖，在本目录执行以下命令。

~~~sh
node scripts/check.cjs
node --test "tests/*.test.cjs"
node server.cjs
~~~

在浏览器打开 http://127.0.0.1:4317 。按 Ctrl+C 停止服务。网页端使用浏览器本地存储和 IndexedDB，服务端数据默认位于 data/。在当前设备保留这些文件，否则无法恢复画布。可用 CANVAS_PORT、CANVAS_DATA_DIR 和 CLAUDE_AGENT_DATA_DIR 指定网页服务端口及数据目录。

## 桌面端与打包

在目标操作系统执行以下命令。安装依赖和第一次打包可能需要下载 Electron。

~~~sh
npm install
npm run check
npm test
npm start
~~~

关闭窗口后，程序继续在托盘或 Dock 中运行。请从应用菜单完全退出，再使用 npm run package 在 release/ 生成当前平台的应用目录。在 Intel Mac 上也可执行 npm run package -- x64 。该脚本只打包指定源码文件，不携带配置、图片、工具缓存或数据目录。发布到其他设备前另行处理签名和公证。

桌面版监听本机 4319 端口，请先退出占用该端口的旧版本。该源码版在系统应用数据目录下单独使用 liubai-canvas-source 目录，不导入原安装的数据。Windows 支持托盘，macOS 支持应用菜单、Dock 恢复窗口和 Command 快捷键提示。

## 连接服务

1. 在右上角打开“连接模型”，选择 GPT 图片或 Gemini 配置，填写提供商的公共 HTTPS 地址、模型 ID 和密钥。地址留空时不会生成。GPT 使用 Images 协议，通常填到 /v1，Gemini 原生接口通常填到 /v1beta。模型名可编辑，预设名称只作示例。
2. 双击空白处新增对话，拖入图片或连接参考图，在提示词中输入 @图1 等编号并生成。请求会向选定服务发送提示词与相关图片，可能计费。
3. 在 Claude Agent 工作区另行配置支持工具调用的模型。可选原生 Messages 接口或兼容的 Chat Completions 接口。核查文件后再使用生成的内容。
4. config.example.json 仅说明界面字段，不会自动读取。不要将密钥填入仓库。桌面端通过 Electron safeStorage 在当前系统账号下加密保存，网页端密钥只留在页面内存中。普通服务地址和模型名可能保存在本地。

## 源码范围

以 Windows 版 2.4.0 为基础，合并了 Intel Mac 版 2.2.3 的菜单、Dock 和快捷键处理。移除了预置中转地址、服务商专用网络路由、迁移配置和私有图标。桌面版采用当前系统的代理配置。这里的 Mac 支持尚未在真机验证，原先的专用安装包与该源码构建不同。

离线自检覆盖模块引用、界面资源、参考图编号、任务状态、请求格式与代理解析。尚未重新打包或在真实模型上验证。权利说明见 LICENSE。
