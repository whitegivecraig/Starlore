package com.starlore.textai

import android.annotation.SuppressLint
import android.app.DownloadManager
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.net.Uri
import android.os.Bundle
import android.os.Environment
import android.view.HapticFeedbackConstants
import android.view.View
import android.webkit.JavascriptInterface
import android.webkit.WebView
import android.widget.Toast
import androidx.activity.OnBackPressedCallback
import androidx.activity.enableEdgeToEdge
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import androidx.core.view.ViewCompat
import androidx.core.view.WindowCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.WindowInsetsControllerCompat
import java.io.File

class MainActivity : TauriActivity() {
  private var activeDownloadId: Long = -1L
  private var downloadReceiver: BroadcastReceiver? = null
  private var lastBackPressAt: Long = 0L
  private var webViewRef: WebView? = null

  override fun onCreate(savedInstanceState: Bundle?) {
    enableEdgeToEdge()
    super.onCreate(savedInstanceState)
    applyImmersiveInsets()
    applySystemBarTheme(isLight = false)
    onBackPressedDispatcher.addCallback(this, object : OnBackPressedCallback(true) {
      override fun handleOnBackPressed() {
        val webView = webViewRef
        if (webView == null) {
          handleExitFallback()
          return
        }
        // 先询问 WebView 是否有浮层（子菜单 / 弹窗 / 抽屉）消费本次返回
        try {
          webView.evaluateJavascript(
            "(function(){try{return window.__starloreOnBackPress?window.__starloreOnBackPress()===true:false}catch(e){return false}})()"
          ) { result ->
            if (result != "true") handleExitFallback()
          }
        } catch (_: Exception) {
          handleExitFallback()
        }
      }

      private fun handleExitFallback() {
        val now = System.currentTimeMillis()
        if (now - lastBackPressAt < 2000L) {
          lastBackPressAt = 0L
          isEnabled = false
          onBackPressedDispatcher.onBackPressed()
          return
        }
        lastBackPressAt = now
        Toast.makeText(this@MainActivity, "再按一次退出星语剧场", Toast.LENGTH_SHORT).show()
      }
    })
  }

  override fun onDestroy() {
    webViewRef = null
    downloadReceiver?.let {
      try {
        unregisterReceiver(it)
      } catch (_: Exception) {
      }
      downloadReceiver = null
    }
    super.onDestroy()
  }

  @SuppressLint("SetJavaScriptEnabled")
  override fun onWebViewCreate(webView: WebView) {
    super.onWebViewCreate(webView)
    webViewRef = webView
    webView.addJavascriptInterface(AndroidBridge(), "StarloreAndroid")
    webView.setDownloadListener { url, _, _, _, _ ->
      if (url.endsWith(".apk", ignoreCase = true)) {
        startApkDownloadAndInstall(url)
      } else {
        openInBrowser(url)
      }
    }
  }

  private fun applyImmersiveInsets() {
    val content = findViewById<View>(android.R.id.content)
    ViewCompat.setOnApplyWindowInsetsListener(content) { v, insets ->
      val bars = insets.getInsets(
        WindowInsetsCompat.Type.systemBars() or
          WindowInsetsCompat.Type.displayCutout() or
          WindowInsetsCompat.Type.ime()
      )
      v.setPadding(bars.left, bars.top, bars.right, bars.bottom)
      WindowInsetsCompat.CONSUMED
    }
  }

  @Suppress("DEPRECATION")
  private fun applySystemBarTheme(
    isLight: Boolean,
    topColor: Int? = null,
    navColor: Int? = null
  ) {
    val topBg = topColor ?: if (isLight) 0xFFFFFFFF.toInt() else 0xFF141724.toInt()
    val navBg = navColor ?: if (isLight) 0xFFF1EFE9.toInt() else 0xFF0E1018.toInt()
    val rootBg = if (isLight) 0xFFF1EFE9.toInt() else 0xFF07080D.toInt()

    window.decorView.setBackgroundColor(rootBg)
    window.statusBarColor = topBg
    window.navigationBarColor = navBg

    val controller = WindowCompat.getInsetsController(window, window.decorView)
    controller.isAppearanceLightStatusBars = isLight
    controller.isAppearanceLightNavigationBars = isLight
  }

  private fun parseHexColor(hex: String?): Int? {
    val raw = hex?.trim().orEmpty()
    if (raw.isEmpty() || !raw.startsWith("#")) return null
    return try {
      Color.parseColor(raw)
    } catch (_: Exception) {
      null
    }
  }

