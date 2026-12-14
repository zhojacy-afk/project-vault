package com.yuyan.bridge;

import android.os.SystemClock;
import android.util.JsonReader;
import android.util.JsonToken;
import java.io.BufferedInputStream;
import java.io.BufferedOutputStream;
import java.io.ByteArrayOutputStream;
import java.io.EOFException;
import java.io.IOException;
import java.io.StringReader;
import java.net.InetSocketAddress;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.ByteBuffer;
import java.nio.CharBuffer;
import java.nio.charset.CodingErrorAction;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Locale;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Future;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.Executors;
import java.util.concurrent.ThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import org.json.JSONObject;
import org.conscrypt.Conscrypt;

/** TLS 1.2, certificate pinning, bounded frames; no offline clipboard queue. */
public final class BridgeClient {
    public interface Listener {
        void onStatus(String status);
        /** Must call applied(true) only after the system clipboard write succeeds. */
        void onClipboard(String text, Receipt receipt);
        void onFatal(String status);
    }
    public interface Receipt {
        boolean isCurrent();
        void applied(boolean success);
    }
    private static final int MAX_LINE = 524288;
    private static final int MAX_TEXT = 65536;
    private final PairingConfig config;
    private final Listener listener;
    private final Object socketLock = new Object();
    private final ThreadPoolExecutor writer = new ThreadPoolExecutor(1, 1, 0L, TimeUnit.MILLISECONDS,
            new ArrayBlockingQueue<Runnable>(16), r -> new Thread(r, "ImeBridge-write"),
            new ThreadPoolExecutor.AbortPolicy());
    private final ScheduledExecutorService heartbeat = Executors.newSingleThreadScheduledExecutor(
            r -> new Thread(r, "ImeBridge-heartbeat"));
    private final ExecutorService resolver = Executors.newSingleThreadExecutor(r -> {
        Thread thread = new Thread(r, "ImeBridge-dns");
        thread.setDaemon(true);
        return thread;
    });
    private volatile Future<InetAddress[]> resolving;
    private volatile boolean running;
    private volatile Session session;
    private Socket connectingSocket;
    private Thread reader;

    private static final class Session {
        final SSLSocket socket;
        final BufferedInputStream input;
        final BufferedOutputStream output;
        volatile boolean ready;
        volatile long lastRead = SystemClock.elapsedRealtime();
        final LinkedHashMap<String, Boolean> received = new LinkedHashMap<>(128, 0.75f, true);
        final Set<String> pending = new HashSet<>();
        Session(SSLSocket socket) throws IOException {
            this.socket = socket;
            input = new BufferedInputStream(socket.getInputStream());
            output = new BufferedOutputStream(socket.getOutputStream());
        }
    }
    private static final class ProtocolFailure extends IOException { }
    private static final class AuthFailure extends IOException { }
    private static final class CertificatePinFailure extends IOException {
        final boolean relay;
        CertificatePinFailure(boolean relay) { this.relay = relay; }
    }
    private static final class RelayAuthFailure extends IOException { }
    private static final class RelayWaitFailure extends IOException { }

    public BridgeClient(PairingConfig config, Listener listener) {
        this.config = config;
        this.listener = listener;
    }

    public synchronized void start() {
        if (running) return;
        running = true;
        heartbeat.scheduleWithFixedDelay(() -> {
            Session s = session;
            if (!running || s == null || !s.ready) return;
            if (SystemClock.elapsedRealtime() - s.lastRead > 65000) close(s.socket);
            else enqueue(s, message("ping"));
        }, 25, 25, TimeUnit.SECONDS);
        reader = new Thread(this::connectLoop, "ImeBridge-read");
        reader.start();
    }

    public boolean isReady() {
        Session s = session;
        return running && s != null && s.ready && !s.socket.isClosed();
    }

