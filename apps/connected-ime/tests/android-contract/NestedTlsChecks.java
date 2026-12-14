package com.yuyan.bridge;

import java.io.ByteArrayOutputStream;
import java.io.FilterInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyStore;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.security.cert.CertificateException;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;
import javax.net.ssl.KeyManager;
import javax.net.ssl.KeyManagerFactory;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLException;
import javax.net.ssl.SSLServerSocket;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.SSLSocketFactory;
import javax.net.ssl.TrustManager;
import javax.net.ssl.X509TrustManager;
import org.conscrypt.Conscrypt;

/** Real loopback TLS with Conscrypt 2.7.0; this is a JVM fixture, not an Android device test. */
public final class NestedTlsChecks {
    private static final char[] PASSWORD = System.getenv("IME_EPHEMERAL_STORE_PASS").toCharArray();
    private static final String INNER_TOKEN = java.util.UUID.randomUUID().toString();
    private static final String FROM_PHONE = "\u624b\u673a\u590d\u5236 \uD83D\uDE00 line-two";
    private static final String FROM_PC = "Windows \u4e2d\u6587 \uD83C\uDF0D reply";
    private static int checks;
    private static final ExecutorService EXEC = Executors.newCachedThreadPool(r -> {
        Thread t = new Thread(r, "nested-tls-test");
        t.setDaemon(true);
        return t;
    });

    private static final class Identity {
        final KeyManager[] keys;
        final byte[] fingerprint;
        Identity(String file) throws Exception {
            KeyStore store = KeyStore.getInstance("PKCS12");
            try (InputStream in = Files.newInputStream(Path.of(file))) { store.load(in, PASSWORD); }
            KeyManagerFactory factory = KeyManagerFactory.getInstance(KeyManagerFactory.getDefaultAlgorithm());
            factory.init(store, PASSWORD);
            keys = factory.getKeyManagers();
            fingerprint = MessageDigest.getInstance("SHA-256").digest(store.getCertificate("test").getEncoded());
        }
    }

    private static void check(String name, boolean passed) {
        if (!passed) throw new AssertionError("FAIL " + name);
        System.out.printf("PASS %02d %s%n", ++checks, name);
    }

    private static TrustManager[] pinned(byte[] expected) {
        return new TrustManager[]{new X509TrustManager() {
            @Override public X509Certificate[] getAcceptedIssuers() { return new X509Certificate[0]; }
            @Override public void checkClientTrusted(X509Certificate[] c, String a) throws CertificateException { throw new CertificateException(); }
            @Override public void checkServerTrusted(X509Certificate[] chain, String a) throws CertificateException {
                try {
                    if (chain.length == 0 || !MessageDigest.isEqual(expected,
                            MessageDigest.getInstance("SHA-256").digest(chain[0].getEncoded()))) throw new CertificateException("Test pin mismatch");
                    chain[0].checkValidity();
                } catch (CertificateException e) { throw e; }
                catch (Exception e) { throw new CertificateException("Test certificate error"); }
            }
        }};
    }

    private static SSLContext context(KeyManager[] keys, TrustManager[] trust, boolean engine) throws Exception {
        SSLContext context = engine ? SSLContext.getInstance("TLSv1.2", Conscrypt.newProvider()) : SSLContext.getInstance("TLSv1.2");
        context.init(keys, trust, new SecureRandom());
        return context;
    }

    private static SSLSocket layer(Socket underlying, SSLContext context, boolean client, boolean engine) throws Exception {
        SSLSocketFactory factory = context.getSocketFactory();
        if (engine) Conscrypt.setUseEngineSocket(factory, true);
        SSLSocket socket = (SSLSocket) factory.createSocket(underlying, "localhost", underlying.getPort(), true);
        socket.setUseClientMode(client);
        socket.setEnabledProtocols(new String[]{"TLSv1.2"});
        socket.setSoTimeout(5000);
        return socket;
    }

    private static void writeLine(SSLSocket socket, String value) throws Exception {
        socket.getOutputStream().write((value + "\n").getBytes(StandardCharsets.UTF_8));
        socket.getOutputStream().flush();
    }

