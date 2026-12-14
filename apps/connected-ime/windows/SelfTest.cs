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
    // All clipboard operations here target MemoryClipboard. Never references System.Windows.Forms.
    internal static class SelfTest
    {
        private static int count;
        private static Identity identity;
        private static int Main(string[] args)
        {
            try
            {
                identity = Identity.Create();
                if (args.Length == 2 && args[0] == "--relay-config")
                {
                    RelaySelfTests.RunExternal(identity, RelayConfig.Parse(File.ReadAllText(args[1])), Test);
                    Console.WriteLine("RESULT: PASS ({0} external relay tests). Loopback + in-memory clipboard only.", count);
                    return 0;
                }
                Test("CurrentUser DPAPI credential round-trip", delegate
                {
                    string path = Path.Combine(Path.GetTempPath(), "ImeBridge-selftest-" + Guid.NewGuid().ToString("N") + ".dpapi");
                    try
                    {
                        identity.Save(path);
                        using (var restored = Identity.LoadOrCreate(path))
                        {
                            Assert(restored.Token == identity.Token, "DPAPI token mismatch");
                            Assert(restored.Fingerprint == identity.Fingerprint && restored.Certificate.HasPrivateKey, "DPAPI key mismatch");
                        }
                        Assert(System.Text.Encoding.UTF8.GetString(File.ReadAllBytes(path)).IndexOf(identity.Token, StringComparison.Ordinal) < 0, "plaintext token persisted");
                    }
                    finally { if (File.Exists(path)) File.Delete(path); }
                });
                Test("Invalid UTF-16 input rejected without crashing", delegate { Assert(!Protocol.ValidText("invalid \ud800"), "invalid surrogate accepted"); });
                Test("Windows clipboard exclusion metadata policy", delegate
                {
                    Assert(ClipboardPolicy.CanSync(false, null, null), "ordinary text blocked");
                    Assert(ClipboardPolicy.CanSync(false, 1, 1), "explicit nonprivate text blocked");
                    Assert(!ClipboardPolicy.CanSync(true, 1, 1), "monitor exclusion ignored");
                    Assert(!ClipboardPolicy.CanSync(false, 0, null), "history exclusion ignored");
                    Assert(!ClipboardPolicy.CanSync(false, null, 0), "cloud exclusion ignored");
                });
                Test("Clipboard sequence filter distinguishes equal text from a new copy", delegate
                {
                    var filter = new ClipboardSequenceFilter();
                    filter.Remember(100);
                    Assert(filter.IsOwnWrite(100), "own write was not filtered");
                    Assert(filter.IsOwnWrite(100), "repeated own notification leaked");
                    Assert(!filter.IsOwnWrite(102), "coalesced later copy was filtered");
                    Assert(!filter.IsOwnWrite(103), "later sequence was filtered");
                });
                Test("TLS 1.2 + pinned certificate + no startup history", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        Assert(peer.Tls.SslProtocol == SslProtocols.Tls12, "TLS protocol");
                        peer.Send(Protocol.Message("ping"));
                        Assert(Protocol.String(peer.Read(), "type") == "pong", "unexpected startup clipboard");
                    }
                });
                Test("Windows to phone UTF-8 text", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        fixture.Clipboard.Emit("中文 / emoji \ud83d\udcf1 / line\nnext");
                        var received = peer.Read();
                        Assert(Protocol.String(received, "type") == "clip", "clip expected");
                        Assert(Protocol.String(received, "text") == fixture.Clipboard.Text, "text mismatch");
                    }
                });
                Test("Phone to Windows + ACK + echo suppression + deduplication", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        var clip = Protocol.Clip("来自手机的模拟文字");
                        peer.Send(clip);
                        Assert(Protocol.String(peer.Read(), "type") == "ack", "ACK expected");
                        Assert(fixture.Clipboard.Text == "来自手机的模拟文字", "clipboard mismatch");
                        peer.Send(clip);
                        Assert(Protocol.String(peer.Read(), "type") == "ack", "duplicate must ACK");
                        Assert(fixture.Clipboard.Writes == 1, "duplicate was applied");
                        peer.Send(Protocol.Message("ping"));
                        Assert(Protocol.String(peer.Read(), "type") == "pong", "received text echoed");
                    }
                });
                Test("Rapid clipboard changes end at latest value", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        for (int i = 0; i < 100; i++) fixture.Clipboard.Emit("latest-" + i);
                        int previous = -1;
                        while (previous < 99)
                        {
                            var message = peer.Read();
                            int next = Int32.Parse(Protocol.String(message, "text").Substring(7));
                            Assert(next > previous, "clipboard changes reordered");
                            previous = next;
                        }
                    }
                });
                Test("Fallback echo marker is consumed by Y before user copies X again", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        fixture.Clipboard.EchoWrites = false;
                        peer.Send(Protocol.Clip("X"));
                        Assert(Protocol.String(peer.Read(), "type") == "ack", "ACK expected");
                        fixture.Clipboard.Emit("Y");
                        Assert(Protocol.String(peer.Read(), "text") == "Y", "Y missing");
                        fixture.Clipboard.Emit("X");
                        Assert(Protocol.String(peer.Read(), "text") == "X", "user X was falsely suppressed");
                    }
                });
                Test("Native-filter contract preserves remote X then local Y then local X", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        fixture.Clipboard.FilterOwnWrites = true;
                        peer.Send(Protocol.Clip("X"));
                        Assert(Protocol.String(peer.Read(), "type") == "ack", "ACK expected");
                        fixture.Clipboard.Emit("Y");
                        Assert(Protocol.String(peer.Read(), "text") == "Y", "Y missing");
                        fixture.Clipboard.Emit("X");
                        Assert(Protocol.String(peer.Read(), "text") == "X", "user X was falsely suppressed");
                    }
                });
                Test("Coalesced later copy of X survives native-filter contract", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        fixture.Clipboard.FilterOwnWrites = true;
                        peer.Send(Protocol.Clip("X"));
                        Assert(Protocol.String(peer.Read(), "type") == "ack", "ACK expected");
                        // Native event coalescing can skip intermediate Y; final X has
                        // a new OS sequence and must reach the service as a local copy.
                        fixture.Clipboard.Emit("X");
                        Assert(Protocol.String(peer.Read(), "text") == "X", "coalesced user X was falsely suppressed");
                    }
                });
                Test("Wrong token rejected", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = new Peer(fixture.Server.Port, identity.Fingerprint))
                    {
                        peer.Hello(new string('x', 43));
                        Assert(peer.Closed(), "wrong token accepted");
                    }
                });
                Test("Certificate fingerprint mismatch rejected", delegate
                {
                    using (var fixture = new Fixture(identity))
                    {
                        bool rejected = false;
                        try { using (var peer = new Peer(fixture.Server.Port, new string('0', 64))) { } }
                        catch (AuthenticationException) { rejected = true; }
                        catch (IOException) { rejected = true; }
                        Assert(rejected, "wrong fingerprint accepted");
                    }
                });
                RejectClip("Over 64 KiB text rejected", new string('\u4e2d', 21846), 0);
                RejectClip("Whitespace-only text rejected", " \t\n ", 0);
                RejectClip("Expired text rejected", "expired", -121000);
                RejectClip("Future text rejected", "future", 31000);
                RejectClip("Pairing secret inbound rejected", identity.PairingUri("127.0.0.1", 42179), 0);
                RejectClip("Embedded pairing secret inbound rejected", "配对码：\n" + identity.PairingUri("127.0.0.1", 42179), 0);
                Test("64 KiB boundary accepted", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        peer.Send(Protocol.Clip(new string('a', Protocol.MaxTextBytes)));
                        Assert(Protocol.String(peer.Read(), "type") == "ack", "boundary refused");
                        Assert(fixture.Clipboard.Text.Length == Protocol.MaxTextBytes, "truncated text");
                    }
                });
                Test("Over 512 KiB wire line rejected", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        try { peer.Raw(new string('x', Protocol.MaxLineBytes + 1) + "\n"); } catch (IOException) { }
                        Assert(peer.Closed(), "oversize wire line accepted");
                        Assert(fixture.Clipboard.Writes == 0, "oversize content applied");
                    }
                });
                Test("Pairing string outbound is never transmitted", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        fixture.Clipboard.Emit("配对码：\n" + identity.PairingUri("127.0.0.1", 42179));
                        peer.Send(Protocol.Message("ping"));
                        Assert(Protocol.String(peer.Read(), "type") == "pong", "pairing string leaked");
                    }
                });
                Test("New connection cannot evict connected phone", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var first = fixture.Connect(identity.Token))
                    {
                        bool refused = false;
                        try { using (var second = new Peer(fixture.Server.Port, identity.Fingerprint)) { second.Hello(identity.Token); refused = second.Closed(); } }
                        catch (IOException) { refused = true; }
                        catch (AuthenticationException) { refused = true; }
                        Assert(refused, "second phone accepted");
                        first.Send(Protocol.Message("ping"));
                        Assert(Protocol.String(first.Read(), "type") == "pong", "original phone disconnected");
                    }
                });
                Test("Failed clipboard write is not ACKed", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var peer = fixture.Connect(identity.Token))
                    {
                        fixture.Clipboard.RefuseWrites = true;
                        peer.Send(Protocol.Clip("cannot apply"));
                        peer.Send(Protocol.Message("ping"));
                        Assert(Protocol.String(peer.Read(), "type") == "pong", "failed write acknowledged");
                    }
                });
                Test("LRU retains last 128 IDs", delegate
                {
                    var ids = new RecentIds();
                    for (int i = 0; i < 128; i++) ids.Add(i.ToString());
                    Assert(ids.Contains("0"), "initial missing");
                    ids.Add("128");
                    Assert(ids.Contains("0") && !ids.Contains("1"), "LRU recency not honored");
                });
                Test("Stop closes TLS socket and listener; restart sends no history", delegate
                {
                    using (var fixture = new Fixture(identity))
                    {
                        using (var first = fixture.Connect(identity.Token))
                        {
                            int port = fixture.Server.Port;
                            fixture.Server.Stop();
                            Assert(first.Closed(), "active socket stayed open");
                            bool refused = false;
                            try { using (var socket = new TcpClient()) socket.Connect(IPAddress.Loopback, port); }
                            catch (SocketException) { refused = true; }
                            Assert(refused, "listener stayed open");
                        }
                        fixture.Clipboard.Emit("unsent while stopped");
                        fixture.Server.Start(IPAddress.Loopback, 0);
                        using (var second = fixture.Connect(identity.Token))
                        {
                            second.Send(Protocol.Message("ping"));
                            Assert(Protocol.String(second.Read(), "type") == "pong", "old clipboard replayed");
                        }
                    }
                });
                Test("Revoked pairing token rejected", delegate
                {
                    using (var separateIdentity = Identity.Create())
                    using (var fixture = new Fixture(separateIdentity))
                    {
                        string oldToken = separateIdentity.Token;
                        fixture.Server.Stop();
                        separateIdentity.RotateToken();
                        fixture.Server.Start(IPAddress.Loopback, 0);
                        using (var peer = new Peer(fixture.Server.Port, separateIdentity.Fingerprint))
                        {
                            peer.Hello(oldToken);
                            Assert(peer.Closed(), "revoked token accepted");
                        }
                    }
                });
                Test("Pending unauthenticated connection expires in ten seconds", delegate
                {
                    using (var fixture = new Fixture(identity))
                    using (var pending = new TcpClient())
                    {
                        pending.Connect(IPAddress.Loopback, fixture.Server.Port);
                        pending.ReceiveTimeout = 13000;
                        var buffer = new byte[1];
                        bool closed;
                        try { closed = pending.GetStream().Read(buffer, 0, 1) == 0; }
                        catch (IOException) { closed = true; }
                        Assert(closed, "unauthenticated connection stayed open");
                    }
                });
                RelaySelfTests.Run(identity, Test);
                Console.WriteLine("RESULT: PASS ({0} tests). Loopback TLS + in-memory clipboard only; no Android or real clipboard test.", count);
                return 0;
            }
            catch (Exception error) { Console.Error.WriteLine("FAIL: " + error); return 1; }
            finally { if (identity != null) identity.Dispose(); }
        }
        private static void RejectClip(string name, string text, long offset)
        {
            Test(name, delegate
            {
                using (var fixture = new Fixture(identity))
                using (var peer = fixture.Connect(identity.Token))
                {
                    var clip = Protocol.Clip(text);
                    clip["sentAt"] = Protocol.NowMs() + offset;
                    peer.Send(clip);
                    Assert(peer.Closed(), "invalid clip accepted");
                    Assert(fixture.Clipboard.Writes == 0, "invalid clip applied");
                }
            });
        }
        private static void Test(string name, Action action) { action(); count++; Console.WriteLine("PASS {0:00}: {1}", count, name); }
        private static void Assert(bool ok, string message) { if (!ok) throw new Exception(message); }

        private sealed class MemoryClipboard : IClipboardAdapter
        {
            public event Action<string> Changed;
            public string Text = "startup clipboard must not be sent";
            public int Writes;
            public bool RefuseWrites;
            public bool EchoWrites = true;
            public bool FilterOwnWrites;
            public bool FiltersOwnWrites { get { return FilterOwnWrites; } }
            public void Emit(string text) { Text = text; var callback = Changed; if (callback != null) callback(text); }
            public bool WriteText(string text)
            {
                if (RefuseWrites) return false;
                Interlocked.Increment(ref Writes);
                Text = text;
                if (EchoWrites && !FilterOwnWrites) Emit(text);
                return true;
            }
        }
        private sealed class Fixture : IDisposable
        {
            public readonly MemoryClipboard Clipboard = new MemoryClipboard();
            public readonly SyncServer Server;
            private readonly Identity identity;
            public Fixture(Identity identity)
            {
                this.identity = identity;
                Server = new SyncServer(identity, Clipboard);
                if (Environment.GetEnvironmentVariable("IMEBRIDGE_TEST_VERBOSE") == "1") Server.Diagnostics = delegate(Exception error) { Console.Error.WriteLine(error.ToString()); };
                Server.Start(IPAddress.Loopback, 0);
            }
            public Peer Connect(string token)
            {
                var peer = new Peer(Server.Port, identity.Fingerprint);
                peer.Hello(token);
                Assert(Protocol.String(peer.Read(), "type") == "ready", "READY expected");
                return peer;
            }
            public void Dispose() { Server.Dispose(); }
        }
        private sealed class Peer : IDisposable
        {
            private readonly TcpClient client;
            public readonly SslStream Tls;
            private readonly BoundedLineReader reader;
            public Peer(int port, string fingerprint)
            {
                client = new TcpClient();
                try
                {
                    client.Connect(IPAddress.Loopback, port);
                    Tls = new SslStream(client.GetStream(), false, delegate(object sender, X509Certificate certificate, X509Chain chain, SslPolicyErrors errors)
                    {
                        if (certificate == null) return false;
                        using (var hash = SHA256.Create())
                            return Protocol.TokenEquals(fingerprint, BitConverter.ToString(hash.ComputeHash(certificate.GetRawCertData())).Replace("-", "").ToLowerInvariant());
                    });
                    Tls.ReadTimeout = 3000;
                    Tls.WriteTimeout = 3000;
                    Tls.AuthenticateAsClient("Custom IME Bridge", null, SslProtocols.Tls12, false);
                    reader = new BoundedLineReader(Tls);
                }
                catch { if (Tls != null) Tls.Dispose(); client.Close(); throw; }
            }
            public void Hello(string token) { var hello = Protocol.Message("hello"); hello["token"] = token; hello["device"] = "内存测试手机"; Send(hello); }
            public void Send(Dictionary<string, object> message) { Raw(Protocol.Encode(message) + "\n"); }
            public void Raw(string text) { byte[] bytes = Protocol.Utf8.GetBytes(text); Tls.Write(bytes, 0, bytes.Length); Tls.Flush(); }
            public Dictionary<string, object> Read() { string line = reader.ReadLine(); if (line == null) throw new EndOfStreamException("peer disconnected"); return Protocol.Decode(line); }
            public bool Closed()
            {
                try { return reader.ReadLine() == null; }
                catch (IOException error)
                {
                    var socketError = error.InnerException as SocketException;
                    if (socketError != null && socketError.SocketErrorCode == SocketError.TimedOut) return false;
                    return true;
                }
            }
            public void Dispose() { Tls.Dispose(); client.Close(); }
        }
    }
}
