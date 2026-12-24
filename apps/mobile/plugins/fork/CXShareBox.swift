
// MARK: - CX fork share box
// Appended by apps/mobile/plugins/withForkShareBox.cjs, which also makes this the extension's principal
// class. CX Code's own sheet: what's typed is the prompt, Send hands the item to T3 Inbox on the Mac mini
// and closes (CX Code's notification says where it went, and a tap opens the thread), and "Open in
// CX Code" runs expo-sharing's own controller, which saves the item and opens the app's share sheet.

import AVFoundation
import Combine
import CoreText
import Speech
import SwiftUI
import WebKit

final class CXShareBoxViewController: UIViewController {
  private let model = CXShareModel()

  override func viewDidLoad() {
    super.viewDidLoad()
    CXShareStyle.registerFonts()
    isModalInPresentation = true
    overrideUserInterfaceStyle = CXShareStyle.appearance
    model.cancel = { [weak self] in
      self?.model.stopVoice()
      self?.extensionContext?.cancelRequest(
        withError: NSError(domain: NSCocoaErrorDomain, code: NSUserCancelledError))
    }
    model.finish = { [weak self] in
      self?.model.stopVoice()
      self?.extensionContext?.completeRequest(returningItems: nil)
    }
    model.openInApp = { [weak self] in
      self?.model.stopVoice()
      self?.openInApp()
    }
    model.load(extensionContext?.inputItems as? [NSExtensionItem] ?? [])

    let host = UIHostingController(rootView: CXShareSheetView(model: model))
    host.view.backgroundColor = CXShareStyle.canvas
    view.backgroundColor = CXShareStyle.canvas
    addChild(host)
    host.view.frame = view.bounds
    host.view.autoresizingMask = [.flexibleWidth, .flexibleHeight]
    view.addSubview(host.view)
    host.didMove(toParent: self)
    model.attachRecorder(to: view)
    NotificationCenter.default.addObserver(
      self, selector: #selector(hostLeft), name: .NSExtensionHostDidEnterBackground, object: nil)
  }

  @objc private func hostLeft() { model.closeIdleMic() }

  /// expo-sharing's flow, run by its controller without showing it: save the items for the app, then open it.
  private func openInApp() {
    let opener = CXShareOpener()
    opener.host = self
    addChild(opener)
    opener.didSelectPost()
  }
}

/// expo-sharing's controller borrowing this extension's context, and reaching the app through this one.
final class CXShareOpener: ShareIntoViewController {
  weak var host: UIViewController?
  override var extensionContext: NSExtensionContext? { host?.extensionContext }
  override var next: UIResponder? { host }
}

// MARK: Quick prompts

/// The one-tap requests. Only the key is sent: T3 Inbox holds the wording (QUICK in ~/Projects/t3-inbox/
/// inbox.py), so it can change without a build. A screenshot gets its own set, since most show a problem.
enum CXShareQuick: String {
  case truth, eli5, useful, what, fix

  var label: String {
    switch self {
    case .truth: "Truth check"
    case .eli5: "ELI5"
    case .useful: "Useful to me?"
    case .what: "What\u{2019}s this?"
    case .fix: "Fix this"
    }
  }

  static func choices(for shared: CXShareInbox.Shared) -> [CXShareQuick] {
    shared.texts.isEmpty && !shared.images.isEmpty ? [.what, .fix, .useful] : [.truth, .eli5, .useful]
  }
}

// MARK: Model

@MainActor
final class CXShareModel: ObservableObject {
  @Published var prompt = ""
  @Published var sending = false
  /// The quick prompt being sent, whose button shows the progress instead of Send.
  @Published private(set) var quick: CXShareQuick?
  @Published var problem: String?
  @Published private(set) var shared: CXShareInbox.Shared?

  var cancel: () -> Void = {}
  var finish: () -> Void = {}
  var openInApp: () -> Void = {}

  func load(_ items: [NSExtensionItem]) {
    Task { shared = await CXShareInbox.collect(items) }
  }

  @Published private(set) var voice = CXShareVoice.State.idle
  /// The last few buffers' loudness, 0 to 1, oldest first, for the waveform.
  @Published private(set) var levels = [CGFloat](repeating: 0, count: CXShareModel.levelCount)
  static let levelCount = 32
  private lazy var recorder: CXShareVoice = {
    let recorder = CXShareVoice()
    recorder.onLevel = { [weak self] level in
      guard let self else { return }
      levels = levels.dropFirst() + [level]
    }
    return recorder
  }()
  var voiceAvailable: Bool { CXShareVoice.isAvailable }

