package com.freebuff.fallingsand.security

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Stores the AI API key encrypted with an AES/GCM key that lives in the Android Keystore.
 * Non-secret settings (base URL, model, grid size, gravity) live in plain SharedPreferences.
 *
 * Default provider: NVIDIA NIM (OpenAI-compatible) with Nemotron 3.5 Super.
 * On the first start after this default changed, old OpenAI defaults are migrated once;
 * any custom provider the user already saved is kept.
 */
class SecretStore(context: Context) {

    private val prefs = context.applicationContext
        .getSharedPreferences("sandbox_prefs", Context.MODE_PRIVATE)

    init {
        migrateOldDefaultsOnce()
    }

    private fun migrateOldDefaultsOnce() {
        try {
            if (prefs.getBoolean(PREF_DEFAULTS_MIGRATED, false)) return
            val e = prefs.edit()
            val base = prefs.getString(PREF_BASE_URL, null)
            if (base == null || base == LEGACY_BASE_URL) e.putString(PREF_BASE_URL, DEFAULT_BASE_URL)
            val model = prefs.getString(PREF_MODEL, null)
            if (model == null || model == LEGACY_MODEL) e.putString(PREF_MODEL, DEFAULT_MODEL)
            e.putBoolean(PREF_DEFAULTS_MIGRATED, true).apply()
        } catch (_: Exception) {
        }
    }

    private fun keyStore(): KeyStore {
        val ks = KeyStore.getInstance("AndroidKeyStore")
        ks.load(null)
        return ks
    }

    private fun getOrCreateKey(): SecretKey {
        val ks = keyStore()
        val existing = ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry
        if (existing != null) return existing.secretKey
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
        generator.init(
            KeyGenParameterSpec.Builder(
                ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
            )
                .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .build()
        )
        return generator.generateKey()
    }

    @Synchronized
    fun saveApiKey(key: String?) {
        if (key.isNullOrBlank()) return
        val cipher = Cipher.getInstance("AES/GCM/NoPadding")
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val iv = cipher.iv
        val encrypted = cipher.doFinal(key.toByteArray(Charsets.UTF_8))
        val blob = Base64.encodeToString(iv, Base64.NO_WRAP) + ":" +
            Base64.encodeToString(encrypted, Base64.NO_WRAP)
        prefs.edit().putString(PREF_API_KEY, blob).apply()
    }

    @Synchronized
    fun getApiKey(): String? {
        val blob = prefs.getString(PREF_API_KEY, null) ?: return null
        return try {
            val parts = blob.split(":", limit = 2)
            if (parts.size != 2) return null
            val iv = Base64.decode(parts[0], Base64.NO_WRAP)
            val data = Base64.decode(parts[1], Base64.NO_WRAP)
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, getOrCreateKey(), GCMParameterSpec(128, iv))
            String(cipher.doFinal(data), Charsets.UTF_8)
        } catch (e: Exception) {
            null
        }
    }

    @Synchronized
    fun clearApiKey() {
        prefs.edit().remove(PREF_API_KEY).apply()
    }

    fun hasApiKey(): Boolean = !prefs.getString(PREF_API_KEY, null).isNullOrBlank()

    var baseUrl: String
        get() = prefs.getString(PREF_BASE_URL, DEFAULT_BASE_URL) ?: DEFAULT_BASE_URL
        set(value) = prefs.edit().putString(PREF_BASE_URL, value).apply()

    var model: String
        get() = prefs.getString(PREF_MODEL, DEFAULT_MODEL) ?: DEFAULT_MODEL
        set(value) = prefs.edit().putString(PREF_MODEL, value).apply()

    var grid: String
        get() = prefs.getString(PREF_GRID, "medium") ?: "medium"
        set(value) = prefs.edit().putString(PREF_GRID, value).apply()

    var gravity: String
        get() = prefs.getString(PREF_GRAVITY, "down") ?: "down"
        set(value) = prefs.edit().putString(PREF_GRAVITY, value).apply()

    companion object {
        private const val ALIAS = "sandbox_api_key_v1"
        private const val PREF_API_KEY = "api_key_blob"
        private const val PREF_BASE_URL = "base_url"
        private const val PREF_MODEL = "model"
        private const val PREF_GRID = "grid"
        private const val PREF_GRAVITY = "gravity"
        private const val PREF_DEFAULTS_MIGRATED = "defaults_nvidia_v1"

        private const val LEGACY_BASE_URL = "https://api.openai.com/v1"
        private const val LEGACY_MODEL = "gpt-4o-mini"

        const val DEFAULT_BASE_URL = "https://integrate.api.nvidia.com/v1"
        const val DEFAULT_MODEL = "nvidia/nemotron-3.5-super-vl-120b-a12b"
    }
}
