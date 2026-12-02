import ExpoModulesCore
import Foundation

/// Reads documents from Cue's own iCloud ubiquity container.
///
/// The Mac side (mp-cli `mp cue export`) writes cue-tasks.json into
///   ~/Library/Mobile Documents/iCloud~bio~nodes~cue/Documents/
/// which is this container's Documents folder (shown in Finder as
/// iCloud Drive › Cue because Info.plist marks it document-scope public).
///
/// Never throws to JS for expected conditions: every outcome is a `status`
/// string so the caller can show *why* there is no task (no iCloud account,
/// file not synced yet, still downloading) instead of a blank card.
public class CueICloudModule: Module {
  static let containerId = "iCloud.bio.nodes.cue"

  public func definition() -> ModuleDefinition {
    Name("CueICloud")

    // Runs off the main thread (AsyncFunction default queue), which matters:
    // url(forUbiquityContainerIdentifier:) can block and must not run on main.
    AsyncFunction("readDocument") { (name: String) -> [String: Any] in
      return CueICloudModule.read(name: name)
    }
  }

  static func read(name: String) -> [String: Any] {
    let fm = FileManager.default
    guard let container = fm.url(forUbiquityContainerIdentifier: containerId) else {
      // Not signed in to iCloud, iCloud Drive off, or Cue disabled under
      // Settings › Apple Account › iCloud › Drive.
      return ["status": "no-account"]
    }

    let docs = container.appendingPathComponent("Documents", isDirectory: true)
    // Creating Documents is what makes the "Cue" folder appear in iCloud
    // Drive on the Mac, so the writer has somewhere to put the file.
    try? fm.createDirectory(at: docs, withIntermediateDirectories: true)

    let url = docs.appendingPathComponent(name)
    let placeholder = docs.appendingPathComponent(".\(name).icloud")

    // Ask for the latest version every poll; a no-op when already current.
    // Throws if iCloud has never heard of the file — that's "missing".
    let known = (try? fm.startDownloadingUbiquitousItem(at: url)) != nil

    let keys: Set<URLResourceKey> = [
      .ubiquitousItemDownloadingStatusKey,
      .contentModificationDateKey,
    ]
    let values = try? url.resourceValues(forKeys: keys)
    let downloading = values?.ubiquitousItemDownloadingStatus

    if !fm.fileExists(atPath: url.path) || downloading == .notDownloaded {
      if known || fm.fileExists(atPath: placeholder.path) {
        return ["status": "downloading"]
      }
      return ["status": "missing"]
    }

    // Coordinated read: the iCloud daemon may be replacing the file.
    var coordError: NSError?
    var text: String?
    var readError: Error?
    NSFileCoordinator(filePresenter: nil).coordinate(
      readingItemAt: url, options: [], error: &coordError
    ) { readURL in
      do {
        text = try String(contentsOf: readURL, encoding: .utf8)
      } catch {
        readError = error
      }
    }
    if let err = coordError ?? readError {
      return ["status": "error", "error": err.localizedDescription]
    }

    var result: [String: Any] = [
      "status": "ok",
      "text": text ?? "",
      // .downloaded = a local copy exists but a newer one is on the way.
      "current": downloading == nil || downloading == .current,
    ]
    if let modified = values?.contentModificationDate {
      result["modifiedAt"] = modified.timeIntervalSince1970 * 1000
    }
    return result
  }
}