  func attachRecorder(to view: UIView) {
    recorder.attach(to: view)
    Task { await recorder.openEarly() }
  }

  func closeIdleMic() {
    if voice == .idle { recorder.discard() }
  }

  /// Tap to record, tap again to stop; the words are added to the prompt.
  func toggleVoice() {
    problem = nil
    switch voice {
    case .idle:
      voice = .starting
      levels = [CGFloat](repeating: 0, count: Self.levelCount)
      Task {
        do {
          try await recorder.start()
          voice = .recording
        } catch is CancellationError {
          voice = .idle
        } catch {
          voice = .idle
          problem = error.localizedDescription
        }
      }
    case .recording:
      Task { await transcribe() }
    case .starting, .transcribing:
      break
    }
  }

  /// Stops the recording and adds its words to the prompt. False when transcribing failed.
  @discardableResult
  private func transcribe() async -> Bool {
    voice = .transcribing
    defer { voice = .idle }
    do {
      let words = try await recorder.finish()
      if !words.isEmpty {
        let trimmed = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
        prompt = trimmed.isEmpty ? words : trimmed + " " + words
      }
      return true
    } catch {
      problem = error.localizedDescription
      return false
    }
  }

  func stopVoice() {
    recorder.discard()
    voice = .idle
  }

  /// Nothing to send yet, or the box is busy.
  var blocked: Bool {
    sending || (shared?.isEmpty ?? true) || voice == .starting || voice == .transcribing
  }

  /// Sends the item, with a quick prompt when one was tapped; what's typed goes along with it. While
  /// recording, the dictation is transcribed into the prompt first.
  func send(_ quick: CXShareQuick? = nil) {
    guard !sending, voice == .idle || voice == .recording, let shared else { return }
    sending = true
    self.quick = quick
    problem = nil
    Task {
      if voice == .recording, await !transcribe() {
        sending = false
        return
      }
      recorder.discard()
      let prompt = prompt.trimmingCharacters(in: .whitespacesAndNewlines)
      do {
        try await CXShareInbox.send(shared, prompt: prompt, quick: quick)
        finish()
      } catch {
        sending = false
        problem = error.localizedDescription
      }
    }
  }
}

// MARK: View

enum CXShareStyle {
  // CX Code's CX Vault theme (packages/shared/src/forkThemes.ts), light and dark.
  private static func pair(_ light: UInt32, _ dark: UInt32) -> UIColor {
    UIColor { traits in
      let hex = traits.userInterfaceStyle == .dark ? dark : light
      return UIColor(
        red: CGFloat((hex >> 16) & 0xFF) / 255, green: CGFloat((hex >> 8) & 0xFF) / 255,
        blue: CGFloat(hex & 0xFF) / 255, alpha: 1)
    }
  }

  static let canvas = pair(0xFDF6E3, 0x1A1A1A)
  static let card = pair(0xEDE8D6, 0x262626)
  static let field = pair(0xFAF2DC, 0x202020)
  static let border = pair(0xE0D7B8, 0x2C2C2C)
  static let text = pair(0x000000, 0xC4C5B5)
  static let muted = pair(0x666666, 0x9A9B8C)
  static let placeholder = pair(0x839496, 0x6F7061)
  static let accent = pair(0xC8342F, 0xF16B65)
  static let onAccent = pair(0xFDF6E3, 0x1A1A1A)
  static let error = pair(0xB02623, 0xF16B65)

  /// Light or dark as CX Code is (src/fork/shareAppearance.ts), not as the app being shared from is.
  /// "system" follows the iPhone's own setting, which the host app may have overridden.
  static var appearance: UIUserInterfaceStyle {
    let group = Bundle.main.object(forInfoDictionaryKey: "AppGroupId") as? String
    switch group.flatMap({ UserDefaults(suiteName: $0)?.string(forKey: "cxShareAppearance") }) {
    case "light": return .light
    case "dark": return .dark
    default: return UIScreen.main.traitCollection.userInterfaceStyle
    }
  }

  /// DM Sans, as the app uses, read from the app bundle this extension sits in.
  static func registerFonts() {
    let app = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent()
    for name in ["DMSans_400Regular", "DMSans_500Medium", "DMSans_700Bold"] {
      CTFontManagerRegisterFontsForURL(app.appendingPathComponent("\(name).ttf") as CFURL, .process, nil)
    }
  }

  static func font(_ size: CGFloat, _ weight: Font.Weight = .regular, relativeTo style: Font.TextStyle = .body)
    -> Font
  {
    let name = weight == .bold ? "DMSans-Bold" : weight == .medium ? "DMSans-Medium" : "DMSans-Regular"
    return .custom(name, size: size, relativeTo: style)
  }
}

struct CXShareSheetView: View {
  @ObservedObject var model: CXShareModel
  @FocusState private var typing: Bool

