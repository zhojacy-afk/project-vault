package com.yuyan.bridge;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.ClipData;
import android.content.ClipDescription;
import android.content.ClipboardManager;
import android.content.ComponentName;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Build;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PersistableBundle;
import android.provider.Settings;
import java.util.Locale;

/** Explicitly enabled, visible, default-IME-only clipboard bridge. */
public final class BridgeService extends Service {
    public static final String ACTION_START = "com.yuyan.bridge.START";
    public static final String ACTION_PAUSE = "com.yuyan.bridge.PAUSE";
    private static final String CHANNEL = "clipboard_bridge";
    private static final String REMOTE_LABEL = "设备同步的文字";
    private static final int NOTIFICATION_ID = 42179;
    private static volatile boolean processRunning;
    private final Handler main = new Handler(Looper.getMainLooper());
    private KeystoreStore store;
    private ClipboardManager clipboard;
    private BridgeClient client;
    private boolean active;
    private boolean listening;
    private String remoteText;
    private String lastStatus;

    public static boolean isRunningInProcess() { return processRunning; }

    public static boolean isDefaultIme(Context context) {
        String flattened = Settings.Secure.getString(context.getContentResolver(), Settings.Secure.DEFAULT_INPUT_METHOD);
        ComponentName component = flattened == null ? null : ComponentName.unflattenFromString(flattened);
        return component != null && context.getPackageName().equals(component.getPackageName());
    }