    public void stop() {
        running = false;
        synchronized (socketLock) {
            if (connectingSocket != null) close(connectingSocket);
            if (session != null) { session.ready = false; close(session.socket); }
            session = null;
        }
        if (reader != null) reader.interrupt();
        Future<InetAddress[]> lookup = resolving;
        if (lookup != null) lookup.cancel(true);
        resolver.shutdownNow();
        heartbeat.shutdownNow();
        writer.shutdownNow();
    }

    public void sendClipboard(String text) {
        Session s = session;
        if (!isReady() || !isAllowedText(text)) return;
        JSONObject clip = message("clip");
        try {
            clip.put("id", UUID.randomUUID().toString());
            clip.put("text", text);
            clip.put("sentAt", System.currentTimeMillis());
        } catch (Exception ignored) { return; }
        enqueue(s, clip);
    }

    public static boolean isAllowedText(String text) {
        if (text == null || text.isEmpty() || text.length() > MAX_TEXT
                || text.toLowerCase(Locale.ROOT).contains("imebridge://")) return false;
        boolean visible = false;
        for (int i = 0; i < text.length();) {
            int cp = text.codePointAt(i);
            if (!Character.isWhitespace(cp) && !Character.isSpaceChar(cp)) visible = true;
            i += Character.charCount(cp);
        }
        if (!visible) return false;
        try {
            return StandardCharsets.UTF_8.newEncoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).encode(CharBuffer.wrap(text)).remaining() <= MAX_TEXT;
        } catch (Exception ignored) { return false; }
    }

    private void connectLoop() {
        long retry = 1000;
        while (running) {
            Session connected = null;
            long connectedAt = 0;
            try {
                listener.onStatus(config.relay ? "正在连接中继服务…" : "正在连接电脑…");
                connected = connect();
                connectedAt = SystemClock.elapsedRealtime();
                listener.onStatus(config.relay ? "已连接电脑 · 跨网络加密同步新文字" : "已连接 · 仅同步新复制的文字");
                while (running && session == connected) receive(connected, readMessage(connected));
            } catch (CertificatePinFailure failure) {
                if (running) listener.onFatal(failure.relay
                        ? "中继证书校验失败 · 请在电脑端核对中继配置并重新配对"
                        : "电脑证书校验失败 · 请在电脑端重新生成并核对配对信息");
                running = false;
            } catch (RelayAuthFailure failure) {
                if (running) listener.onStatus("中继连接中断或接入未通过 · 请检查中继配置，正在重试");
            } catch (RelayWaitFailure failure) {
                if (running) listener.onStatus("等待电脑连接中继超时 · 请启动电脑端同步，正在重试");
            } catch (AuthFailure failure) {
                if (running) listener.onStatus("连接中断或电脑配对未通过 · 请检查电脑端，正在重试");
            } catch (ProtocolFailure failure) {
                if (running) listener.onFatal("同步协议不匹配 · 请更新两端程序后重新连接");
                running = false;
            } catch (Exception failure) {
                if (running) listener.onStatus(config.relay
                        ? "中继连接不可用 · 请确认服务已部署且两端能访问，正在重试"
                        : "连接已断开 · 请开启电脑端并连接同一局域网，正在重试");
            } finally {
                synchronized (socketLock) {
                    if (connectingSocket != null) { close(connectingSocket); connectingSocket = null; }
                    if (session != null) { session.ready = false; close(session.socket); session = null; }
                }
                writer.getQueue().clear();
            }
            if (!running) break;
            if (connectedAt != 0 && SystemClock.elapsedRealtime() - connectedAt > 60000) retry = 1000;
            try { Thread.sleep(retry); } catch (InterruptedException ignored) { break; }
            retry = Math.min(retry * 2, 30000);
        }
    }

    private Session connect() throws Exception {
        Socket raw = new Socket();
        synchronized (socketLock) {
            if (!running) { close(raw); throw new IOException(); }
            connectingSocket = raw;
        }
        InetAddress address;
        if (config.relay) {
            resolving = resolver.submit(() -> InetAddress.getAllByName(config.host));
            InetAddress[] addresses;
            try { addresses = resolving.get(10, TimeUnit.SECONDS); }
            finally {
                Future<InetAddress[]> lookup = resolving;
                if (lookup != null) lookup.cancel(true);
                resolving = null;
            }
            address = null;
            for (InetAddress candidate : addresses) {
                if (candidate instanceof Inet4Address && PairingConfig.isRelayIpv4(candidate.getHostAddress())) {
                    address = candidate;
                    break;
                }
            }
            if (address == null) throw new IOException("No permitted IPv4 relay address");
        } else address = InetAddress.getByName(config.host);
        if (!running) throw new IOException();
        raw.connect(new InetSocketAddress(address, config.port), 10000);
        raw.setSoTimeout(10000);
        SSLSocket tls;
        if (config.relay) {
            SSLSocket outer = pinnedTls(raw, config.relayFingerprintBytes(), true, false);
            joinRelay(outer);
            // Engine sockets explicitly use outer.getInput/OutputStream; a platform FD socket
            // could bypass the outer TLS layer and must never be used for this wrapper.
            tls = pinnedTls(outer, config.fingerprintBytes(), false, true);
        } else tls = pinnedTls(raw, config.fingerprintBytes(), false, false);
        Session connected = new Session(tls);
        synchronized (socketLock) {
            if (!running) { close(tls); throw new IOException(); }
            session = connected;
        }
        JSONObject hello = message("hello");
        hello.put("token", config.token);
        hello.put("device", "手机");
        Map<String, Object> response;
        ScheduledFuture<?> authTimeout = heartbeat.schedule(() -> close(tls), 10, TimeUnit.SECONDS);
        try {
            write(connected, hello);
            response = readMessage(connected);
        } catch (ProtocolFailure failure) { throw failure; }
        catch (IOException failure) { throw new AuthFailure(); }
        finally { authTimeout.cancel(false); }
        requireFields(response, "v", "type", "device");
        if (!"ready".equals(response.get("type")) || !(response.get("device") instanceof String)
                || ((String) response.get("device")).length() > 128) throw new AuthFailure();
        tls.setSoTimeout(70000);
        connected.ready = true;
        return connected;
    }

    private SSLSocket pinnedTls(Socket underlying, final byte[] expected,
            boolean relayCertificate, boolean engineSocket) throws Exception {
        final AtomicBoolean certificateRejected = new AtomicBoolean();
        X509TrustManager pinning = new X509TrustManager() {
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            @Override public void checkClientTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                throw new CertificateException("Client certificates are not accepted");
            }
            @Override public void checkServerTrusted(X509Certificate[] chain, String authType) throws CertificateException {
                try {
                    if (chain == null || chain.length == 0) throw new CertificateException("Missing certificate");
                    byte[] actual = MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded());
                    if (!MessageDigest.isEqual(expected, actual)) throw new CertificateException("Certificate mismatch");
                    chain[0].checkValidity();
                } catch (CertificateException failure) {
                    certificateRejected.set(true);
                    throw failure;
                } catch (Exception failure) {
                    certificateRejected.set(true);
                    throw new CertificateException("Certificate check failed");
                }
            }
        };
        SSLContext context = engineSocket ? SSLContext.getInstance("TLSv1.2", Conscrypt.newProvider())
                : SSLContext.getInstance("TLSv1.2");
        context.init(null, new TrustManager[]{pinning}, new SecureRandom());
        SSLSocketFactory factory = context.getSocketFactory();
        if (engineSocket) Conscrypt.setUseEngineSocket(factory, true);
        SSLSocket tls = (SSLSocket) factory.createSocket(underlying, config.host, config.port, true);
        synchronized (socketLock) {
            if (!running) { close(tls); throw new IOException(); }
            connectingSocket = tls;
        }
        tls.setEnabledProtocols(new String[]{"TLSv1.2"});
        tls.setSoTimeout(10000);
        ScheduledFuture<?> handshakeTimeout = heartbeat.schedule(() -> close(tls), 10, TimeUnit.SECONDS);
        try {
            tls.startHandshake(); // Never send a token until the pinned handshake has succeeded.
        } catch (SSLException failure) {
            if (certificateRejected.get()) throw new CertificatePinFailure(relayCertificate);
            throw failure;
        } finally { handshakeTimeout.cancel(false); }
        return tls;
    }

    private void joinRelay(SSLSocket outer) throws Exception {
        JSONObject join = message("join");
        join.put("role", "phone");
        join.put("access", config.relayAccess);
        join.put("room", config.relayRoom());
        ScheduledFuture<?> joinTimeout = heartbeat.schedule(() -> close(outer), 10, TimeUnit.SECONDS);
        try {
            outer.setSoTimeout(10000);
            outer.getOutputStream().write((join.toString() + "\n").getBytes(StandardCharsets.UTF_8));
            outer.getOutputStream().flush();
            expectRelayState(outer, "waiting");
        } catch (ProtocolFailure failure) { throw failure; }
        catch (IOException failure) { throw new RelayAuthFailure(); }
        finally { joinTimeout.cancel(false); }
        if (!running) throw new IOException();
        listener.onStatus("中继已验证 · 等待电脑端连接，尚未开始同步");
        ScheduledFuture<?> waitTimeout = heartbeat.schedule(() -> close(outer), 150, TimeUnit.SECONDS);
        try {
            outer.setSoTimeout(150000);
            expectRelayState(outer, "paired");
        } catch (ProtocolFailure failure) { throw failure; }
        catch (IOException failure) { throw new RelayWaitFailure(); }
        finally { waitTimeout.cancel(false); }
        if (!running) throw new IOException();
        listener.onStatus("正在验证电脑加密连接…");
    }

    private static void expectRelayState(SSLSocket outer, String expected) throws IOException {
        // No BufferedInputStream here: inner TLS may follow paired in the same outer record.
        Map<String, Object> fields = parseMessage(RelayPrelude.readLine(outer.getInputStream()));
        requireFields(fields, "v", "type");
        if (!expected.equals(fields.get("type"))) throw new ProtocolFailure();
    }

    private void receive(final Session s, Map<String, Object> value) throws Exception {
        String type = (String) value.get("type");
        if ("clip".equals(type)) {
            requireFields(value, "v", "type", "id", "text", "sentAt");
            final String id = requireUuid(value.get("id"));
            if (!(value.get("text") instanceof String) || !(value.get("sentAt") instanceof Long)) throw new ProtocolFailure();
            final String text = (String) value.get("text");
            long sentAt = (Long) value.get("sentAt");
            long now = System.currentTimeMillis();
            if (sentAt < now - 120000 || sentAt > now + 30000 || !isAllowedText(text)) return;
            synchronized (s.received) {
                if (s.received.get(id) != null) { acknowledge(s, id); return; }
                if (s.pending.contains(id) || s.pending.size() >= 128) return;
                s.pending.add(id);
            }
            listener.onClipboard(text, new Receipt() {
                private boolean completed;
                @Override public boolean isCurrent() {
                    return running && session == s && s.ready && !s.socket.isClosed();
                }
                @Override public synchronized void applied(boolean success) {
                    if (completed) return;
                    completed = true;
                    synchronized (s.received) {
                        s.pending.remove(id);
                        if (success && isCurrent()) {
                            s.received.put(id, Boolean.TRUE);
                            if (s.received.size() > 128) s.received.remove(s.received.keySet().iterator().next());
                        }
                    }
                    if (success && isCurrent()) acknowledge(s, id);
                }
            });
        } else if ("ack".equals(type)) {
            requireFields(value, "v", "type", "id");
            requireUuid(value.get("id"));
        } else if ("ping".equals(type) || "pong".equals(type)) {
            requireFields(value, "v", "type");
            if ("ping".equals(type)) enqueue(s, message("pong"));
        } else throw new ProtocolFailure();
    }

    private static String requireUuid(Object value) throws ProtocolFailure {
        if (!(value instanceof String)) throw new ProtocolFailure();
        String text = (String) value;
        try {
            if (text.length() != 36 || !UUID.fromString(text).toString().equals(text.toLowerCase(Locale.ROOT))) throw new Exception();
            return text.toLowerCase(Locale.ROOT);
        } catch (Exception ignored) { throw new ProtocolFailure(); }
    }

    private static void requireFields(Map<String, Object> value, String... names) throws ProtocolFailure {
        if (value.size() != names.length || !value.keySet().containsAll(Arrays.asList(names))) throw new ProtocolFailure();
    }

    private static Map<String, Object> readMessage(Session s) throws IOException {
        ByteArrayOutputStream bytes = new ByteArrayOutputStream();
        long deadline = SystemClock.elapsedRealtime() + 70000;
        while (true) {
            long remaining = deadline - SystemClock.elapsedRealtime();
            if (remaining <= 0) throw new IOException("Frame timeout");
            if (s.input.available() == 0) s.socket.setSoTimeout((int) Math.min(70000, remaining));
            int b = s.input.read();
            if (b < 0) throw new EOFException();
            if (b == '\n') break;
            if (bytes.size() >= MAX_LINE) throw new ProtocolFailure();
            bytes.write(b);
        }
        String line;
        try {
            line = StandardCharsets.UTF_8.newDecoder().onMalformedInput(CodingErrorAction.REPORT)
                    .onUnmappableCharacter(CodingErrorAction.REPORT).decode(ByteBuffer.wrap(bytes.toByteArray())).toString();
        } catch (Exception ignored) { throw new ProtocolFailure(); }
        Map<String, Object> fields = parseMessage(line);
        s.lastRead = SystemClock.elapsedRealtime();
        return fields;
    }

    private static Map<String, Object> parseMessage(String line) throws ProtocolFailure {
        Map<String, Object> fields = new HashMap<>();
        try (JsonReader json = new JsonReader(new StringReader(line))) {
            json.setLenient(false);
            json.beginObject();
            while (json.hasNext()) {
                String name = json.nextName();
                if (name.length() > 16 || fields.containsKey(name) || fields.size() >= 5) throw new ProtocolFailure();
                if (json.peek() == JsonToken.STRING) fields.put(name, json.nextString());
                else if (json.peek() == JsonToken.NUMBER) {
                    String number = json.nextString();
                    if (!number.matches("-?(0|[1-9][0-9]*)")) throw new ProtocolFailure();
                    fields.put(name, Long.valueOf(number));
                } else throw new ProtocolFailure();
            }
            json.endObject();
            if (json.peek() != JsonToken.END_DOCUMENT || !Long.valueOf(1).equals(fields.get("v"))
                    || !(fields.get("type") instanceof String)) throw new ProtocolFailure();
        } catch (Exception ignored) { throw new ProtocolFailure(); }
        return fields;
    }

    private static JSONObject message(String type) {
        JSONObject value = new JSONObject();
        try { value.put("v", 1); value.put("type", type); } catch (Exception ignored) { }
        return value;
    }

    private void acknowledge(Session s, String id) {
        JSONObject ack = message("ack");
        try { ack.put("id", id); } catch (Exception ignored) { return; }
        enqueue(s, ack);
    }

    private void enqueue(Session s, JSONObject message) {
        if (!running || s == null || session != s || !s.ready) return;
        try {
            writer.execute(() -> {
                if (!running || session != s || !s.ready || s.socket.isClosed()) return;
                try { write(s, message); } catch (Exception ignored) { close(s.socket); }
            });
        } catch (RejectedExecutionException ignored) { /* Bounded live queue: never retain offline content. */ }
    }

    private static void write(Session s, JSONObject message) throws IOException {
        byte[] bytes = message.toString().getBytes(StandardCharsets.UTF_8);
        if (bytes.length > MAX_LINE) throw new ProtocolFailure();
        synchronized (s.output) {
            s.output.write(bytes);
            s.output.write('\n');
            s.output.flush();
        }
    }

    private static void close(Socket socket) {
        try { socket.close(); } catch (Exception ignored) { }
    }
}
