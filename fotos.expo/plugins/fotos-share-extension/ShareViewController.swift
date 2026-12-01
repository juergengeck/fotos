import Foundation
import ObjectiveC.runtime
import UIKit
import UniformTypeIdentifiers

final class ShareViewController: UIViewController {
  private enum Constants {
    static let appGroupId = "group.fotos.ios"
    static let inboxRoot = "fotos-share-inbox"
    static let queueDirectory = "queue"
    static let filesDirectory = "files"
    static let manifestFileName = "manifest.json"
    static let appScheme = "fotosone"
    static let selectionRoute = "share-selection"
  }

  private struct ManifestItem: Codable {
    let id: String
    let relativePath: String
    let originalName: String
    let mimeType: String?
    let createdAt: String
  }

  private struct Manifest: Codable {
    let batchId: String
    let createdAt: String
    let items: [ManifestItem]
  }

  private let activityIndicator = UIActivityIndicatorView(style: .large)
  private let titleLabel = UILabel()
  private let messageLabel = UILabel()
  private var didStartProcessing = false

  override func viewDidLoad() {
    super.viewDidLoad()

    view.backgroundColor = .systemBackground
    activityIndicator.translatesAutoresizingMaskIntoConstraints = false
    activityIndicator.startAnimating()

    titleLabel.translatesAutoresizingMaskIntoConstraints = false
    titleLabel.font = .preferredFont(forTextStyle: .headline)
    titleLabel.textAlignment = .center
    titleLabel.text = "fotos.one"

    messageLabel.translatesAutoresizingMaskIntoConstraints = false
    messageLabel.font = .preferredFont(forTextStyle: .body)
    messageLabel.textColor = .secondaryLabel
    messageLabel.textAlignment = .center
    messageLabel.numberOfLines = 0
    messageLabel.text = "Preparing shared media..."

    let stack = UIStackView(arrangedSubviews: [activityIndicator, titleLabel, messageLabel])
    stack.translatesAutoresizingMaskIntoConstraints = false
    stack.axis = .vertical
    stack.spacing = 16
    stack.alignment = .center

    view.addSubview(stack)

    NSLayoutConstraint.activate([
      stack.leadingAnchor.constraint(greaterThanOrEqualTo: view.leadingAnchor, constant: 24),
      stack.trailingAnchor.constraint(lessThanOrEqualTo: view.trailingAnchor, constant: -24),
      stack.centerXAnchor.constraint(equalTo: view.centerXAnchor),
      stack.centerYAnchor.constraint(equalTo: view.centerYAnchor),
      messageLabel.widthAnchor.constraint(lessThanOrEqualToConstant: 320),
    ])
  }

  override func viewDidAppear(_ animated: Bool) {
    super.viewDidAppear(animated)

    guard !didStartProcessing else {
      return
    }

    didStartProcessing = true

    Task {
      await processSharedItems()
    }
  }

  @MainActor
  private func updateStatus(_ message: String, isLoading: Bool) {
    messageLabel.text = message
    if isLoading {
      activityIndicator.startAnimating()
    } else {
      activityIndicator.stopAnimating()
    }
  }

  private func processSharedItems() async {
    var batchDirectory: URL?
    var wroteManifest = false
    do {
      let batchId = UUID().uuidString.lowercased()
      let preparedDirectory = try prepareBatchDirectory(batchId: batchId)
      batchDirectory = preparedDirectory
      let queuedItems = await collectSharedItems(batchDirectory: preparedDirectory)

      guard !queuedItems.isEmpty else {
        try? FileManager.default.removeItem(at: preparedDirectory)
        updateStatus("Nothing importable was found in this share.", isLoading: false)
        await completeRequest(after: 0.8)
        return
      }

      let manifest = Manifest(
        batchId: batchId,
        createdAt: ISO8601DateFormatter().string(from: Date()),
        items: queuedItems
      )
      try writeManifest(manifest, batchDirectory: preparedDirectory)
      wroteManifest = true

      let noun = queuedItems.count == 1 ? "item" : "items"
      if let handoffURL = makeHandoffURL(batchId: batchId) {
        updateStatus("Opening \(queuedItems.count) \(noun) in fotos.one...", isLoading: true)
        let opened = await openHostApp(url: handoffURL)
        if opened {
          await completeRequest(after: 0.15)
          return
        }
      }

      updateStatus("Saved \(queuedItems.count) \(noun) to fotos.one. Open fotos.one to use your selection.", isLoading: false)
      await completeRequest(after: 1.0)
    } catch {
      if !wroteManifest, let batchDirectory {
        try? FileManager.default.removeItem(at: batchDirectory)
      }
      NSLog("[fotosShareExtension] Failed to queue shared items: \(error.localizedDescription)")
      updateStatus("fotos.one could not queue these shared items.", isLoading: false)
      await completeRequest(after: 1.0)
    }
  }

