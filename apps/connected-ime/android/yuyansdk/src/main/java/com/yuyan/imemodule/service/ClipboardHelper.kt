package com.yuyan.imemodule.service

import android.content.ClipboardManager.OnPrimaryClipChangedListener
import android.os.Build
import com.yuyan.imemodule.application.Launcher
import com.yuyan.imemodule.database.DataBaseKT
import com.yuyan.imemodule.database.entry.Clipboard
import com.yuyan.imemodule.prefs.AppPrefs
import com.yuyan.imemodule.utils.clipboardManager
import kotlin.math.max

/**
 * 剪切板监听
 * 移除使用广播监听方式，解决部分手机后台无法启动监听服务异常(API level 31)。
 */
object ClipboardHelper : OnPrimaryClipChangedListener {

    fun init() {
        Launcher.instance.context.clipboardManager.addPrimaryClipChangedListener(this)
    }

    override fun onPrimaryClipChanged() {
        val isClipboardListening = AppPrefs.getInstance().clipboard.clipboardListening.getValue()
        if(isClipboardListening) {
            val clip = Launcher.instance.context.clipboardManager.primaryClip ?: return
            if (clip.itemCount == 0) return
            if (Build.VERSION.SDK_INT >= 24 &&
                clip.description.extras?.getBoolean("android.content.extra.IS_SENSITIVE", false) == true) return
            val item = clip.getItemAt(0)
            item?.takeIf { it.text?.isNotBlank() == true }?.let {
                    // Pairing material must never enter the general clipboard history.
                    if (it.text.toString().contains("imebridge://", ignoreCase = true)) return
                    val data = it.text.toString().take(20000)
                    DataBaseKT.instance.clipboardDao().insert(Clipboard(content = data))
                    val num = max(DataBaseKT.instance.clipboardDao().getCount() - AppPrefs.getInstance().clipboard.clipboardHistoryLimit.getValue(), 0)
                    DataBaseKT.instance.clipboardDao().deleteOldest(num)
                    if (AppPrefs.getInstance().clipboard.clipboardSuggestion.getValue()) {
                        AppPrefs.getInstance().internal.clipboardUpdateTime.setValue(System.currentTimeMillis())
                        AppPrefs.getInstance().internal.clipboardUpdateContent.setValue(data)
                    }
                }
        }
    }
}
