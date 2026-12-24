import ExpoModulesCore
import Foundation

public final class SaMiVoipModule: Module {
  private var observers: [NSObjectProtocol] = []

  public func definition() -> ModuleDefinition {
    Name("SaMiVoip")

    Events("onVoipToken", "onVoipTokenInvalidated", "onCallActionAvailable")

    Function("register") {
      SaMiVoipCallManager.shared.start()
    }

    Function("getVoipRegistration") {
      return [
        "token": SaMiVoipCallManager.shared.currentVoipToken ?? "",
        "environment": SaMiVoipCallManager.shared.apnsEnvironment
      ]
    }

    Function("getPendingCallActions") {
      return SaMiVoipCallManager.shared.pendingCallActions()
    }

    Function("getActiveCalls") {
      return SaMiVoipCallManager.shared.activeCalls()
    }

    Function("acknowledgeCallAction") { (actionId: String) in
      SaMiVoipCallManager.shared.acknowledgeCallAction(actionId)
    }

    Function("isCallKitAudioActive") {
      return SaMiVoipCallManager.shared.isCallKitAudioActive
    }

    Function("markCallConnected") { (callId: String) in
      SaMiVoipCallManager.shared.markCallConnected(callId)
    }

    Function("completeCallAnswer") { (actionId: String, connected: Bool) in
      SaMiVoipCallManager.shared.completeCallAnswer(actionId, connected: connected)
    }

    Function("endCall") { (callId: String, reason: String) in
      SaMiVoipCallManager.shared.endCall(callId, reason: reason)
    }

    OnCreate {
      let tokenObserver = NotificationCenter.default.addObserver(
        forName: .samiVoipToken,
        object: nil,
        queue: .main
      ) { [weak self] note in
        let payload = note.object as? [String: String] ?? [:]
        self?.sendEvent("onVoipToken", ["token": payload["token"], "environment": payload["environment"]])
      }

      let invalidationObserver = NotificationCenter.default.addObserver(
        forName: .samiVoipTokenInvalidated,
        object: nil,
        queue: .main
      ) { [weak self] note in
        let payload = note.object as? [String: String] ?? [:]
        self?.sendEvent("onVoipTokenInvalidated", ["token": payload["token"], "environment": payload["environment"]])
      }

      let actionObserver = NotificationCenter.default.addObserver(
        forName: .samiVoipCallActionAvailable,
        object: nil,
        queue: .main
      ) { [weak self] _ in
        self?.sendEvent("onCallActionAvailable", [:])
      }

      observers = [tokenObserver, invalidationObserver, actionObserver]
    }

    OnDestroy {
      observers.forEach { NotificationCenter.default.removeObserver($0) }
      observers.removeAll()
    }
  }
}
