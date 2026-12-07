
package com.sami.runner.mapbox

import android.content.Context
import java.util.Locale
import java.util.concurrent.atomic.AtomicLong

import com.mapbox.bindgen.Expected
import com.mapbox.navigation.core.MapboxNavigation
import com.mapbox.navigation.core.trip.session.VoiceInstructionsObserver
import com.mapbox.navigation.ui.base.util.MapboxNavigationConsumer
import com.mapbox.navigation.voice.api.MapboxSpeechApi
import com.mapbox.navigation.voice.api.MapboxVoiceInstructionsPlayer
import com.mapbox.navigation.voice.model.SpeechAnnouncement
import com.mapbox.navigation.voice.model.SpeechError
import com.mapbox.navigation.voice.model.SpeechValue

class SaMiVoiceGuidanceController(
    context: Context,
    private val onInstructionChanged: (Map<String, Any?>) -> Unit,
) {

        private val localeTag = run {
        val deviceLocale = Locale.getDefault()
        // Match the route language (English). If the device's language
        // is English, use the specific region for accurate pronunciation.
        // Otherwise fall back to American English.
        if (deviceLocale.language == "en") {
            deviceLocale.toLanguageTag()
        } else {
            Locale.US.toLanguageTag()
        }
    }

    private val speechApi = MapboxSpeechApi(
        context.applicationContext,
        localeTag,
    )

    private val voicePlayer = MapboxVoiceInstructionsPlayer(
        context.applicationContext,
        localeTag,
    )

    private val playbackStateLock = Any()
    private val requestGeneration = AtomicLong(0L)

    private var attachedNavigation: MapboxNavigation? = null
    private var lastSpokenText: String = ""
    private var lastSpokenAtMillis: Long = 0L
    @Volatile
    private var muted = false

    @Volatile
    private var disposed = false

    /*
     * Cleans synthesized speech files after playback.
     */
      private val voicePlayerCallback =
        MapboxNavigationConsumer<SpeechAnnouncement> { announcement ->
            runCatching {
                speechApi.clean(announcement)
            }

            // Playback finished — clear the speaking flag so the
            // screen's speaker indicator can hide.
            if (!disposed) {
                onInstructionChanged(
                    mapOf(
                        "speaking" to false,
                        "timestamp" to System.currentTimeMillis(),
                    ),
                )
            }
        }

    /*
     * Receives voice instructions at the appropriate point along the route.
     */
    private val voiceInstructionsObserver =
        VoiceInstructionsObserver { voiceInstructions ->

            if (!disposed) {
                val announcement =
                    voiceInstructions.announcement()?.trim().orEmpty()

                val ssmlAnnouncement =
                    voiceInstructions.ssmlAnnouncement()

                            if (announcement.isNotBlank()) {
                val now = System.currentTimeMillis()
                val isDuplicate =
                    announcement == lastSpokenText &&
                        now - lastSpokenAtMillis <
                            DUPLICATE_ANNOUNCEMENT_WINDOW_MS

                if (!isDuplicate) {
                    lastSpokenText = announcement
                    lastSpokenAtMillis = now

                    onInstructionChanged(
                        mapOf(
                            "instruction" to announcement,
                            "ssmlAnnouncement" to ssmlAnnouncement,
                            "muted" to muted,
                            "timestamp" to now,
                        ),
                    )

                    if (!muted) {
                        generateAndPlay(voiceInstructions)
                    }
                }
            }
            }
        }

    /*
     * Connect to the active Navigation SDK instance.
     */
    fun attach(navigation: MapboxNavigation) {
        synchronized(playbackStateLock) {
            if (disposed || attachedNavigation === navigation) {
                return
            }

            val previousNavigation = attachedNavigation
            attachedNavigation = null

            requestGeneration.incrementAndGet()

            if (previousNavigation != null) {
                runCatching {
                    previousNavigation.unregisterVoiceInstructionsObserver(
                        voiceInstructionsObserver,
                    )
                }
            }

            cancelSpeechAndPlaybackLocked()

            attachedNavigation = navigation

            navigation.registerVoiceInstructionsObserver(
                voiceInstructionsObserver,
            )
        }
    }

    /*
     * Generate Mapbox speech and play it.
     * Device speech fallback is used when synthesis fails.
     */
    private fun generateAndPlay(
        voiceInstructions: com.mapbox.api.directions.v5.models.VoiceInstructions,
    ) {
        synchronized(playbackStateLock) {
            if (
                disposed ||
                muted ||
                attachedNavigation == null
            ) {
                return
            }

            val generationAtRequest = requestGeneration.get()

            speechApi.generate(
                voiceInstructions,
                MapboxNavigationConsumer<
                    Expected<SpeechError, SpeechValue>
                > { expected ->

                    val shouldPlay = synchronized(playbackStateLock) {
                        val canPlay =
                            !disposed &&
                            !muted &&
                            attachedNavigation != null &&
                            generationAtRequest == requestGeneration.get()

                        if (canPlay) {
                            expected.fold(
                                { error ->
                                    val fallback = error.fallback
                                    if (fallback != null) {
                                        voicePlayer.play(
                                            fallback,
                                            voicePlayerCallback,
                                        )
                                        onInstructionChanged(
                                            mapOf(
                                                "speaking" to true,
                                                "timestamp" to
                                                    System.currentTimeMillis(),
                                            ),
                                        )
                                    } else {
                                        onInstructionChanged(
                                            mapOf(
                                                "voiceError" to
                                                    "Speech synthesis failed",
                                                "timestamp" to
                                                    System.currentTimeMillis(),
                                            ),
                                        )
                                    }
                                },
                                { value ->
                                    voicePlayer.play(
                                        value.announcement,
                                        voicePlayerCallback,
                                    )
                                    onInstructionChanged(
                                        mapOf(
                                            "speaking" to true,
                                            "timestamp" to
                                                System.currentTimeMillis(),
                                        ),
                                    )
                                },
                            )
                        }

                        canPlay
                    }
                

                    // Release generated speech that is no longer current.
                    if (!shouldPlay) {
                        expected.fold(
                            { },
                            { value ->
                                runCatching {
                                    speechApi.clean(value.announcement)
                                }
                            },
                        )
                    }
                },
            )
        }
    }

    /*
     * Cancel speech associated with the previous route.
     */
        fun onRouteChanged() {
        synchronized(playbackStateLock) {
            if (disposed) return

            requestGeneration.incrementAndGet()

            // Cancel any in-flight speech synthesis for the old route so
            // no new audio is generated. Let the currently playing
            // announcement finish naturally instead of cutting mid-word.
            // Clearing voicePlayer here would produce jarring dead air
            // (Google Maps finishes the current utterance first).
            runCatching {
                speechApi.cancel()
            }
        }
    }

    /*
     * Mute or unmute spoken navigation instructions.
     */
    fun setMuted(value: Boolean) {
        synchronized(playbackStateLock) {
            if (disposed || muted == value) {
                return
            }

            muted = value

            if (value) {
                requestGeneration.incrementAndGet()
                cancelSpeechAndPlaybackLocked()
            }
        }
    }

    fun isMuted(): Boolean {
        return muted
    }

    /*
     * Cancels speech and queued playback.
     * Must be called while holding playbackStateLock.
     */
    private fun cancelSpeechAndPlaybackLocked() {
        runCatching {
            speechApi.cancel()
        }

        runCatching {
            voicePlayer.clear()
        }
    }

    /*
     * Disconnect from Navigation SDK while retaining the controller
     * for a possible later attachment.
     */
    fun detach() {
        synchronized(playbackStateLock) {
            if (disposed) return

            val navigation = attachedNavigation
            attachedNavigation = null

            requestGeneration.incrementAndGet()

            if (navigation != null) {
                runCatching {
                    navigation.unregisterVoiceInstructionsObserver(
                        voiceInstructionsObserver,
                    )
                }
            }

            cancelSpeechAndPlaybackLocked()
        }
    }

    /*
     * Permanently release voice resources.
     */
    fun dispose() {
        synchronized(playbackStateLock) {
            if (disposed) return

            // Block new instructions before unregistering the observer.
            disposed = true

            val navigation = attachedNavigation
            attachedNavigation = null

            requestGeneration.incrementAndGet()

            if (navigation != null) {
                runCatching {
                    navigation.unregisterVoiceInstructionsObserver(
                        voiceInstructionsObserver,
                    )
                }
            }

            cancelSpeechAndPlaybackLocked()

            runCatching {
                voicePlayer.shutdown()
            }
        }
    }
        private companion object {
        const val DUPLICATE_ANNOUNCEMENT_WINDOW_MS = 2_000L
    }
}
