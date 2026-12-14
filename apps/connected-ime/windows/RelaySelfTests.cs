using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Threading;

namespace CustomImeBridge
{
    internal static class RelaySelfTests
    {
        public static void Run(Identity pc, Action<string, Action> test)
        {
            test("Relay config strict parsing and protected persistence", delegate
            {
                using (var relay = Identity.Create())
                {
                    string uri = ConfigUri(relay, 443);
                    var config = RelayConfig.Parse(uri);
                    string[] invalid = { uri + "&access=" + relay.Token, uri.Replace("192.168.1.20", "127.0.0.1"), uri.Replace("192.168.1.20", "0.1.2.3"), uri.Replace("192.168.1.20", "224.0.0.1"), uri.Replace("192.168.1.20", "localhost"), uri.Replace("192.168.1.20", "test.LocalHost"), uri + "#fragment", uri.Replace("port=443", "port=0443") };
                    foreach (string value in invalid) { bool failed = false; try { RelayConfig.Parse(value); } catch (FormatException) { failed = true; } Assert(failed, "invalid relay config accepted"); }
                    foreach (string control in new string[] { "\n", "\r\n", "\t", "\0" })
                    {
                        string[] mutants = {
                            uri.Replace("host=192.168.1.20", "host=192.168.1.20" + control),
                            uri.Replace("port=443", "port=443" + control),
                            uri.Replace("fp=" + relay.Fingerprint, "fp=" + relay.Fingerprint + control),
                            "imebridge://relay?access=" + relay.Token + control + "&host=relay.example.com&port=443&fp=" + relay.Fingerprint,
                            uri.Replace("192.168.1.20", "relay" + control + ".example.com"),
                            uri.Replace("192.168.1.20", "relay.ex" + control + "ample.com")
                        };
                        foreach (string value in mutants) { bool failed = false; try { RelayConfig.Parse(value); } catch (FormatException) { failed = true; } Assert(failed, "control character in relay field accepted"); }
                    }
                    Assert(RelayConfig.Parse("\r\n" + uri + "\r\n").Encode() == uri, "outer whitespace should be allowed");
                    Assert(config.PairingUri(pc).Split('&').Length == 7, "pair fields");
                    Assert(RelayConfig.Room(pc.Token).Length == 64 && !RelayConfig.Room(pc.Token).Contains(pc.Token), "room derivation");
                    Assert(RelayConfig.Room(new string('A', 43)) == "cb75793ef6f36683330c450de5ba4acb0ddfaf415f2c3cf6ad341517bcdbe7c9", "cross-platform room test vector mismatch");
                    Assert(!RelayConfig.AllowedAddress(IPAddress.Loopback) && !RelayConfig.AllowedAddress(IPAddress.IPv6Loopback) && RelayConfig.AllowedAddress(IPAddress.Parse("192.168.1.20")), "resolved IP policy mismatch");
                    Assert(Protocol.IsPairingSecret("config: " + uri), "relay config not filtered");
                    string path = Path.Combine(Path.GetTempPath(), "ImeBridge-relay-test-" + Guid.NewGuid().ToString("N") + ".dpapi");
                    try
                    {
                        config.Save(path);
                        Assert(RelayConfig.Load(path).Encode() == uri, "relay DPAPI mismatch");
                        Assert(System.Text.Encoding.UTF8.GetString(File.ReadAllBytes(path)).IndexOf(relay.Token, StringComparison.Ordinal) < 0, "relay key persisted plaintext");
                    }
                    finally { if (File.Exists(path)) File.Delete(path); }
                }
            });
            test("Relay prelude never consumes following inner TLS bytes", delegate
            {
                byte[] data = Protocol.Utf8.GetBytes("{\"v\":1,\"type\":\"paired\"}\nINNER-TLS");
                using (var stream = new MemoryStream(data))
                {
                    Assert(Protocol.String(RelayTransport.Read(stream), "type") == "paired", "prelude mismatch");
                    Assert(stream.ReadByte() == 'I', "inner bytes swallowed");
                }
                bool failed = false;
                try { using (var stream = new MemoryStream(new byte[4097])) RelayTransport.Read(stream); }
                catch (InvalidDataException) { failed = true; }
                Assert(failed, "oversize relay prelude accepted");
                string frame = "{\"v\":1,\"type\":\"paired\"}";
                using (var stream = new MemoryStream(Protocol.Utf8.GetBytes(frame + new string(' ', 4095 - frame.Length) + "\n"))) RelayTransport.Read(stream);
                failed = false;
                try { using (var stream = new MemoryStream(Protocol.Utf8.GetBytes(frame + new string(' ', 4096 - frame.Length) + "\n"))) RelayTransport.Read(stream); }
                catch (InvalidDataException) { failed = true; }
                Assert(failed, "4097-byte prelude accepted");
            });
            test("Strict JSON rejects duplicate extra and noninteger protocol fields", delegate
            {
                string[] invalid = {
                    "{\"v\":1,\"v\":1,\"type\":\"paired\"}",
                    "{\"v\":1,\"\\u0076\":1,\"type\":\"waiting\"}",
                    "{\"v\":1,\"type\":\"waiting\",\"extra\":\"x\"}",
                    "{\"v\":1,\"type\":\"ping\",\"extra\":1}",
                    "{\"v\":1.0,\"type\":\"ping\"}",
                    "{\"v\":01,\"type\":\"ping\"}",
                    "{\"v\":1,\"type\":\"ping\",}",
                    "{\"v\":1,\"type\":\"ping\"}{}",
                    "{'v':1,'type':'ping'}",
                    "{\"v\":1,\"type\":\"hello\",\"token\":\"x\"}"
                };
                foreach (string value in invalid) { bool failed = false; try { Protocol.Decode(value); } catch (InvalidDataException) { failed = true; } Assert(failed, "noncanonical JSON accepted"); }
                Assert(Protocol.String(Protocol.Decode("{\"v\":1,\"type\":\"ack\",\"id\":\"escaped\\n\\u4e2d\"}"), "id") == "escaped\n中", "valid JSON escapes rejected");
            });
            test("Nested TLS relay Unicode round-trip and ciphertext-only forwarding", delegate
            {
                using (var relay = new LoopbackRelay())
                {
                    var clipboard = new MemoryClipboard();
                    using (var server = new SyncServer(pc, clipboard))
                    {
                        server.StartRelayForTest(relay.Config, "127.0.0.1");
                        WaitUntil(delegate { return relay.Joined >= 1; });
                        using (var phone = new Phone(relay.Config, pc, pc.Token))
                        {
                            Assert(server.Port == 0, "relay mode opened inbound listener");
                            clipboard.Emit("电脑跨网络 \ud83d\udcf1 中文");
                            Assert(Protocol.String(phone.Read(), "text") == "电脑跨网络 \ud83d\udcf1 中文", "PC relay text mismatch");
                            phone.Send(Protocol.Clip("手机跨网络 \ud83d\udda5 中文"));
                            Assert(Protocol.String(phone.Read(), "type") == "ack", "relay ACK missing");
                            Assert(clipboard.Text == "手机跨网络 \ud83d\udda5 中文", "phone relay text mismatch");
                            phone.Send(Protocol.Message("ping"));
                            Assert(Protocol.String(phone.Read(), "type") == "pong", "relay echo");
                            Assert(!relay.CapturedContains("手机跨网络") && !relay.CapturedContains(pc.Token), "relay saw application plaintext");
                            server.Stop();
                            Assert(phone.Closed(), "stop did not close nested TLS");
                        }
                    }
                }
            });
            test("Relay wrong certificate fingerprint sends no access key", delegate
            {
                using (var relay = new LoopbackRelay())
                using (var server = new SyncServer(pc, new MemoryClipboard()))
                {
                    var wrong = RelayConfig.Parse(relay.Config.Encode().Replace(relay.Config.Fingerprint, new string('0', 64)));
                    int errors = 0;
                    server.Diagnostics = delegate { Interlocked.Increment(ref errors); };
                    server.StartRelayForTest(wrong, "127.0.0.1");
                    WaitUntil(delegate { return errors > 0; });
                    server.Stop();
                    Assert(relay.Joined == 0, "key sent before fingerprint checked");
                }
            });
            test("Stop while awaiting relay paired cancels and does not reconnect", delegate
            {
                using (var relay = new LoopbackRelay())
                using (var server = new SyncServer(pc, new MemoryClipboard()))
                {
                    server.StartRelayForTest(relay.Config, "127.0.0.1");
                    WaitUntil(delegate { return relay.Joined == 1; });
                    server.Stop();
                    Thread.Sleep(1250);
                    Assert(relay.Joined == 1 && !server.IsRunning, "stopped relay reconnected");
                }
            });
            test("Relay wrong access and inner PC token rejected", delegate
            {
                using (var relay = new LoopbackRelay())
                using (var other = Identity.Create())
                using (var server = new SyncServer(pc, new MemoryClipboard()))
                {
                    var wrong = RelayConfig.Parse(relay.Config.Encode().Replace(relay.Config.Access, other.Token));
                    int errors = 0;
                    server.Diagnostics = delegate { Interlocked.Increment(ref errors); };
                    server.StartRelayForTest(wrong, "127.0.0.1");
                    WaitUntil(delegate { return errors > 0; });
                    server.Stop();
                    Assert(relay.Joined == 0, "wrong access accepted");
                }
                using (var relay = new LoopbackRelay())
                using (var server = new SyncServer(pc, new MemoryClipboard()))
                {
                    server.StartRelayForTest(relay.Config, "127.0.0.1");
                    WaitUntil(delegate { return relay.Joined == 1; });
                    bool rejected = false;
                    try { using (var phone = new Phone(relay.Config, pc, new string('A', 43))) { } }
                    catch (IOException) { rejected = true; }
                    Assert(rejected, "wrong inner token accepted");
                    server.Stop();
                }
            });
            test("Relay reconnect sends only new clipboard changes", delegate
            {
                using (var relay = new LoopbackRelay())
                using (var disconnected = new ManualResetEvent(false))
                {
                    var clipboard = new MemoryClipboard();
                    using (var server = new SyncServer(pc, clipboard))
                    {
                        server.StatusChanged += delegate(string status) { if (status.StartsWith("中继连接已断开", StringComparison.Ordinal)) disconnected.Set(); };
                        server.StartRelayForTest(relay.Config, "127.0.0.1");
                        WaitUntil(delegate { return relay.Joined == 1; });
                        using (var first = new Phone(relay.Config, pc, pc.Token)) { first.Send(Protocol.Message("ping")); Assert(Protocol.String(first.Read(), "type") == "pong", "initial connection failed"); }
                        Assert(disconnected.WaitOne(5000), "disconnect not observed");
                        clipboard.Emit("offline content must not replay");
                        WaitUntil(delegate { return relay.Joined >= 3; });
                        using (var second = new Phone(relay.Config, pc, pc.Token))
                        {
                            second.Send(Protocol.Message("ping"));
                            Assert(Protocol.String(second.Read(), "type") == "pong", "replayed offline history");
                            clipboard.Emit("fresh after reconnect");
                            Assert(Protocol.String(second.Read(), "text") == "fresh after reconnect", "new copy after reconnect missing");
                        }
                        server.Stop();
                    }
                }
            });
            test("Stop interrupts pending outer TLS handshake", delegate
            {
                var pending = new TcpListener(IPAddress.Loopback, 0);
                pending.Start();
                using (var relayIdentity = Identity.Create())
                using (var server = new SyncServer(pc, new MemoryClipboard()))
                {
                    try
                    {
                        var config = RelayConfig.Parse(ConfigUri(relayIdentity, ((IPEndPoint)pending.LocalEndpoint).Port));
                        server.StartRelayForTest(config, "127.0.0.1");
                        using (var socket = pending.AcceptTcpClient())
                        {
                            socket.ReceiveTimeout = 3000;
                            server.Stop();
                            byte[] discard = new byte[4096];
                            bool closed = false;
                            try { while (socket.GetStream().Read(discard, 0, discard.Length) > 0) { } closed = true; }
                            catch (IOException error)
                            {
                                var inner = error.InnerException as SocketException;
                                closed = inner == null || inner.SocketErrorCode != SocketError.TimedOut;
                            }
                            Assert(closed && !server.IsRunning, "pending handshake was not cancelled");
                        }
                    }
                    finally { pending.Stop(); }
                }
            });
        }
        public static void RunExternal(Identity pc, RelayConfig config, Action<string, Action> test)
        {
            test("Actual relay server + Windows nested TLS bidirectional Unicode", delegate
            {
                var clipboard = new MemoryClipboard();
                using (var ready = new ManualResetEvent(false))
                using (var server = new SyncServer(pc, clipboard))
                {
                    server.StatusChanged += delegate(string status) { if (status.StartsWith("中继已连接", StringComparison.Ordinal)) ready.Set(); };
                    server.StartRelayForTest(config, "127.0.0.1");
                    Assert(ready.WaitOne(10000), "external relay host not ready");
                    using (var phone = new Phone(config, pc, pc.Token))
                    {
                        clipboard.Emit("Windows实际服务器联调\ud83d\udcf1");
                        Assert(Protocol.String(phone.Read(), "text") == "Windows实际服务器联调\ud83d\udcf1", "PC text mismatch");
                        phone.Send(Protocol.Clip("phone实际服务器联调\ud83d\udda5"));
                        Assert(Protocol.String(phone.Read(), "type") == "ack", "phone ACK missing");
                        Assert(clipboard.Text == "phone实际服务器联调\ud83d\udda5", "phone text mismatch");
                        phone.Send(Protocol.Message("ping"));
                        Assert(Protocol.String(phone.Read(), "type") == "pong", "echo detected");
                        server.Stop();
                        Assert(phone.Closed(), "nested stop failed");
                    }
                }
            });
        }
        private static string ConfigUri(Identity relay, int port) { return "imebridge://relay?host=192.168.1.20&port=" + port + "&fp=" + relay.Fingerprint + "&access=" + relay.Token; }
        private static void Assert(bool value, string reason) { if (!value) throw new Exception(reason); }
        private static void WaitUntil(Func<bool> predicate)
        {
            DateTime deadline = DateTime.UtcNow.AddSeconds(10);
            while (!predicate()) { if (DateTime.UtcNow > deadline) throw new Exception("Relay test timed out"); Thread.Sleep(10); }
        }
        private sealed class MemoryClipboard : IClipboardAdapter
        {
            public event Action<string> Changed;
            public bool FiltersOwnWrites { get { return true; } }
            public string Text;
            public void Emit(string text) { Text = text; if (Changed != null) Changed(text); }
            public bool WriteText(string text) { Text = text; return true; }
        }
        private sealed class Phone : IDisposable
        {
            private readonly TcpClient socket = new TcpClient();
            private readonly ManualResetEvent cancel = new ManualResetEvent(false);
            private SslStream outer, inner;
            private BoundedLineReader reader;
            public Phone(RelayConfig config, Identity pc, string token)
            {
                try
                {
                    outer = RelayTransport.Connect(socket, config, cancel, "127.0.0.1");
                    RelayTransport.Join(outer, "phone", config, pc.Token);
                    RelayTransport.AwaitPair(outer);
                    inner = new SslStream(outer, false, delegate(object sender, X509Certificate certificate, X509Chain chain, SslPolicyErrors errors)
                    {
                        using (var hash = SHA256.Create()) return Protocol.TokenEquals(pc.Fingerprint, BitConverter.ToString(hash.ComputeHash(certificate.GetRawCertData())).Replace("-", "").ToLowerInvariant());
                    });
                    inner.ReadTimeout = 4000;
                    inner.WriteTimeout = 4000;
                    inner.AuthenticateAsClient("Custom IME Bridge", null, SslProtocols.Tls12, false);
                    reader = new BoundedLineReader(inner);
                    var hello = Protocol.Message("hello"); hello["token"] = token; hello["device"] = "内存中继手机";
                    Send(hello);
                    Assert(Protocol.String(Read(), "type") == "ready", "inner ready missing");
                }
                catch { Dispose(); throw; }
            }
            public void Send(Dictionary<string, object> message) { byte[] bytes = Protocol.Utf8.GetBytes(Protocol.Encode(message) + "\n"); inner.Write(bytes, 0, bytes.Length); inner.Flush(); }
            public Dictionary<string, object> Read() { string line = reader.ReadLine(); if (line == null) throw new EndOfStreamException(); return Protocol.Decode(line); }
            public bool Closed() { try { return reader.ReadLine() == null; } catch (IOException) { return true; } }
            public void Dispose() { socket.Close(); if (inner != null) inner.Dispose(); if (outer != null) outer.Dispose(); cancel.Dispose(); }
        }
        // Test-only relay. Binds loopback, never reads any real clipboard, and forwards
        // raw inner TLS bytes without possessing the PC's certificate or private key.
        private sealed class LoopbackRelay : IDisposable
        {
            private readonly Identity identity = Identity.Create();
            private readonly TcpListener listener = new TcpListener(IPAddress.Loopback, 0);
            private readonly object gate = new object();
            private readonly List<TcpClient> clients = new List<TcpClient>();
            private readonly MemoryStream captured = new MemoryStream();
            private Endpoint host, phone;
            private bool disposed;
            private int joined;
            public int Joined { get { return joined; } }
            public readonly RelayConfig Config;
            public LoopbackRelay()
            {
                listener.Start();
                Config = RelayConfig.Parse(ConfigUri(identity, ((IPEndPoint)listener.LocalEndpoint).Port));
                var accept = new Thread(Accept); accept.IsBackground = true; accept.Start();
            }
            private void Accept()
            {
                try
                {
                    while (true)
                    {
                        var client = listener.AcceptTcpClient();
                        lock (gate) { if (disposed) { client.Close(); return; } clients.Add(client); }
                        ThreadPool.QueueUserWorkItem(delegate { Serve(client); });
                    }
                }
                catch (SocketException) { }
                catch (ObjectDisposedException) { }
            }
            private void Serve(TcpClient client)
            {
                Endpoint endpoint = null;
                try
                {
                    var outer = new SslStream(client.GetStream(), false);
                    endpoint = new Endpoint(client, outer);
                    outer.ReadTimeout = 10000; outer.WriteTimeout = 10000;
                    outer.AuthenticateAsServer(identity.Certificate, false, SslProtocols.Tls12, false);
                    var join = RelayTransport.Read(outer);
                    if (join.Count != 5 || Protocol.String(join, "type") != "join" || !Protocol.TokenEquals(identity.Token, Protocol.String(join, "access"))) return;
                    endpoint.Room = Protocol.String(join, "room");
                    string role = Protocol.String(join, "role");
                    lock (gate)
                    {
                        if ((role == "host" && host != null) || (role == "phone" && phone != null) || (role != "host" && role != "phone")) return;
                        if (role == "host") host = endpoint; else phone = endpoint;
                        RelayTransport.Write(outer, Protocol.Message("waiting"));
                        Interlocked.Increment(ref joined);
                        if (host != null && phone != null && host.Room == phone.Room)
                        {
                            RelayTransport.Write(host.Tls, Protocol.Message("paired"));
                            RelayTransport.Write(phone.Tls, Protocol.Message("paired"));
                            Endpoint h = host, p = phone;
                            ThreadPool.QueueUserWorkItem(delegate { Pump(h, p); });
                            ThreadPool.QueueUserWorkItem(delegate { Pump(p, h); });
                        }
                    }
                    endpoint.Done.WaitOne();
                }
                catch (Exception) { }
                finally
                {
                    if (endpoint != null) endpoint.Close(); else client.Close();
                    lock (gate) { if (host == endpoint) host = null; if (phone == endpoint) phone = null; }
                }
            }
            private void Pump(Endpoint from, Endpoint to)
            {
                try
                {
                    byte[] bytes = new byte[16384];
                    while (true)
                    {
                        int count = from.Tls.Read(bytes, 0, bytes.Length);
                        if (count == 0) return;
                        lock (captured) { if (captured.Length < 1048576) captured.Write(bytes, 0, count); }
                        to.Tls.Write(bytes, 0, count); to.Tls.Flush();
                    }
                }
                catch (Exception) { }
                finally { from.Close(); to.Close(); }
            }
            public bool CapturedContains(string text)
            {
                lock (captured) { return System.Text.Encoding.UTF8.GetString(captured.ToArray()).IndexOf(text, StringComparison.Ordinal) >= 0; }
            }
            public void Dispose()
            {
                lock (gate)
                {
                    disposed = true; listener.Stop();
                    if (host != null) host.Close(); if (phone != null) phone.Close();
                    foreach (var client in clients) client.Close();
                }
                identity.Dispose();
            }
            private sealed class Endpoint
            {
                public readonly TcpClient Client;
                public readonly SslStream Tls;
                public readonly ManualResetEvent Done = new ManualResetEvent(false);
                public string Room;
                public Endpoint(TcpClient client, SslStream tls) { Client = client; Tls = tls; }
                public void Close() { Client.Close(); try { Tls.Dispose(); } catch { } Done.Set(); }
            }
        }
    }
}
