import AVFAudio
import CallKit
import Foundation
import PushKit

extension Notification.Name {
  static let samiVoipToken = Notification.Name("SamiVoipToken")
  static let samiVoipTokenInvalidated = Notification.Name("SamiVoipTokenInvalidated")
  static let samiVoipCallActionAvailable = Notification.Name("SamiVoipCallActionAvailable")
}

final class SaMiVoipCallManager: NSObject, PKPushRegistryDelegate, CXProviderDelegate {
  static let shared = SaMiVoipCallManager()

  private let tokenDefaultsKey = "sami.voip.push-token"
  private let pendingActionsDefaultsKey = "sami.voip.pending-call-actions"
  private let callsDefaultsKey = "sami.voip.calls"
  private let terminalCallsDefaultsKey = "sami.voip.terminal-calls"
  private let terminalCallRetention: TimeInterval = 24 * 60 * 60

  private var registry: PKPushRegistry?
  private var provider: CXProvider?
  private var expiryTimers: [String: Timer] = [:]
  private var started = false
  private var callKitAudioActive = false

  var isCallKitAudioActive: Bool {
    callKitAudioActive
  }

  private override init() {
    super.init()
  }

  var apnsEnvironment: String {
    if let configured = Bundle.main.object(forInfoDictionaryKey: "SAMI_APNS_ENVIRONMENT") as? String,
       configured == "sandbox" || configured == "production" {
      return configured
    }
    #if DEBUG
    return "sandbox"
    #else
    return "production"
    #endif
  }

  var currentVoipToken: String? {
    UserDefaults.standard.string(forKey: tokenDefaultsKey)
  }

  func start() {
    DispatchQueue.main.async {
      guard !self.started else { return }
      self.started = true

      let appName = Bundle.main.object(forInfoDictionaryKey: "CFBundleDisplayName") as? String ?? "SaMi"
      let configuration = CXProviderConfiguration(localizedName: appName)
      configuration.supportsVideo = false
      configuration.maximumCallGroups = 1
      configuration.maximumCallsPerCallGroup = 1
      configuration.supportedHandleTypes = [.generic]

      let provider = CXProvider(configuration: configuration)
      provider.setDelegate(self, queue: nil)
      self.provider = provider

      let registry = PKPushRegistry(queue: .main)
      registry.delegate = self
      registry.desiredPushTypes = [.voIP]
      self.registry = registry
    }
  }

  func pendingCallActions() -> [[String: String]] {
    UserDefaults.standard.array(forKey: pendingActionsDefaultsKey) as? [[String: String]] ?? []
  }

  // Snapshot native calls so JavaScript can reconcile CallKit with the server
  // after a missed background state push or an application restart.
  func activeCalls() -> [[String: String]] {
    Array(storedCalls().values)
  }

  func acknowledgeCallAction(_ actionId: String) {
    guard !actionId.isEmpty else { return }
    let actions = UserDefaults.standard.array(forKey: pendingActionsDefaultsKey) as? [[String: String]] ?? []
    UserDefaults.standard.set(
      actions.filter { $0["actionId"] != actionId },
      forKey: pendingActionsDefaultsKey
    )
  }

  func markCallConnected(_ callId: String) {
    updateCall(callId) { call in
      call["connected"] = "true"
      return call
    }
  }

  func endCall(_ callId: String, reason: String) {
    guard let uuid = UUID(uuidString: callId) else { return }
    expiryTimers[callId]?.invalidate()
    expiryTimers.removeValue(forKey: callId)
    provider?.reportCall(
      with: uuid,
      endedAt: Date(),
      reason: reason == "unanswered" ? .unanswered : .remoteEnded
    )
    markCallTerminal(callId)
    removeCall(callId)
  }

