import ExpoModulesCore
import ExpoNotifications
import UIKit
import UserNotifications

/// CX fork: keeps the app running while JavaScript sends an answer given from a notification.
/// expo-notifications completes the response at once, which lets iOS suspend the app before the
/// answer reaches the server. JavaScript reports each answer with `finishAnswer`.
final class CXForkAnswers {
  static let shared = CXForkAnswers()

  // iOS allows about 30 seconds in the background.
  private static let limit: TimeInterval = 25
  private struct Pending {
    let content: UNNotificationContent
    var task: UIBackgroundTaskIdentifier
  }
  private var pending: [String: Pending] = [:]

  /// Main thread only, like every UIApplication call here.
  func begin(_ response: UNNotificationResponse) {
    let request = response.notification.request
    let id = request.identifier
    guard request.content.categoryIdentifier.hasPrefix("cx_"),
      response.actionIdentifier != UNNotificationDefaultActionIdentifier,
      response.actionIdentifier != UNNotificationDismissActionIdentifier,
      pending[id] == nil
    else { return }
    let task = UIApplication.shared.beginBackgroundTask(withName: "CX answer") { [weak self] in
      self?.expire(id)
    }
    pending[id] = Pending(content: request.content, task: task)
    DispatchQueue.main.asyncAfter(deadline: .now() + Self.limit) { [weak self] in self?.expire(id) }
  }

  func finish(_ id: String) {
    guard let entry = pending.removeValue(forKey: id) else { return }
    if entry.task != .invalid { UIApplication.shared.endBackgroundTask(entry.task) }
  }

  /// JavaScript never reported back, so say the answer may not have arrived.
  private func expire(_ id: String) {
    guard let entry = pending[id] else { return }
    let content = UNMutableNotificationContent()
    content.title = "Your answer may not have been sent"
    content.body = "Open the thread to check: \(entry.content.title)"
    content.sound = .default
    // expo-notifications reads a local notification's data from the top level and a push's from "body".
    content.userInfo = entry.content.userInfo["body"] as? [AnyHashable: Any] ?? entry.content.userInfo
    UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: "cx-unsent-\(id)", content: content, trigger: nil)
    ) { _ in
      DispatchQueue.main.async { self.finish(id) }
    }
  }
}

public final class CXForkAnswerSubscriber: ExpoAppDelegateSubscriber, NotificationDelegate {
  public func application(
    _ application: UIApplication,
    didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    NotificationCenterManager.shared.addDelegate(self)
    return false
  }

  public func didReceive(
    _ response: UNNotificationResponse,
    completionHandler: @escaping () -> Void
  ) -> Bool {
    if Thread.isMainThread {
      CXForkAnswers.shared.begin(response)
    } else {
      DispatchQueue.main.sync { CXForkAnswers.shared.begin(response) }
    }
    // Not handled here: expo-notifications keeps the response until JavaScript listens for it.
    return false
  }
}

public final class CXForkNativeModule: Module {
  public func definition() -> ModuleDefinition {
    Name("CXForkNative")

    View(CXNoScrollEdgeEffectView.self) {
      ViewName("NoScrollEdgeEffect")
    }

    Function("finishAnswer") { (id: String) in
      DispatchQueue.main.async { CXForkAnswers.shared.finish(id) }
    }

    // The share sheet reads this to draw itself light or dark as the app does ("light", "dark" or
    // "system"), from the App Group expo-sharing set up (group.<bundle id>).
    Function("setShareAppearance") { (mode: String) in
      guard let id = Bundle.main.bundleIdentifier else { return }
      UserDefaults(suiteName: "group.\(id)")?.set(mode, forKey: "cxShareAppearance")
    }
  }
}
