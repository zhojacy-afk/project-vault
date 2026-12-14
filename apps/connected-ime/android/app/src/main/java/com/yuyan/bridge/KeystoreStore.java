package com.yuyan.bridge;

import android.content.Context;
import android.content.SharedPreferences;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.util.Base64;
import java.nio.charset.StandardCharsets;
import java.security.KeyStore;
import javax.crypto.Cipher;
import javax.crypto.KeyGenerator;
import javax.crypto.SecretKey;
import javax.crypto.spec.GCMParameterSpec;

/** Credentials are encrypted at rest by a non-exportable Android Keystore key. */
public final class KeystoreStore {
    private static final String ALIAS = "imebridge.pairing.v1";
    private static final byte[] AAD = "imebridge-v1".getBytes(StandardCharsets.UTF_8);
    // Activity and Service own different stores. Serialize credential transactions across both.
    private static final Object CREDENTIAL_LOCK = new Object();
    private final SharedPreferences prefs;

    public KeystoreStore(Context context) {
        prefs = context.getSharedPreferences("imebridge_private", Context.MODE_PRIVATE);
    }

    private SecretKey key() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (store.containsAlias(ALIAS)) return (SecretKey) store.getKey(ALIAS, null);
        KeyGenerator generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore");
        generator.init(new KeyGenParameterSpec.Builder(ALIAS,
                KeyProperties.PURPOSE_ENCRYPT | KeyProperties.PURPOSE_DECRYPT)
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256).setRandomizedEncryptionRequired(true).build());
        return generator.generateKey();
    }

    public void save(PairingConfig config) throws Exception {
        synchronized (CREDENTIAL_LOCK) {
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.ENCRYPT_MODE, key());
            cipher.updateAAD(AAD);
            byte[] encrypted = cipher.doFinal(config.encode().getBytes(StandardCharsets.UTF_8));
            boolean saved = prefs.edit()
                    .putString("iv", Base64.encodeToString(cipher.getIV(), Base64.NO_WRAP))
                    .putString("ciphertext", Base64.encodeToString(encrypted, Base64.NO_WRAP))
                    .putBoolean("enabled", false).commit();
            if (!saved) throw new IllegalStateException("无法保存配对信息");
        }
    }

    public PairingConfig load() throws Exception {
        synchronized (CREDENTIAL_LOCK) {
            String value = prefs.getString("ciphertext", null);
            if (value == null) return null;
            String iv = prefs.getString("iv", null);
            if (iv == null) throw new IllegalStateException("配对信息不可用，请重新配对");
            Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
            cipher.init(Cipher.DECRYPT_MODE, key(), new GCMParameterSpec(128, Base64.decode(iv, Base64.NO_WRAP)));
            cipher.updateAAD(AAD);
            return PairingConfig.parse(new String(cipher.doFinal(Base64.decode(value, Base64.NO_WRAP)), StandardCharsets.UTF_8));
        }
    }

    public void clear() {
        synchronized (CREDENTIAL_LOCK) {
            prefs.edit().remove("ciphertext").remove("iv").putBoolean("enabled", false).commit();
            try {
                KeyStore store = KeyStore.getInstance("AndroidKeyStore");
                store.load(null);
                if (store.containsAlias(ALIAS)) store.deleteEntry(ALIAS);
            } catch (Exception ignored) { /* Ciphertext has already been removed. */ }
        }
    }

    public void setEnabled(boolean enabled) { prefs.edit().putBoolean("enabled", enabled).apply(); }
    public boolean isEnabled() { return prefs.getBoolean("enabled", false); }
    public void setStatus(String status) { prefs.edit().putString("status", status).apply(); }
    public String status() { return prefs.getString("status", "已暂停 · 复制内容不会同步"); }
}