  func pushRegistry(_ registry: PKPushRegistry, didUpdate credentials: PKPushCredentials, for type: PKPushType) {
    guard type == .voIP else { return }
    let token = credentials.token.map { String(format: "%02x", $0) }.joined()
    guard !token.isEmpty else { return }

    UserDefaults.standard.set(token, forKey: tokenDefaultsKey)
    NotificationCenter.default.post(
      name: .samiVoipToken,
      object: ["token": token, "environment": apnsEnvironment]
    )
  }

  func pushRegistry(_ registry: PKPushRegistry, didInvalidatePushTokenFor type: PKPushType) {
    guard type == .voIP else { return }
    let token = currentVoipToken ?? ""
    UserDefaults.standard.removeObject(forKey: tokenDefaultsKey)
    NotificationCenter.default.post(
      name: .samiVoipTokenInvalidated,
      object: ["token": token, "environment": apnsEnvironment]
    )
  }

  func pushRegistry(
    _ registry: PKPushRegistry,
    didReceiveIncomingPushWith payload: PKPushPayload,
    for type: PKPushType,
    completion: @escaping () -> Void
  ) {
    guard type == .voIP else {
      completion()
      return
    }

    let raw = payload.dictionaryPayload
    let payloadType = raw["type"] as? String ?? "incoming_voice_call"
    let callId = raw["callId"] as? String ?? ""
    let normalizedCallId = callId.lowercased()

    guard let uuid = UUID(uuidString: callId) else {
      completion()
      return
    }

    // PushKit VoIP notifications are reserved exclusively for presenting
    // an actual incoming call. Call-state changes are reconciled through the
    // authenticated call API and the active signalling/polling connection.
    guard payloadType == "incoming_voice_call" else {
      completion()
      return
    }

    let errandId = raw["errandId"] as? String ?? ""
    let jobId = raw["jobId"] as? String ?? ""
    let callerName = raw["callerName"] as? String ?? "SaMi contact"

    guard !errandId.isEmpty, !jobId.isEmpty else {
      completion()
      return
    }

    // PushKit delivery is at-least-once. Preserve the original native
    // context for a UUID already known to this device. In particular, never
    // overwrite an Answered CallKit record or reset its connection flags.
    if isTerminalCall(normalizedCallId) {
      completion()
      return
    }

    if let existing = storedCalls()[normalizedCallId] {
      if existing["errandId"] == errandId && existing["jobId"] == jobId {
        // The context is already available to the JS bridge. Do not report
        // the same UUID to CallKit again; duplicate UUID errors must not
        // delete the record needed to process the Answer action.
        completion()
        return
      }

      // A UUID collision with different resource context is invalid. Keep
      // the original record and refuse to replace it.
      NSLog("[SaMi VoIP] Duplicate call UUID arrived with mismatched context.")
      completion()
      return
    }

    let call = [
      "callId": normalizedCallId,
      "errandId": errandId,
      "jobId": jobId,
      "callerName": callerName,
      "callerType": raw["callerType"] as? String ?? "",
      "calleeType": raw["calleeType"] as? String ?? "",
      "connected": "false",
      "answered": "false"
    ]
    saveCall(call)

    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: callerName)
    update.localizedCallerName = callerName
    update.hasVideo = false
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false

    guard let provider else {
      completion()
      return
    }

