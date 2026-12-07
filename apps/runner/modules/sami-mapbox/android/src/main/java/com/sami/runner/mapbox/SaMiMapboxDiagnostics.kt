package com.sami.runner.mapbox

import android.util.Log

/**
 * Central diagnostic output for the SaMi-owned Maps renderer.
 *
 * Never pass access tokens, device identifiers, precise location coordinates,
 * or other secrets to this class.
 */
internal class SaMiMapboxDiagnostics(
    private val onDiagnostic: (Map<String, Any>) -> Unit,
) {
    // Rate-limit state. During retry storms (style loading failures,
    // repeated map errors) the same code can fire dozens of times per
    // second. Without throttling, every diagnostic triggers a React
    // Native bridge hop and a JS state update, causing frame drops.
    private val rateLimitLock = Any()
    private val lastPublishedAtByCode = mutableMapOf<String, Long>()
    private val suppressedCountByCode = mutableMapOf<String, Int>()

    fun info(
        code: String,
        message: String,
        surface: String? = null,
    ) {
        publish("info", code, message, surface)
        Log.i(TAG, "[$code] $message${surfaceSuffix(surface)}")
    }

    fun warning(
        code: String,
        message: String,
        surface: String? = null,
    ) {
        publish("warning", code, message, surface)
        Log.w(TAG, "[$code] $message${surfaceSuffix(surface)}")
    }

    fun error(
        code: String,
        message: String,
        surface: String? = null,
        throwable: Throwable? = null,
    ) {
        publish("error", code, message, surface, throwable)
        Log.e(TAG, "[$code] $message${surfaceSuffix(surface)}", throwable)
    }

    private fun publish(
        level: String,
        code: String,
        message: String,
        surface: String?,
        throwable: Throwable? = null,
    ) {
        val nowWallClock = System.currentTimeMillis()
        val nowMonotonic = android.os.SystemClock.elapsedRealtime()

        val shouldPublishNow = synchronized(rateLimitLock) {
            val lastPublishedAt = lastPublishedAtByCode[code]

            if (
                lastPublishedAt == null ||
                nowMonotonic - lastPublishedAt >= RATE_LIMIT_WINDOW_MS
            ) {
                val suppressed = suppressedCountByCode.remove(code) ?: 0

                if (suppressed > 0) {
                    emitSummary(
                        level = level,
                        originalCode = code,
                        suppressedCount = suppressed,
                        surface = surface,
                    )
                }

                lastPublishedAtByCode[code] = nowMonotonic
                suppressedCountByCode.remove(code)
                true
            } else {
                suppressedCountByCode[code] =
                    (suppressedCountByCode[code] ?: 0) + 1
                false
            }
        }

        if (!shouldPublishNow) return

        val payload = mutableMapOf<String, Any>(
            "level" to level,
            "code" to code,
            "message" to message,
            "timestamp" to nowWallClock,
            "elapsedRealtime" to nowMonotonic,
        )

        if (!surface.isNullOrBlank()) {
            payload["surface"] = surface
        }

        if (throwable != null) {
            val trace = throwable.stackTrace
                .take(STACK_TRACE_FRAME_LIMIT)
                .joinToString("\n") { frame ->
                    "  at ${frame.className}.${frame.methodName}" +
                        "(${frame.fileName}:${frame.lineNumber})"
                }

            if (trace.isNotBlank()) {
                payload["stackTrace"] = trace
            }
        }

        onDiagnostic(payload)
    }

    private fun emitSummary(
        level: String,
        originalCode: String,
        suppressedCount: Int,
        surface: String?,
    ) {
        val payload = mutableMapOf<String, Any>(
            "level" to level,
            "code" to "${originalCode}_suppressed",
            "message" to
                "$suppressedCount occurrence(s) of " +
                "\"$originalCode\" suppressed within the throttle window.",
            "timestamp" to System.currentTimeMillis(),
            "elapsedRealtime" to android.os.SystemClock.elapsedRealtime(),
            "suppressedCount" to suppressedCount,
            "originalCode" to originalCode,
        )

        if (!surface.isNullOrBlank()) {
            payload["surface"] = surface
        }

        onDiagnostic(payload)
    }

    private fun surfaceSuffix(surface: String?): String =
        if (surface.isNullOrBlank()) "" else " (surface=$surface)"

    private companion object {
        const val TAG = "SaMiMapbox"
        const val RATE_LIMIT_WINDOW_MS = 500L
        const val STACK_TRACE_FRAME_LIMIT = 8
    }
}