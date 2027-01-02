import CryptoKit
import Foundation
import Security
import os

// The one thing that happens outside the sandbox: a newer Plexus takes the
// place of the one that this service is part of. macOS starts it when the app
// asks, lets nobody else reach it, and it ends with the answer.
//
// It is told nothing but the file and its signature. What is replaced, and by
// whose release, is settled here, so that the app, even if somebody got into
// it, can do nothing with this but install a newer Plexus. It asks for no
// password, and leaves nothing behind.

@objc protocol Updating {
  /// Answers with an empty word, or with why nothing was changed.
  func replace(with archive: FileHandle, signature: Data, answer: @escaping (String) -> Void)
}

/// The public half of the key that signs the releases (scripts/pack-phone-app.mjs).
let publisher = "eNULrKnALgBh3+HXj5SdftQ2n21xiYwEd0vejv7GVVY="
let identifier = "dev.plexus.remote"
let largest = 200_000_000

enum Refusal: String, Error {
  /// Not a release of this project, or changed on its way.
  case damaged
  /// Not newer than what is there.
  case older
  /// Where the app is, the user may not change it, or it only seems to be there.
  case place
  /// macOS did not allow it.
  case forbidden
  case failed
}

func version(of app: URL) -> Int? {
  guard let info = NSDictionary(contentsOf: app.appendingPathComponent("Contents/Info.plist")), info["CFBundleIdentifier"] as? String == identifier else { return nil }
  return (info["CFBundleVersion"] as? String).flatMap { Int($0) }
}

func whole(_ app: URL) -> Bool {
  var code: SecStaticCode?
  guard SecStaticCodeCreateWithPath(app as CFURL, [], &code) == errSecSuccess, let code else { return false }
  return SecStaticCodeCheckValidity(code, SecCSFlags(rawValue: kSecCSCheckAllArchitectures | kSecCSCheckNestedCode | kSecCSStrictValidate), nil) == errSecSuccess
}

func replace(with archive: FileHandle, signature: Data) throws {
  // Contents/XPCServices/<this>.xpc
  let app = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent(), files = FileManager.default
  guard let data = try archive.read(upToCount: largest), let key = Data(base64Encoded: publisher),
        try Curve25519.Signing.PublicKey(rawRepresentation: key).isValidSignature(signature, for: data) else { throw Refusal.damaged }

  // Only what the user could do in the Finder without a password.
  let owner = try files.attributesOfItem(atPath: app.path)[.ownerAccountID] as? UInt32
  guard !app.path.contains("/AppTranslocation/"), owner == getuid(), access(app.deletingLastPathComponent().path, W_OK) == 0 else { throw Refusal.place }

  let folder = try files.url(for: .itemReplacementDirectory, in: .userDomainMask, appropriateFor: app, create: true)
  defer { try? files.removeItem(at: folder) }
  let zip = folder.appendingPathComponent("new.zip"), unpacked = folder.appendingPathComponent("new")
  try data.write(to: zip)
  let ditto = try Process.run(URL(fileURLWithPath: "/usr/bin/ditto"), arguments: ["-x", "-k", zip.path, unpacked.path])
  ditto.waitUntilExit()

  let next = unpacked.appendingPathComponent("Plexus.app")
  guard ditto.terminationStatus == 0, whole(next), let new = version(of: next), let old = version(of: app) else { throw Refusal.damaged }
  guard new > old else { throw Refusal.older }
  // Both change places in one step; what was there goes with the folder.
  guard renamex_np(next.path, app.path, UInt32(RENAME_SWAP)) == 0 else { throw errno == EPERM || errno == EACCES ? Refusal.forbidden : POSIXError(POSIXErrorCode(rawValue: errno) ?? .EIO) }
}

final class Service: NSObject, NSXPCListenerDelegate, Updating {
  private var taken = false

  /// One request, and then it ends.
  func listener(_ listener: NSXPCListener, shouldAcceptNewConnection connection: NSXPCConnection) -> Bool {
    guard !taken else { return false }
    taken = true
    connection.exportedInterface = NSXPCInterface(with: Updating.self)
    connection.exportedObject = self
    connection.invalidationHandler = { exit(0) }
    connection.resume()
    return true
  }

  func replace(with archive: FileHandle, signature: Data, answer: @escaping (String) -> Void) {
    do {
      try Plexus.replace(with: archive, signature: signature)
      answer("")
    } catch {
      Logger(subsystem: identifier, category: "update").error("not installed: \(String(describing: error), privacy: .public)")
      answer((error as? Refusal ?? .failed).rawValue)
    }
    NSXPCConnection.current()?.scheduleSendBarrierBlock { exit(0) }
  }
}

let service = Service()
let listener = NSXPCListener.service()
listener.delegate = service
listener.resume()
