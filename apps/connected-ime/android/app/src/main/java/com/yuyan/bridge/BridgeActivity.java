package com.yuyan.bridge;

import android.Manifest;
import android.app.Activity;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.os.Build;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.provider.Settings;
import android.text.InputType;
import android.text.method.PasswordTransformationMethod;
import android.view.View;
import android.view.WindowManager;
import android.view.inputmethod.InputMethodManager;
import android.widget.Button;
import android.widget.EditText;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

/** Native settings UI. No account placeholders or automatic clipboard reads. */
public final class BridgeActivity extends Activity {
    private final Handler main = new Handler(Looper.getMainLooper());
    private KeystoreStore store;
    private TextView status;
    private TextView pairedHost;
    private EditText pairingInput;
    private Button start;
    private Button pause;
    private boolean resumed;

    @Override public void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        setTitle("连接 Windows");
        getWindow().addFlags(WindowManager.LayoutParams.FLAG_SECURE);
        getWindow().setSoftInputMode(WindowManager.LayoutParams.SOFT_INPUT_ADJUST_RESIZE);
        store = new KeystoreStore(this);
        // A process death never authorizes restarting a clipboard listener.
        if (!BridgeService.isRunningInProcess()) {
            boolean wasEnabled = store.isEnabled();
            store.setEnabled(false);
            if (wasEnabled || store.status().startsWith("已连接") || store.status().startsWith("正在连接")
                    || store.status().startsWith("连接已断开") || store.status().startsWith("中继已验证")
                    || store.status().startsWith("正在验证") || store.status().startsWith("等待电脑")
                    || store.status().contains("正在重试")) store.setStatus("已暂停 · 请手动启动同步");
        }
        ScrollView scroll = new ScrollView(this);
        scroll.setFillViewport(true);
        LinearLayout content = new LinearLayout(this);
        content.setOrientation(LinearLayout.VERTICAL);
        content.setPadding(dp(20), dp(16), dp(20), dp(28));
        scroll.addView(content, new ScrollView.LayoutParams(-1, -2));
        scroll.setOnApplyWindowInsetsListener((view, insets) -> {
            content.setPadding(dp(20) + insets.getSystemWindowInsetLeft(), dp(16) + insets.getSystemWindowInsetTop(),
                    dp(20) + insets.getSystemWindowInsetRight(), dp(28) + insets.getSystemWindowInsetBottom());
            return insets;
        });

        addText(content, "连接 Windows", 28, 0);
        addText(content, "红米手机 ↔ Windows\n在一端复制文字，在另一端粘贴。", 16, 10);
        status = addText(content, store.status(), 18, 24);
        status.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        status.setPadding(dp(12), dp(16), dp(12), dp(16));
        status.setBackgroundResource(android.R.drawable.edit_text);
        pairedHost = addText(content, "尚未配对电脑", 15, 12);

        addText(content, "1. 设置手机键盘", 20, 26);
        addText(content, "先完成键盘初始化，并将本应用选为当前输入法。键盘默认使用 26 键，可在设置中调整外观与布局。", 15, 6);
        addButton(content, "键盘与外观设置", () -> {
            try {
                startActivity(new Intent().setClassName(getPackageName(), "com.yuyan.imemodule.ui.activity.SettingsActivity"));
            } catch (RuntimeException ignored) { toast("无法打开键盘设置，请检查安装是否完整"); }
        });
        addButton(content, "启用输入法", () -> startActivity(new Intent(Settings.ACTION_INPUT_METHOD_SETTINGS)));
        addButton(content, "选择当前输入法", () -> {
            InputMethodManager manager = (InputMethodManager) getSystemService(INPUT_METHOD_SERVICE);
            manager.showInputMethodPicker();
        });