  private func color(_ ui: UIColor) -> Color { Color(uiColor: ui) }

  var body: some View {
    VStack(spacing: 0) {
      header
      ScrollView {
        VStack(alignment: .leading, spacing: 14) {
          preview
          VStack(spacing: 10) {
            if let shared = model.shared, !shared.isEmpty { quickButtons(CXShareQuick.choices(for: shared)) }
            promptField
          }
          .overlay(alignment: .top) {
            if model.voice == .recording || model.voice == .transcribing {
              levelPill.offset(y: -(CXShareWaveform.pillHeight + 8))
            }
          }
          if let problem = model.problem {
            Text(problem)
              .font(CXShareStyle.font(14, relativeTo: .footnote))
              .foregroundStyle(color(CXShareStyle.error))
              .padding(.horizontal, 4)
          }
          Button(action: model.openInApp) {
            HStack(spacing: 4) {
              Text("Open in CX Code")
              Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold))
            }
            .font(CXShareStyle.font(15, .medium, relativeTo: .subheadline))
            .foregroundStyle(color(CXShareStyle.muted))
            .frame(maxWidth: .infinity)
            .padding(.vertical, 10)
          }
          .disabled(model.sending)
        }
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 16)
      }
      .scrollDismissesKeyboard(.interactively)
    }
    .background(color(CXShareStyle.canvas).ignoresSafeArea())
    .onAppear {
      Task {
        try? await Task.sleep(for: .milliseconds(350))
        typing = true
      }
    }
  }

  private var header: some View {
    ZStack {
      Text("CX Code")
        .font(CXShareStyle.font(17, .medium, relativeTo: .headline))
        .foregroundStyle(color(CXShareStyle.text))
      HStack {
        Button("Cancel", action: model.cancel)
          .font(CXShareStyle.font(16, relativeTo: .body))
          .foregroundStyle(color(CXShareStyle.muted))
        Spacer()
      }
    }
    .padding(.horizontal, 16)
    .padding(.vertical, 12)
  }

  @ViewBuilder private var preview: some View {
    VStack(alignment: .leading, spacing: 10) {
      if let shared = model.shared {
        if !shared.thumbnails.isEmpty {
          ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
              ForEach(shared.thumbnails.indices, id: \.self) { index in
                Image(uiImage: shared.thumbnails[index])
                  .resizable()
                  .scaledToFill()
                  .frame(width: 64, height: 84)
                  .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
              }
            }
          }
        }
        if let link = shared.link {
          HStack(spacing: 8) {
            Image(systemName: "link")
              .font(.system(size: 13, weight: .semibold))
              .foregroundStyle(color(CXShareStyle.accent))
            Text(link.host ?? link.absoluteString)
              .font(CXShareStyle.font(16, .medium))
              .foregroundStyle(color(CXShareStyle.text))
              .lineLimit(1)
          }
          Text(link.absoluteString)
            .font(CXShareStyle.font(13, relativeTo: .footnote))
            .foregroundStyle(color(CXShareStyle.muted))
            .lineLimit(2)
        }
        if let excerpt = shared.excerpt {
          Text(excerpt)
            .font(CXShareStyle.font(14, relativeTo: .footnote))
            .foregroundStyle(color(CXShareStyle.muted))
            .lineLimit(5)
        }
        if shared.isEmpty {
          Text("Nothing here CX Code can send.")
            .font(CXShareStyle.font(14, relativeTo: .footnote))
            .foregroundStyle(color(CXShareStyle.muted))
        }
      } else {
        ProgressView().frame(maxWidth: .infinity)
      }
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(14)
    .background(color(CXShareStyle.card), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
  }

  /// Beside the mic, as in the app's composer. The prompt is optional, so it sends an empty box too.
  private var sendButton: some View {
    Button { model.send() } label: {
      ZStack {
        Circle().fill(color(CXShareStyle.accent))
        if model.sending && model.quick == nil {
          ProgressView().tint(color(CXShareStyle.onAccent))
        } else {
          Image(systemName: "arrow.up")
            .font(.system(size: 16, weight: .bold))
            .foregroundStyle(color(CXShareStyle.onAccent))
        }
      }
      .frame(width: 34, height: 34)
      .opacity(model.shared == nil ? 0.4 : 1)
    }
    .disabled(model.sending || model.shared == nil || model.voice == .starting || model.voice == .transcribing)
    .accessibilityLabel("Send")
  }

  private var micButton: some View {
    Button(action: model.toggleVoice) {
      ZStack {
        Circle().fill(color(CXShareStyle.card))
        switch model.voice {
        case .idle:
          Image(systemName: "mic").font(.system(size: 16, weight: .semibold))
            .foregroundStyle(color(CXShareStyle.accent))
        case .recording:
          RoundedRectangle(cornerRadius: 3, style: .continuous)
            .fill(color(CXShareStyle.text))
            .frame(width: 12, height: 12)
        case .starting, .transcribing:
          ProgressView().tint(color(CXShareStyle.accent))
        }
      }
      .frame(width: 34, height: 34)
    }
    .disabled(model.voice == .starting || model.voice == .transcribing || model.sending)
    .accessibilityLabel(model.voice == .recording ? "Stop dictation" : "Dictate")
  }

  private var promptField: some View {
    promptText
      .padding(14)
      .padding(.trailing, model.voiceAvailable ? 80 : 40)
      .overlay(alignment: .bottomTrailing) {
        HStack(spacing: 6) {
          if model.voiceAvailable { micButton }
          sendButton
        }
        .padding(8)
      }
      .background(color(CXShareStyle.field), in: RoundedRectangle(cornerRadius: 16, style: .continuous))
      .overlay(
        RoundedRectangle(cornerRadius: 16, style: .continuous)
          .stroke(color(CXShareStyle.border), lineWidth: 1))
  }

  /// One tap sends. Side by side while the labels fit, stacked at the larger text sizes.
  private func quickButtons(_ choices: [CXShareQuick]) -> some View {
    ViewThatFits(in: .horizontal) {
      HStack(spacing: 8) { ForEach(choices, id: \.self, content: quickButton) }
      VStack(spacing: 8) { ForEach(choices, id: \.self, content: quickButton) }
    }
  }

  private func quickButton(_ quick: CXShareQuick) -> some View {
    Button { model.send(quick) } label: {
      Text(quick.label)
        .font(CXShareStyle.font(14, .medium, relativeTo: .subheadline))
        .foregroundStyle(color(CXShareStyle.accent))
        .lineLimit(1)
        .fixedSize()
        .opacity(model.sending && model.quick == quick ? 0 : 1)
        .overlay {
          if model.sending && model.quick == quick { ProgressView().tint(color(CXShareStyle.accent)) }
        }
        .padding(.horizontal, 10)
        .frame(maxWidth: .infinity, minHeight: 44)
        .background(color(CXShareStyle.field), in: Capsule())
        .overlay(Capsule().stroke(color(CXShareStyle.border), lineWidth: 1))
        .contentShape(Capsule())
    }
    .buttonStyle(CXSharePress())
    .disabled(model.blocked)
    .accessibilityLabel(quick.label)
    .accessibilityHint("Sends this to T3")
  }

  /// Floats above the quick buttons and the box, as over the app's composer (ComposerDictationLevelPill): inside it, the
  /// keyboard can cover the waveform.
  private var levelPill: some View {
    CXShareWaveform(levels: model.levels, tint: color(CXShareStyle.text))
      .frame(width: 160, height: 20)
      .padding(.horizontal, 12)
      .frame(height: CXShareWaveform.pillHeight)
      .background(color(CXShareStyle.field), in: Capsule())
      .overlay(Capsule().stroke(color(CXShareStyle.muted).opacity(0.4), lineWidth: 1))
      .shadow(color: .black.opacity(0.12), radius: 8, y: 2)
      .allowsHitTesting(false)
      .accessibilityHidden(true)
  }

  private var promptText: some View {
    TextField(
      "",
      text: $model.prompt,
      prompt: Text("Or ask something else")
        .foregroundColor(color(CXShareStyle.placeholder)),
      axis: .vertical
    )
    .font(CXShareStyle.font(16))
    .foregroundStyle(color(CXShareStyle.text))
    .tint(color(CXShareStyle.accent))
    .lineLimit(3...8)
    .focused($typing)
  }
}

