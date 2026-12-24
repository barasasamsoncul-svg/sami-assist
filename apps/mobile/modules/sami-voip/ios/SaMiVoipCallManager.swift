import AVFAudio
import CallKit
import Foundation
import PushKit

extension Notification.Name {
  static let samiVoipToken = Notification.Name("SamiVoipToken")
  static let samiVoipTokenInvalidated = Notification.Name("SamiVoipTokenInvalidated")
  static let samiVoipCallActionAvailable = Notification.Name("SamiVoipCallActionAvailable")
}

final class SaMiVoipCallManager: NSObject, PKPushRegistryDelegate, CXProviderDelegate, URLSessionDataDelegate {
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
  private var pendingAnswerActions: [String: CXAnswerCallAction] = [:]
  private var pendingAnswerCallIds: [String: String] = [:]
  private var callWatchTasks: [String: URLSessionDataTask] = [:]
  private var callWatchCallIdsByTask: [Int: String] = [:]
  private var callWatchBuffers: [Int: String] = [:]
  private var callWatchRetries: [String: Int] = [:]
  private lazy var callWatchSession: URLSession = URLSession(
    configuration: .ephemeral,
    delegate: self,
    delegateQueue: OperationQueue.main
  )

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
    let configure = {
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

    // PushKit can wake the process before JavaScript starts. Create CallKit
    // synchronously when already on the main queue.
    if Thread.isMainThread {
      configure()
    } else {
      DispatchQueue.main.async(execute: configure)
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
    failPendingAnswerActions(callId: callId)
    stopCallWatch(callId)
    let callReason: CXCallEndedReason = reason == "unanswered"
      ? .unanswered
      : (reason == "failed" ? .failed : .remoteEnded)
    provider?.reportCall(with: uuid, endedAt: Date(), reason: callReason)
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
    completion: @escaping @Sendable () -> Void
  ) {
    guard type == .voIP else {
      completion()
      return
    }
    handleIncomingVoipPush(payload, mustReport: true, completion: completion)
  }

  // iOS 26 exposes whether this particular VoIP delivery must be reported.
  @available(iOS 26.4, *)
  func pushRegistry(
    _ registry: PKPushRegistry,
    didReceiveIncomingVoIPPushWith payload: PKPushPayload,
    metadata: PKVoIPPushMetadata,
    withCompletionHandler completion: @escaping @Sendable () -> Void
  ) {
    handleIncomingVoipPush(payload, mustReport: metadata.mustReport, completion: completion)
  }

  private func handleIncomingVoipPush(
    _ payload: PKPushPayload,
    mustReport: Bool,
    completion: @escaping @Sendable () -> Void
  ) {
    let raw = payload.dictionaryPayload
    let payloadType = raw["type"] as? String ?? "incoming_voice_call"
    let callId = (raw["callId"] as? String ?? "").lowercased()

    guard payloadType == "incoming_voice_call",
          let uuid = UUID(uuidString: callId) else {
      if mustReport { reportMalformedIncomingPush(completion: completion) }
      else { completion() }
      return
    }

    let errandId = raw["errandId"] as? String ?? ""
    let jobId = raw["jobId"] as? String ?? ""
    let callerName = raw["callerName"] as? String ?? "SaMi contact"
    let watchUrl = raw["watchUrl"] as? String ?? ""

    guard !errandId.isEmpty, !jobId.isEmpty else {
      if mustReport { reportMalformedIncomingPush(completion: completion) }
      else { completion() }
      return
    }

    let terminal = isTerminalCall(callId)
    let existing = storedCalls()[callId]

    // A delayed duplicate that Apple explicitly marks as not requiring a
    // report must not recreate an ended call or duplicate CallKit UI.
    if !mustReport && (terminal || existing?["reportedToCallKit"] == "true") {
      completion()
      return
    }

    if let existing {
      if existing["errandId"] != errandId || existing["jobId"] != jobId {
        NSLog("[SaMi VoIP] Duplicate call UUID arrived with mismatched context.")
        if mustReport {
          reportIncomingCall(
            uuid: uuid,
            callId: callId,
            callerName: callerName,
            watchUrl: "",
            shouldEndImmediately: true,
            completion: completion
          )
        } else {
          completion()
        }
        return
      }
    } else if !terminal {
      saveCall([
        "callId": callId,
        "errandId": errandId,
        "jobId": jobId,
        "callerName": callerName,
        "callerType": raw["callerType"] as? String ?? "",
        "calleeType": raw["calleeType"] as? String ?? "",
        "connected": "false",
        "answered": "false",
        "reportedToCallKit": "false",
        "watchUrl": watchUrl
      ])
    }

    if !terminal, !watchUrl.isEmpty {
      updateCall(callId) { call in
        if call["watchUrl"] == nil { call["watchUrl"] = watchUrl }
        return call
      }
    }

    // The legacy callback treats all VoIP deliveries as mandatory. With the
    // metadata callback, stale duplicates can safely be ignored when mustReport is false.
    reportIncomingCall(
      uuid: uuid,
      callId: callId,
      callerName: callerName,
      watchUrl: terminal ? "" : watchUrl,
      shouldEndImmediately: terminal,
      completion: completion
    )
  }

  private func reportMalformedIncomingPush(
    completion: @escaping @Sendable () -> Void
  ) {
    guard let provider else {
      start()
      completion()
      return
    }

    // A malformed mandatory VoIP payload cannot be mapped to a SaMi call.
    // Report a temporary call to satisfy PushKit, then immediately fail it.
    let uuid = UUID()
    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: "SaMi call")
    update.localizedCallerName = "SaMi call"
    update.hasVideo = false

    provider.reportNewIncomingCall(with: uuid, update: update) { error in
      if let error {
        NSLog("[SaMi VoIP] Malformed mandatory push report failed: %@", error.localizedDescription)
      } else {
        provider.reportCall(with: uuid, endedAt: Date(), reason: .failed)
      }
      completion()
    }
  }

