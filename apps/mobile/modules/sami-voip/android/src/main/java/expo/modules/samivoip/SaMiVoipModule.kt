package expo.modules.samivoip

import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition

class SaMiVoipModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("SaMiVoip")
    Function("register") {}
    Function("getVoipRegistration") {
      mapOf("token" to "", "environment" to "sandbox")
    }
    Function("getPendingCallActions") {
      val context = appContext.reactContext
      if (context == null) emptyList<Map<String, String>>()
      else SaMiCallNotificationManager.pendingActions(context)
    }
    Function("getActiveCalls") {
      emptyList<Map<String, String>>()
    }
    Function("acknowledgeCallAction") { actionId: String ->
      appContext.reactContext?.let {
        SaMiCallNotificationManager.acknowledgeAction(it, actionId)
      }
    }
    Function("isCallKitAudioActive") { false }
    Function("markCallConnected") { callId: String ->
      appContext.reactContext?.let {
        SaMiCallNotificationManager.dismissIncomingCall(it, callId)
      }
    }
    Function("completeCallAnswer") { actionId: String, connected: Boolean ->
      if (connected) {
        appContext.reactContext?.let {
          SaMiCallNotificationManager.acknowledgeAction(it, actionId)
        }
      }
    }
    Function("endCall") { callId: String, reason: String ->
      appContext.reactContext?.let {
        SaMiCallNotificationManager.dismissIncomingCall(it, callId)
      }
    }
    Function("showIncomingCall") { payload: Map<String, String> ->
      val context = appContext.reactContext ?: return@Function false
      SaMiCallNotificationManager.showIncomingCall(context, payload)
      true
    }
    Function("dismissIncomingCall") { callId: String ->
      appContext.reactContext?.let {
        SaMiCallNotificationManager.dismissIncomingCall(it, callId)
      }
    }
    Events("onCallActionAvailable")
  }
}