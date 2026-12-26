package expo.modules.samivoip

import android.util.Log
import com.google.firebase.messaging.RemoteMessage
import expo.modules.notifications.service.ExpoFirebaseMessagingService

class SaMiFirebaseMessagingService : ExpoFirebaseMessagingService() {
  override fun onMessageReceived(remoteMessage: RemoteMessage) {
    val data = remoteMessage.data
    val type = data["type"]
    val callId = data["callId"].orEmpty()

    try {
      when (type) {
        "incoming_voice_call" -> {
          SaMiCallNotificationManager.showIncomingCall(applicationContext, data)
        }
        "incoming_voice_call_answered",
        "incoming_voice_call_cancelled",
        "voice_call_missed" -> {
          SaMiCallNotificationManager.dismissIncomingCall(applicationContext, callId)
        }
      }
    } catch (cause: Exception) {
      Log.e("SaMiVoipMessaging", "Native incoming-call notification handling failed.", cause)
    }

    // Preserve Expo's data-only delivery and existing TaskManager processing.
    super.onMessageReceived(remoteMessage)
  }
}