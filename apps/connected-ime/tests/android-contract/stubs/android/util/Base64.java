package android.util;

/** Test-only adapter. Not packaged by Gradle and not a replacement for Android runtime tests. */
public final class Base64 {
    public static final int NO_PADDING = 1;
    public static final int NO_WRAP = 2;
    public static final int URL_SAFE = 8;

    public static byte[] decode(String value, int flags) {
        requirePairingFlags(flags);
        return java.util.Base64.getUrlDecoder().decode(value);
    }

    public static String encodeToString(byte[] value, int flags) {
        requirePairingFlags(flags);
        return java.util.Base64.getUrlEncoder().withoutPadding().encodeToString(value);
    }

    private static void requirePairingFlags(int flags) {
        if (flags != (NO_PADDING | NO_WRAP | URL_SAFE)) {
            throw new UnsupportedOperationException("Test adapter supports only pairing URL-safe flags");
        }
    }
}
