package com.freebuff.fallingsand.ai

import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.util.concurrent.TimeUnit

data class AiOutcome(
    val ok: Boolean,
    val content: String? = null,
    val error: String? = null,
    val cancelled: Boolean = false
)

/**
 * OpenAI-compatible chat completions client.
 * Timeouts: connect 15s, read 60s, call 60s (generous for 10-20s physics planning).
 */
class AiClient {

    private val client = OkHttpClient.Builder()
        .connectTimeout(15, TimeUnit.SECONDS)
        .readTimeout(60, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .callTimeout(60, TimeUnit.SECONDS)
        .retryOnConnectionFailure(true)
        .build()

    fun newCall(
        baseUrl: String,
        model: String,
        apiKey: String,
        mode: String,
        prompt: String,
        existing: String,
        error: String,
        onPhase: (String) -> Unit
    ): Call {
        val url = endpoint(baseUrl)
        onPhase("מתכנן התנהגות...")
        val messages = buildMessages(mode, prompt, existing, error)
        val body = JSONObject().apply {
            put("model", model)
            put("messages", messages)
            put("temperature", 0.35)
            put("stream", false)
        }
        val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $apiKey")
            .header("Content-Type", "application/json")
            .header("Accept", "application/json")
            .post(body.toString().toRequestBody(JSON_MEDIA))
            .build()
        return client.newCall(request)
    }

    fun execute(call: Call, isCancelled: () -> Boolean): AiOutcome {
        if (isCancelled()) return AiOutcome(ok = false, cancelled = true)
        return try {
            call.execute().use { response ->
                val rawBody = response.body?.string() ?: ""
                if (isCancelled()) return AiOutcome(ok = false, cancelled = true)
                if (!response.isSuccessful) {
                    return AiOutcome(ok = false, error = httpError(response.code, rawBody))
                }
                val content = extractContent(rawBody)
                    ?: return AiOutcome(ok = false, error = "התגובה מהמודל אינה בפורמט הצפוי (חסר choices[0].message.content).")
                AiOutcome(ok = true, content = content)
            }
        } catch (e: Exception) {
            if (isCancelled() || e.message?.contains("Canceled", ignoreCase = true) == true) {
                AiOutcome(ok = false, cancelled = true)
            } else {
                AiOutcome(ok = false, error = "שגיאת רשת או timeout: ${e.message ?: e.javaClass.simpleName}")
            }
        }
    }

    fun shutdown() {
        try {
            client.dispatcher.executorService.shutdown()
            client.connectionPool.evictAll()
        } catch (_: Exception) {
        }
    }

    private fun endpoint(baseUrl: String): String {
        var base = baseUrl.trim().trimEnd('/')
        if (base.isEmpty()) base = "https://api.openai.com/v1"
        if (base.endsWith("/chat/completions")) return base
        return "$base/chat/completions"
    }

    private fun buildMessages(mode: String, prompt: String, existing: String, error: String): JSONArray {
        val arr = JSONArray()
        arr.put(JSONObject().apply { put("role", "system"); put("content", SYSTEM_PROMPT) })
        val userText = when (mode) {
            "improve" -> buildString {
                append("Improve the existing sandbox element below. Keep the same element idea and id.\n")
                append("Existing element JSON:\n").append(existing.ifBlank { "(none)" }).append("\n")
                append("Extra instruction from the user (may be empty): ").append(prompt.ifBlank { "(none)" }).append("\n")
                append("Return the full improved element as ONE JSON object only.")
            }
            "repair" -> buildString {
                append("The sandbox element below failed the dry-run or runtime check.\n")
                append("Existing element JSON:\n").append(existing.ifBlank { "(none)" }).append("\n")
                append("Error message:\n").append(error.ifBlank { "(unknown error)" }).append("\n")
                append("User's original request (may be empty): ").append(prompt.ifBlank { "(none)" }).append("\n")
                append("Fix the bug and return the full corrected element as ONE JSON object only.")
            }
            else -> buildString {
                append("Create a new falling-sand element for this user request (the request is usually in Hebrew):\n")
                append(prompt).append("\n")
                append("Return ONE JSON object only.")
            }
        }
        arr.put(JSONObject().apply { put("role", "user"); put("content", userText) })
        return arr
    }

    private fun extractContent(rawBody: String): String? {
        return try {
            val root = JSONObject(rawBody)
            val choices = root.optJSONArray("choices") ?: return null
            if (choices.length() == 0) return null
            val msg = choices.getJSONObject(0).optJSONObject("message") ?: return null
            val content = msg.opt("content") ?: return null
            when (content) {
                is String -> content
                is JSONArray -> {
                    // some providers return content as an array of parts
                    val sb = StringBuilder()
                    for (i in 0 until content.length()) {
                        val part = content.optJSONObject(i) ?: continue
                        sb.append(part.optString("text", ""))
                    }
                    sb.toString()
                }
                else -> content.toString()
            }
        } catch (_: Exception) {
            null
        }
    }

    private fun httpError(code: Int, rawBody: String): String {
        val detail = try {
            val root = JSONObject(rawBody)
            val err = root.opt("error")
            when (err) {
                is JSONObject -> err.optString("message", "")
                is String -> err
                else -> root.optString("message", "")
            }
        } catch (_: Exception) {
            rawBody.take(200)
        }
        val hint = when (code) {
            401, 403 -> "מפתח API שגוי או חסר הרשאה"
            404 -> "כתובת Base URL או שם המודל שגויים"
            429 -> "חריגה במכסת השימוש — נסה שוב מאוחר יותר"
            in 500..599 -> "שגיאת שרת של ספק ה-AI"
            else -> "בקשה נדחתה"
        }
        return "HTTP $code — $hint" + (if (detail.isNotBlank()) "\n$detail" else "")
    }

    companion object {
        private val JSON_MEDIA = "application/json; charset=utf-8".toMediaType()

        const val SYSTEM_PROMPT = """You are an expert physics programmer for the "AI Falling Sand Sandbox" app.
You design ONE new sandbox element and return it as a single JSON object.

JSON schema (all fields required):
{
  "id": "custom_snake_case_id",
  "name": "Short English name (max 20 chars)",
  "nameHe": "שם בעברית (max 20 תווים)",
  "plan": "Phase 1: ...; Phase 2: ...; Phase 3: ... (short behavior plan)",
  "interactions": ["sand -> glass", "water -> steam", "wood -> fire"],
  "baseColor": "#RRGGBB",
  "glow": true,
  "iconSvg": "<svg viewBox='0 0 24 24'>...</svg>",
  "stepCode": "JavaScript body of step(api, x, y, life, temp) WITHOUT function wrapper"
}

stepCode rules:
- It runs for EVERY cell of the element, EVERY frame, inside a strict sandbox (no fetch, no XMLHttpRequest, no DOM, no eval, no imports). Pure JavaScript only.
- Signature: step(api, x, y, life, temp). x,y are integer cell coordinates. life is a counter (starts at 0 for custom cells, you can store your own state in it via api or by using api.set with life? you cannot set life directly; use life===0 to detect the first frame and api.set to change the cell).
- api methods (each call costs budget):
  api.get(x, y) -> element key string ('empty','sand','water','fire','wood','stone','lava','glass','metal','acid','ice','steam','smoke','oil','plant','seed','gold','clone','virus','salt','ash','snow','mud','honey','nitrogen','brick','obsidian','tnt','spark','lightning','ember','cloud','methane','toxic','gunpowder','rust','sawdust', or your custom key)
  api.set(x, y, key)  /  api.spawn(x, y, key)  /  api.empty(x, y)
  api.swap(x1, y1, x2, y2)
  api.explode(x, y, radius, coreKey, gasKey)  -> blast: core becomes coreKey, outer shell becomes gasKey (obsidian/brick survive)
  api.setTempRadius(x, y, radius, tempCelsius)  -> sand becomes glass above ~900, water boils above ~95, ice melts above ~30
  api.convertRadius(x, y, radius, fromKey, toKey)  -> convert all cells of fromKey to toKey inside radius
  api.attractRadius(x, y, radius, strength0to1)  -> pull powders/liquids/gases toward (x,y)
  api.width, api.height -> grid size
- HARD LIMITS: max 250 api calls per cell per frame, max ~12ms per cell per frame, max ~200000 loop iterations. Keep loops small (radius <= 30, nested loops small). Use early returns.
- ALWAYS wrap risky logic so a bad cell does not break the element; do not write infinite loops.
- A dry-run test runs 40 frames on a 48x32 board that contains: stone walls, a sand pile, a water pool, a wood wall, and a fire patch. The spawned element sits in open air near the center. The element MUST NOT throw and MUST finish 40 frames quickly.
- For one-shot effects use: if (life === 0) { ...; api.set(x, y, 'empty'); }
- For continuous effects (like black hole, emitter, virus) run every frame with small radii, e.g. api.attractRadius(x, y, 10, 0.8) or emit particles with api.set on empty neighbors.

iconSvg rules:
- Simple clean vector icon, viewBox='0 0 24 24', using only <path>, <circle>, <rect>, <polygon>, <line>, <g>. No <script>, no <foreignObject>, no event attributes, no <style>, no <image>. Use the element's colors.

Visual style: dark canvas (#09090b), crisp pixels, neon glow for fire/lava/lightning/energy. Choose baseColor that fits the element.
Priority: physical depth, stability, and a cool visual result. Reply with the JSON object ONLY (no markdown, no explanation)."""
    }
}
