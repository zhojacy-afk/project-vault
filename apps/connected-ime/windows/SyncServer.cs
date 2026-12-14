using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Threading;

namespace CustomImeBridge
{
    public interface IClipboardAdapter
    {
        event Action<string> Changed;
        bool FiltersOwnWrites { get; }
        bool WriteText(string text);
    }

    public sealed class SyncServer : IDisposable
    {
        private readonly object gate = new object();
        private readonly Identity identity;
        private readonly IClipboardAdapter clipboard;
        private TcpListener listener;
        private TcpClient currentClient;
        private Session active;
        private string suppressText;
        private long suppressUntil;
        private long generation;
        private bool enabled;
        private ManualResetEvent relayCancellation;
        internal Action<Exception> Diagnostics { get; set; }
        public event Action<string> StatusChanged;
        public bool IsRunning { get { lock (gate) return enabled; } }
        public int Port { get; private set; }
        public SyncServer(Identity identity, IClipboardAdapter clipboard)
        {
            this.identity = identity;
            this.clipboard = clipboard;
            clipboard.Changed += OnLocalChanged;
        }
        private void Report(string status)
        {
            var callback = StatusChanged;
            if (callback != null) callback(status);
        }
        public void Start(IPAddress address, int port)
        {
            TcpListener newListener;
            long ticket;
            lock (gate)
            {
                if (enabled) return;
                newListener = new TcpListener(address, port);
                newListener.Start(4);
                listener = newListener;
                Port = ((IPEndPoint)newListener.LocalEndpoint).Port;
                enabled = true;
                ticket = ++generation;
            }
            var thread = new Thread(delegate() { AcceptLoop(newListener, ticket); });
            thread.IsBackground = true;
            thread.Name = "IME Bridge listener";
            thread.Start();
            Report("同步已启用，等待手机连接");
        }
        public void StartRelay(RelayConfig config) { StartRelayForTest(config, null); }
        internal void StartRelayForTest(RelayConfig config, string loopbackOverride)
        {
            if (config == null) throw new ArgumentNullException("config");
            long ticket;
            ManualResetEvent cancel;
            lock (gate)
            {
                if (enabled) throw new InvalidOperationException("请先停用同步，再切换连接方式。");
                enabled = true;
                Port = 0; // This mode never opens an inbound listener.
                ticket = ++generation;
                cancel = new ManualResetEvent(false);
                relayCancellation = cancel;
            }
            var thread = new Thread(delegate() { RelayLoop(config, ticket, cancel, loopbackOverride); });
            thread.IsBackground = true;
            thread.Name = "IME Bridge relay";
            thread.Start();
        }
        private void RelayLoop(RelayConfig config, long ticket, ManualResetEvent cancel, string loopbackOverride)
        {
            int retryMs = 1000;
            try
            {
                while (!cancel.WaitOne(0))
                {
                    var client = new TcpClient();
                    SslStream outer = null;
                    long pairedAt = 0;
                    try
                    {
                        lock (gate)
                        {
                            if (!enabled || generation != ticket) return;
                            currentClient = client;
                        }
                        Report("正在连接中继服务器…");
                        outer = RelayTransport.Connect(client, config, cancel, loopbackOverride);
                        using (var deadline = new Timer(delegate { try { client.Close(); } catch { } }, null, 10000, Timeout.Infinite))
                            RelayTransport.Join(outer, "host", config, identity.Token);
                        Report("中继已连接 · 等待手机上线");
                        using (var deadline = new Timer(delegate { try { client.Close(); } catch { } }, null, 150000, Timeout.Infinite))
                            RelayTransport.AwaitPair(outer);
                        lock (gate) { if (!enabled || generation != ticket) return; }
                        // SslStream over SslStream is intentional: outer TLS ends at
                        // relay; inner TLS authenticates the phone directly to this PC.
                        pairedAt = Protocol.NowMs();
                        Handle(client, ticket, outer, true);
                    }
                    catch (Exception error)
                    {
                        if (Diagnostics != null) Diagnostics(error);
                    }
                    finally
                    {
                        if (outer != null) outer.Dispose();
                        client.Close();
                        lock (gate) { if (Object.ReferenceEquals(currentClient, client)) currentClient = null; }
                    }
                    if (cancel.WaitOne(0)) return;
                    Report("中继连接已断开 · 正在自动重试");
                    if (pairedAt != 0 && Protocol.NowMs() - pairedAt > 60000) retryMs = 1000;
                    if (cancel.WaitOne(retryMs)) return;
                    retryMs = Math.Min(retryMs * 2, 30000);
                }
            }
            finally
            {
                lock (gate) { if (Object.ReferenceEquals(relayCancellation, cancel)) relayCancellation = null; }
                cancel.Dispose();
            }
        }
        private void AcceptLoop(TcpListener server, long ticket)
        {
            try
            {
                while (true)
                {
                    var client = server.AcceptTcpClient();
                    lock (gate)
                    {
                        // One pending OR connected phone. An incoming connection never evicts it.
                        if (!enabled || generation != ticket || currentClient != null)
                        {
                            client.Close();
                            continue;
                        }
                        currentClient = client;
                    }
                    ThreadPool.QueueUserWorkItem(delegate { Handle(client, ticket, null, false); });
                }
            }
            catch (SocketException) { }
            catch (ObjectDisposedException) { }
        }
        private void Handle(TcpClient client, long ticket, Stream transport, bool viaRelay)
        {
            Session session = null;
            Timer authenticationDeadline = null;
            try
            {
                client.NoDelay = true;
                client.ReceiveTimeout = 10000;
                client.SendTimeout = 10000;
                authenticationDeadline = new Timer(delegate { try { client.Close(); } catch { } }, null, 10000, Timeout.Infinite);
                var tls = new SslStream(transport ?? client.GetStream(), false);
                session = new Session(tls);
                tls.ReadTimeout = 10000;
                tls.WriteTimeout = 10000;
                tls.AuthenticateAsServer(identity.Certificate, false, SslProtocols.Tls12, false);
                var reader = new BoundedLineReader(tls);
                string helloLine = reader.ReadLine();
                if (helloLine == null) return;
                var hello = Protocol.Decode(helloLine);
                if (Protocol.String(hello, "type") != "hello" || !Protocol.TokenEquals(identity.Token, Protocol.String(hello, "token")))
                    throw new AuthenticationException("认证失败。");
                string name = Protocol.String(hello, "device");
                if (name.Length > 128) throw new InvalidDataException("设备名称过长。");
                lock (gate)
                {
                    if (!enabled || generation != ticket) return;
                    active = session;
                }
                var ready = Protocol.Message("ready");
                ready["device"] = "Windows";
                session.Send(ready);
                session.Ready = true;
                authenticationDeadline.Dispose();
                authenticationDeadline = null;
                tls.ReadTimeout = 60000;
                Report(viaRelay ? "手机已连接 · 跨网络加密同步中" : "手机已连接 · 文字双向同步中");
                while (true)
                {
                    string line = reader.ReadLine();
                    if (line == null) break;
                    var message = Protocol.Decode(line);
                    string type = Protocol.String(message, "type");
                    if (type == "ping") session.Send(Protocol.Message("pong"));
                    else if (type == "ack")
                    {
                        Guid id;
                        if (!Guid.TryParse(Protocol.String(message, "id"), out id)) throw new InvalidDataException("确认标识无效。");
                    }
                    else if (type == "clip") ReceiveClip(session, message, ticket);
                    else throw new InvalidDataException("未知消息类型。");
                }
            }
            catch (Exception error)
            {
                if (Diagnostics != null) Diagnostics(error);
                // Never log tokens, text, pairing strings, or raw remote error details.
                if (!(error is IOException || error is SocketException || error is AuthenticationException || error is ObjectDisposedException || error is InvalidDataException || error is ArgumentException || error is InvalidOperationException))
                    Report("同步连接出现错误，请重新连接");
            }
            finally
            {
                if (authenticationDeadline != null) authenticationDeadline.Dispose();
                if (session != null) session.Dispose();
                client.Close();
                bool waiting = false;
                lock (gate)
                {
                    if (Object.ReferenceEquals(active, session)) active = null;
                    if (Object.ReferenceEquals(currentClient, client)) currentClient = null;
                    waiting = enabled && generation == ticket;
                }
                if (waiting && !viaRelay) Report("等待手机连接 · 连接中断或认证未通过");
            }
        }
        private void ReceiveClip(Session session, Dictionary<string, object> message, long ticket)
        {
            string id = Protocol.String(message, "id");
            Guid parsedId;
            if (!Guid.TryParse(id, out parsedId)) throw new InvalidDataException("剪贴板标识无效。");
            id = parsedId.ToString("D");
            string text = Protocol.String(message, "text");
            long sentAt = Protocol.Number(message, "sentAt");
            long now = Protocol.NowMs();
            if (sentAt < now - 120000 || sentAt > now + 30000 || !Protocol.ValidText(text) || Protocol.IsPairingSecret(text))
                throw new InvalidDataException("剪贴板内容无效或过期。");
            if (!session.Received.Contains(id))
            {
                lock (gate)
                {
                    if (!enabled || generation != ticket || !Object.ReferenceEquals(active, session)) return;
                    // Native adapters know the exact write sequence. Avoid a second,
                    // content-only filter that could swallow a later user copy.
                    suppressText = clipboard.FiltersOwnWrites ? null : text;
                    suppressUntil = now + 3000;
                }
                if (!clipboard.WriteText(text))
                {
                    lock (gate) { if (suppressText == text) suppressText = null; }
                    return; // No ACK means the write was not applied; never acknowledge failed writes.
                }
                session.Received.Add(id);
            }
            var ack = Protocol.Message("ack");
            ack["id"] = id;
            session.Send(ack);
        }
        private void OnLocalChanged(string text)
        {
            Session target;
            lock (gate)
            {
                if (!enabled || active == null || !active.Ready) return;
                bool isEcho = suppressText != null && suppressUntil >= Protocol.NowMs() && suppressText == text;
                suppressText = null; // Any next change consumes the fallback marker.
                if (isEcho) return;
                target = active;
            }
            if (!Protocol.ValidText(text) || Protocol.IsPairingSecret(text)) return;
            // A single sender preserves ordering and coalesces rapid changes to the latest
            // clipboard value. It cannot build an unbounded work queue or block the UI.
            target.QueueClip(Protocol.Clip(text));
        }
        public void Stop()
        {
            TcpListener stopListener;
            TcpClient stopClient;
            Session stopSession;
            lock (gate)
            {
                enabled = false;
                ++generation;
                stopListener = listener;
                stopClient = currentClient;
                stopSession = active;
                listener = null;
                currentClient = null;
                active = null;
                suppressText = null;
                if (relayCancellation != null) relayCancellation.Set();
            }
            if (stopListener != null) stopListener.Stop();
            if (stopClient != null) stopClient.Close();
            if (stopSession != null) stopSession.Dispose();
            Report("同步已停用");
        }
        public void Dispose() { Stop(); clipboard.Changed -= OnLocalChanged; }

