package com.freebuff.fallingsand.web

import android.content.ContentValues
import android.content.Context
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.Uri
import android.os.Build
import android.os.Environment
import android.os.Handler
import android.os.Looper
import android.provider.MediaStore
import android.util.Base64
import android.webkit.JavascriptInterface
import android.webkit.WebView
import com.freebuff.fallingsand.ai.AiClient
import com.freebuff.fallingsand.ai.AiOutcome
import com.freebuff.fallingsand.data.AppDatabase
import com.freebuff.fallingsand.data.CreationEntity
import com.freebuff.fallingsand.security.SecretStore
import okhttp3.Call
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.util.concurrent.ConcurrentHashMap
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

/**
 * Secure JavaScript bridge. The WebView never receives the API key.
 * Every method here is callable from the local asset page only.
 */
class EngineBridge(
    private val context: Context,
    private val webView: WebView,
    private val secrets: SecretStore,
    private val db: AppDatabase
) {
    private val aiClient = AiClient()
    private val aiExecutor = Executors.newSingleThreadExecutor()
    private val aiPingExecutor = Executors.newSingleThreadExecutor()
    private val mainHandler = Handler(Looper.getMainLooper())
    private val activeCalls = ConcurrentHashMap<String, Call>()
    private val cancelledIds = ConcurrentHashMap<String, Boolean>()

    /* ---------------- settings ---------------- */

    @JavascriptInterface
    fun getSettings(): String {
        return try {
            JSONObject().apply {
                put("baseUrl", secrets.baseUrl)
                put("model", secrets.model)
                put("hasKey", secrets.hasApiKey())
                put("grid", secrets.grid)
                put("gravity", secrets.gravity)
            }.toString()
        } catch (e: Exception) {
            JSONObject().put("error", e.message ?: "settings error").toString()
        }
    }

    @JavascriptInterface
    fun saveSettings(payload: String): String {
        return try {
            val o = JSONObject(payload)
            val baseUrl = o.optString("baseUrl", SecretStore.DEFAULT_BASE_URL).trim()
            if (!baseUrl.startsWith("https://")) {
                return errorJson("Base URL חייב להתחיל ב-https:// (אין תעבורת HTTP לא מוצפנת)")
            }
            val model = o.optString("model", SecretStore.DEFAULT_MODEL).trim()
            if (model.isEmpty()) return errorJson("חסר שם מודל")
            secrets.baseUrl = baseUrl.trimEnd('/')
            secrets.model = model
            val grid = o.optString("grid", "medium")
            if (grid in setOf("small", "medium", "large")) secrets.grid = grid
            val gravity = o.optString("gravity", "down")
            if (gravity in setOf("down", "up", "left", "right", "off")) secrets.gravity = gravity
            val apiKey = o.optString("apiKey", "")
            if (apiKey.isNotBlank()) secrets.saveApiKey(apiKey.trim())
            JSONObject().put("ok", true).toString()
        } catch (e: Exception) {
            errorJson("שגיאה בשמירת ההגדרות: ${e.message}")
        }
    }

    /* ---------------- AI ---------------- */

    @JavascriptInterface
    fun requestAi(payload: String) {
        val requestId: String
        val mode: String
        val prompt: String
        val existing: String
        val error: String
        try {
            val o = JSONObject(payload)
            requestId = o.optString("requestId")
            mode = o.optString("mode", "create")
            prompt = o.optString("prompt", "")
            existing = o.optString("existing", "")
            error = o.optString("error", "")
        } catch (e: Exception) {
            return
        }
        if (requestId.isBlank()) return
        val apiKey = secrets.getApiKey()
        if (apiKey.isNullOrBlank()) {
            emitError(requestId, "לא הוגדר API Key. פתח את ההגדרות והזן מפתח.")
            return
        }
        val baseUrl = secrets.baseUrl
        val model = secrets.model

        aiExecutor.execute {
            if (cancelledIds.containsKey(requestId)) return@execute
            val call = aiClient.newCall(
                baseUrl = baseUrl,
                model = model,
                apiKey = apiKey,
                mode = mode,
                prompt = prompt,
                existing = existing,
                error = error
            ) { phase -> emitPhase(requestId, phase) }
            activeCalls[requestId] = call
            if (cancelledIds.containsKey(requestId)) {
                call.cancel()
                activeCalls.remove(requestId)
                return@execute
            }
            // Batch streamed thinking/code chunks so the WebView is not flooded.
            val thinkBuf = StringBuilder()
            val codeBuf = StringBuilder()
            var lastThinkEmit = 0L
            var lastCodeEmit = 0L
            fun flush(kind: String, force: Boolean) {
                val now = System.currentTimeMillis()
                val buf = if (kind == "thinking") thinkBuf else codeBuf
                if (buf.isEmpty()) return
                val last = if (kind == "thinking") lastThinkEmit else lastCodeEmit
                if (!force && now - last < 250) return
                val text = buf.toString()
                buf.setLength(0)
                if (kind == "thinking") lastThinkEmit = now else lastCodeEmit = now
                emitActivity(requestId, kind, text)
            }
            val outcome: AiOutcome = aiClient.executeStream(call, {
                cancelledIds.containsKey(requestId) || call.isCanceled()
            }) { kind, chunk ->
                if (kind == "thinking") thinkBuf.append(chunk) else codeBuf.append(chunk)
                flush(kind, false)
            }
            flush("thinking", true)
            flush("coding", true)
            activeCalls.remove(requestId)
            when {
                outcome.cancelled || cancelledIds.containsKey(requestId) -> {
                    cancelledIds.remove(requestId)
                    emitCancelled(requestId)
                }
                outcome.ok && outcome.content != null -> {
                    emitPhase(requestId, "כותב פיזיקה ואייקון...")
                    emitResult(requestId, outcome.content)
                }
                else -> emitError(requestId, outcome.error ?: "שגיאה לא ידועה ביצירת האלמנט")
            }
        }
    }

    /** Health check: sends a tiny "hi" request and reports the reply via window.__aiTestEvent. */
    @JavascriptInterface
    fun testAi(payload: String) {
        val baseUrl: String
        val model: String
        val keyInput: String
        try {
            val o = JSONObject(payload)
            baseUrl = o.optString("baseUrl", "").trim().ifEmpty { secrets.baseUrl }
            model = o.optString("model", "").trim().ifEmpty { secrets.model }
            keyInput = o.optString("apiKey", "").trim()
        } catch (e: Exception) {
            return
        }
        val apiKey = keyInput.ifBlank { secrets.getApiKey() }
        if (apiKey.isNullOrBlank()) {
            emitPing(JSONObject().apply {
                put("ok", false)
                put("error", "לא הוגדר API Key. הזן מפתח ולחץ שוב על בדיקת חיים.")
            })
            return
        }
        if (!baseUrl.startsWith("https://")) {
            emitPing(JSONObject().apply {
                put("ok", false)
                put("error", "Base URL חייב להתחיל ב-https://")
            })
            return
        }
        aiPingExecutor.execute {
            val started = System.currentTimeMillis()
            val outcome = try {
                val call = aiClient.newPingCall(baseUrl, model, apiKey)
                aiClient.execute(call) { false }
            } catch (e: Exception) {
                AiOutcome(ok = false, error = "שגיאת רשת: ${e.message ?: e.javaClass.simpleName}")
            }
            val ms = System.currentTimeMillis() - started
            val res = JSONObject().apply {
                put("ms", ms)
                put("model", model)
                if (outcome.ok) {
                    put("ok", true)
                    put("reply", (outcome.content ?: "").trim().take(200))
                } else {
                    put("ok", false)
                    put("error", outcome.error ?: "שגיאה לא ידועה")
                }
            }
            emitPing(res)
        }
    }

    private fun emitPing(result: JSONObject) {
        val quoted = JSONObject.quote(result.toString())
        mainHandler.post {
            try {
                webView.evaluateJavascript("window.__aiTestEvent && window.__aiTestEvent($quoted);", null)
            } catch (_: Exception) {
            }
        }
    }

    @JavascriptInterface
    fun cancelAi(requestId: String) {
        if (requestId.isBlank()) return
        cancelledIds[requestId] = true
        activeCalls.remove(requestId)?.cancel()
    }

    private fun emitPhase(requestId: String, phase: String) {
        dispatch(JSONObject().apply {
            put("requestId", requestId)
            put("type", "phase")
            put("phase", phase)
        })
    }

    private fun emitActivity(requestId: String, kind: String, text: String) {
        dispatch(JSONObject().apply {
            put("requestId", requestId)
            put("type", "activity")
            put("kind", kind)
            put("text", text)
        })
    }

    private fun emitResult(requestId: String, content: String) {
        dispatch(JSONObject().apply {
            put("requestId", requestId)
            put("type", "result")
            put("json", content)
        })
    }

    private fun emitError(requestId: String, message: String) {
        dispatch(JSONObject().apply {
            put("requestId", requestId)
            put("type", "error")
            put("message", message)
        })
    }

    private fun emitCancelled(requestId: String) {
        dispatch(JSONObject().apply {
            put("requestId", requestId)
            put("type", "cancelled")
        })
    }

    private fun dispatch(event: JSONObject) {
        val quoted = JSONObject.quote(event.toString())
        mainHandler.post {
            try {
                webView.evaluateJavascript("window.__aiEvent && window.__aiEvent($quoted);", null)
            } catch (_: Exception) {
            }
        }
    }

    /* ---------------- creations (Room) ---------------- */

    @JavascriptInterface
    fun loadCreations(): String {
        return try {
            val list = db.creationDao().getAll()
            val arr = JSONArray()
            for (item in list) {
                try {
                    arr.put(JSONObject(item.json))
                } catch (_: Exception) {
                }
            }
            arr.toString()
        } catch (e: Exception) {
            "[]"
        }
    }

    @JavascriptInterface
    fun saveCreation(payload: String): String {
        return try {
            val o = JSONObject(payload)
            val key = o.optString("key", o.optString("id", "")).trim()
            if (key.isBlank()) return errorJson("חסר מזהה אלמנט")
            val now = System.currentTimeMillis()
            val existing = db.creationDao().getByKey(key)
            val interactions = o.optJSONArray("interactions")?.toString() ?: "[]"
            val entity = CreationEntity(
                key = key,
                name = o.optString("name", key),
                nameHe = o.optString("nameHe", o.optString("name", key)),
                plan = o.optString("plan", ""),
                interactionsJson = interactions,
                baseColor = o.optString("baseColor", "#4ade80"),
                glow = o.optBoolean("glow", false),
                iconSvg = o.optString("iconSvg", ""),
                stepCode = o.optString("stepCode", ""),
                json = o.toString(),
                createdAt = existing?.createdAt ?: now,
                updatedAt = now
            )
            db.creationDao().upsert(entity)
            JSONObject().put("ok", true).toString()
        } catch (e: Exception) {
            errorJson("שגיאה בשמירת האלמנט: ${e.message}")
        }
    }

    @JavascriptInterface
    fun deleteCreation(key: String): Boolean {
        return try {
            db.creationDao().deleteByKey(key)
            true
        } catch (e: Exception) {
            false
        }
    }

    /* ---------------- screenshot ---------------- */

    @JavascriptInterface
    fun saveScreenshot(base64Png: String): String {
        return try {
            val bytes = Base64.decode(base64Png, Base64.DEFAULT)
            // sanity check that this is a real image
            val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
            BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
            if (bounds.outWidth <= 0 || bounds.outHeight <= 0) {
                return errorJson("התמונה שנוצרה אינה תקינה")
            }
            val stamp = System.currentTimeMillis()
            val fileName = "falling_sand_$stamp.png"
            if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
                val values = ContentValues().apply {
                    put(MediaStore.Images.Media.DISPLAY_NAME, fileName)
                    put(MediaStore.Images.Media.MIME_TYPE, "image/png")
                    put(MediaStore.Images.Media.RELATIVE_PATH, Environment.DIRECTORY_PICTURES + "/AI Falling Sand")
                    put(MediaStore.Images.Media.IS_PENDING, 1)
                }
                val resolver = context.contentResolver
                val uri: Uri = resolver.insert(MediaStore.Images.Media.EXTERNAL_CONTENT_URI, values)
                    ?: return errorJson("לא ניתן ליצור קובץ בגלריה")
                resolver.openOutputStream(uri)?.use { out -> out.write(bytes) }
                    ?: return errorJson("לא ניתן לכתוב לגלריה")
                values.clear()
                values.put(MediaStore.Images.Media.IS_PENDING, 0)
                resolver.update(uri, values, null, null)
                JSONObject().apply {
                    put("ok", true)
                    put("name", fileName)
                    put("path", "Pictures/AI Falling Sand/$fileName")
                }.toString()
            } else {
                val dir = context.getExternalFilesDir(Environment.DIRECTORY_PICTURES) ?: context.filesDir
                val file = File(dir, fileName)
                FileOutputStream(file).use { out -> out.write(bytes) }
                JSONObject().apply {
                    put("ok", true)
                    put("name", fileName)
                    put("path", file.absolutePath)
                }.toString()
            }
        } catch (e: Exception) {
            errorJson("שמירת התמונה נכשלה: ${e.message}")
        }
    }

    private fun errorJson(message: String): String =
        JSONObject().apply {
            put("ok", false)
            put("error", message)
        }.toString()

    fun shutdown() {
        for ((id, call) in activeCalls) {
            cancelledIds[id] = true
            try {
                call.cancel()
            } catch (_: Exception) {
            }
        }
        activeCalls.clear()
        aiExecutor.shutdownNow()
        aiPingExecutor.shutdownNow()
        aiClient.shutdown()
    }
}