private struct CXSharePress: ButtonStyle {
  func makeBody(configuration: Configuration) -> some View {
    configuration.label.opacity(configuration.isPressed ? 0.55 : 1)
  }
}

/// The recording's loudness, newest on the right, drawn as the app's VoiceWaveform draws it.
struct CXShareWaveform: View {
  static let pillHeight: CGFloat = 36
  let levels: [CGFloat]
  let tint: Color
  @Environment(\.accessibilityReduceMotion) private var reduceMotion

  var body: some View {
    GeometryReader { box in
      HStack(alignment: .center, spacing: 3) {
        ForEach(levels.indices, id: \.self) { index in
          Capsule()
            .fill(tint)
            .frame(width: 2, height: 2 + levels[index] * (box.size.height - 2))
            .opacity(0.22 + levels[index] * 0.78)
        }
      }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .animation(reduceMotion ? nil : .easeOut(duration: 0.1), value: levels)
    }
  }
}

// MARK: Voice

/// iOS won't let an extension record, so the mic is opened through getUserMedia in a hidden web view
/// (WebKit records for it, under CX Code's microphone permission), the way Hex's keyboard does
/// (github.com/anomalyco/hex, MIT). The audio is transcribed on the phone with Apple's speech model.
@MainActor
final class CXShareVoice: NSObject, WKScriptMessageHandler, WKUIDelegate, WKNavigationDelegate {
  enum State { case idle, starting, recording, transcribing }

