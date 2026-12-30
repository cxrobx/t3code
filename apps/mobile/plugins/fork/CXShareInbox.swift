
// CX fork: reads what was shared and hands it to T3 Inbox on the Mac mini. Used by the share sheet
// (CXShareBox.swift, which withForkShareBox.cjs appends this to) and by Quick Send (CXQuickSend.swift).

import Foundation
import UIKit
import UniformTypeIdentifiers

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

  /// `quick` is a CXShareQuick key. Uploads any images, then asks the inbox to start the thread in the background and answer at once.
  static func send(_ shared: Shared, prompt: String, quick: String? = nil) async throws {
    guard let base else { throw Failure(message: "This build doesn't know where T3 Inbox is.") }
    guard !shared.isEmpty else { throw Failure(message: "Nothing here CX Code can send.") }
    var images: [String] = []
    for data in shared.images { images.append(try await upload(data, base: base)) }
    var body: [String: Any] = ["content": shared.texts.joined(separator: "\n"), "notify": true, "background": true]
    if !images.isEmpty { body["images"] = images }
    if !prompt.isEmpty { body["prompt"] = prompt }
    if let quick { body["quick"] = quick }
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