        private sealed class Session : IDisposable
        {
            private readonly object writeGate = new object();
            private readonly object queueGate = new object();
            private readonly SslStream stream;
            private Dictionary<string, object> pendingClip;
            private bool sending, stopped;
            public volatile bool Ready;
            public readonly RecentIds Received = new RecentIds();
            public Session(SslStream stream) { this.stream = stream; }
            public void QueueClip(Dictionary<string, object> message)
            {
                lock (queueGate)
                {
                    if (stopped) return;
                    pendingClip = message;
                    if (sending) return;
                    sending = true;
                }
                ThreadPool.QueueUserWorkItem(delegate
                {
                    while (true)
                    {
                        Dictionary<string, object> next;
                        lock (queueGate)
                        {
                            if (stopped || pendingClip == null) { sending = false; return; }
                            next = pendingClip;
                            pendingClip = null;
                        }
                        try { Send(next); }
                        catch { Dispose(); return; }
                    }
                });
            }
            public void Send(Dictionary<string, object> message)
            {
                byte[] bytes = Protocol.Utf8.GetBytes(Protocol.Encode(message) + "\n");
                if (bytes.Length - 1 > Protocol.MaxLineBytes) throw new InvalidDataException("消息过大。");
                lock (writeGate) { stream.Write(bytes, 0, bytes.Length); stream.Flush(); }
            }
            public void Dispose()
            {
                lock (queueGate) { stopped = true; pendingClip = null; }
                try { stream.Dispose(); } catch { }
            }
        }
    }
}