    provider.reportNewIncomingCall(with: uuid, update: update) { error in
      if let error {
        NSLog("[SaMi VoIP] CallKit could not present the incoming call: %@", error.localizedDescription)
        // Keep the saved call context. The error may be a duplicate UUID
        // caused by an APNs retry after CallKit already accepted the call.
        // The existing CallKit UI can still issue Answer/End actions.
      } else {
        self.scheduleExpiry(normalizedCallId)
      }
      completion()
    }
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    let callId = action.callUUID.uuidString.lowercased()
    expiryTimers[callId]?.invalidate()
    expiryTimers.removeValue(forKey: callId)
    updateCall(callId) { call in
      call["answered"] = "true"
      return call
    }
    enqueueAction("answer", callId: callId)
    action.fulfill()
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    let callId = action.callUUID.uuidString.lowercased()
    let call = storedCalls()[callId] ?? [:]
    let wasAnswered = call["answered"] == "true"
    enqueueAction(wasAnswered ? "end" : "reject", callId: callId)
    expiryTimers[callId]?.invalidate()
    expiryTimers.removeValue(forKey: callId)
    markCallTerminal(callId)
    removeCall(callId)
    action.fulfill()
  }

  func providerDidReset(_ provider: CXProvider) {
    for timer in expiryTimers.values { timer.invalidate() }
    expiryTimers.removeAll()
    for callId in storedCalls().keys { markCallTerminal(callId) }
    UserDefaults.standard.removeObject(forKey: callsDefaultsKey)
    enqueueAction("provider_reset", callId: "")
  }

  func provider(_ provider: CXProvider, didActivate audioSession: AVAudioSession) {
    callKitAudioActive = true
    enqueueAction("audio_activated", callId: "")
  }

  func provider(_ provider: CXProvider, didDeactivate audioSession: AVAudioSession) {
    callKitAudioActive = false
    enqueueAction("audio_deactivated", callId: "")
  }

  private func scheduleExpiry(_ callId: String) {
    expiryTimers[callId]?.invalidate()
    expiryTimers[callId] = Timer.scheduledTimer(withTimeInterval: 45, repeats: false) { [weak self] _ in
      guard let self else { return }
      let call = self.storedCalls()[callId] ?? [:]
      guard call["answered"] != "true" else { return }
      // Queue while the native call context is still available so JS
      // can reconcile the missed state with the authenticated call API.
      self.enqueueAction("unanswered", callId: callId)
      self.endCall(callId, reason: "unanswered")
    }
  }

  private func enqueueAction(_ action: String, callId: String) {
    var event: [String: String] = [
      "actionId": UUID().uuidString.lowercased(),
      "action": action,
      "callId": callId
    ]
    if let call = storedCalls()[callId] {
      event.merge(call) { _, new in new }
    }

    var pending = UserDefaults.standard.array(forKey: pendingActionsDefaultsKey) as? [[String: String]] ?? []
    pending.append(event)
    UserDefaults.standard.set(pending, forKey: pendingActionsDefaultsKey)
    NotificationCenter.default.post(name: .samiVoipCallActionAvailable, object: nil)
  }

  private func terminalCalls() -> [String: Date] {
    let stored = UserDefaults.standard.dictionary(forKey: terminalCallsDefaultsKey) as? [String: Date] ?? [:]
    let now = Date()
    let active = stored.filter { now.timeIntervalSince($0.value) < terminalCallRetention }
    if active.count != stored.count {
      UserDefaults.standard.set(active, forKey: terminalCallsDefaultsKey)
    }
    return active
  }

  private func isTerminalCall(_ callId: String) -> Bool {
    terminalCalls()[callId] != nil
  }

  private func markCallTerminal(_ callId: String) {
    guard !callId.isEmpty else { return }
    var terminal = terminalCalls()
    terminal[callId] = Date()
    UserDefaults.standard.set(terminal, forKey: terminalCallsDefaultsKey)
  }

  private func storedCalls() -> [String: [String: String]] {
    UserDefaults.standard.dictionary(forKey: callsDefaultsKey) as? [String: [String: String]] ?? [:]
  }

  private func saveCall(_ call: [String: String]) {
    guard let callId = call["callId"] else { return }
    var calls = storedCalls()
    calls[callId] = call
    UserDefaults.standard.set(calls, forKey: callsDefaultsKey)
  }

  private func updateCall(_ callId: String, mutate: ([String: String]) -> [String: String]) {
    var calls = storedCalls()
    guard let call = calls[callId] else { return }
    calls[callId] = mutate(call)
    UserDefaults.standard.set(calls, forKey: callsDefaultsKey)
  }

  private func removeCall(_ callId: String) {
    var calls = storedCalls()
    calls.removeValue(forKey: callId)
    UserDefaults.standard.set(calls, forKey: callsDefaultsKey)
  }
}