  struct Failure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
  }

  static var isAvailable: Bool {
    if #available(iOS 26, *) { return SpeechTranscriber.isAvailable }
    return false
  }

  private var webView: WKWebView?
  private var loaded = false
  private var closed = false
  private var onLoad: [() -> Void] = []
  private var starting: CheckedContinuation<Void, Error>?
  private var stopping: CheckedContinuation<Void, Never>?
  private var pcm = Data()
  private var rate: Double = 16_000
  var onLevel: (CGFloat) -> Void = { _ in }

  func attach(to view: UIView) {
    guard Self.isAvailable, webView == nil else { return }
    let configuration = WKWebViewConfiguration()
    configuration.allowsInlineMediaPlayback = true
    configuration.mediaTypesRequiringUserActionForPlayback = []
    configuration.userContentController.add(CXWeakHandler(self), name: "cx")
    let web = WKWebView(frame: CGRect(x: 0, y: 0, width: 2, height: 2), configuration: configuration)
    web.uiDelegate = self
    web.navigationDelegate = self
    web.isUserInteractionEnabled = false
    web.alpha = 0.02
    view.addSubview(web)
    web.loadHTMLString(Self.page, baseURL: URL(string: "https://share.cxcode.local/"))
    webView = web
  }

  /// Opens the mic with the sheet, without recording: opening it through the web view takes long
  /// enough to lose the first word. Left for the tap when it could disturb other audio, or would ask
  /// for permission.
  func openEarly() async {
    guard #available(iOS 26, *), let webView, AVAudioApplication.shared.recordPermission == .granted else {
      return
    }
    let disturbs = await Task.detached { Self.wouldDisturbAudio() }.value
    await pageLoaded()
    guard !disturbs, !closed else { return }
    webView.evaluateJavaScript("cxOpen()", completionHandler: nil)
  }

  /// Music would pause, and a car or Bluetooth headset would switch to its call audio. Setting the
  /// category lists hands-free devices the route doesn't show (after Hex's findsCarOrBluetooth).
  private nonisolated static func wouldDisturbAudio() -> Bool {
    let session = AVAudioSession.sharedInstance()
    if session.isOtherAudioPlaying { return true }
    let before = (session.category, session.mode, session.categoryOptions)
    defer { try? session.setCategory(before.0, mode: before.1, options: before.2) }
    try? session.setCategory(
      .playAndRecord, mode: .default, options: [.mixWithOthers, .allowBluetoothA2DP, .allowBluetoothHFP])
    let ports = session.currentRoute.outputs.map(\.portType) + (session.availableInputs ?? []).map(\.portType)
    return ports.contains { [.carAudio, .bluetoothA2DP, .bluetoothHFP, .bluetoothLE].contains($0) }
  }

  private func pageLoaded() async {
    if !loaded { await withCheckedContinuation { done in onLoad.append { done.resume() } } }
  }

  func start() async throws {
    guard let webView else { throw Failure(message: "Dictation isn't available on this iPhone.") }
    closed = false
    pcm = Data()
    await pageLoaded()
    try await withCheckedThrowingContinuation { (done: CheckedContinuation<Void, Error>) in
      starting = done
      webView.evaluateJavaScript("cxStart()")
    }
  }

  func finish() async throws -> String {
    await stop()
    let audio = pcm
    pcm = Data()
    guard audio.count > 3_200 else { return "" }
    guard #available(iOS 26, *) else { return "" }
    let file = FileManager.default.temporaryDirectory.appendingPathComponent("cx-share-voice.wav")
    defer { try? FileManager.default.removeItem(at: file) }
    do {
      try Self.write(audio, rate: rate, to: file)
      return try await Self.transcribe(file)
    } catch {
      throw Failure(message: "Couldn't transcribe that: \(error.localizedDescription)")
    }
  }

  /// Closes the mic, recording or not.
  func discard() {
    closed = true
    webView?.evaluateJavaScript("cxStop(true)")
    pcm = Data()
    starting?.resume(throwing: CancellationError())
    starting = nil
  }

  private func stop() async {
    guard let webView else { return }
    await withCheckedContinuation { (done: CheckedContinuation<Void, Never>) in
      stopping = done
      webView.evaluateJavaScript("cxStop()")
      DispatchQueue.main.asyncAfter(deadline: .now() + 1) { [weak self] in
        self?.stopping?.resume()
        self?.stopping = nil
      }
    }
  }

  func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
    loaded = true
    onLoad.forEach { $0() }
    onLoad.removeAll()
  }

  func webView(
    _ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin,
    initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType,
    decisionHandler: @escaping @MainActor (WKPermissionDecision) -> Void
  ) {
    decisionHandler(type == .microphone ? .grant : .deny)
  }

  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    guard let body = message.body as? [String: Any], let type = body["type"] as? String else { return }
    switch type {
    case "started":
      rate = body["rate"] as? Double ?? 16_000
      starting?.resume()
      starting = nil
    case "pcm":
      if let data = (body["data"] as? String).flatMap({ Data(base64Encoded: $0) }) { pcm.append(data) }
      onLevel(Self.level(body["peak"] as? Double ?? 0))
    case "stopped":
      stopping?.resume()
      stopping = nil
    case "error":
      let reason = body["message"] as? String ?? "unknown"
      let message = reason.contains("NotAllowed")
        ? "CX Code can't use the microphone. Allow it in Settings > CX Code."
        : reason.hasPrefix("Stalled") ? "The mic didn't start. Tap it to try again."
        : "iOS didn't let the share sheet record (\(reason)). Use the keyboard's mic instead."
      starting?.resume(throwing: Failure(message: message))
      starting = nil
    default:
      break
    }
  }

  /// A buffer's peak on a decibel scale, -50 dB to -5 dB. The app's square-root scale leaves the bars
  /// flat for quiet speech, and the web view records without automatic gain.
  private static func level(_ peak: Double) -> CGFloat {
    guard peak > 0 else { return 0 }
    return CGFloat(min(1, max(0, (20 * log10(peak) + 50) / 45)))
  }

  /// Half a second of silence goes in front: SpeechTranscriber drops a first word that starts right
  /// at the beginning of the file.
  private static func write(_ speech: Data, rate: Double, to url: URL) throws {
    let pcm = Data(count: Int(rate / 2) * 2) + speech
    guard let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: rate, channels: 1, interleaved: true),
      let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(pcm.count / 2))
    else { throw Failure(message: "bad audio") }
    buffer.frameLength = buffer.frameCapacity
    pcm.withUnsafeBytes { raw in
      if let base = raw.baseAddress, let target = buffer.int16ChannelData?[0] {
        memcpy(target, base, Int(buffer.frameLength) * 2)
      }
    }
    try? FileManager.default.removeItem(at: url)
    let file = try AVAudioFile(
      forWriting: url, settings: format.settings, commonFormat: .pcmFormatInt16, interleaved: true)
    try file.write(from: buffer)
  }

  @available(iOS 26, *)
  private static func transcribe(_ file: URL) async throws -> String {
    guard let locale = await SpeechTranscriber.supportedLocale(equivalentTo: Locale.current) else {
      throw Failure(message: "your language isn't supported")
    }
    let transcriber = SpeechTranscriber(locale: locale, preset: .transcription)
    if let request = try await AssetInventory.assetInstallationRequest(supporting: [transcriber]) {
      try await request.downloadAndInstall()
    }
    let audio = try AVAudioFile(forReading: file)
    let analyzer = SpeechAnalyzer(modules: [transcriber])
    let collector = Task { () throws -> [String] in
      var texts: [String] = []
      for try await result in transcriber.results where result.isFinal {
        let text = String(result.text.characters).trimmingCharacters(in: .whitespacesAndNewlines)
        if !text.isEmpty { texts.append(text) }
      }
      return texts
    }
    if let last = try await analyzer.analyzeSequence(from: audio) {
      try await analyzer.finalizeAndFinish(through: last)
    } else {
      await analyzer.cancelAndFinishNow()
    }
    return try await collector.value.joined(separator: " ")
  }

  private static let page = """
    <!doctype html><meta charset="utf-8"><script>
    // The mic can be open without recording (cxOpen): then only the newest half second is held, and a
    // start sends it first, so speech that begins with the tap is kept.
    const LEAD = 8;
    let ctx, stream, source, node, opening = null, turn = 0, take = 0, idle;
    let running = false, heard = false, quiet = 0, keep = false, held = [], heardAt = 0;
    const post = (m) => webkit.messageHandlers.cx.postMessage(m);
    function live() {
      const track = stream && stream.getAudioTracks()[0];
      return !!(ctx && ctx.state === "running" && track && track.readyState === "live" && !track.muted
        && Date.now() - heardAt < 1500);
    }
    function free(s, c) {
      if (s) s.getTracks().forEach((t) => t.stop());
      if (c) c.close().catch(() => {});
    }
    function cxRelease() {
      turn++;
      clearTimeout(idle);
      try { node && node.disconnect(); source && source.disconnect(); } catch (e) {}
      free(stream, ctx);
      ctx = stream = source = node = opening = null;
      held = [];
    }
    // "started" waits for real sound, so the sheet never says it is recording before it is.
    function send(pcm, peak) {
      if (!heard && (peak > 0 || ++quiet > 15)) {
        heard = true;
        post({ type: "started", rate: ctx.sampleRate });
      }
      const bytes = new Uint8Array(pcm.buffer);
      let binary = "";
      for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
      post({ type: "pcm", data: btoa(binary), peak });
    }
    async function open() {
      const mine = ++turn;
      let s, c;
      try {
        s = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: false,
          noiseSuppression: false, autoGainControl: false } });
        if (mine !== turn) return free(s);
        try { c = new AudioContext({ sampleRate: 16000 }); } catch (e) { c = new AudioContext(); }
        // WebKit can leave this promise unanswered.
        await Promise.race([c.resume(), new Promise((r) => setTimeout(r, 1500))]);
        if (c.state !== "running") throw new Error("Stalled");
        if (mine !== turn) return free(s, c);
      } catch (error) {
        free(s, c);
        throw error;
      }
      stream = s;
      ctx = c;
      source = ctx.createMediaStreamSource(stream);
      node = ctx.createScriptProcessor(ctx.sampleRate <= 24000 ? 1024 : 4096, 1, 1);
      heardAt = Date.now();
      node.onaudioprocess = (event) => {
        heardAt = Date.now();
        const input = event.inputBuffer.getChannelData(0);
        const pcm = new Int16Array(input.length);
        let peak = 0;
        for (let i = 0; i < input.length; i++) {
          const s = Math.max(-1, Math.min(1, input[i]));
          peak = Math.max(peak, Math.abs(s));
          pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
        }
        if (running) return send(pcm, peak);
        held.push([pcm, peak]);
        if (held.length > LEAD) held.shift();
      };
      source.connect(node);
      node.connect(ctx.destination);
    }
    function ready() {
      if (opening) return opening;
      if (live()) return Promise.resolve();
      cxRelease();
      const mine = open().finally(() => { if (opening === mine) opening = null; });
      return (opening = mine);
    }
    function rest() {
      clearTimeout(idle);
      idle = setTimeout(() => { if (!running) cxRelease(); }, 300000);
    }
    async function cxOpen() {
      keep = true;
      try { await ready(); rest(); } catch (e) {}
    }
    async function cxStart() {
      if (running) return;
      const mine = ++take;
      const fail = (message) => {
        if (mine !== take || !running) return;
        running = false;
        cxRelease();
        post({ type: "error", message });
      };
      running = true;
      heard = false;
      quiet = 0;
      const lead = live() ? held : [];
      held = [];
      lead.forEach(([pcm, peak]) => send(pcm, peak));
      try {
        await ready();
        setTimeout(() => { if (!heard) fail("Stalled"); }, 1500);
      } catch (error) {
        fail(error && error.message === "Stalled" ? "Stalled" : (error && (error.name + ": " + error.message)) || String(error));
      }
    }
    // Keeps the mic open for another dictation only if the sheet opened it: music it paused resumes.
    async function cxStop(close) {
      if (running && !close) await new Promise((r) => setTimeout(r, 150));
      running = false;
      held = [];
      if (close || !keep || !live()) cxRelease();
      else rest();
      post({ type: "stopped" });
    }
    </script>
    """
}