    @Override public void onCreate() {
        super.onCreate();
        store = new KeystoreStore(this);
        clipboard = (ClipboardManager) getSystemService(CLIPBOARD_SERVICE);
        if (Build.VERSION.SDK_INT >= 26) {
            NotificationChannel channel = new NotificationChannel(CHANNEL, "跨设备剪贴板", NotificationManager.IMPORTANCE_LOW);
            channel.setDescription("同步开启期间持续显示，可随时暂停");
            ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).createNotificationChannel(channel);
        }
    }

    @Override public int onStartCommand(Intent intent, int flags, int startId) {
        if (intent == null || ACTION_PAUSE.equals(intent.getAction())) {
            shutdown("已暂停 · 复制内容不会同步");
            return START_NOT_STICKY;
        }
        if (!ACTION_START.equals(intent.getAction()) || !store.isEnabled()) {
            shutdown("已暂停 · 请在设置页手动启动同步");
            return START_NOT_STICKY;
        }
        if (!isDefaultIme(this)) {
            shutdown("请先将本应用设为默认输入法，再启动同步");
            return START_NOT_STICKY;
        }
        if (active) return START_NOT_STICKY;
        final PairingConfig pairing;
        try {
            pairing = store.load();
            if (pairing == null) throw new IllegalStateException();
        } catch (Exception ignored) {
            shutdown("配对信息不可用 · 请重新配对电脑");
            return START_NOT_STICKY;
        }
        try {
            Notification initial = notification(pairing.relay ? "正在连接中继服务…" : "正在连接电脑…");
            if (Build.VERSION.SDK_INT >= 29) startForeground(NOTIFICATION_ID, initial, ServiceInfo.FOREGROUND_SERVICE_TYPE_CONNECTED_DEVICE);
            else startForeground(NOTIFICATION_ID, initial);
            active = true;
            processRunning = true;
            client = new BridgeClient(pairing, new BridgeClient.Listener() {
                @Override public void onStatus(String status) {
                    main.post(() -> { if (active) updateStatus(status); });
                }
                @Override public void onFatal(String status) {
                    main.post(() -> { if (active) shutdown(status); });
                }
                @Override public void onClipboard(String text, BridgeClient.Receipt receipt) {
                    main.post(() -> receiveClipboard(text, receipt));
                }
            });
            clipboard.addPrimaryClipChangedListener(clipChanged);
            listening = true;
            main.post(defaultImeCheck);
            client.start();
        } catch (Exception ignored) {
            shutdown("无法启动同步 · 请允许通知并检查系统后台运行设置");
        }
        return START_NOT_STICKY;
    }

    private final ClipboardManager.OnPrimaryClipChangedListener clipChanged = () -> {
        if (!active || client == null || !client.isReady()) return;
        if (!isDefaultIme(this)) {
            shutdown("已暂停 · 默认输入法已切换，请重新选择本输入法");
            return;
        }
        try {
            ClipDescription description = clipboard.getPrimaryClipDescription();
            if (description == null || sensitive(description)) return;
            ClipData clip = clipboard.getPrimaryClip();
            if (clip == null || clip.getItemCount() != 1) return;
            ClipData.Item item = clip.getItemAt(0);
            if (item.getUri() != null || item.getIntent() != null || item.getText() == null) return;
            String text = item.getText().toString();
            if (REMOTE_LABEL.contentEquals(description.getLabel() == null ? "" : description.getLabel())
                    && text.equals(remoteText)) return;
            remoteText = null;
            if (BridgeClient.isAllowedText(text)) client.sendClipboard(text);
        } catch (SecurityException ignored) {
            shutdown("系统禁止访问剪贴板 · 请确认本应用仍为默认输入法");
        } catch (RuntimeException ignored) {
            updateStatus("本次复制未同步 · 剪贴板暂时不可用");
        }
    };

    private static boolean sensitive(ClipDescription description) {
        if (Build.VERSION.SDK_INT < 24) return false;
        PersistableBundle extras = description.getExtras();
        if (extras == null) return false;
        for (String key : extras.keySet()) {
            String lower = key.toLowerCase(Locale.ROOT);
            if (lower.contains("sensitive") || lower.contains("password")) {
                Object value = extras.get(key);
                if (!(value instanceof Boolean) || (Boolean) value) return true;
            }
        }
        return false;
    }

    private void receiveClipboard(String text, BridgeClient.Receipt receipt) {
        if (!active || client == null || !client.isReady() || !receipt.isCurrent()) { receipt.applied(false); return; }
        if (!isDefaultIme(this)) {
            receipt.applied(false);
            shutdown("已暂停 · 默认输入法已切换，请重新选择本输入法");
            return;
        }
        if (!BridgeClient.isAllowedText(text)) { receipt.applied(false); return; }
        try {
            remoteText = text;
            clipboard.setPrimaryClip(ClipData.newPlainText(REMOTE_LABEL, text));
            receipt.applied(true);
        } catch (RuntimeException ignored) {
            remoteText = null;
            receipt.applied(false);
            updateStatus("电脑文字未写入 · 请确认本应用仍为默认输入法");
        }
    }

    private final Runnable defaultImeCheck = new Runnable() {
        @Override public void run() {
            if (!active) return;
            if (!isDefaultIme(BridgeService.this)) {
                shutdown("已暂停 · 默认输入法已切换，请重新选择本输入法");
                return;
            }
            main.postDelayed(this, 2000);
        }
    };

    private Notification notification(String status) {
        int immutable = PendingIntent.FLAG_UPDATE_CURRENT | PendingIntent.FLAG_IMMUTABLE;
        PendingIntent open = PendingIntent.getActivity(this, 0, new Intent(this, BridgeActivity.class), immutable);
        PendingIntent pause = PendingIntent.getService(this, 1,
                new Intent(this, BridgeService.class).setAction(ACTION_PAUSE), immutable);
        Notification.Builder builder = Build.VERSION.SDK_INT >= 26
                ? new Notification.Builder(this, CHANNEL) : new Notification.Builder(this);
        builder.setSmallIcon(android.R.drawable.stat_notify_sync)
                .setContentTitle("跨设备剪贴板已开启")
                .setContentText(status).setContentIntent(open).setOngoing(true)
                .setOnlyAlertOnce(true).setShowWhen(false)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .addAction(new Notification.Action.Builder(null, "暂停同步", pause).build());
        return builder.build();
    }

    private void updateStatus(String status) {
        if (status.equals(lastStatus)) return;
        lastStatus = status;
        store.setStatus(status);
        if (active) ((NotificationManager) getSystemService(NOTIFICATION_SERVICE)).notify(NOTIFICATION_ID, notification(status));
    }

    private void shutdown(String status) {
        updateStatus(status);
        cleanup();
        stopSelf();
    }

    private void cleanup() {
        active = false;
        processRunning = false;
        if (store != null) store.setEnabled(false);
        main.removeCallbacksAndMessages(null);
        if (listening && clipboard != null) clipboard.removePrimaryClipChangedListener(clipChanged);
        listening = false;
        if (client != null) client.stop();
        client = null;
        remoteText = null;
        if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE);
        else stopForeground(true);
    }

    @Override public void onDestroy() {
        if (active && store != null) store.setStatus("已暂停 · 请手动启动同步");
        cleanup();
        super.onDestroy();
    }

    @Override public IBinder onBind(Intent intent) { return null; }
}
