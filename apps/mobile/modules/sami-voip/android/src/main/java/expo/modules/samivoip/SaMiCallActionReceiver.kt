package expo.modules.samivoip

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

class SaMiCallActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val payload = SaMiCallNotificationManager.payloadFromIntent(intent)
    val action = when (intent.action) {
      SaMiCallNotificationManager.ACTION_OPEN -> "open"
      SaMiCallNotificationManager.ACTION_ANSWER -> "answer"
      SaMiCallNotificationManager.ACTION_DECLINE -> "reject"
      else -> return
    }
    SaMiCallNotificationManager.handleAction(context, action, payload)
  }
}