import ExpoModulesCore
import Foundation

public final class SaMiVoipAppDelegateSubscriber: ExpoAppDelegateSubscriber {
  @MainActor
  public func subscriberDidRegister() {
    SaMiVoipCallManager.shared.start()
  }
}