        addText(content, "2. 配对电脑", 20, 26);
        addText(content, "在 Windows 程序中选择“同一局域网”或“跨网络中继”，生成配对串后完整粘贴到下方。\n\n跨网络时，中继地址和访问配置由电脑端写入配对串；手机无需另填云端密钥。配对串包含密钥，请勿发给他人。", 15, 6);
        pairingInput = new EditText(this);
        pairingInput.setHint("粘贴 imebridge://pair?... 配对串");
        pairingInput.setContentDescription("电脑配对串，包含密钥，输入内容隐藏");
        pairingInput.setInputType(InputType.TYPE_CLASS_TEXT | InputType.TYPE_TEXT_FLAG_MULTI_LINE
                | InputType.TYPE_TEXT_VARIATION_PASSWORD | InputType.TYPE_TEXT_FLAG_NO_SUGGESTIONS);
        pairingInput.setTransformationMethod(PasswordTransformationMethod.getInstance());
        pairingInput.setMinLines(3);
        pairingInput.setMaxLines(5);
        pairingInput.setSaveEnabled(false);
        pairingInput.setFilters(new android.text.InputFilter[]{new android.text.InputFilter.LengthFilter(1024)});
        if (Build.VERSION.SDK_INT >= 26) {
            pairingInput.setImportantForAutofill(View.IMPORTANT_FOR_AUTOFILL_NO_EXCLUDE_DESCENDANTS);
            pairingInput.setImeOptions(android.view.inputmethod.EditorInfo.IME_FLAG_NO_PERSONALIZED_LEARNING);
        }
        LinearLayout.LayoutParams inputParams = new LinearLayout.LayoutParams(-1, -2);
        inputParams.topMargin = dp(12);
        content.addView(pairingInput, inputParams);
        addButton(content, "配对并保存", this::savePairing);