  private func reportIncomingCall(
    uuid: UUID,
    callId: String,
    callerName: String,
    watchUrl: String,
    shouldEndImmediately: Bool,
    completion: @escaping @Sendable () -> Void
  ) {
    guard let provider else {
      start()
      completion()
      return
    }

    let update = CXCallUpdate()
    update.remoteHandle = CXHandle(type: .generic, value: callerName)
    update.localizedCallerName = callerName
    update.hasVideo = false
    update.supportsHolding = false
    update.supportsGrouping = false
    update.supportsUngrouping = false
    update.supportsDTMF = false

    provider.reportNewIncomingCall(with: uuid, update: update) { error in
      if let error {
        // Preserve context so the next at-least-once delivery retries the
        // CallKit report. Do not treat a failed report as a successful invite.
        NSLog("[SaMi VoIP] CallKit could not present incoming call: %@", error.localizedDescription)
      } else if !shouldEndImmediately {
        self.updateCall(callId) { call in
          call["reportedToCallKit"] = "true"
          return call
        }
        self.scheduleExpiry(callId)
      }

      if shouldEndImmediately {
        if error == nil {
          provider.reportCall(with: uuid, endedAt: Date(), reason: .remoteEnded)
        }
        self.stopCallWatch(callId)
        self.markCallTerminal(callId)
        self.removeCall(callId)
      } else if !watchUrl.isEmpty {
        // A short-lived native HTTPS stream receives remote hang-up and
        // missed-call state while React Native JavaScript is suspended.
        self.startCallWatch(callId, watchUrl: watchUrl)
      }
      completion()
    }
  }

