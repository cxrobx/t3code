import Foundation
import UserNotifications

// CX fork (its own extension target, made by apps/mobile/plugins/withForkQuickSend.cjs): the share
// sheet's action row. One tap sends the item to T3 Inbox as an empty Send from CX Code's sheet would,
// with nothing shown; CX Code's notification says where it went. A failure has no sheet to appear in,
// so it's posted as a notification too.

@objc(CXQuickSendHandler)
final class CXQuickSendHandler: NSObject, NSExtensionRequestHandling {
  func beginRequest(with context: NSExtensionContext) {
    let items = context.inputItems as? [NSExtensionItem] ?? []
    Task {
      do {
        try await CXShareInbox.send(await CXShareInbox.collect(items), prompt: "")
      } catch {
        await Self.report(error.localizedDescription)
      }
      context.completeRequest(returningItems: nil)
    }
  }

  private static func report(_ problem: String) async {
    let content = UNMutableNotificationContent()
    content.title = "Quick Send didn\u{2019}t go through"
    content.body = problem
    content.sound = .default
    try? await UNUserNotificationCenter.current().add(
      UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil))
  }
}