private final class CXWeakHandler: NSObject, WKScriptMessageHandler {
  weak var target: WKScriptMessageHandler?
  init(_ target: WKScriptMessageHandler) { self.target = target }
  func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
    target?.userContentController(controller, didReceive: message)
  }
}

// MARK: Inbox

enum CXShareInbox {
  struct Failure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
  }

  /// What was shared: links and text are sent as content, images are uploaded first.
  struct Shared {
    var texts: [String] = []
    var images: [Data] = []
    var thumbnails: [UIImage] = []
    var link: URL?
    var excerpt: String?
    var isEmpty: Bool { texts.isEmpty && images.isEmpty }
  }

  private static var base: String? {
    (Bundle.main.object(forInfoDictionaryKey: "CXInboxURL") as? String)?
      .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
  }

  static func collect(_ items: [NSExtensionItem]) async -> Shared {
    var shared = Shared()
    var notes: [String] = []
    for item in items {
      let before = shared.texts.count + shared.images.count
      for provider in item.attachments ?? [] {
        if let url = await webURL(provider) {
          shared.texts.append(url.absoluteString)
          if shared.link == nil { shared.link = url }
        } else if let data = await imageData(provider) {
          guard shared.images.count < 8 else { continue }
          shared.images.append(data)
          if let thumb = UIImage(data: data)?.preparingThumbnail(of: CGSize(width: 192, height: 252)) {
            shared.thumbnails.append(thumb)
          }
        } else if let text = await plainText(provider) {
          shared.texts.append(text)
          notes.append(text)
        }
      }
      if shared.texts.count + shared.images.count == before,
        let typed = item.attributedContentText?.string, !typed.isEmpty
      {
        shared.texts.append(typed)
        notes.append(typed)
      }
    }
    let excerpt = notes.joined(separator: "\n").trimmingCharacters(in: .whitespacesAndNewlines)
    shared.excerpt = excerpt.isEmpty || excerpt == shared.link?.absoluteString ? nil : excerpt
    return shared
  }

  /// Uploads any images, then asks the inbox to start the thread in the background and answer at once.
  static func send(_ shared: Shared, prompt: String, quick: CXShareQuick? = nil) async throws {
    guard let base else { throw Failure(message: "This build doesn't know where T3 Inbox is.") }
    guard !shared.isEmpty else { throw Failure(message: "Nothing here CX Code can send.") }
    var images: [String] = []
    for data in shared.images { images.append(try await upload(data, base: base)) }
    var body: [String: Any] = ["content": shared.texts.joined(separator: "\n"), "notify": true, "background": true]
    if !images.isEmpty { body["images"] = images }
    if !prompt.isEmpty { body["prompt"] = prompt }
    if let quick { body["quick"] = quick.rawValue }
    _ = try await post(base + "/send", body: try JSONSerialization.data(withJSONObject: body),
                       type: "application/json")
  }

  private static func upload(_ data: Data, base: String) async throws -> String {
    let answer = try await post(base + "/upload", body: data, type: "application/octet-stream")
    guard let id = answer["image"] as? String else { throw Failure(message: "The image didn't upload.") }
    return id
  }

  private static func post(_ address: String, body: Data, type: String) async throws -> [String: Any] {
    guard let url = URL(string: address) else { throw Failure(message: "Bad T3 Inbox address.") }
    var request = URLRequest(url: url, timeoutInterval: 30)
    request.httpMethod = "POST"
    request.setValue(type, forHTTPHeaderField: "Content-Type")
    let data: Data
    do {
      (data, _) = try await URLSession.shared.upload(for: request, from: body)
    } catch {
      throw Failure(message: "Couldn't reach the Mac mini. Check Tailscale, then try again.")
    }
    let answer = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] ?? [:]
    guard answer["ok"] as? Bool == true else {
      throw Failure(message: answer["message"] as? String ?? "T3 Inbox didn't answer.")
    }
    return answer
  }

  private static func load(_ provider: NSItemProvider, _ type: UTType) async -> NSSecureCoding? {
    guard provider.hasItemConformingToTypeIdentifier(type.identifier) else { return nil }
    return await withCheckedContinuation { done in
      provider.loadItem(forTypeIdentifier: type.identifier, options: nil) { item, _ in done.resume(returning: item) }
    }
  }

  private static func webURL(_ provider: NSItemProvider) async -> URL? {
    guard !provider.hasItemConformingToTypeIdentifier(UTType.fileURL.identifier) else { return nil }
    return await load(provider, .url) as? URL
  }

  private static func plainText(_ provider: NSItemProvider) async -> String? {
    await load(provider, .plainText) as? String
  }

  private static func imageData(_ provider: NSItemProvider) async -> Data? {
    switch await load(provider, .image) {
    case let url as URL: return try? Data(contentsOf: url)
    case let data as Data: return data
    case let image as UIImage: return image.jpegData(compressionQuality: 0.9)
    default: return nil
    }
  }
}
