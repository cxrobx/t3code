import AppIntents
import Foundation

// CX fork (added to the app target by apps/mobile/plugins/withForkAppIntents.cjs): Siri, Shortcuts and
// Action-button commands that hand a request to T3 Inbox on the Mac mini without opening the app. The
// inbox starts the thread and CX Code's push bridge announces it; tapping that notification opens it.

enum CXInbox {
  struct Refused: LocalizedError {
    let message: String
    var errorDescription: String? { message }
  }

  static func send(_ body: [String: Any], timeout: TimeInterval) async throws -> [String: Any] {
    guard let base = Bundle.main.object(forInfoDictionaryKey: "CXInboxURL") as? String,
      let url = URL(string: base.trimmingCharacters(in: CharacterSet(charactersIn: "/")) + "/send")
    else { throw Refused(message: "This build doesn't know where T3 Inbox is.") }
    var request = URLRequest(url: url, timeoutInterval: timeout)
    request.httpMethod = "POST"
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.httpBody = try JSONSerialization.data(withJSONObject: body)
    let data: Data
    do {
      (data, _) = try await URLSession.shared.data(for: request)
    } catch {
      throw Refused(message: "Couldn't reach the Mac mini. Check Tailscale.")
    }
    let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    guard answer["ok"] as? Bool == true else {
      throw Refused(message: answer["message"] as? String ?? "T3 Inbox didn't answer.")
    }
    return answer
  }
}

struct CXSpinUpSessionIntent: AppIntent {
  static let title: LocalizedStringResource = "Spin up a session"
  static let description = IntentDescription("Starts a CX Code thread from a request, in the project it fits.")
  static let openAppWhenRun = false

  @Parameter(title: "Request", requestValueDialog: "What should the session do?")
  var request: String

  func perform() async throws -> some IntentResult & ProvidesDialog {
    // Routing and starting the thread take a few seconds; Siri reads the answer when it comes.
    let answer = try await CXInbox.send(["prompt": request, "voice": true, "notify": true], timeout: 50)
    return .result(dialog: IntentDialog(stringLiteral: answer["message"] as? String ?? "Started"))
  }
}

struct CXSendToT3Intent: AppIntent {
  static let title: LocalizedStringResource = "Send to T3"
  static let description = IntentDescription(
    "Sends a link or text to a new CX Code thread. CX Code says where it went; tap that to open it.")
  static let openAppWhenRun = false

  @Parameter(title: "Item")
  var item: String

  @Parameter(title: "What should T3 do with this?")
  var prompt: String?

  func perform() async throws -> some IntentResult & ProvidesDialog {
    var body: [String: Any] = ["content": item, "notify": true, "background": true]
    if let prompt, !prompt.isEmpty { body["prompt"] = prompt }
    _ = try await CXInbox.send(body, timeout: 20)
    return .result(dialog: "Sending to T3")
  }
}

struct CXForkShortcuts: AppShortcutsProvider {
  static var appShortcuts: [AppShortcut] {
    AppShortcut(
      intent: CXSpinUpSessionIntent(),
      phrases: [
        "Spin up a session in \(.applicationName)",
        "Spin up a \(.applicationName) session",
        "Start a \(.applicationName) session",
      ],
      shortTitle: "Spin up a session",
      systemImageName: "sparkles"
    )
    AppShortcut(
      intent: CXSendToT3Intent(),
      phrases: ["Send to T3 with \(.applicationName)"],
      shortTitle: "Send to T3",
      systemImageName: "paperplane"
    )
  }
}