  func provider(_ provider: CXProvider, perform action: CXAnswerCallAction) {
    let callId = action.callUUID.uuidString.lowercased()
    expiryTimers[callId]?.invalidate()
    expiryTimers.removeValue(forKey: callId)
    stopCallWatch(callId)
    updateCall(callId) { call in
      call["answered"] = "true"
      return call
    }
    // CallKit remains in "connecting" until WebRTC confirms peer connection.
    enqueueAction("answer", callId: callId, answerAction: action)
  }

  func completeCallAnswer(_ actionId: String, connected: Bool) {
    guard let action = pendingAnswerActions.removeValue(forKey: actionId) else {
      acknowledgeCallAction(actionId)
      return
    }
    let callId = pendingAnswerCallIds.removeValue(forKey: actionId) ?? ""
    acknowledgeCallAction(actionId)

    if connected {
      updateCall(callId) { call in
        call["connected"] = "true"
        call["answered"] = "true"
        return call
      }
      action.fulfill(withDateConnected: Date())
      return
    }

    action.fail()
    if let uuid = UUID(uuidString: callId) {
      provider?.reportCall(with: uuid, endedAt: Date(), reason: .failed)
    }
    stopCallWatch(callId)
    markCallTerminal(callId)
    removeCall(callId)
  }

  func provider(_ provider: CXProvider, timedOutPerforming action: CXAction) {
    guard let entry = pendingAnswerActions.first(where: { $0.value === action }) else {
      return
    }
    pendingAnswerActions.removeValue(forKey: entry.key)
    let callId = pendingAnswerCallIds.removeValue(forKey: entry.key) ?? ""
    // The system has already timed out this CXAction; never fulfill or fail
    // it now. Remove the stale Answer event before persisting server failure.
    acknowledgeCallAction(entry.key)
    enqueueAction("answer_timeout", callId: callId)
    stopCallWatch(callId)
    markCallTerminal(callId)
    removeCall(callId)
  }

  func provider(_ provider: CXProvider, perform action: CXEndCallAction) {
    let callId = action.callUUID.uuidString.lowercased()
    let call = storedCalls()[callId] ?? [:]
    let wasAnswered = call["answered"] == "true"
    failPendingAnswerActions(callId: callId)
    enqueueAction(wasAnswered ? "end" : "reject", callId: callId)
    expiryTimers[callId]?.invalidate()
    expiryTimers.removeValue(forKey: callId)
    stopCallWatch(callId)
    markCallTerminal(callId)
    removeCall(callId)
    action.fulfill()
  }