  private func makeHandoffURL(batchId: String) -> URL? {
    var components = URLComponents()
    components.scheme = Constants.appScheme
    components.host = Constants.selectionRoute
    components.queryItems = [URLQueryItem(name: "batchId", value: batchId)]
    return components.url
  }

  @MainActor
  private func openHostApp(url: URL) async -> Bool {
    await withCheckedContinuation { continuation in
      let openWithOptions = sel_registerName("openURL:options:completionHandler:")
      var responder: UIResponder? = self
      while let current = responder {
        if current.responds(to: openWithOptions),
           let implementation = class_getMethodImplementation(type(of: current), openWithOptions) {
          typealias OpenURLWithOptions = @convention(c) (
            AnyObject,
            Selector,
            NSURL,
            NSDictionary,
            @escaping @convention(block) (Bool) -> Void
          ) -> Void
          let open = unsafeBitCast(implementation, to: OpenURLWithOptions.self)
          open(current, openWithOptions, url as NSURL, NSDictionary()) { opened in
            continuation.resume(returning: opened)
          }
          return
        }
        responder = current.next
      }
      continuation.resume(returning: false)
    }
  }

  private func prepareBatchDirectory(batchId: String) throws -> URL {
    guard let containerURL = FileManager.default.containerURL(
      forSecurityApplicationGroupIdentifier: Constants.appGroupId
    ) else {
      throw NSError(domain: "fotosShareExtension", code: 1, userInfo: [
        NSLocalizedDescriptionKey: "App Group container is unavailable.",
      ])
    }

    let batchDirectory = containerURL
      .appendingPathComponent(Constants.inboxRoot, isDirectory: true)
      .appendingPathComponent(Constants.queueDirectory, isDirectory: true)
      .appendingPathComponent(batchId, isDirectory: true)
    let filesDirectory = batchDirectory.appendingPathComponent(Constants.filesDirectory, isDirectory: true)

    try FileManager.default.createDirectory(at: filesDirectory, withIntermediateDirectories: true)
    return batchDirectory
  }

  private func collectSharedItems(batchDirectory: URL) async -> [ManifestItem] {
    let extensionItems = extensionContext?.inputItems.compactMap { $0 as? NSExtensionItem } ?? []
    let attachments = extensionItems.flatMap { $0.attachments ?? [] }
    let mediaAttachments = attachments.compactMap { attachment -> (NSItemProvider, String)? in
      guard let typeIdentifier = preferredTypeIdentifier(for: attachment) else {
        return nil
      }
      return (attachment, typeIdentifier)
    }

    var manifestItems: [ManifestItem] = []
    var existingNames = Set<String>()
    let createdAt = ISO8601DateFormatter().string(from: Date())
    let filesDirectory = batchDirectory.appendingPathComponent(Constants.filesDirectory, isDirectory: true)
    let total = mediaAttachments.count

    for (index, (attachment, typeIdentifier)) in mediaAttachments.enumerated() {
      if total > 1 {
        updateStatus("Preparing \(index + 1) of \(total) items...", isLoading: true)
      }

      let fallbackExtension = preferredFilenameExtension(forTypeIdentifier: typeIdentifier, provider: attachment)
      do {
        let copied = try await copyItem(
          from: attachment,
          typeIdentifier: typeIdentifier,
          into: filesDirectory,
          suggestedName: attachment.suggestedName,
          fallbackExtension: fallbackExtension,
          existingNames: existingNames
        )
        let relativePath = "\(Constants.filesDirectory)/\(copied.filename)"
        existingNames.insert(relativePath)

        manifestItems.append(
          ManifestItem(
            id: UUID().uuidString.lowercased(),
            relativePath: relativePath,
            originalName: copied.filename,
            mimeType: preferredMimeType(
              forTypeIdentifier: typeIdentifier,
              provider: attachment,
              fileExtension: copied.fileExtension
            ),
            createdAt: createdAt
          )
        )
      } catch {
        NSLog("[fotosShareExtension] Skipping shared item \(index + 1)/\(total): \(error.localizedDescription)")
      }
    }

    return manifestItems
  }

