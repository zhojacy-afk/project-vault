package com.yuyan.bridge;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.nio.charset.StandardCharsets;

/** JVM checks of production validation paths; Android Base64 uses the documented test adapter. */
public final class BridgeContractChecks {
    private static int passed;
    private static final String QUERY = "host=10.0.0.1&port=42179&fp=" + "0".repeat(64) + "&token=" + "A".repeat(43);
    private static final String RELAY_QUERY = "mode=relay&host=relay.example.com&port=443&rfp=" + "f".repeat(64)
            + "&access=" + "A".repeat(43) + "&fp=" + "0".repeat(64) + "&token=" + "A".repeat(43);

    private static void check(String name, boolean value) {
        if (!value) throw new AssertionError("FAIL " + name);
        passed++;
        System.out.printf("PASS %02d %s%n", passed, name);
    }

    private static void rejectsPairing(String name, String value) {
        boolean rejected = false;
        try { PairingConfig.parse(value); }
        catch (IllegalArgumentException expected) { rejected = true; }
        check(name, rejected);
    }

    public static void main(String[] args) throws Exception {
        PairingConfig baseline = PairingConfig.parse("imebridge://pair?" + QUERY);
        if (!"10.0.0.1".equals(baseline.host) || baseline.port != 42179) {
            throw new AssertionError("Valid synthetic pairing fixture did not parse");
        }
        System.out.println("FIXTURE_VALID_PAIRING=PASS (synthetic credentials; Base64 test adapter)");
        check("ipv4-private-10", PairingConfig.isPrivateIpv4("10.0.0.1"));
        check("ipv4-private-172-lower", PairingConfig.isPrivateIpv4("172.16.0.1"));
        check("ipv4-private-172-upper", PairingConfig.isPrivateIpv4("172.31.255.254"));
        check("ipv4-private-192", PairingConfig.isPrivateIpv4("192.168.1.1"));
        check("ipv4-reject-loopback", !PairingConfig.isPrivateIpv4("127.0.0.1"));
        check("ipv4-reject-public", !PairingConfig.isPrivateIpv4("8.8.8.8"));
        check("ipv4-reject-172-below", !PairingConfig.isPrivateIpv4("172.15.1.1"));
        check("ipv4-reject-172-above", !PairingConfig.isPrivateIpv4("172.32.0.1"));
        check("ipv4-reject-192-outside", !PairingConfig.isPrivateIpv4("192.169.1.1"));
        check("ipv4-reject-octet-overflow", !PairingConfig.isPrivateIpv4("10.0.0.256"));
        check("ipv4-reject-leading-zero", !PairingConfig.isPrivateIpv4("10.00.0.1"));
        check("ipv4-reject-hostname", !PairingConfig.isPrivateIpv4("localhost"));
        check("ipv4-reject-ipv6", !PairingConfig.isPrivateIpv4("::1"));
        check("ipv4-reject-integer-address", !PairingConfig.isPrivateIpv4("2130706433"));

        check("text-reject-null", !BridgeClient.isAllowedText(null));
        check("text-reject-empty", !BridgeClient.isAllowedText(""));
        check("text-reject-ascii-space", !BridgeClient.isAllowedText(" "));
        check("text-reject-newline-tab", !BridgeClient.isAllowedText("\n\t"));
        check("text-reject-ideographic-space", !BridgeClient.isAllowedText("\u3000"));
        check("text-reject-secret-case-insensitive", !BridgeClient.isAllowedText("IMEBRIDGE://PAIR?token=synthetic"));
        check("text-reject-embedded-pairing", !BridgeClient.isAllowedText("prefix imebridge://pair suffix"));
        check("text-reject-ascii-65537-bytes", !BridgeClient.isAllowedText("a".repeat(65537)));
        check("text-reject-cjk-65538-bytes", !BridgeClient.isAllowedText("\u4e2d".repeat(21846)));
        check("text-reject-unpaired-surrogate", !BridgeClient.isAllowedText("\uD800"));
        check("text-accept-cjk", BridgeClient.isAllowedText("\u6d4b\u8bd5"));
        check("text-accept-multiline", BridgeClient.isAllowedText("hello\nworld"));
        check("text-accept-ascii-65536-bytes", BridgeClient.isAllowedText("a".repeat(65536)));
        check("text-accept-cjk-65535-bytes", BridgeClient.isAllowedText("\u4e2d".repeat(21845)));
        check("text-accept-emoji-65536-bytes", BridgeClient.isAllowedText("\uD83D\uDE00".repeat(16384)));

        rejectsPairing("pairing-reject-wrong-scheme", "https://pair?" + QUERY);
        rejectsPairing("pairing-reject-path", "imebridge://pair/path?" + QUERY);
        rejectsPairing("pairing-reject-userinfo", "imebridge://user@pair?" + QUERY);
        rejectsPairing("pairing-reject-duplicate-key", "imebridge://pair?" + QUERY + "&host=10.0.0.2");
        rejectsPairing("pairing-reject-fragment", "imebridge://pair?" + QUERY + "#synthetic");

        if (passed != 34) throw new AssertionError("Unexpected check count: " + passed);
        System.out.println("BASELINE_CHECKS_PASSED=" + passed);
        relayChecks();
        System.out.println("BRIDGE_STATIC_CHECKS_PASSED=" + passed);
        System.out.println("SCOPE=JVM validation with Base64 adapter; no device, clipboard, TLS, JSON-parser, Keystore or UI execution");
    }