  func providerDidReset(_ provider: CXProvider) {
    for timer in expiryTimers.values { timer.invalidate() }
    expiryTimers.removeAll()

    // A provider reset invalidates every system call. Release native network
    // tasks and fail any Answer action still owned by this provider.
    let callIds = Set(storedCalls().keys)
      .union(callWatchTasks.keys)
      .union(pendingAnswerCallIds.values)
    for callId in callIds {
      stopCallWatch(callId)
      failPendingAnswerActions(callId: callId)
      markCallTerminal(callId)
      removeCall(callId)
    }

    for taskCallId in Array(callWatchTasks.keys) {
      stopCallWatch(taskCallId)
    }
    for actionId in Array(pendingAnswerActions.keys) {
      pendingAnswerActions.removeValue(forKey: actionId)?.fail()
      pendingAnswerCallIds.removeValue(forKey: actionId)
      acknowledgeCallAction(actionId)
    }
    callWatchRetries.removeAll()
    callKitAudioActive = false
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

  private func enqueueAction(
    _ action: String,
    callId: String,
    answerAction: CXAnswerCallAction? = nil
  ) {
    let actionId = UUID().uuidString.lowercased()
    var event: [String: String] = [
      "actionId": actionId,
      "action": action,
      "callId": callId
    ]
    if let call = storedCalls()[callId] {
      event.merge(call) { _, new in new }
    }
    if let answerAction {
      pendingAnswerActions[actionId] = answerAction
      pendingAnswerCallIds[actionId] = callId
    }

    var pending = UserDefaults.standard.array(forKey: pendingActionsDefaultsKey) as? [[String: String]] ?? []
    pending.append(event)
    UserDefaults.standard.set(pending, forKey: pendingActionsDefaultsKey)
    NotificationCenter.default.post(name: .samiVoipCallActionAvailable, object: nil)
  }

  private func failPendingAnswerActions(callId: String) {
    let matching = pendingAnswerCallIds.filter { $0.value == callId }.map(\.key)
    for actionId in matching {
      pendingAnswerActions.removeValue(forKey: actionId)?.fail()
      pendingAnswerCallIds.removeValue(forKey: actionId)
      acknowledgeCallAction(actionId)
    }
  }

  private func startCallWatch(_ callId: String, watchUrl: String) {
    guard !callId.isEmpty, let url = URL(string: watchUrl) else { return }
    stopCallWatch(callId)
    var request = URLRequest(url: url)
    request.timeoutInterval = 60
    request.setValue("application/x-ndjson", forHTTPHeaderField: "Accept")

    let task = callWatchSession.dataTask(with: request)
    task.taskDescription = callId
    callWatchTasks[callId] = task
    callWatchCallIdsByTask[task.taskIdentifier] = callId
    callWatchBuffers[task.taskIdentifier] = ""
    task.resume()
  }

  private func stopCallWatch(_ callId: String) {
    guard let task = callWatchTasks.removeValue(forKey: callId) else { return }
    callWatchCallIdsByTask.removeValue(forKey: task.taskIdentifier)
    callWatchBuffers.removeValue(forKey: task.taskIdentifier)
    task.cancel()
  }

  private func handleCallWatchStatus(_ status: String, callId: String) {
    switch status {
    case "ringing":
      return
    case "active":
      stopCallWatch(callId)
    case "missed":
      endCall(callId, reason: "unanswered")
    case "failed":
      endCall(callId, reason: "failed")
    case "rejected", "ended":
      endCall(callId, reason: "remoteEnded")
    default:
      NSLog("[SaMi VoIP] Ignoring unknown native call-watch state: %@", status)
    }
  }

  func urlSession(
    _ session: URLSession,
    dataTask: URLSessionDataTask,
    didReceive response: URLResponse,
    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void
  ) {
    if let response = response as? HTTPURLResponse,
       (200..<300).contains(response.statusCode) {
      completionHandler(.allow)
    } else {
      completionHandler(.cancel)
    }
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard let callId = callWatchCallIdsByTask[dataTask.taskIdentifier],
          let chunk = String(data: data, encoding: .utf8) else { return }
    var buffer = (callWatchBuffers[dataTask.taskIdentifier] ?? "") + chunk
    while let newline = buffer.firstIndex(of: "\n") {
      let line = String(buffer[..<newline]).trimmingCharacters(in: .whitespacesAndNewlines)
      buffer = String(buffer[buffer.index(after: newline)...])
      guard !line.isEmpty,
            let bytes = line.data(using: .utf8),
            let value = try? JSONSerialization.jsonObject(with: bytes) as? [String: Any],
            let status = value["status"] as? String else { continue }
      handleCallWatchStatus(status, callId: callId)
    }
    callWatchBuffers[dataTask.taskIdentifier] = buffer
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    let taskId = task.taskIdentifier
    guard let callId = callWatchCallIdsByTask.removeValue(forKey: taskId) else { return }
    callWatchBuffers.removeValue(forKey: taskId)
    callWatchTasks.removeValue(forKey: callId)

    guard error != nil,
          !isTerminalCall(callId),
          let call = storedCalls()[callId],
          call["answered"] != "true",
          let watchUrl = call["watchUrl"],
          (callWatchRetries[callId] ?? 0) < 3 else { return }

    callWatchRetries[callId, default: 0] += 1
    DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [weak self] in
      guard let self, !self.isTerminalCall(callId) else { return }
      self.startCallWatch(callId, watchUrl: watchUrl)
    }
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