  private func writeManifest(_ manifest: Manifest, batchDirectory: URL) throws {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.prettyPrinted, .sortedKeys]
    let data = try encoder.encode(manifest)
    let manifestURL = batchDirectory.appendingPathComponent(Constants.manifestFileName, isDirectory: false)
    try data.write(to: manifestURL, options: .atomic)
  }

  private func preferredTypeIdentifier(for provider: NSItemProvider) -> String? {
    let imageIdentifiers = [
      UTType.heic.identifier,
      UTType.heif.identifier,
      UTType.jpeg.identifier,
      UTType.png.identifier,
      UTType.gif.identifier,
      UTType.tiff.identifier,
      UTType.webP.identifier,
      UTType.rawImage.identifier,
      UTType.image.identifier,
    ]
    for identifier in imageIdentifiers where provider.hasItemConformingToTypeIdentifier(identifier) {
      return identifier
    }

    let videoIdentifiers = [
      UTType.quickTimeMovie.identifier,
      UTType.mpeg4Movie.identifier,
      UTType.movie.identifier,
      UTType.video.identifier,
      UTType.audiovisualContent.identifier,
    ]
    for identifier in videoIdentifiers where provider.hasItemConformingToTypeIdentifier(identifier) {
      return identifier
    }

    for identifier in provider.registeredTypeIdentifiers {
      if let type = UTType(identifier), (type.conforms(to: .image) || type.conforms(to: .movie) || type.conforms(to: .video)) {
        return identifier
      }
    }

    return nil
  }

  private func preferredFilenameExtension(forTypeIdentifier typeIdentifier: String, provider: NSItemProvider) -> String {
    if let type = UTType(typeIdentifier), let ext = type.preferredFilenameExtension, !ext.isEmpty {
      return ext
    }
    for identifier in provider.registeredTypeIdentifiers {
      if let type = UTType(identifier), let ext = type.preferredFilenameExtension, !ext.isEmpty {
        return ext
      }
    }
    return "dat"
  }

  private func preferredMimeType(
    forTypeIdentifier typeIdentifier: String,
    provider: NSItemProvider,
    fileExtension: String
  ) -> String? {
    if !fileExtension.isEmpty, let extType = UTType(filenameExtension: fileExtension), let mime = extType.preferredMIMEType {
      return mime
    }
    if let type = UTType(typeIdentifier), let mime = type.preferredMIMEType {
      return mime
    }
    for identifier in provider.registeredTypeIdentifiers {
      if let type = UTType(identifier), let mime = type.preferredMIMEType {
        return mime
      }
    }
    return nil
  }

  private func copyItem(
    from provider: NSItemProvider,
    typeIdentifier: String,
    into filesDirectory: URL,
    suggestedName: String?,
    fallbackExtension: String,
    existingNames: Set<String>
  ) async throws -> (filename: String, fileExtension: String) {
    return try await withCheckedThrowingContinuation { continuation in
      provider.loadFileRepresentation(forTypeIdentifier: typeIdentifier) { url, error in
        if let error {
          continuation.resume(throwing: error)
          return
        }

        guard let url else {
          continuation.resume(
            throwing: NSError(
              domain: "fotosShareExtension",
              code: 2,
              userInfo: [NSLocalizedDescriptionKey: "Provider did not expose a file URL."]
            )
          )
          return
        }

        do {
          let urlExt = url.pathExtension.trimmingCharacters(in: .whitespacesAndNewlines)
          let resolvedExt = !urlExt.isEmpty ? urlExt.lowercased() : fallbackExtension.lowercased()
          let rawName = (suggestedName?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty == false)
            ? suggestedName!
            : url.deletingPathExtension().lastPathComponent
          let destinationName = self.uniqueDestinationName(
            preferredName: rawName,
            fileExtension: resolvedExt,
            existingNames: existingNames
          )
          let destinationURL = filesDirectory.appendingPathComponent(destinationName, isDirectory: false)
          if FileManager.default.fileExists(atPath: destinationURL.path) {
            try FileManager.default.removeItem(at: destinationURL)
          }
          try FileManager.default.copyItem(at: url, to: destinationURL)
          continuation.resume(returning: (destinationName, resolvedExt))
        } catch {
          continuation.resume(throwing: error)
        }
      }
    }
  }

  private func uniqueDestinationName(
    preferredName: String,
    fileExtension: String,
    existingNames: Set<String>
  ) -> String {
    let ext = fileExtension.trimmingCharacters(in: CharacterSet(charactersIn: "."))
    var baseName = preferredName.trimmingCharacters(in: .whitespacesAndNewlines)
    if !ext.isEmpty, baseName.lowercased().hasSuffix(".\(ext.lowercased())") {
      baseName = String(baseName.dropLast(ext.count + 1))
    }
    let sanitizedStem = sanitizeFilenameComponent(baseName.isEmpty ? "shared-media" : baseName)
    let suffix = ext.isEmpty ? "" : ".\(ext)"
    var attempt = 0

    while true {
      let candidateStem = attempt == 0 ? sanitizedStem : "\(sanitizedStem)-\(attempt)"
      let candidate = "\(candidateStem)\(suffix)"
      let relativePath = "\(Constants.filesDirectory)/\(candidate)"
      if !existingNames.contains(relativePath) {
        return candidate
      }
      attempt += 1
    }
  }

  private func sanitizeFilenameComponent(_ value: String) -> String {
    let invalidCharacters = CharacterSet(charactersIn: "/:\\?%*|\"<>")
    let cleaned = value
      .components(separatedBy: invalidCharacters)
      .joined(separator: "-")
      .trimmingCharacters(in: .whitespacesAndNewlines)
    return cleaned.isEmpty ? "shared-media" : cleaned
  }

  @MainActor
  private func completeRequest(after delay: TimeInterval) async {
    let nanoseconds = UInt64(delay * 1_000_000_000)
    try? await Task.sleep(nanoseconds: nanoseconds)
    extensionContext?.completeRequest(returningItems: nil)
  }
}