    private static void relayChecks() throws Exception {
        PairingConfig relay = PairingConfig.parse("imebridge://pair?" + RELAY_QUERY);
        check("relay-accept-seven-fields", relay.relay && relay.port == 443 && "relay.example.com".equals(relay.host));
        check("relay-keystore-format-roundtrip", relay.encode().equals(PairingConfig.parse(relay.encode()).encode()));
        check("direct-keystore-format-roundtrip", !(PairingConfig.parse(PairingConfig.parse("imebridge://pair?" + QUERY).encode()).relay));
        check("relay-room-frozen-vector", "cb75793ef6f36683330c450de5ba4acb0ddfaf415f2c3cf6ad341517bcdbe7c9".equals(relay.relayRoom()));
        check("relay-accept-public-ipv4", PairingConfig.parse("imebridge://pair?" + RELAY_QUERY.replace("relay.example.com", "8.8.8.8")).relay);
        check("relay-accept-private-selfhost", PairingConfig.parse("imebridge://pair?" + RELAY_QUERY.replace("relay.example.com", "192.168.1.2")).relay);
        check("relay-dns-case-normalized", "relay.example.com".equals(PairingConfig.parse("imebridge://pair?" + RELAY_QUERY.replace("relay.example.com", "Relay.Example.COM")).host));
        rejectsPairing("relay-reject-extra-field", "imebridge://pair?" + RELAY_QUERY + "&extra=x");
        rejectsPairing("relay-reject-duplicate-access", "imebridge://pair?" + RELAY_QUERY + "&access=" + "A".repeat(43));
        rejectsPairing("relay-reject-missing-access", "imebridge://pair?" + RELAY_QUERY.replace("&access=" + "A".repeat(43), ""));
        rejectsPairing("relay-reject-unknown-mode", "imebridge://pair?" + RELAY_QUERY.replace("mode=relay", "mode=cloud"));
        rejectsPairing("relay-reject-uppercase-fingerprint", "imebridge://pair?" + RELAY_QUERY.replace("f".repeat(64), "F".repeat(64)));
        rejectsPairing("relay-reject-short-access", "imebridge://pair?" + RELAY_QUERY.replace("access=" + "A".repeat(43), "access=abc"));
        rejectsPairing("relay-reject-noncanonical-access", "imebridge://pair?" + RELAY_QUERY.replace("access=" + "A".repeat(43), "access=" + "A".repeat(42) + "B"));
        rejectsPairing("relay-reject-noncanonical-token", "imebridge://pair?" + RELAY_QUERY.replace("token=" + "A".repeat(43), "token=" + "A".repeat(42) + "B"));
        rejectsPairing("relay-reject-port-zero", "imebridge://pair?" + RELAY_QUERY.replace("port=443", "port=0"));
        rejectsPairing("relay-reject-port-overflow", "imebridge://pair?" + RELAY_QUERY.replace("port=443", "port=65536"));
        rejectsPairing("relay-reject-percent-encoded-host", "imebridge://pair?" + RELAY_QUERY.replace("relay.example.com", "relay%2Eexample.com"));
        for (String host : new String[]{"localhost", "a.localhost", "127.0.0.1", "127.50.0.1", "0.0.0.0", "0.1.2.3",
                "169.254.1.2", "224.0.0.1", "240.1.2.3", "255.255.255.255", "01.2.3.4", "1.2.3.999",
                "::1", "[::1]", "relay", "relay..example.com", "-relay.example.com", "relay-.example.com", "relay.example.com.",
                "\u4e2d\u6587.example.com", "a".repeat(64) + ".example.com"}) {
            rejectsPairing("relay-reject-host-" + (passed + 1), "imebridge://pair?" + RELAY_QUERY.replace("relay.example.com", host));
        }
        check("text-reject-relay-service-secret", !BridgeClient.isAllowedText("imebridge://relay?access=synthetic"));
        check("text-reject-any-bridge-scheme", !BridgeClient.isAllowedText("prefix IMEBRIDGE://unknown suffix"));
        String paired = "{\"v\":1,\"type\":\"paired\"}";
        byte[] tlsHeader = new byte[]{22, 3, 3, 0, 4, 1, 2, 3, 4};
        ByteArrayOutputStream combined = new ByteArrayOutputStream();
        combined.write((paired + "\n").getBytes(StandardCharsets.UTF_8));
        combined.write(tlsHeader);
        ByteArrayInputStream input = new ByteArrayInputStream(combined.toByteArray());
        check("prelude-read-paired-line", paired.equals(RelayPrelude.readLine(input)));
        check("prelude-does-not-prefetch-inner-tls", java.util.Arrays.equals(tlsHeader, input.readAllBytes()));
        check("prelude-accept-exact-4096-byte-frame", RelayPrelude.readLine(new ByteArrayInputStream(("x".repeat(4096) + "\n").getBytes(StandardCharsets.UTF_8))).length() == 4096);
        rejectsPrelude("prelude-reject-4097-byte-frame", ("x".repeat(4097) + "\n").getBytes(StandardCharsets.UTF_8));
        rejectsPrelude("prelude-reject-eof-before-newline", paired.getBytes(StandardCharsets.UTF_8));
        rejectsPrelude("prelude-reject-bom", ("\uFEFF" + paired + "\n").getBytes(StandardCharsets.UTF_8));
        rejectsPrelude("prelude-reject-empty-frame", new byte[]{10});
        rejectsPrelude("prelude-reject-invalid-utf8", new byte[]{(byte) 0xC0, (byte) 0xAF, 10});
    }

    private static void rejectsPrelude(String name, byte[] bytes) throws Exception {
        boolean rejected = false;
        try { RelayPrelude.readLine(new ByteArrayInputStream(bytes)); }
        catch (IOException expected) { rejected = true; }
        check(name, rejected);
    }
}
