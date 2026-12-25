package com.freebuff.fallingsand

import android.annotation.SuppressLint
import android.app.Activity
import android.graphics.Color
import android.os.Build
import android.os.Bundle
import android.view.View
import android.view.WindowInsets
import android.view.WindowManager
import android.webkit.WebChromeClient
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import android.widget.FrameLayout
import com.freebuff.fallingsand.data.AppDatabase
import com.freebuff.fallingsand.security.SecretStore
import com.freebuff.fallingsand.web.EngineBridge
import java.io.ByteArrayInputStream

/**
 * Single-activity shell: fullscreen landscape WebView that loads the local engine from assets.
 * Network access from the WebView is blocked; all AI calls go through Kotlin (OkHttp).
 */
class MainActivity : Activity() {

    private lateinit var webView: WebView
    private lateinit var bridge: EngineBridge

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        window.addFlags(WindowManager.LayoutParams.FLAG_KEEP_SCREEN_ON)

        val root = FrameLayout(this)
        root.setBackgroundColor(Color.parseColor("#09090b"))

        webView = WebView(this)
        webView.setBackgroundColor(Color.parseColor("#09090b"))
        webView.settings.apply {
            javaScriptEnabled = true
            domStorageEnabled = true
            allowFileAccess = false
            allowContentAccess = false
            allowFileAccessFromFileURLs = false
            allowUniversalAccessFromFileURLs = false
            setSupportZoom(false)
            builtInZoomControls = false
            displayZoomControls = false
            mediaPlaybackRequiresUserGesture = true
            mixedContentMode = WebSettings.MIXED_CONTENT_NEVER_ALLOW
            cacheMode = WebSettings.LOAD_NO_CACHE
            setSupportMultipleWindows(false)
            javaScriptCanOpenWindowsAutomatically = false
        }

        webView.webViewClient = object : WebViewClient() {
            // Block every navigation away from the local engine page.
            override fun shouldOverrideUrlLoading(view: WebView?, request: WebResourceRequest?): Boolean {
                return true
            }

            @Deprecated("Deprecated in Java")
            override fun shouldOverrideUrlLoading(view: WebView?, url: String?): Boolean {
                return true
            }

            // Allow only local engine assets. Block any network or file request from the page.
            override fun shouldInterceptRequest(
                view: WebView?,
                request: WebResourceRequest?
            ): WebResourceResponse? {
                val url = request?.url?.toString() ?: return blocked()
                return if (url.startsWith("file:///android_asset/engine/")) null else blocked()
            }

            private fun blocked(): WebResourceResponse {
                val headers = mapOf(
                    "Cache-Control" to "no-store",
                    "Content-Type" to "text/plain"
                )
                return WebResourceResponse(
                    "text/plain",
                    "utf-8",
                    403,
                    "Forbidden",
                    headers,
                    ByteArrayInputStream(ByteArray(0))
                )
            }
        }

        webView.webChromeClient = object : WebChromeClient() {
            override fun onJsAlert(view: WebView?, url: String?, message: String?, result: android.webkit.JsResult?): Boolean {
                // Never show raw dialogs from page JS; the page uses its own UI.
                result?.cancel()
                return true
            }
        }

        val db = AppDatabase.get(applicationContext)
        val secrets = SecretStore(applicationContext)
        bridge = EngineBridge(applicationContext, webView, secrets, db)
        webView.addJavascriptInterface(bridge, "AndroidBridge")

        root.addView(
            webView,
            FrameLayout.LayoutParams(
                FrameLayout.LayoutParams.MATCH_PARENT,
                FrameLayout.LayoutParams.MATCH_PARENT
            )
        )
        setContentView(root)
        hideSystemBars()
        webView.loadUrl("file:///android_asset/engine/index.html")
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) hideSystemBars()
    }

    @Suppress("DEPRECATION")
    private fun hideSystemBars() {
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.R) {
            try {
                window.setDecorFitsSystemWindows(false)
                val controller = window.decorView.windowInsetsController ?: return
                controller.hide(WindowInsets.Type.systemBars())
                controller.systemBarsBehavior =
                    android.view.WindowInsetsController.BEHAVIOR_SHOW_TRANSIENT_BARS_BY_SWIPE
            } catch (_: Exception) {
            }
        } else {
            window.decorView.systemUiVisibility = (
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                    View.SYSTEM_UI_FLAG_LAYOUT_STABLE or
                    View.SYSTEM_UI_FLAG_LAYOUT_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_LAYOUT_FULLSCREEN or
                    View.SYSTEM_UI_FLAG_HIDE_NAVIGATION or
                    View.SYSTEM_UI_FLAG_FULLSCREEN
                )
        }
    }

    override fun onDestroy() {
        try {
            if (::bridge.isInitialized) bridge.shutdown()
            if (::webView.isInitialized) {
                webView.removeJavascriptInterface("AndroidBridge")
                webView.destroy()
            }
        } catch (_: Exception) {
        }
        super.onDestroy()
    }
}
