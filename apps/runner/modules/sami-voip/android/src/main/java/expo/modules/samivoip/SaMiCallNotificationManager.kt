package expo.modules.samivoip

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Color
import android.media.AudioAttributes
import android.media.RingtoneManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import androidx.core.app.Person
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

internal object SaMiCallNotificationManager {
  const val CHANNEL_ID = "incoming-calls-v4"
  const val ACTION_ANSWER = "expo.modules.samivoip.action.ANSWER"
  const val ACTION_DECLINE = "expo.modules.samivoip.action.DECLINE"
  const val ACTION_OPEN = "expo.modules.samivoip.action.OPEN"
  const val EXTRA_CALL_ID = "sami_call_id"
  const val EXTRA_CALLER_NAME = "sami_caller_name"
  const val EXTRA_ERRAND_ID = "sami_errand_id"
  const val EXTRA_JOB_ID = "sami_job_id"
  const val EXTRA_CALLER_TYPE = "sami_caller_type"
  const val EXTRA_CALLEE_TYPE = "sami_callee_type"

  private const val PREFS_NAME = "sami_android_call_notifications"
  private const val PENDING_ACTIONS_KEY = "pending_call_actions"
  private const val RING_TIMEOUT_MS = 45_000L

  fun showIncomingCall(context: Context, payload: Map<String, String>): Boolean {
    val callId = payload["callId"]?.trim().orEmpty()
    if (!isUuid(callId)) {
      android.util.Log.e("SaMiCallNotification", "Rejected incoming call with missing or malformed callId.")
      return false
    }

    val appContext = context.applicationContext
    val notificationManager =
      appContext.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    createChannel(notificationManager)

    if (!NotificationManagerCompat.from(appContext).areNotificationsEnabled()) {
      android.util.Log.e("SaMiCallNotification", "Incoming call received but app notifications are disabled. package=${appContext.packageName} callId=$callId")
      return false
    }

    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      val channelImportance = notificationManager.getNotificationChannel(CHANNEL_ID)?.importance
      if (channelImportance == NotificationManager.IMPORTANCE_NONE) {
        android.util.Log.e("SaMiCallNotification", "Incoming call received but the incoming-call channel is blocked. package=${appContext.packageName} channel=$CHANNEL_ID callId=$callId")
        return false
      }
      android.util.Log.i("SaMiCallNotification", "Incoming-call channel ready. package=${appContext.packageName} channel=$CHANNEL_ID importance=$channelImportance")
    }

    val notificationId = notificationId(callId)
    try {
      if (notificationManager.activeNotifications.any { it.id == notificationId }) {
        android.util.Log.i("SaMiCallNotification", "Incoming-call notification already exists. package=${appContext.packageName} callId=$callId")
        return true
      }
    } catch (cause: SecurityException) {
      android.util.Log.w("SaMiCallNotification", "Could not inspect active notifications before posting. package=${appContext.packageName}", cause)
    }

    val callerName = payload["callerName"]
      ?.trim()
      ?.take(100)
      ?.takeIf { it.isNotEmpty() }
      ?: "SaMi contact"

    val extras = mapOf(
      EXTRA_CALL_ID to callId,
      EXTRA_CALLER_NAME to callerName,
      EXTRA_ERRAND_ID to payload["errandId"].orEmpty(),
      EXTRA_JOB_ID to payload["jobId"].orEmpty(),
      EXTRA_CALLER_TYPE to payload["callerType"].orEmpty(),
      EXTRA_CALLEE_TYPE to payload["calleeType"].orEmpty()
    )

    val answerIntent = actionPendingIntent(appContext, ACTION_ANSWER, extras, notificationId + 1)
    val declineIntent = actionPendingIntent(appContext, ACTION_DECLINE, extras, notificationId + 2)

    // A notification body tap opens the real SaMi call screen without answering.
    val openCallIntent = actionPendingIntent(
      appContext,
      ACTION_OPEN,
      extras,
      notificationId + 3
    )

