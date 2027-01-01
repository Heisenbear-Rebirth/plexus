import Cocoa
import FlutterMacOS
import Network
import ServiceManagement
import UserNotifications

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
  private var activity: NSObjectProtocol?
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
    case "version": result(Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString"))
    case "status": status(result)
    case "ask":
      center.requestAuthorization(options: [.alert, .sound, .badge]) { allowed, error in
        if let error { NSLog("Plexus: notifications were refused: %@", error.localizedDescription) }
        DispatchQueue.main.async { result(allowed) }
      }
    case "settings": result(openSettings(words ?? ""))
    case "service":
      keepAwake(on)
      if !on { NSApp.dockTile.badgeLabel = nil }
      result(nil)
    case "live":
      // Who waits for the user is the one thing worth a mark on the Dock.
      let waiting = (map?["rows"] as? [[String: Any]] ?? []).filter { $0["state"] as? String == "attention" }.count
      NSApp.dockTile.badgeLabel = waiting > 0 ? String(waiting) : nil
      result(nil)
    case "alert":
      if let mark = map?["mark"] as? String { prefs.set(mark, forKey: "mark") }
      if let map { post(map) }
      result(nil)
    case "try":
      DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.post(["address": "sample", "kind": "done", "title": "Plexus", "text": "会话完成一轮时，会这样告诉你"]) }
      result(nil)
    case "cancel":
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

  /// Without this macOS slows down an app that has no window, and news would come late. The Mac may still sleep.
  private func keepAwake(_ on: Bool) {
    if on, activity == nil {
      activity = ProcessInfo.processInfo.beginActivity(options: .userInitiatedAllowingIdleSystemSleep, reason: "Telling what the sessions do")
    } else if !on, let running = activity {
      ProcessInfo.processInfo.endActivity(running)
      activity = nil
    }
  }

  // ——— Notifications ———
  private func post(_ alert: [String: Any]) {
    guard let address = alert["address"] as? String else { return }
    let content = UNMutableNotificationContent(), kind = alert["kind"] as? String
    content.title = alert["title"] as? String ?? "Plexus"
    content.body = alert["text"] as? String ?? ""
    content.threadIdentifier = address
    // Only what the user waits for makes a sound.
    if kind == "attention" || kind == "done" { content.sound = .default }
    if let session = alert["session"] as? String { content.userInfo = ["session": session] }
    // The newest of a session replaces the earlier one.
    center.removeDeliveredNotifications(withIdentifiers: [address])
    center.add(UNNotificationRequest(identifier: address, content: content, trigger: nil)) { error in
      if let error { NSLog("Plexus: a notification failed: %@", error.localizedDescription) }
    }
  }

  /// The Dart side has left out what the user is looking at, so the rest is shown in front of the app too.
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
    done([.banner, .list, .sound])
  }

  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler done: @escaping () -> Void) {
    opened = response.notification.request.content.userInfo["session"] as? String
    show()
    tell("open")
    done()
  }
}
