# Photoshop 选区 AI 0.1.0

中文 UXP 面板开发预览版。建立选区后输入修改要求，预览生成结果，再把结果按原坐标应用到带可编辑蒙版的新图层。

## 开发加载

1. 使用 Photoshop 26.11 或以上版本并准备 Adobe UXP Developer Tool。在 Photoshop 的增效工具首选项中启用开发者模式，依提示重启。
2. 用 UXP Developer Tool 的 Add Plugin 选择 plugin/manifest.json，点击 Load。在 Photoshop 增效工具菜单打开“选区 AI”。直接加载无需安装 Node 依赖。
3. 在“连接设置”填写 HTTPS 地址、密钥和图片编辑模型。服务需支持同步 Images Edits 请求、图片与透明蒙版。地址通常填到 /v1，模型名按服务商实际支持情况填写。
4. 打开 RGB 8 位或 16 位图像，用选框或套索创建选区，点击“读取当前选区”。按需调整周边参考范围，输入修改要求，点击“生成填充”。确认预览后点击“应用到新图层”。

生成会向配置的服务发送选区周边图像、蒙版和提示词，可能计费。仅使用可信服务。面板使用 UXP secureStorage 按站点保存密钥。config.example.json 用于说明界面字段，不会自动导入。不要在该文件或源码中填写真实凭据。开发版使用独立插件 ID，不读取原插件的设置。

## 构建与测试

安装 Node.js 22 或以上版本。在本目录运行以下命令。

~~~sh
npm install
npm run check
npm test
npm run package
~~~

打包脚本在 dist/ 写入开发加载 ZIP 和 SHA-256 校验记录。解压后可选择 plugin/manifest.json。若需要 CCX，请使用 UXP Developer Tool 的 Package 功能另行打包和验证。

- npm run test:ui 使用本机 Edge、Playwright 和模拟的 Photoshop 与图片接口，测试基本面板操作。报告在 docs/。
- npm run build:smoke 生成 scripts/native-smoke.psjs。可在 Photoshop 的“文件 → 脚本 → 浏览”中选择脚本，使用临时文档检查原生图层操作。请事先保存其他编辑。该步骤不请求模型，报告写入 UXP 临时目录。

## 范围与限制

当前为单图、1024 × 1024 取景，支持取景边长不超过 4096 像素。应用后保留普通像素层与蒙版。暂不支持画布扩展、CMYK、32 位图像或异步任务轮询。超时并不保证服务商已取消计费，请先核对生成记录。

本次整理通过离线单元测试和静态检查。尚未原生加载验证，也未测试付费请求。权利说明见 LICENSE。
