package expo.modules.samivoip

import android.util.Log
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

class SaMiFirebaseMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    val type = data["type"]
    val callId = data["callId"].orEmpty()

    if (type == "incoming_voice_call") {
      Log.i(
        "SaMiVoipMessaging",
        "Received incoming-call FCM message. package=$packageName messageId=${remoteMessage.messageId ?: "unknown"} callId=${callId.ifBlank { "missing" }} dataKeys=${data.keys.sorted().joinToString(",")}"
      )
    }

    try {
      when (type) {
        "incoming_voice_call" -> {
          val posted = SaMiCallNotificationManager.showIncomingCall(applicationContext, data)
          if (posted) {
            Log.i(
              "SaMiVoipMessaging",
              "Incoming-call notification posted by native handler. package=$packageName callId=$callId"
            )
          } else {
            Log.e(
              "SaMiVoipMessaging",
              "Incoming-call FCM message was received but native notification was not posted. package=$packageName callId=${callId.ifBlank { "missing" }}"
            )
          }
        }
        "incoming_voice_call_answered",
        "incoming_voice_call_cancelled",
        "voice_call_missed" -> {
          SaMiCallNotificationManager.dismissIncomingCall(applicationContext, callId)
          Log.i(
            "SaMiVoipMessaging",
            "Incoming-call notification dismissed for call-state push. package=$packageName type=$type callId=${callId.ifBlank { "missing" }}"
          )
        }
      }
    } catch (cause: Exception) {
      Log.e("SaMiVoipMessaging", "Native incoming-call notification handling failed. package=$packageName type=$type callId=$callId", cause)
    }

    // Preserve Expo's data-only delivery and existing TaskManager processing.
    super.onMessageReceived(remoteMessage)
  }
}