    /** Records what a relay sees after removing outer TLS, before internal TLS decryption. */
    private static final class RecordingSocket extends Socket {
        final Socket delegate;
        final ByteArrayOutputStream visible = new ByteArrayOutputStream();
        final InputStream input;
        RecordingSocket(Socket delegate) throws IOException {
            this.delegate = delegate;
            input = new FilterInputStream(delegate.getInputStream()) {
                @Override public int read() throws IOException {
                    int value = in.read();
                    if (value >= 0) visible.write(value);
                    return value;
                }
                @Override public int read(byte[] b, int off, int len) throws IOException {
                    int n = in.read(b, off, len);
                    if (n > 0) visible.write(b, off, n);
                    return n;
                }
            };
        }
        @Override public InputStream getInputStream() { return input; }
        @Override public OutputStream getOutputStream() throws IOException { return delegate.getOutputStream(); }
        @Override public synchronized void close() throws IOException { delegate.close(); }
        @Override public boolean isConnected() { return delegate.isConnected(); }
        @Override public boolean isClosed() { return delegate.isClosed(); }
        @Override public InetAddress getInetAddress() { return delegate.getInetAddress(); }
        @Override public int getPort() { return delegate.getPort(); }
        @Override public int getLocalPort() { return delegate.getLocalPort(); }
        @Override public void setSoTimeout(int timeout) throws java.net.SocketException { delegate.setSoTimeout(timeout); }
        @Override public int getSoTimeout() throws java.net.SocketException { return delegate.getSoTimeout(); }
    }

    private static boolean contains(byte[] data, String value) {
        byte[] target = value.getBytes(StandardCharsets.UTF_8);
        outer: for (int i = 0; i <= data.length - target.length; i++) {
            for (int j = 0; j < target.length; j++) if (data[i + j] != target[j]) continue outer;
            return true;
        }
        return false;
    }

    private static void nested(Identity relay, Identity pc, boolean wrongOuter, boolean wrongInner) throws Exception {
        AtomicInteger joins = new AtomicInteger();
        AtomicInteger innerTokens = new AtomicInteger();
        ByteArrayOutputStream captured = new ByteArrayOutputStream();
        SSLServerSocket server = (SSLServerSocket) context(relay.keys, null, false).getServerSocketFactory()
                .createServerSocket(0, 1, InetAddress.getLoopbackAddress());
        server.setEnabledProtocols(new String[]{"TLSv1.2"});
        server.setSoTimeout(5000);
        Future<Boolean> peer = EXEC.submit(() -> {
            try (SSLSocket outer = (SSLSocket) server.accept()) {
                outer.setSoTimeout(5000);
                outer.startHandshake();
                if (!"SYNTHETIC-JOIN".equals(RelayPrelude.readLine(outer.getInputStream()))) return false;
                joins.incrementAndGet();
                outer.getOutputStream().write(("{\"v\":1,\"type\":\"waiting\"}\n{\"v\":1,\"type\":\"paired\"}\n").getBytes(StandardCharsets.UTF_8));
                outer.getOutputStream().flush();
                RecordingSocket recorded = new RecordingSocket(outer);
                try (SSLSocket inner = layer(recorded, context(pc.keys, null, true), false, true)) {
                    inner.startHandshake();
                    String token = RelayPrelude.readLine(inner.getInputStream());
                    innerTokens.incrementAndGet();
                    if (!INNER_TOKEN.equals(token)) return false;
                    writeLine(inner, "READY");
                    if (!FROM_PHONE.equals(RelayPrelude.readLine(inner.getInputStream()))) return false;
                    writeLine(inner, FROM_PC);
                    if (!"ACK".equals(RelayPrelude.readLine(inner.getInputStream()))) return false;
                    captured.write(recorded.visible.toByteArray());
                    return true;
                }
            } catch (IOException expectedForNegative) { return wrongOuter || wrongInner; }
            finally { server.close(); }
        });
        byte[] outerPin = relay.fingerprint.clone();
        byte[] innerPin = pc.fingerprint.clone();
        if (wrongOuter) outerPin[0] ^= 1;
        if (wrongInner) innerPin[0] ^= 1;
        boolean rejected = false;
        try (Socket raw = new Socket(InetAddress.getLoopbackAddress(), server.getLocalPort());
             SSLSocket outer = layer(raw, context(null, pinned(outerPin), false), true, false)) {
            outer.startHandshake();
            writeLine(outer, "SYNTHETIC-JOIN");
            if (!RelayPrelude.readLine(outer.getInputStream()).contains("waiting")) throw new AssertionError();
            if (!RelayPrelude.readLine(outer.getInputStream()).contains("paired")) throw new AssertionError();
            // Exactly the production inner factory/provider mode, directly on the outer SSLSocket.
            try (SSLSocket inner = layer(outer, context(null, pinned(innerPin), true), true, true)) {
                inner.startHandshake();
                check("inner-is-conscrypt-engine-socket", Conscrypt.isConscrypt(inner)
                        && inner.getClass().getName().contains("EngineSocket"));
                writeLine(inner, INNER_TOKEN);
                if (!"READY".equals(RelayPrelude.readLine(inner.getInputStream()))) throw new AssertionError();
                writeLine(inner, FROM_PHONE);
                check("nested-bidirectional-unicode", FROM_PC.equals(RelayPrelude.readLine(inner.getInputStream())));
                writeLine(inner, "ACK");
            }
        } catch (SSLException expectedForNegative) { rejected = true; }
        check(wrongOuter ? "reject-wrong-relay-pin" : wrongInner ? "reject-wrong-computer-pin" : "nested-tls-completes",
                wrongOuter || wrongInner ? rejected : !rejected);
        check("nested-peer-finished", peer.get(10, TimeUnit.SECONDS));
        if (wrongOuter) check("no-join-before-relay-pin", joins.get() == 0);
        if (wrongInner) check("no-token-before-computer-pin", innerTokens.get() == 0);
        if (!wrongOuter && !wrongInner) {
            check("relay-observes-tls-records", captured.size() > 100);
            check("relay-cannot-see-inner-token", !contains(captured.toByteArray(), INNER_TOKEN));
            check("relay-cannot-see-clipboard-text", !contains(captured.toByteArray(), FROM_PHONE));
        }
    }

