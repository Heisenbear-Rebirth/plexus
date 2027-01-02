import Cocoa
import FlutterMacOS
import Network
import ServiceManagement
import UserNotifications

/// The service that puts a newer version in place of this one (Updater/main.swift).
@objc protocol Updating {
  func replace(with archive: FileHandle, signature: Data, answer: @escaping (String) -> Void)
}

/// What the Dart side asks of the Mac, and what it is told by it. The same
/// channel as on a phone (PhoneBridge.kt), plus what only a window needs.
final class MacBridge: NSObject, UNUserNotificationCenterDelegate {
  static let shared = MacBridge()
  static let project = URL(string: "https://github.com/Heisenbear-Rebirth/plexus")!

  private let center = UNUserNotificationCenter.current()
  private let prefs = UserDefaults.standard
  private let network = NWPathMonitor()
  private var channel: FlutterMethodChannel?
  private weak var window: NSWindow?

  /// The session of a clicked notification, until the app has asked for it.
  private var opened: String?
  private var route: String?

  func attach(_ flutter: FlutterViewController, window: NSWindow) {
    self.window = window
    channel = FlutterMethodChannel(name: "dev.plexus/phone", binaryMessenger: flutter.engine.binaryMessenger)
    channel?.setMethodCallHandler { [weak self] call, result in self?.handle(call, result) }
    center.delegate = self
    // Another network, or back from sleep: the connection may be gone without a word.
    network.pathUpdateHandler = { [weak self] path in
      guard let self, path.status == .satisfied else { return }
      let now = path.availableInterfaces.map(\.name).joined(separator: ",") + (path.gateways.first.map { "\($0)" } ?? "")
      if self.route != nil, self.route != now { self.tell("check", "moved") }
      self.route = now
    }
    network.start(queue: .main)
    NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.didWakeNotification, object: nil, queue: .main) { [weak self] _ in self?.tell("check", "moved") }
    // In Low Power Mode, or when the Mac is hot, nothing moves by itself.
    for name in [Notification.Name.NSProcessInfoPowerStateDidChange, ProcessInfo.thermalStateDidChangeNotification] {
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: .main) { [weak self] _ in self?.tell("calm", MacBridge.calm) }
    }
  }

  private static let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String
  private static let build = Int(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "")
  private static var calm: Bool { ProcessInfo.processInfo.isLowPowerModeEnabled || ProcessInfo.processInfo.thermalState.rawValue >= ProcessInfo.ThermalState.serious.rawValue }

  /// Brings the app to the front, with a session if one was chosen.
  func enter(_ session: String?) {
    opened = session
    show()
    if session != nil { tell("open") }
  }

  func tell(_ method: String, _ arguments: Any? = nil) { channel?.invokeMethod(method, arguments: arguments) }

  func show() {
    NSApp.activate(ignoringOtherApps: true)
    if window?.isMiniaturized == true { window?.deminiaturize(nil) }
    window?.makeKeyAndOrderFront(nil)
  }

  private func handle(_ call: FlutterMethodCall, _ result: @escaping FlutterResult) {
    let words = call.arguments as? String, map = call.arguments as? [String: Any], on = call.arguments as? Bool ?? false
    switch call.method {
    case "name": result(Host.current().localizedName ?? "Mac") // Shown in the computer's list of devices.
    case "status": status(result)
    case "ask":
      // The island needs no permission, so news can be shown without waiting for the answer.
      let shown = Island.shared.wanted == true
      if shown { result(true) }
      center.requestAuthorization(options: [.alert, .sound, .badge]) { allowed, error in
        if let error { NSLog("Plexus: notifications were refused: %@", error.localizedDescription) }
        DispatchQueue.main.async { if !shown { result(allowed) } }
      }
    case "settings": result(openSettings(words ?? ""))
    case "service":
      if !on {
        NSApp.dockTile.badgeLabel = nil
        Island.shared.show(nil)
      }
      result(nil)
    case "live":
      // Who waits for the user is the one thing worth a mark on the Dock.
      let waiting = (map?["rows"] as? [[String: Any]] ?? []).filter { $0["state"] as? String == "attention" }.count
      NSApp.dockTile.badgeLabel = waiting > 0 ? String(waiting) : nil
      Island.shared.show(map)
      result(nil)
    case "alert":
      if let mark = map?["mark"] as? String { prefs.set(mark, forKey: "mark") }
      if let map { raise(map) }
      result(nil)
    case "island":
      Island.shared.want(on)
      result(nil)
    case "menubar":
      Island.shared.list(on)
      result(nil)
    case "try":
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.raise(["address": "sample", "kind": "done", "title": "Plexus", "text": "会话完成一轮时，会这样告诉你", "chip": "✓ 完成", "percent": 42]) }
      result(nil)
    case "cancel":
      Island.shared.dismiss(words)
      if let words { center.removeDeliveredNotifications(withIdentifiers: [words]) } else { center.removeAllDeliveredNotifications() }
      result(nil)
    case "mark": result(prefs.string(forKey: "mark"))
    case "keepMark":
      prefs.set(words, forKey: "mark")
      result(nil)
    case "opened":
      result(opened)
      opened = nil
    case "login":
      do { try on ? SMAppService.mainApp.register() : SMAppService.mainApp.unregister() } catch { NSLog("Plexus: start at login: %@", error.localizedDescription) }
      result(SMAppService.mainApp.status == .enabled)
    case "installed":
      let folder = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0].appendingPathComponent("update")
      try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
      result(["version": Self.version, "code": Self.build, "allowed": true, "metered": false, "folder": folder.path] as [String: Any?])
    case "install": install(map?["path"] as? String ?? "", map?["signature"] as? String ?? "", result)
    case "theme":
      NSApp.appearance = words == "light" ? NSAppearance(named: .aqua) : words == "dark" ? NSAppearance(named: .darkAqua) : nil
      result(nil)
    case "open":
      // Only pages: a link in a conversation must not start anything else.
      if let words, let url = URL(string: words), ["http", "https"].contains(url.scheme?.lowercased()) { result(NSWorkspace.shared.open(url)) } else { result(false) }
    case "drag":
      if let event = NSApp.currentEvent { window?.performDrag(with: event) }
      result(nil)
    case "zoom":
      switch prefs.string(forKey: "AppleActionOnDoubleClick") {
      case "Minimize": window?.performMiniaturize(nil)
      case "None": break
      default: window?.performZoom(nil)
      }
      result(nil)
    default: result(FlutterMethodNotImplemented)
    }
  }

  private func status(_ result: @escaping FlutterResult) {
    center.getNotificationSettings { settings in
      let allowed = [.authorized, .provisional].contains(settings.authorizationStatus)
      DispatchQueue.main.async {
        result([
          "allowed": allowed, "unrestricted": true,
          "obstacle": allowed && settings.alertStyle == .none ? "off" : nil,
          "login": SMAppService.mainApp.status == .enabled,
          "island": Island.shared.wanted, "menubar": Island.shared.listed, "calm": MacBridge.calm,
          "version": Self.version, "build": Self.build,
        ] as [String: Any?])
      }
    }
  }

  private func openSettings(_ page: String) -> Bool {
    switch page {
    case "releases": return NSWorkspace.shared.open(Self.project.appendingPathComponent("releases"))
    case "login": SMAppService.openSystemSettingsLoginItems(); return true
    default: return NSWorkspace.shared.open(URL(string: "x-apple.systempreferences:com.apple.Notifications-Settings.extension?id=" + (Bundle.main.bundleIdentifier ?? ""))!)
    }
  }

  // ——— Updates ———
  /// The user has asked for the downloaded version. Only the service may put it
  /// in place, and only if we have signed it. Answers if nothing was changed;
  /// otherwise the new app starts and this one ends.
  private func install(_ path: String, _ signature: String, _ result: @escaping FlutterResult) {
    guard let archive = FileHandle(forReadingAtPath: path), let signature = Data(base64Encoded: signature) else { return result("damaged") }
    let service = NSXPCConnection(serviceName: "dev.plexus.remote.updater")
    let finish = { (answer: String) in
      DispatchQueue.main.async {
        service.invalidate()
        guard answer.isEmpty else { return result(answer) }
        self.restart()
      }
    }
    service.remoteObjectInterface = NSXPCInterface(with: Updating.self)
    service.resume()
    let updater = service.remoteObjectProxyWithErrorHandler { error in
      NSLog("Plexus: the update service did not answer: %@", error.localizedDescription)
      finish("failed")
    }
    (updater as? Updating)?.replace(with: archive, signature: signature, answer: finish)
  }

  /// There from the moment an updated app ends until the new one has started.
  static let reopening = FileManager.default.temporaryDirectory.appendingPathComponent("reopening")

  /// Opens the app again once this one has ended, so that the Dock shows one.
  /// The shell is in the same sandbox; its input ends together with this app.
  /// For a moment the system still takes the old app for running, and then to
  /// open it does nothing, without an error: so it goes on until the new one is there.
  private func restart() {
    FileManager.default.createFile(atPath: Self.reopening.path, contents: nil)
    let next = Process(), alive = Pipe()
    next.executableURL = URL(fileURLWithPath: "/bin/sh")
    next.arguments = ["-c", "cat; for pause in .3 1 2 4; do sleep $pause; /usr/bin/open \"$0\"; sleep 1; [ -e \"$1\" ] || exit; done", Bundle.main.bundlePath, Self.reopening.path]
    next.standardInput = alive
    do { try next.run() } catch { NSLog("Plexus: not opened again: %@", error.localizedDescription) }
    withExtendedLifetime(alive) { NSApp.terminate(nil) }
  }

  // ——— Notifications ———
  /// Seen at the notch, news goes to Notification Center without a banner or a sound.
  private func raise(_ alert: [String: Any]) { post(alert, seen: Island.shared.alert(alert)) }

  private func post(_ alert: [String: Any], seen: Bool) {
    if seen, alert["address"] as? String == "sample" { return }
    guard let address = alert["address"] as? String else { return }
    let content = UNMutableNotificationContent(), kind = alert["kind"] as? String
    content.title = alert["title"] as? String ?? "Plexus"
    content.body = alert["text"] as? String ?? ""
    content.threadIdentifier = address
    // Only what the user waits for makes a sound.
    if seen { content.interruptionLevel = .passive } else if kind == "attention" || kind == "done" { content.sound = .default }
    if let session = alert["session"] as? String { content.userInfo = ["session": session] }
    // The newest of a session replaces the earlier one.
    center.removeDeliveredNotifications(withIdentifiers: [address])
    center.add(UNNotificationRequest(identifier: address, content: content, trigger: nil)) { error in
      if let error { NSLog("Plexus: a notification failed: %@", error.localizedDescription) }
    }
  }

  /// The Dart side has left out what the user is looking at, so the rest is shown in front of the app too.
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done(notification.request.content.interruptionLevel == .passive ? [.list] : [.banner, .list, .sound])
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    enter(response.notification.request.content.userInfo["session"] as? String)
    done()
  }
}