  private fun openInBrowser(url: String) {
    try {
      val intent = Intent(Intent.ACTION_VIEW, Uri.parse(url)).apply {
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      startActivity(intent)
    } catch (_: Exception) {
      runOnUiThread {
        Toast.makeText(this, "无法打开链接，请手动复制地址到浏览器", Toast.LENGTH_SHORT).show()
      }
    }
  }

  private fun startApkDownloadAndInstall(url: String) {
    try {
      val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
      val outFile = File(dir, "starlore-update.apk")
      if (outFile.exists()) outFile.delete()

      val dm = getSystemService(Context.DOWNLOAD_SERVICE) as DownloadManager
      val req = DownloadManager.Request(Uri.parse(url))
        .setTitle("星语剧场更新包")
        .setDescription("正在下载新版 APK…")
        .setNotificationVisibility(DownloadManager.Request.VISIBILITY_VISIBLE_NOTIFY_COMPLETED)
        .setAllowedOverMetered(true)
        .setAllowedOverRoaming(true)
        .setDestinationInExternalFilesDir(this, Environment.DIRECTORY_DOWNLOADS, "starlore-update.apk")

      registerDownloadReceiver()
      activeDownloadId = dm.enqueue(req)

      runOnUiThread {
        Toast.makeText(this, "正在后台下载更新包，完成后会自动弹出安装", Toast.LENGTH_LONG).show()
      }
    } catch (_: Exception) {
      // DownloadManager 异常时退回系统浏览器下载
      openInBrowser(url)
    }
  }

  private fun registerDownloadReceiver() {
    if (downloadReceiver != null) return
    val receiver = object : BroadcastReceiver() {
      override fun onReceive(ctx: Context?, intent: Intent?) {
        val id = intent?.getLongExtra(DownloadManager.EXTRA_DOWNLOAD_ID, -1L) ?: -1L
        if (id == -1L || id != activeDownloadId) return
        val dir = getExternalFilesDir(Environment.DIRECTORY_DOWNLOADS)
        val apkFile = File(dir, "starlore-update.apk")
        if (!apkFile.exists()) {
          Toast.makeText(this@MainActivity, "更新包下载失败，请稍后重试", Toast.LENGTH_SHORT).show()
          return
        }
        installApk(apkFile)
      }
    }
    downloadReceiver = receiver
    ContextCompat.registerReceiver(
      this,
      receiver,
      IntentFilter(DownloadManager.ACTION_DOWNLOAD_COMPLETE),
      ContextCompat.RECEIVER_EXPORTED
    )
  }

  private fun installApk(apkFile: File) {
    try {
      val uri = FileProvider.getUriForFile(this, "${packageName}.fileprovider", apkFile)
      val intent = Intent(Intent.ACTION_VIEW).apply {
        setDataAndType(uri, "application/vnd.android.package-archive")
        addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
      }
      startActivity(intent)
    } catch (_: Exception) {
      Toast.makeText(this, "下载完成，请在系统通知栏点击安装", Toast.LENGTH_LONG).show()
    }
  }

  inner class AndroidBridge {
    @JavascriptInterface
    fun downloadAndInstallApk(url: String) {
      startApkDownloadAndInstall(url)
    }

    @JavascriptInterface
    fun openUrl(url: String) {
      openInBrowser(url)
    }

    @JavascriptInterface
    fun setTheme(theme: String) {
      val isLight = theme == "light"
      runOnUiThread {
        applySystemBarTheme(isLight)
      }
    }

    @JavascriptInterface
    fun setSystemBarTheme(isLight: Boolean, topColorHex: String?, navColorHex: String?) {
      val topColor = parseHexColor(topColorHex)
      val navColor = parseHexColor(navColorHex)
      runOnUiThread {
        applySystemBarTheme(isLight, topColor, navColor)
      }
    }

    @JavascriptInterface
    fun haptic(kind: String) {
      val feedback = when (kind) {
        "medium" -> HapticFeedbackConstants.KEYBOARD_TAP
        "heavy", "warning" -> HapticFeedbackConstants.LONG_PRESS
        "success" -> HapticFeedbackConstants.CONTEXT_CLICK
        else -> HapticFeedbackConstants.CLOCK_TICK
      }
      runOnUiThread {
        val target = webViewRef ?: window.decorView
        target.performHapticFeedback(feedback)
      }
    }
  }
}