    private static void cancelWaiting(Identity relay) throws Exception {
        SSLServerSocket server = (SSLServerSocket) context(relay.keys, null, false).getServerSocketFactory()
                .createServerSocket(0, 1, InetAddress.getLoopbackAddress());
        CountDownLatch waiting = new CountDownLatch(1);
        Future<?> peer = EXEC.submit(() -> {
            try (SSLSocket socket = (SSLSocket) server.accept()) {
                socket.startHandshake();
                writeLine(socket, "{\"v\":1,\"type\":\"waiting\"}");
                socket.getInputStream().read();
            } catch (Exception ignored) { }
            finally { try { server.close(); } catch (IOException ignored) { } }
        });
        Socket raw = new Socket(InetAddress.getLoopbackAddress(), server.getLocalPort());
        SSLSocket outer = layer(raw, context(null, pinned(relay.fingerprint), false), true, false);
        outer.startHandshake();
        RelayPrelude.readLine(outer.getInputStream());
        outer.setSoTimeout(150000);
        Future<Boolean> blocked = EXEC.submit(() -> {
            waiting.countDown();
            try { RelayPrelude.readLine(outer.getInputStream()); return false; }
            catch (IOException expected) { return true; }
        });
        if (!waiting.await(2, TimeUnit.SECONDS)) throw new AssertionError();
        long before = System.nanoTime();
        outer.close();
        check("cancel-150s-wait-by-closing-socket", blocked.get(2, TimeUnit.SECONDS));
        check("cancel-completes-under-two-seconds", TimeUnit.NANOSECONDS.toMillis(System.nanoTime() - before) < 2000);
        peer.get(3, TimeUnit.SECONDS);
    }

    public static void main(String[] args) throws Exception {
        try {
            check("provider-version-2-7-0", Conscrypt.version().major() == 2 && Conscrypt.version().minor() == 7 && Conscrypt.version().patch() == 0);
            Identity relay = new Identity(args[0]);
            Identity pc = new Identity(args[1]);
            nested(relay, pc, false, false);
            nested(relay, pc, true, false);
            nested(relay, pc, false, true);
            cancelWaiting(relay);
            System.out.println("NESTED_TLS_CHECKS_PASSED=" + checks);
            System.out.println("SCOPE=Windows JDK loopback with Conscrypt 2.7.0; Android/HyperOS and real deployed relay NOT TESTED");
        } finally { EXEC.shutdownNow(); }
    }
}