        addText(content, "3. 开启文字同步", 20, 26);
        addText(content, "同步默认关闭。开启后仅传输新复制的纯文字；启动、重连和断线期间的内容不会补发。关闭此页面后，同步会继续运行，可从通知中暂停。", 15, 6);
        start = addButton(content, "启动同步", this::startSync);
        pause = addButton(content, "暂停同步", this::pauseSync);
        if (Build.VERSION.SDK_INT >= 26) {
            addButton(content, "通知设置", () -> startActivity(new Intent(Settings.ACTION_APP_NOTIFICATION_SETTINGS)
                    .putExtra(Settings.EXTRA_APP_PACKAGE, getPackageName())));
        }
        addButton(content, "解除配对", () -> {
            pauseSync();
            store.clear();
            pairingInput.setText("");
            store.setStatus("已解除配对 · 复制内容不会同步");
            refresh();
        });
        addText(content, "连接说明", 18, 24);
        addText(content, "电脑端需保持运行。局域网模式需要同一网络；跨网络模式需要已部署且两端都能访问的 TLS 中继，电脑和手机均主动连接中继。仅保存配置不代表中继已部署或连接成功。\n\n中继转发电脑与手机之间的加密连接；本版仅同步文字，不保留离线消息。系统明确标记的敏感内容与所有 imebridge:// 配置串不会同步；普通文本中的密码或验证码无法保证被识别，处理这些内容前请暂停。\n\n当前版本未接入小米账号。锁屏与后台持续运行效果需在你的 HyperOS 版本上实机验证。", 14, 8);
        setContentView(scroll);
        refresh();
    }

    private void savePairing() {
        try {
            PairingConfig config = PairingConfig.parse(pairingInput.getText().toString());
            pauseSync();
            store.save(config);
            pairingInput.setText("");
            store.setStatus("配对已保存 · 点击“启动同步”开始连接");
            refresh();
        } catch (IllegalArgumentException failure) {
            pairingInput.setError("配对串无效，请完整粘贴电脑端生成的内容");
        } catch (Exception ignored) { toast("无法安全保存配对，请解除配对后重试"); }
    }

    private void startSync() {
        if (!BridgeService.isDefaultIme(this)) {
            store.setStatus("请先启用并选择本应用为当前输入法");
            refresh();
            ((InputMethodManager) getSystemService(INPUT_METHOD_SERVICE)).showInputMethodPicker();
            return;
        }
        try {
            if (store.load() == null) { toast("请先配对 Windows 电脑"); return; }
        } catch (Exception ignored) { toast("配对信息不可用，请重新配对"); return; }
        if (Build.VERSION.SDK_INT >= 33 && checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) {
            store.setEnabled(false);
            store.setStatus("请允许同步通知，以便随时查看状态与暂停");
            refresh();
            requestPermissions(new String[]{Manifest.permission.POST_NOTIFICATIONS}, 31);
            return;
        }
        store.setEnabled(true);
        store.setStatus("正在连接电脑…");
        Intent service = new Intent(this, BridgeService.class).setAction(BridgeService.ACTION_START);
        try {
            if (Build.VERSION.SDK_INT >= 26) startForegroundService(service);
            else startService(service);
        } catch (RuntimeException ignored) {
            store.setEnabled(false);
            store.setStatus("无法启动同步 · 请检查系统后台运行权限");
        }
        refresh();
    }

    @Override public void onRequestPermissionsResult(int requestCode, String[] permissions, int[] grantResults) {
        super.onRequestPermissionsResult(requestCode, permissions, grantResults);
        if (requestCode != 31) return;
        if (grantResults.length > 0 && grantResults[0] == PackageManager.PERMISSION_GRANTED) {
            startSync();
        } else {
            store.setEnabled(false);
            store.setStatus("已暂停 · 请在“通知设置”中允许通知，再点击启动同步");
            refresh();
        }
    }

    private void pauseSync() {
        store.setEnabled(false);
        stopService(new Intent(this, BridgeService.class));
        store.setStatus("已暂停 · 复制内容不会同步");
        refresh();
    }

    private void refresh() {
        String current = store.status();
        if (!current.contentEquals(status.getText())) status.setText(current);
        try {
            PairingConfig config = store.load();
            pairedHost.setText(config == null ? "尚未保存电脑配对信息"
                    : (config.relay ? "已保存跨网络配置 · 中继：" : "已保存局域网电脑：") + config.host + ":" + config.port);
        } catch (Exception ignored) { pairedHost.setText("配对信息不可用，请重新配对"); }
        if (start != null) start.setEnabled(!store.isEnabled());
        if (pause != null) pause.setEnabled(store.isEnabled());
    }

    private final Runnable refreshStatus = new Runnable() {
        @Override public void run() {
            if (!resumed) return;
            String current = store.status();
            if (!current.contentEquals(status.getText())) status.setText(current);
            start.setEnabled(!store.isEnabled());
            pause.setEnabled(store.isEnabled());
            main.postDelayed(this, 1000);
        }
    };

    @Override protected void onResume() {
        super.onResume();
        resumed = true;
        refresh();
        main.post(refreshStatus);
    }
    @Override protected void onPause() {
        resumed = false;
        main.removeCallbacks(refreshStatus);
        super.onPause();
    }
    @Override protected void onDestroy() {
        main.removeCallbacksAndMessages(null);
        if (pairingInput != null) pairingInput.setText("");
        super.onDestroy();
    }

    private TextView addText(LinearLayout parent, String value, int sizeSp, int topDp) {
        TextView text = new TextView(this);
        text.setText(value);
        text.setTextSize(sizeSp);
        text.setLineSpacing(dp(3), 1f);
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(topDp);
        parent.addView(text, params);
        return text;
    }
    private Button addButton(LinearLayout parent, String label, Runnable action) {
        Button button = new Button(this);
        button.setText(label);
        button.setAllCaps(false);
        button.setMinHeight(dp(48));
        button.setOnClickListener(view -> action.run());
        LinearLayout.LayoutParams params = new LinearLayout.LayoutParams(-1, -2);
        params.topMargin = dp(8);
        parent.addView(button, params);
        return button;
    }
    private int dp(int value) { return Math.round(value * getResources().getDisplayMetrics().density); }
    private void toast(String message) { Toast.makeText(this, message, Toast.LENGTH_LONG).show(); }
}
