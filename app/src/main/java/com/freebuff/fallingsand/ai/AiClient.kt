package com.freebuff.fallingsand.ai

import okhttp3.Call
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONArray
import org.json.JSONObject
import java.io.InterruptedIOException
import java.util.concurrent.TimeUnit

data class AiOutcome(
    val ok: Boolean,
    val content: String? = null,
    val error: String? = null,
    val cancelled: Boolean = false
)

/**
 * OpenAI-compatible chat completions client with streaming.
 *
 * Timeouts:
 *  - connect 20s, write 30s.
 *  - NO total call timeout: an element creation may take as long as it needs.
 *  - readTimeout = STALL_SECONDS is an inactivity watchdog: if the model sends
 *    no bytes at all (no thinking, no code) for that long, the call is stopped.
 *  - The health-check ping uses its own 90s call timeout.
 */
class AiClient {

    private val client = OkHttpClient.Builder()
        .connectTimeout(20, TimeUnit.SECONDS)
        .readTimeout(STALL_SECONDS, TimeUnit.SECONDS)
        .writeTimeout(30, TimeUnit.SECONDS)
        .callTimeout(0, TimeUnit.MILLISECONDS)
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
            put("stream", true)
            if (isNvidia(baseUrl, model)) {
                put("temperature", 1.0)
                put("top_p", 0.95)
                put("max_tokens", 16384)
                put("chat_template_kwargs", JSONObject().put("enable_thinking", true))
            } else {
                put("temperature", 0.35)
            }
        }
        return postJson(url, apiKey, body)
    }

    /** Tiny non-streaming request used by the "health check" button in Settings. */
    fun newPingCall(baseUrl: String, model: String, apiKey: String): Call {
        val url = endpoint(baseUrl)
        val body = JSONObject().apply {
            put("model", model)
            put("messages", JSONArray().apply {
                put(JSONObject().apply {
                    put("role", "system")
                    put("content", "You are a connectivity check. Reply with the single word OK.")
                })
                put(JSONObject().apply {
                    put("role", "user")
                    put("content", "היי — בדיקת חיים. ענה OK.")
                })
            })
            put("stream", false)
            put("temperature", 0.0)
            if (isNvidia(baseUrl, model)) {
                put("max_tokens", 256)
                put("chat_template_kwargs", JSONObject().put("enable_thinking", false))
            }
        }
        val call = postJson(url, apiKey, body)
        call.timeout().timeout(PING_TIMEOUT_SECONDS, TimeUnit.SECONDS)
        return call
    }

    /** Non-streaming execute (used by the ping). */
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
                    ?: return AiOutcome(ok = false, error = "התגובה מהמודל אינה בפורמט הצפוי (חסר choices[0].message.content)." + snippet(rawBody))
                AiOutcome(ok = true, content = content)
            }
        } catch (e: Exception) {
            mapException(e, isCancelled, PING_TIMEOUT_SECONDS)
        }
    }

    /**
     * Streaming execute. Reads Server-Sent Events (or a plain JSON response when the
     * provider ignores stream=true) and reports thinking/coding chunks through onDelta.
     * kind is "thinking" (reasoning_content / reasoning) or "coding" (content).
     */
    fun executeStream(
        call: Call,
        isCancelled: () -> Boolean,
        onDelta: (kind: String, chunk: String) -> Unit
    ): AiOutcome {
        if (isCancelled()) return AiOutcome(ok = false, cancelled = true)
        return try {
            call.execute().use { response ->
                val body = response.body
                if (!response.isSuccessful) {
                    val rawBody = body?.string() ?: ""
                    return AiOutcome(ok = false, error = httpError(response.code, rawBody))
                }
                if (body == null) return AiOutcome(ok = false, error = "תגובה ריקה מהמודל.")
                val contentType = response.header("Content-Type")?.lowercase() ?: ""
                if (!contentType.contains("text/event-stream")) {
                    val raw = body.string()
                    if (isCancelled()) return AiOutcome(ok = false, cancelled = true)
                    if (raw.trimStart().startsWith("data:")) {
                        return parseSseLines(raw.lineSequence().toList(), isCancelled, onDelta)
                    }
                    val content = extractContent(raw)
                        ?: return AiOutcome(ok = false, error = "התגובה מהמודל אינה בפורמט הצפוי (חסר choices[0].message.content)." + snippet(raw))
                    if (content.isBlank()) {
                        return AiOutcome(ok = false, error = "המודל סיים בלי לכתוב תוכן.")
                    }
                    return AiOutcome(ok = true, content = content)
                }
                val source = body.source()
                val content = StringBuilder()
                var thinkingChars = 0
                while (true) {
                    if (isCancelled()) return AiOutcome(ok = false, cancelled = true)
                    val line = source.readUtf8Line() ?: break
                    val t = line.trim()
                    if (!t.startsWith("data:")) continue
                    val payload = t.substring(5).trim()
                    if (payload.isEmpty()) continue
                    if (payload == "[DONE]") break
                    val obj = try {
                        JSONObject(payload)
                    } catch (_: Exception) {
                        continue
                    }
                    val err = obj.opt("error")
                    if (err != null && err != JSONObject.NULL) {
                        val msg = when (err) {
                            is JSONObject -> err.optString("message", err.toString())
                            else -> err.toString()
                        }
                        return AiOutcome(ok = false, error = "שגיאת ספק ה-AI: $msg")
                    }
                    val choices = obj.optJSONArray("choices") ?: continue
                    if (choices.length() == 0) continue
                    val c0 = choices.optJSONObject(0) ?: continue
                    val delta = c0.optJSONObject("delta") ?: c0.optJSONObject("message") ?: continue
                    val reasoning = extractReasoning(delta)
                    if (reasoning.isNotEmpty()) {
                        thinkingChars += reasoning.length
                        onDelta("thinking", reasoning)
                    }
                    val chunk = extractDeltaContent(delta)
                    if (chunk.isNotEmpty()) {
                        content.append(chunk)
                        onDelta("coding", chunk)
                    }
                    val finish = c0.optString("finish_reason", "")
                    if (finish == "error") {
                        return AiOutcome(ok = false, error = "המודל עצר עם שגיאה (finish_reason=error).")
                    }
                }
                if (isCancelled()) return AiOutcome(ok = false, cancelled = true)
                val text = content.toString()
                if (text.isBlank()) {
                    val why = if (thinkingChars > 0) " (הוא רק חשב, בלי לכתוב קוד)." else " (לא התקבל שום פלט)."
                    return AiOutcome(ok = false, error = "המודל סיים בלי לכתוב תוכן$why")
                }
                AiOutcome(ok = true, content = text)
            }
        } catch (e: Exception) {
            mapException(e, isCancelled, STALL_SECONDS)
        }
    }

    private fun parseSseLines(
        lines: List<String>,
        isCancelled: () -> Boolean,
        onDelta: (String, String) -> Unit
    ): AiOutcome {
        // Rare fallback: SSE body delivered with a non-SSE content type.
        val content = StringBuilder()
        var thinkingChars = 0
        for (rawLine in lines) {
            if (isCancelled()) return AiOutcome(ok = false, cancelled = true)
            val t = rawLine.trim()
            if (!t.startsWith("data:")) continue
            val payload = t.substring(5).trim()
            if (payload.isEmpty() || payload == "[DONE]") continue
            val obj = try {
                JSONObject(payload)
            } catch (_: Exception) {
                continue
            }
            val choices = obj.optJSONArray("choices") ?: continue
            if (choices.length() == 0) continue
            val c0 = choices.optJSONObject(0) ?: continue
            val delta = c0.optJSONObject("delta") ?: c0.optJSONObject("message") ?: continue
            val reasoning = extractReasoning(delta)
            if (reasoning.isNotEmpty()) {
                thinkingChars += reasoning.length
                onDelta("thinking", reasoning)
            }
            val chunk = extractDeltaContent(delta)
            if (chunk.isNotEmpty()) {
                content.append(chunk)
                onDelta("coding", chunk)
            }
        }
        if (isCancelled()) return AiOutcome(ok = false, cancelled = true)
        val text = content.toString()
        if (text.isBlank()) {
            val why = if (thinkingChars > 0) " (הוא רק חשב, בלי לכתוב קוד)." else " (לא התקבל שום פלט)."
            return AiOutcome(ok = false, error = "המודל סיים בלי לכתוב תוכן$why")
        }
        return AiOutcome(ok = true, content = text)
    }

    private fun extractReasoning(delta: JSONObject): String {
        val direct = delta.optString("reasoning_content", "")
        if (direct.isNotEmpty()) return direct
        val alt = delta.opt("reasoning")
        return when (alt) {
            is String -> alt
            is JSONObject -> alt.optString("text", "")
            else -> ""
        }
    }

    private fun extractDeltaContent(delta: JSONObject): String {
        val c = delta.opt("content") ?: return ""
        return when (c) {
            is String -> c
            is JSONArray -> buildString {
                for (i in 0 until c.length()) {
                    val part = c.optJSONObject(i) ?: continue
                    append(part.optString("text", ""))
                }
            }
            is JSONObject -> c.optString("text", "")
            else -> ""
        }
    }

    private fun mapException(e: Exception, isCancelled: () -> Boolean, stallSeconds: Long): AiOutcome {
        if (isCancelled() || e.message?.contains("Canceled", ignoreCase = true) == true) {
            return AiOutcome(ok = false, cancelled = true)
        }
        if (e is InterruptedIOException) {
            return AiOutcome(
                ok = false,
                error = "המודל לא שלח שום פלט במשך $stallSeconds שניות (לא חשב ולא כתב), לכן הבקשה הופסקה כדי למנוע תקיעה."
            )
        }
        return AiOutcome(ok = false, error = "שגיאת רשת: ${e.message ?: e.javaClass.simpleName}")
    }

    private fun postJson(url: String, apiKey: String, body: JSONObject): Call {
        val request = Request.Builder()
            .url(url)
            .header("Authorization", "Bearer $apiKey")
            .header("Content-Type", "application/json")
            .header("Accept", "application/json, text/event-stream")
            .post(body.toString().toRequestBody(JSON_MEDIA))
            .build()
        return client.newCall(request)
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

    private fun isNvidia(baseUrl: String, model: String): Boolean {
        return baseUrl.contains("nvidia.com", ignoreCase = true) || model.contains("nemotron", ignoreCase = true)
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

    private fun snippet(raw: String): String {
        val t = raw.trim()
        if (t.isEmpty()) return ""
        return "\n" + t.take(300)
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

        /** Inactivity watchdog in seconds: no output at all for this long = stalled. */
        const val STALL_SECONDS = 120L

        /** Health-check ping timeout in seconds. */
        const val PING_TIMEOUT_SECONDS = 90L

        const val DEFAULT_BASE_URL = "https://integrate.api.nvidia.com/v1"
        const val DEFAULT_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b"

        const val SYSTEM_PROMPT = """You are an expert physics programmer for the "AI Falling Sand Sandbox" app.
You design ONE new sandbox element and return it as a single JSON object.

JSON schema (all fields required):
{
  "id": "custom_snake_case_id",
  "name": "Short English name (max 20 chars)",
  "nameHe": "שם בעברית (max 20 תווים)",
  "plan": "Phase 1: ...; Phase 2: ...; Phase 3: ... (short behavior plan, max 800 chars)",
  "interactions": ["sand -> glass", "water -> steam", "wood -> fire"],
  "baseColor": "#RRGGBB",
  "glow": true,
  "iconSvg": "<svg viewBox='0 0 24 24'>...</svg>",
  "stepCode": "JavaScript body of step(api, x, y, life, temp) WITHOUT function wrapper"
}

stepCode rules:
- It runs for EVERY cell of the element, EVERY frame, inside a strict sandbox (no fetch, no XMLHttpRequest, no DOM, no eval, no imports). Pure JavaScript only.
- Signature: step(api, x, y, life, temp). x,y are integer cell coordinates. temp is the cell temperature in Celsius.
- IMPORTANT about life: custom cells start with life = 0 and life is NOT incremented automatically. It stays 0 unless the cell is replaced. So do NOT use life as a counter and do NOT assume "if (life === 0)" runs only once: it runs EVERY frame while the cell exists.
  For a true one-shot effect, remove the cell inside the block: if (life === 0) { ...; api.set(x, y, 'empty'); }
  For a continuous effect, just run the code every frame (small radii, few api calls).
- api methods (each call costs budget):
  api.get(x, y) -> element key string ('empty','sand','water','fire','wood','stone','lava','glass','metal','acid','ice','steam','smoke','oil','plant','seed','gold','clone','virus','salt','ash','snow','mud','honey','nitrogen','brick','obsidian','tnt','spark','lightning','ember','cloud','methane','toxic','gunpowder','rust','sawdust', or your custom key). Out-of-bounds returns 'empty'.
  api.set(x, y, key)  /  api.spawn(x, y, key)  /  api.empty(x, y). Out-of-bounds coordinates and unknown keys are ignored silently.
  api.swap(x1, y1, x2, y2)
  api.explode(x, y, radius, coreKey, gasKey)  -> blast: core becomes coreKey, outer shell becomes gasKey (obsidian/brick survive)
  api.setTempRadius(x, y, radius, tempCelsius)  -> sand becomes glass above ~900, water boils above ~95, ice melts above ~30
  api.convertRadius(x, y, radius, fromKey, toKey)  -> convert all cells of fromKey to toKey inside radius
  api.attractRadius(x, y, radius, strength0to1)  -> pull powder/liquid/gas cells toward (x,y); solids never move
  api.width, api.height -> grid size
- HARD LIMITS: max 250 api calls per cell per frame, max ~12ms per cell per frame, max ~200000 loop iterations. Keep loops small (radius <= 30, nested loops small). Use early returns.
- ALWAYS wrap risky logic so a bad cell does not break the element; do not write infinite loops.
- A dry-run test runs 40 frames on a 48x32 board that contains: stone walls, a sand pile, a water pool, a wood wall, and a fire patch. The spawned element sits in open air near the center at (24, 16) with life = 0. The element MUST NOT throw and MUST finish 40 frames quickly. Do NOT assume the board is bigger than 48x32 during the dry-run.
- For one-shot effects use: if (life === 0) { ...; api.set(x, y, 'empty'); }
- For continuous effects (like black hole, emitter, virus) run every frame with small radii, e.g. api.attractRadius(x, y, 10, 0.8) or emit particles with api.set on empty neighbors.

VERIFIED PLATFORM FACTS (learned from real elements; do not invent APIs):
- A painted custom cell is static: its kind is 'custom', so gravity does not move it and liquids/powders cannot swap with it. Emitters and moving things must place, remove or swap cells with api.set / api.empty / api.swap.
- Check the target cell with api.get(x, y) before api.set when you only want to fill empty cells; otherwise you overwrite existing matter.
- The real board is about 180x80 cells (can be 48x32 up to 480x360), so use small radii (2-12) and keep effects local, otherwise the element is slow or overwhelming.
- There are no custom properties on the element; the only persistent data is the grid itself, temp, and the life value.
- Element keys available for interactions: empty, sand, water, fire, lava, gunpowder, acid, stone, wood, oil, ice, lightning, steam, smoke, methane, toxic, cloud, spark, tnt, ember, plant, seed, virus, clone, salt, ash, snow, sawdust, rust, honey, mud, nitrogen, brick, obsidian, gold, glass, metal.

WORKED EXAMPLES (these were tested with the dry-run and pass):

1) One-shot bomb (removes itself after the blast):
{"id":"custom_nuke","name":"Atomic Bomb","nameHe":"פצצת אטום","plan":"Phase 1: arming pulse; Phase 2: radial blast + heat; Phase 3: sand to glass + smoke","interactions":["sand -> glass","water -> steam","wood -> fire"],"baseColor":"#4ade80","glow":true,"iconSvg":"<svg viewBox='0 0 24 24'><circle cx='12' cy='12' r='8' fill='#4ade80'/></svg>","stepCode":"if (life === 0) { api.explode(x, y, 22, 'fire', 'smoke'); api.setTempRadius(x, y, 26, 2000); api.convertRadius(x, y, 18, 'sand', 'glass'); api.set(x, y, 'empty'); }"}

2) Continuous black hole (stays on the board and pulls matter, deletes what reaches it):
{"id":"custom_blackhole","name":"Black Hole","nameHe":"חור שחור","plan":"Phase 1: pull matter; Phase 2: absorb; Phase 3: emit sparks","interactions":["sand -> empty","water -> empty"],"baseColor":"#8b5cf6","glow":true,"iconSvg":"","stepCode":"api.attractRadius(x, y, 14, 0.9); if (life === 0) { api.setTempRadius(x, y, 3, 5000); api.set(x, y, 'empty'); } if (api.get(x + 1, y) === 'sand') api.set(x + 1, y, 'empty'); api.setTempRadius(x, y, 2, 40);"}

3) Simple heater (continuous small effect, cheap):
{"id":"custom_heater","name":"Heater","nameHe":"מחמם","plan":"Phase 1: heat area; Phase 2: glow; Phase 3: turn sand to glass over time","interactions":["sand -> glass","ice -> water"],"baseColor":"#f97316","glow":true,"iconSvg":"<svg viewBox='0 0 24 24'><circle cx='12' cy='12' r='8' fill='#f97316'/></svg>","stepCode":"api.setTempRadius(x, y, 2, 950); if (life === 0) { api.set(x + 1, y, 'fire'); }"}

iconSvg rules:
- Simple clean vector icon, viewBox='0 0 24 24', using only <path>, <circle>, <rect>, <polygon>, <line>, <g>. No <script>, no <foreignObject>, no event attributes, no <style>, no <image>. Use the element's colors. Max 6000 chars.

Visual style: dark canvas (#09090b), crisp pixels, neon glow for fire/lava/lightning/energy. Choose baseColor that fits the element.
Priority: physical depth, stability, and a cool visual result. Reply with the JSON object ONLY (no markdown, no explanation)."""
    }
}
