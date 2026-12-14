# 跨网络文字同步中继

这是按 docs/relay-v1.md 实现的 Python TLS 中继。Windows 与手机分别主动连接中继；中继只转发两端内部 TLS 的密文字节，不解析或保存剪贴板，不保存离线消息。生产运行只需要 Python 3.11 或更新的受支持版本及其标准库。

目前已在 Windows 上用 Python 3.12.14 / OpenSSL 3.5.8 完成回环测试，并通过真实 Windows .NET 客户端联调。尚未部署公网服务，尚未验证真实小米手机跨运营商网络、锁屏或系统省电行为。

## 服务器准备

由服务器管理员准备一个可持续运行 TCP/TLS 服务的主机、两端可达的 DNS/IPv4 和入站端口。域名、主机租用、DNS 与防火墙配置不由这些脚本自动完成。HTTP-only 平台不能直接替代这个 TCP 服务。

将 relay.py 放在服务目录。外层 TLS 证书与私钥必须由管理员提供；服务没有默认证书、默认密码或明文模式。可采用管理员管理的正式证书或安全分发指纹的自签名证书。客户端固定校验该叶证书的 DER SHA-256 和有效期，证书更新后需重新导出并分发服务配置，不能直接忽略旧 pin。

私钥、访问密钥、导出的服务配置均放到仅管理员与服务账户可读的目录。POSIX 下生成文件权限为 0600；Windows 上还须由管理员确保所在目录 ACL 合适。请不要把真实配置文件放到源码或公开日志中。

生成随机 32 字节访问密钥，文件已存在时拒绝覆盖：

    python relay.py generate-access --file /etc/ime-relay/access.txt

启动示例（这是部署命令示例，本次未执行公网监听）：

    python relay.py serve --bind 0.0.0.0 --port 443 --cert /etc/ime-relay/cert.pem --key /etc/ime-relay/key.pem --access-file /etc/ime-relay/access.txt

省略 --bind 时只监听 127.0.0.1。首次验证建议只用回环接口。Linux 的 443 端口需要服务账户相应绑定能力，可由管理员使用下面的 systemd 示例；也可以选择非特权端口。不要通过以管理员身份常驻整个服务来代替必要的部署配置。

服务启动必须明确给出证书、私钥和访问密钥文件。当前单进程、单实例设计；不支持多个互不共享房间状态的实例轮询，也不提供注册、Web 管理界面或数据库。

## 给 Windows 生成服务配置

下面的命令将带密钥的服务配置写入新文件，不把内容打印到终端：

    python relay.py export-config --host relay.example.com --port 443 --cert /etc/ime-relay/cert.pem --access-file /etc/ime-relay/access.txt --file /etc/ime-relay/windows-relay-config.txt

通过可信渠道把该文件交给设备所有者，在 Windows 客户端的“跨网络中继”设置中粘贴其内容。再由 Windows 生成手机配对串。服务配置和手机配对串都属于秘密，不应公开、进入普通剪贴板同步或留在截图中。

access key 是本实例的接入凭据，独立于电脑的端到端 pairing token。房间号由客户端按冻结协议对 pairing token 派生，中继只校验格式和容量。撤销服务接入凭据时，停服、更换访问密钥文件、重新启动并重新分发配置；旧连接因停服被关闭。重置电脑配对时，同时重建手机配对。

## 上限与日志

- 外层 TLS 握手和初次 join 各 10 秒；join 4096 字节上限，拒绝 BOM、重复/未知字段、非规范密钥与无效房间号。
- 等待另一设备最多 120 秒；每房间一台 host 与一台 phone，同角色不能挤掉已有连接。
- 配对后每方向 180 秒无数据即断开；单次转发最多 16 KiB，写缓冲有高低水位，drain 最多等待 10 秒。
- 默认最多 32 房间、64 连接；连接数包含 TLS 握手尚未完成的连接。每 IP 最多 8 个未配对连接、每 60 秒最多 30 次连接尝试，IP 限频表最多 4096 项。
- 上述房间、总连接、每 IP 等待连接、连接频率可通过 --max-rooms / --max-connections / --max-pending-per-ip / --connections-per-minute 调整。网络共享出口较多时，应按真实使用规模调整每 IP 限额。
- 日志只输出固定事件码、计数与时间。不记录 IP、room、密钥、内层令牌、剪贴板或原始异常报文。测试专用密文观察器仅存在于 tests/test_relay.py。
- 一端退出会关闭另一端并清掉房间；优雅停服会取消接受、握手、等待与转发任务。连接和限频状态只在内存中，重启即清空。

原生 TLS 隧道不保证通过所有企业 HTTP 代理。中继也无法使手机绕过操作系统的后台限制，实际手机可用性须单独测试。

## 本地验证

生产无第三方 Python 依赖。测试使用 cryptography 生成每次运行独立、一天有效的测试证书；测试目录和密钥在结束时清理。当前环境已有 cryptography 50.0.2，其他开发环境可安装 requirements-test.txt。

在 server 目录执行：

    python -m unittest discover -s tests -v

真实 Windows 客户端与真实 broker 联调，仍然只用临时 127.0.0.1 端口和内存剪贴板：

    python tests/windows_integration.py --exe ../windows/bin/BridgeSelfTest.exe

测试覆盖真实内层 TLS 双向 Unicode、接近 64 KiB 文本、测试中继仅看到内层密文、错误两层 pin、错误 access、重复角色、分片/粘连前导、过长/无效 JSON、超时、断开与重连不重放、握手中容量上限、每 IP 限额、连接频率和停服清理。

Windows 应用配对 token 的校验与剪贴板 ACK 语义由 Windows/Android 客户端自测验证；broker 没有也不应掌握内层 token。Android 的提供方和真正手机体验不能用 Python/.NET 本地联调代替。
