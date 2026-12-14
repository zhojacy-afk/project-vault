package com.yuyan.bridge;

import android.util.Base64;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

/** A pairing string is a credential: never log this object or its input. */
public final class PairingConfig {
    public final String host;
    public final int port;
    public final boolean relay;
    final String fingerprint;
    final String token;
    final String relayFingerprint;
    final String relayAccess;

    private PairingConfig(String host, int port, String fingerprint, String token,
            boolean relay, String relayFingerprint, String relayAccess) {
        this.host = host;
        this.port = port;
        this.fingerprint = fingerprint;
        this.token = token;
        this.relay = relay;
        this.relayFingerprint = relayFingerprint;
        this.relayAccess = relayAccess;
    }

    public static PairingConfig parse(String value) {
        try {
            if (value == null || value.length() > 1024) throw new Exception();
            URI uri = new URI(value.trim());
            if (!"imebridge".equals(uri.getScheme()) || !"pair".equals(uri.getHost())
                    || !"pair".equals(uri.getRawAuthority()) || uri.getRawFragment() != null
                    || uri.getRawUserInfo() != null || uri.getPort() != -1
                    || (uri.getRawPath() != null && !uri.getRawPath().isEmpty())) throw new Exception();
            String query = uri.getRawQuery();
            if (query == null) throw new Exception();
            Map<String, String> fields = new HashMap<>();
            for (String part : query.split("&", -1)) {
                String[] pair = part.split("=", -1);
                if (pair.length != 2 || fields.put(pair[0], pair[1]) != null) throw new Exception();
            }
            boolean relay = "relay".equals(fields.get("mode"));
            if (fields.size() != (relay ? 7 : 4) || !fields.containsKey("host") || !fields.containsKey("port")
                    || !fields.containsKey("fp") || !fields.containsKey("token")) throw new Exception();
            if (relay && (!fields.containsKey("rfp") || !fields.containsKey("access"))) throw new Exception();
            String host = fields.get("host").toLowerCase(Locale.ROOT);
            if (relay ? !isRelayHost(host) : !isPrivateIpv4(host)) throw new Exception();
            String portText = fields.get("port");
            if (!portText.matches("[1-9][0-9]{0,4}")) throw new Exception();
            int port = Integer.parseInt(portText);
            if (port > 65535) throw new Exception();
            String fp = fields.get("fp");
            if (!fp.matches("[0-9a-f]{64}")) throw new Exception();
            String token = fields.get("token");
            if (!isCanonicalKey(token)) throw new Exception();
            String relayFp = fields.get("rfp");
            String access = fields.get("access");
            if (relay && (!relayFp.matches("[0-9a-f]{64}") || !isCanonicalKey(access))) throw new Exception();
            return new PairingConfig(host, port, fp, token, relay, relayFp, access);
        } catch (Exception ignored) {
            throw new IllegalArgumentException("配对串无效。请完整粘贴电脑端生成的配对串。");
        }
    }

    private static boolean isCanonicalKey(String key) {
        if (key == null || !key.matches("[A-Za-z0-9_-]{43}")) return false;
        byte[] decoded = Base64.decode(key, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
        return decoded.length == 32 && key.equals(Base64.encodeToString(decoded,
                Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING));
    }

    static boolean isRelayHost(String host) {
        if (host == null || host.length() > 253 || !host.contains(".")) return false;
        if (host.matches("[0-9.]+")) return isRelayIpv4(host);
        if (host.toLowerCase(Locale.ROOT).endsWith(".localhost")) return false;
        for (String label : host.split("\\.", -1)) {
            if (!label.matches("[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")) return false;
        }
        return true;
    }

    static boolean isRelayIpv4(String host) {
        int[] octets = parseIpv4(host);
        return octets != null && octets[0] != 0 && octets[0] != 127 && octets[0] < 224
                && !(octets[0] == 169 && octets[1] == 254);
    }

    static boolean isPrivateIpv4(String host) {
        int[] octets = parseIpv4(host);
        if (octets == null) return false;
        return octets[0] == 10 || (octets[0] == 172 && octets[1] >= 16 && octets[1] <= 31)
                || (octets[0] == 192 && octets[1] == 168);
    }

    private static int[] parseIpv4(String host) {
        if (host == null || !host.matches("[0-9]{1,3}(\\.[0-9]{1,3}){3}")) return null;
        String[] parts = host.split("\\.");
        int[] octets = new int[4];
        for (int i = 0; i < 4; i++) {
            if (parts[i].length() > 1 && parts[i].charAt(0) == '0') return null;
            octets[i] = Integer.parseInt(parts[i]);
            if (octets[i] > 255) return null;
        }
        return octets;
    }

    String encode() {
        return "imebridge://pair?" + (relay ? "mode=relay&" : "") + "host=" + host + "&port=" + port
                + (relay ? "&rfp=" + relayFingerprint + "&access=" + relayAccess : "")
                + "&fp=" + fingerprint + "&token=" + token;
    }

    byte[] fingerprintBytes() {
        return decodeFingerprint(fingerprint);
    }

    byte[] relayFingerprintBytes() { return decodeFingerprint(relayFingerprint); }

    String relayRoom() {
        try {
            byte[] bytes = MessageDigest.getInstance("SHA-256")
                    .digest(("imebridge-relay-room-v1:" + token).getBytes(StandardCharsets.UTF_8));
            StringBuilder result = new StringBuilder(64);
            for (byte value : bytes) result.append(String.format(Locale.ROOT, "%02x", value & 255));
            return result.toString();
        } catch (Exception failure) { throw new IllegalStateException("Unable to derive room"); }
    }

    private static byte[] decodeFingerprint(String fingerprint) {
        byte[] bytes = new byte[32];
        for (int i = 0; i < bytes.length; i++) {
            bytes[i] = (byte) Integer.parseInt(fingerprint.substring(i * 2, i * 2 + 2), 16);
        }
        return bytes;
    }
}
