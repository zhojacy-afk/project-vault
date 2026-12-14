# 互联输入法

Android 输入法与 Windows 托盘程序可以双向同步新复制的纯文本。默认关闭同步，可选局域网直连或自建 TLS 中继。测试版以 26 键全拼为默认布局，保留语燕与 Rime 的输入设置。手写模块已停用，未接入小米账号，未实现图片或文件同步。

| 目录 | 内容 |
| --- | --- |
| `android/` | 固定上游版本的 21 个新增或修改文件，含 6 个 Java 桥接类、设置入口、剪贴板过滤、资源、清单和构建配置 |
| [windows](windows/README.md) | Windows 客户端、配对与撤销、托盘界面和内存剪贴板测试 |
| [server](server/README.md) | Python 3.11 以上的中继、配置生成、systemd 示例和测试 |
| [tests/android-contract](tests/android-contract/README.md) | Android 代码的 JVM 检查和嵌套 TLS 测试 |
| [docs](docs/) | [局域网协议](docs/protocol-v1.md)、[中继协议](docs/relay-v1.md) 与上游许可 |

## 还原 Android 工程

本库只保留定制部分。上游仓库提供其余源码、Gradle 启动器、词库和原生库。准备 Git、JDK 17 或 21、Android SDK Platform 36 与 Build Tools 35.0.0，设置 `JAVA_HOME` 和 `ANDROID_HOME`。首次还原需要联网下载依赖。

在本目录用 PowerShell 执行下列命令。使用新的临时目录单独构建，防止误改其他项目。主仓库与 SDK 必须分别匹配指定提交。

```powershell
$ErrorActionPreference = 'Stop'
$app = '75bd0aebb7c313858437195539445b82021904d1'
$sdk = 'c99f9b7c451b7b77d379dab7d55fdbfb93b04b12'
$target = Join-Path ([IO.Path]::GetTempPath()) ('ime-' + [Guid]::NewGuid().ToString('N'))
git clone --no-checkout https://github.com/gurecn/YuyanIme.git $target
if ($LASTEXITCODE) { throw 'Clone failed' }
git -C $target checkout --detach $app
if ($LASTEXITCODE) { throw 'Checkout failed' }
git -C $target submodule update --init --recursive
if ($LASTEXITCODE) { throw 'Submodule update failed' }
if ((git -C $target rev-parse HEAD) -ne $app) { throw 'App revision mismatch' }
if ((git -C (Join-Path $target 'yuyansdk') rev-parse HEAD) -ne $sdk) { throw 'SDK revision mismatch' }
$source = (Resolve-Path -LiteralPath '.\android').Path
Get-ChildItem -LiteralPath $source -File -Recurse | ForEach-Object {
    $dest = Join-Path $target $_.FullName.Substring($source.Length + 1)
    New-Item -ItemType Directory -Path (Split-Path $dest -Parent) -Force | Out-Null
    Copy-Item -LiteralPath $_.FullName -Destination $dest -Force
}
Write-Output $target
Push-Location -LiteralPath $target
try {
    .\gradlew.bat :app:assembleOfflineDebug
    if ($LASTEXITCODE) { throw 'Android build failed' }
} finally { Pop-Location }
```

测试包位于新目录的 `app/build/outputs/apk/offline/debug/`，应用 ID 为 `local.imebridge.keyboard.debug`。目标 ABI 为 arm64-v8a。修改 Android 代码时，将有意改动的源文件按相对路径复制回本目录下的 `android/`。保留上游原始资源和二进制文件在外部构建目录。

## Windows 和中继

使用 64 位 Windows 与 .NET Framework 4.8，在本目录运行 `.\windows\build.ps1 -Test`。启动 `windows/bin/CustomImeBridge.exe` 后选择局域网模式，按 [Windows 使用说明](windows/README.md) 在手机的“连接 Windows”页面完成配对。处理敏感内容前请暂停同步。程序无法识别普通文本中的全部密码或验证码。

跨网络连接需按 [中继说明](server/README.md) 自备服务器、TLS 证书和访问密钥。运行时仅用 Python 标准库。测试依赖见 [requirements-test.txt](server/requirements-test.txt)。配对串、导出配置、证书私钥和设备数据均需留在本地。

## 验证与许可

本次整理在独立副本编译了 Windows 主程序和自测程序，Android 桥接代码通过 83 项 JVM 检查。未重新构建 APK，未部署公网中继，未进行手机实测。测试所用的固定字符串仅用于构造示例输入。

保留了[语燕输入法](docs/licenses/YuyanIme-LICENSE.txt)、[语燕 SDK](docs/licenses/YuyanSDK-LICENSE.txt)、[Rime](docs/licenses/Rime-LICENSE.txt) 和 [Conscrypt](docs/licenses/Conscrypt-2.7.0-LICENSE.txt) 的许可声明。上游仓库为 [YuyanIme](https://github.com/gurecn/YuyanIme) 和 [yuyansdk](https://github.com/gurecn/yuyansdk)。其他定制代码未另行授予公共许可证。发布前需核对各依赖、词库、原生库与素材的授权。