    val caller = Person.Builder().setName(callerName).setImportant(true).build()
    val smallIcon = appContext.applicationInfo.icon.takeIf { it != 0 }
      ?: android.R.drawable.sym_call_incoming

    val notification = NotificationCompat.Builder(appContext, CHANNEL_ID)
      .setSmallIcon(smallIcon)
      .setColor(Color.rgb(0, 5, 53))
      .setContentTitle(callerName)
      .setContentText("Incoming SaMi voice call")
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_MAX)
      .setVisibility(NotificationCompat.VISIBILITY_PUBLIC)
      .setOngoing(true)
      .setAutoCancel(false)
      .setOnlyAlertOnce(false)
      .setShowWhen(false)
      .setTimeoutAfter(RING_TIMEOUT_MS)
      .setContentIntent(openCallIntent)
      .setStyle(NotificationCompat.CallStyle.forIncomingCall(caller, declineIntent, answerIntent))
      .build()
      .apply {
        flags = flags or Notification.FLAG_INSISTENT or
          Notification.FLAG_ONGOING_EVENT or Notification.FLAG_NO_CLEAR
      }

    try {
      notificationManager.notify(notificationId, notification)
      android.util.Log.i(
        "SaMiCallNotification",
        "Posted incoming CallStyle notification. package=${appContext.packageName} channel=$CHANNEL_ID callId=$callId notificationId=$notificationId"
      )
      return true
    } catch (cause: SecurityException) {
      android.util.Log.e("SaMiCallNotification", "Android denied posting the incoming call notification. package=${appContext.packageName} callId=$callId", cause)
      return false
    }
  }

  fun dismissIncomingCall(context: Context, callId: String) {
    if (!isUuid(callId)) return
    val manager = context.applicationContext
      .getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    manager.cancel(notificationId(callId))
  }

  fun handleAction(context: Context, action: String, extras: Map<String, String>) {
    val callId = extras[EXTRA_CALL_ID]?.trim().orEmpty()
    if (!isUuid(callId) || (action != "open" && action != "answer" && action != "reject")) return
    persistAction(context, action, extras)
    dismissIncomingCall(context, callId)
    launchSaMi(context)
  }

  fun pendingActions(context: Context): List<Map<String, String>> {
    val raw = preferences(context).getString(PENDING_ACTIONS_KEY, "[]") ?: "[]"
    val array = try { JSONArray(raw) } catch (_: Exception) { JSONArray() }
    val result = mutableListOf<Map<String, String>>()
    for (index in 0 until array.length()) {
      val value = array.optJSONObject(index) ?: continue
      val item = linkedMapOf<String, String>()
      val keys = value.keys()
      while (keys.hasNext()) {
        val key = keys.next()
        val field = value.optString(key, "")
        if (field.isNotBlank()) item[key] = field
      }
      if (!item["actionId"].isNullOrBlank() && !item["callId"].isNullOrBlank()) result.add(item)
    }
    return result
  }

  fun acknowledgeAction(context: Context, actionId: String) {
    if (actionId.isBlank()) return
    val retained = pendingActions(context).filterNot { it["actionId"] == actionId }
    val array = JSONArray()
    retained.forEach { item ->
      val json = JSONObject()
      item.forEach { (key, value) -> json.put(key, value) }
      array.put(json)
    }
    preferences(context).edit().putString(PENDING_ACTIONS_KEY, array.toString()).apply()
  }

  fun payloadFromIntent(intent: Intent?): Map<String, String> {
    if (intent == null) return emptyMap()
    return mapOf(
      EXTRA_CALL_ID to intent.getStringExtra(EXTRA_CALL_ID).orEmpty(),
      EXTRA_CALLER_NAME to intent.getStringExtra(EXTRA_CALLER_NAME).orEmpty(),
      EXTRA_ERRAND_ID to intent.getStringExtra(EXTRA_ERRAND_ID).orEmpty(),
      EXTRA_JOB_ID to intent.getStringExtra(EXTRA_JOB_ID).orEmpty(),
      EXTRA_CALLER_TYPE to intent.getStringExtra(EXTRA_CALLER_TYPE).orEmpty(),
      EXTRA_CALLEE_TYPE to intent.getStringExtra(EXTRA_CALLEE_TYPE).orEmpty()
    ).filterValues { it.isNotBlank() }
  }

  private fun createChannel(manager: NotificationManager) {
    if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
    if (manager.getNotificationChannel(CHANNEL_ID) != null) return

    val ringtone = RingtoneManager.getDefaultUri(RingtoneManager.TYPE_RINGTONE)
    val audioAttributes = AudioAttributes.Builder()
      .setUsage(AudioAttributes.USAGE_NOTIFICATION_RINGTONE)
      .setContentType(AudioAttributes.CONTENT_TYPE_SONIFICATION)
      .build()

    val channel = NotificationChannel(
      CHANNEL_ID,
      "Incoming SaMi calls",
      NotificationManager.IMPORTANCE_HIGH
    ).apply {
      description = "Persistent ringing alerts for incoming SaMi calls."
      lockscreenVisibility = Notification.VISIBILITY_PUBLIC
      enableVibration(true)
      vibrationPattern = longArrayOf(0, 700, 350, 700, 350, 700)
      setSound(ringtone, audioAttributes)
      setShowBadge(false)
    }
    manager.createNotificationChannel(channel)
  }

  private fun actionPendingIntent(
    context: Context,
    action: String,
    extras: Map<String, String>,
    requestCode: Int
  ): PendingIntent {
    val intent = Intent(context, SaMiCallActionReceiver::class.java).apply {
      this.action = action
      extras.forEach { (key, value) -> putExtra(key, value) }
    }
    return PendingIntent.getBroadcast(
      context,
      requestCode,
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  private fun persistAction(context: Context, action: String, extras: Map<String, String>) {
    val current = pendingActions(context).toMutableList()
    val callId = extras[EXTRA_CALL_ID].orEmpty()
    if (current.any { it["callId"] == callId && it["action"] == action }) return

    val item = linkedMapOf(
      "actionId" to UUID.randomUUID().toString().lowercase(),
      "action" to action,
      "callId" to callId
    )
    when (context.packageName) {
      "com.sami.errands" -> item["errandId"] = extras[EXTRA_ERRAND_ID].orEmpty()
      "com.sami.runner" -> item["jobId"] = extras[EXTRA_JOB_ID].orEmpty()
    }
    item["callerName"] = extras[EXTRA_CALLER_NAME].orEmpty()
    item["callerType"] = extras[EXTRA_CALLER_TYPE].orEmpty()
    item["calleeType"] = extras[EXTRA_CALLEE_TYPE].orEmpty()

    current.add(item)
    val array = JSONArray()
    current.forEach { entry ->
      val json = JSONObject()
      entry.forEach { (key, value) -> json.put(key, value) }
      array.put(json)
    }
    preferences(context).edit().putString(PENDING_ACTIONS_KEY, array.toString()).apply()
  }

  private fun launchSaMi(context: Context) {
    val launchIntent = context.packageManager.getLaunchIntentForPackage(context.packageName) ?: return
    launchIntent.addFlags(
      Intent.FLAG_ACTIVITY_NEW_TASK or
        Intent.FLAG_ACTIVITY_CLEAR_TOP or
        Intent.FLAG_ACTIVITY_SINGLE_TOP
    )
    try {
      context.startActivity(launchIntent)
    } catch (cause: Exception) {
      android.util.Log.e("SaMiCallNotification", "Could not open SaMi to process the call action.", cause)
    }
  }

  private fun preferences(context: Context) =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun notificationId(callId: String): Int {
    val value = callId.hashCode() and 0x7fffffff
    return if (value == 0) 710_001 else value
  }

  private fun isUuid(value: String): Boolean =
    Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89a-fA-F][0-9a-fA-F]{3}-[0-9a-fA-F]{12}$").matches(value)
}