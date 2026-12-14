using System;
using System.Collections.Generic;
using System.IO;
using System.Diagnostics;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Threading;

namespace CustomImeBridge
{
    internal static class RelayTransport
    {
        internal static SslStream Connect(TcpClient client, RelayConfig config, WaitHandle cancel, string testHost)
        {
            var deadlineWatch = Stopwatch.StartNew();
            IPAddress address;
            if (testHost != null)
            {
                address = IPAddress.Parse(testHost);
                if (!IPAddress.IsLoopback(address)) throw new InvalidOperationException("测试覆盖仅限 loopback。");
            }
            else if (!IPAddress.TryParse(config.Host, out address))
            {
                IAsyncResult lookup = Dns.BeginGetHostAddresses(config.Host, null, null);
                using (lookup.AsyncWaitHandle)
                {
                    if (WaitHandle.WaitAny(new WaitHandle[] { lookup.AsyncWaitHandle, cancel }, 10000) != 0) throw new IOException("中继地址解析已取消或超时。");
                    IPAddress[] results = Dns.EndGetHostAddresses(lookup);
                    foreach (IPAddress candidate in results) if (RelayConfig.AllowedAddress(candidate)) { address = candidate; break; }
                }
                if (address == null) throw new IOException("中继没有可用的 IPv4 地址。");
            }
            if (testHost == null && !RelayConfig.AllowedAddress(address)) throw new IOException("中继地址不允许。");
            int remaining = 10000 - (int)deadlineWatch.ElapsedMilliseconds;
            if (remaining <= 0 || cancel.WaitOne(0)) throw new IOException("中继连接已取消或超时。");
            IAsyncResult connect = client.BeginConnect(address, config.Port, null, null);
            using (connect.AsyncWaitHandle)
            {
                int result = WaitHandle.WaitAny(new WaitHandle[] { connect.AsyncWaitHandle, cancel }, remaining);
                if (result != 0) throw new IOException("中继连接已取消或超时。");
                client.EndConnect(connect);
            }
            client.NoDelay = true;
            var tls = new SslStream(client.GetStream(), false, delegate(object sender, X509Certificate certificate, X509Chain chain, SslPolicyErrors errors)
            {
                if (certificate == null) return false;
                using (var actual = new X509Certificate2(certificate))
                using (var hash = SHA256.Create())
                {
                    DateTime now = DateTime.UtcNow;
                    if (now < actual.NotBefore.ToUniversalTime() || now > actual.NotAfter.ToUniversalTime()) return false;
                    return Protocol.TokenEquals(config.Fingerprint, BitConverter.ToString(hash.ComputeHash(actual.RawData)).Replace("-", "").ToLowerInvariant());
                }
            });
            try
            {
                tls.ReadTimeout = 10000;
                tls.WriteTimeout = 10000;
                using (var deadline = new Timer(delegate { try { client.Close(); } catch { } }, null, 10000, Timeout.Infinite))
                    tls.AuthenticateAsClient(config.Host, null, SslProtocols.Tls12, false);
                return tls;
            }
            catch { tls.Dispose(); throw; }
        }
        internal static void Join(SslStream outer, string role, RelayConfig config, string token)
        {
            var join = Protocol.Message("join");
            join["role"] = role;
            join["access"] = config.Access;
            join["room"] = RelayConfig.Room(token);
            Write(outer, join);
            outer.ReadTimeout = 10000;
            Expect(outer, "waiting");
        }
        internal static void AwaitPair(SslStream outer)
        {
            outer.ReadTimeout = 150000;
            Expect(outer, "paired");
        }
        internal static void Write(Stream stream, Dictionary<string, object> message)
        {
            byte[] bytes = Protocol.Utf8.GetBytes(Protocol.Encode(message) + "\n");
            if (bytes.Length > 4096) throw new InvalidDataException("中继前导超限。");
            stream.Write(bytes, 0, bytes.Length);
            stream.Flush();
        }
        internal static Dictionary<string, object> Read(Stream stream)
        {
            // Never buffer beyond LF: the next byte may already be inner TLS data.
            using (var bytes = new MemoryStream())
            {
                while (true)
                {
                    int value = stream.ReadByte();
                    if (value < 0) throw new EndOfStreamException();
                    if (value == 10) return Protocol.Decode(Protocol.Utf8.GetString(bytes.ToArray()));
                    if (bytes.Length >= 4095) throw new InvalidDataException("中继前导超限。");
                    bytes.WriteByte((byte)value);
                }
            }
        }
        private static void Expect(Stream stream, string type)
        {
            var message = Read(stream);
            if (message.Count != 2 || Protocol.String(message, "type") != type) throw new InvalidDataException("中继协议不匹配。");
        }
    }
}
