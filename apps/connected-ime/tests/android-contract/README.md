# Android 合同检查与重点复查

本目录保存可复现的 83 项合同检查（原 34 项 + 中继扩展 49 项），以及 16 项真实 JVM 嵌套 TLS 回环检查。合同脚本验证生产类的地址、配对 URI、文本和前导边界，并编译全部 6 个 Android bridge Java 文件；不代表 Android 真机、完整 APK 或真实公网端到端测试通过。

## 运行

在项目根目录用 PowerShell 执行：

```powershell
.\tests\android-contract\Run-Checks.ps1
```

脚本优先使用项目内 `.tools/java` 的 JDK、`.tools/android-sdk/platforms/android-36/android.jar` 和从已验证 AAR 提取的 `.tools/conscrypt/conscrypt-android-2.7.0-classes.jar`。也可以提供本机路径：

```powershell
.\tests\android-contract\Run-Checks.ps1 -JavaHome $env:JAVA_HOME -AndroidJar $env:ANDROID_JAR -ConscryptJar $env:CONSCRYPT_JAR
```

需要 JDK 17 及以上，编译目标为 Java 17。合同脚本不下载依赖、不访问网络、不读取真实配对信息或系统剪贴板。编译输出在 `.build/`，结果在 `results/last-run.log`；日志包含执行时间、编译工具、被测 6 个生产源文件的 SHA-256 和每项结果。失败返回非零退出状态，不将编译成功等同于测试成功。

## 覆盖范围

- 14 项 IPv4：接受三个 RFC1918 网段的边界样例；拒绝公网、回环、越界 octet、前导零、域名、IPv6 和整数地址。
- 15 项文本：拒绝 null、空串、ASCII/中文空白、大小写变化或嵌入的配对串、超出 UTF-8 限额与孤立代理项；接受中文、多行、65536 字节 ASCII、65535 字节中文与 65536 字节 emoji。
- 5 项配对 URI：从已成功解析的完整合成配对串逐项变异，仅变更 scheme、路径、userinfo、重复参数或 fragment，确认被拒绝。
- 49 项中继扩展：七字段严格校验、持久化格式回读、冻结房间哈希向量、DNS/IPv4/端口边界、规范 Base64url、全部 `imebridge://` 敏感串、4096 字节前导上限、UTF-8/BOM/EOF，以及 `paired` 行后紧随的 TLS 字节未被预读或吞掉。

最初的临时 URI 样例缺少其他必要字段，不能充分隔离各拒绝条件。落盘版先验证完整合法合成配对，再使用单一变异的负例，避免“因其他字段缺失而通过”的假阳性。这个改进不增加 34 项编号；日志另列合法 fixture 的前置检查结果。

## Android API 测试替身和局限

唯一自定义测试替身是 `stubs/android/util/Base64.java`：用 JDK `java.util.Base64` 实现生产配对解析实际使用的 URL-safe、无换行、无填充编码标志。它只支持这组标志，其他调用会抛错；它不验证 Android `Base64` 的具体实现，也不能用于 Keystore 加密数据测试。测试替身仅编译到本目录 `.build`，不在 Gradle 的 Android 源集内，不会打包进 APK。

其他 Android 类型来自 SDK `android.jar` 的桩类，供编译和类链接使用。83 项合同检查不执行这些桩方法，也不假装有 Android 框架环境。

合同检查没有执行：`JsonReader` 解析、TLS 握手/证书拒绝/认证超时、网络心跳与重连、`ClipboardManager` 回调、`SharedPreferences`、Android Keystore、通知权限、Activity 布局、IME 系统权限、前台服务或 HyperOS 后台保活。配对令牌完整 Base64 校验的 Android 实现仍需设备或 Android 测试运行时验证。

## Conscrypt 2.7.0 真实嵌套 TLS 回环

```powershell
.\tests\android-contract\Run-NestedTls.ps1
```

脚本使用官方 Maven Central 的 `conscrypt-openjdk-uber:2.7.0`（默认放在 `.downloads/conscrypt/`），强制核对 SHA-256 `A82C2EFE7D75DF6CB077CB72A3CBD9BB437FB9624D62B469013F10114B0CFFA4`。下载来源为 `https://repo.maven.apache.org/maven2/org/conscrypt/conscrypt-openjdk-uber/2.7.0/conscrypt-openjdk-uber-2.7.0.jar`，该哈希已与官方 `.sha256` 核对。

每次生成隔离的测试证书，只访问本机 loopback，不读取操作系统剪贴板。测试不是密码学替身：实际执行 JDK 外层 TLS 与 Conscrypt 内层 TLS 握手、加密、解密。内层与生产代码使用相同 API 模式：局部 `Conscrypt.newProvider()`、`Conscrypt.setUseEngineSocket(factory, true)`、在外层 `SSLSocket` 上调用 `createSocket`。没有把 provider 安装到 JVM 全局。

16 项验证覆盖版本与 engine socket 类型、双向 Unicode、成功完成两层握手、中继可见部分确为内层 TLS 字节且不含测试正文/电脑 token、错误中继指纹拒绝且不发 join、错误电脑指纹拒绝且不发 token，以及关闭 socket 在 2 秒内取消 150 秒前导等待。结果保存在 `results/nested-tls-last-run.log`。

选择明确的 engine socket 是必要条件：某些平台 `SSLSocketFactory.createSocket(outerSocket, ...)` 会取底层文件描述符，可能绕过外层 TLS。此处不依赖该平台默认路径。

范围限制：这是 Windows JDK 上同版本 Conscrypt provider 的集成测试，未运行 Android AAR 的 JNI、手机系统的外层 TLS、实际 `BridgeClient`/`JsonReader`、生产 Python broker 或 Windows .NET 对端。需另行完成 APK 构建、手机测试和中继部署验证。

## 中继实现边界

直连保持原四字段格式与 RFC1918 限制。中继配置必须恰好七字段；ASCII DNS 或合法 IPv4，DNS 解析结果还必须是允许的 IPv4，拒绝 0/8、127/8、169.254/16、224/4 与 240/4。私有地址允许用于自托管，语法通过不意味着可达。

外层 TLS 固定中继指纹并检查证书有效期，成功后才发访问密钥。接收 `waiting` 与 `paired` 使用生产 `RelayPrelude` 单字节读行；`paired` 后才创建内层 engine socket，校验电脑指纹并发送电脑 token。Keystore 保存完整配置；状态先显示中继已验证/等待电脑，只有内部 `ready` 通过后才显示已连接。

连接、握手和 join 设超时，等待另一端最多 150 秒；停用关闭当前 raw/outer/inner socket并取消计时、DNS Future与读线程。Java 系统 DNS 解析本身未承诺原生函数立即中断，但取消后不会继续连接或恢复同步；后台解析线程是 daemon，网络资源与监听器会立即关闭。这一点也需在手机网络条件下检查。
