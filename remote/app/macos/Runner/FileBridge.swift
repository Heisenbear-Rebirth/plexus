import Cocoa
import FlutterMacOS
import UniformTypeIdentifiers

/// Files between the window and the rest of the Mac: dropped on it, dragged out
/// of it, or kept where the user says. The sandbox opens exactly those, and
/// nothing else, each time by what the user does.
final class FileBridge: NSObject, NSFilePromiseProviderDelegate, NSDraggingSource {
  static let shared = FileBridge()

  private var channel: FlutterMethodChannel?
  private weak var flutter: FlutterViewController?

  /// Whether a folder is open in the window that takes files.
  private(set) var accepts = false

  /// The last press or move of the mouse, which a drag begins with.
  private var mouse: NSEvent?
  private let waiting = OperationQueue()

  func attach(_ flutter: FlutterViewController) {
    self.flutter = flutter
    channel = FlutterMethodChannel(name: "dev.plexus/files", binaryMessenger: flutter.engine.binaryMessenger)
    channel?.setMethodCallHandler { [weak self] call, result in self?.handle(call, result) }
  }

  private func handle(_ call: FlutterMethodCall, _ result: @escaping FlutterResult) {
    switch call.method {
    case "accept":
      let on = call.arguments as? Bool ?? false
      if on != accepts { listen(on) }
      accepts = on
      result(nil)
    case "pick":
      let panel = NSOpenPanel()
      panel.allowsMultipleSelection = true
      panel.canChooseDirectories = true
      panel.prompt = "存到电脑"
      show(panel) { result($0 ? panel.urls.map(\.path) : []) }
    case "save":
      if let name = call.arguments as? String {
        let panel = NSSavePanel()
        panel.nameFieldStringValue = name
        panel.isExtensionHidden = false
        show(panel) { result($0 ? panel.url?.path : nil) }
      } else {
        let panel = NSOpenPanel()
        panel.canChooseFiles = false
        panel.canChooseDirectories = true
        panel.canCreateDirectories = true
        panel.prompt = "存到这里"
        show(panel) { result($0 ? panel.url?.path : nil) }
      }
    case "show":
      if let path = call.arguments as? String { NSWorkspace.shared.activateFileViewerSelecting([URL(fileURLWithPath: path)]) }
      result(nil)
    case "drag":
      drag(call.arguments as? [[String: Any]] ?? [])
      result(nil)
    default: result(FlutterMethodNotImplemented)
    }
  }

  private func show(_ panel: NSSavePanel, _ done: @escaping (Bool) -> Void) {
    guard let window = flutter?.view.window else { return done(false) }
    panel.beginSheetModal(for: window) { done($0 == .OK) }
  }

  // ——— Out of the window ———
  private var monitor: Any?

  /// Only while rows of files are on screen.
  private func listen(_ on: Bool) {
    if let monitor { NSEvent.removeMonitor(monitor) }
    monitor = on ? NSEvent.addLocalMonitorForEvents(matching: [.leftMouseDown, .leftMouseDragged]) { [weak self] event in
      self?.mouse = event
      return event
    } : nil
    if !on { mouse = nil }
  }

  /// Promises the files: each is fetched once it is let go, to where that was.
  private func drag(_ rows: [[String: Any]]) {
    guard let view = flutter?.view, let mouse, NSEvent.pressedMouseButtons & 1 == 1, !rows.isEmpty else { return }
    let at = view.convert(mouse.locationInWindow, from: nil)
    let items = rows.enumerated().map { index, row in
      let name = row["name"] as? String ?? "Plexus", folder = row["folder"] as? Bool ?? false
      let type = folder ? UTType.folder : UTType(filenameExtension: (name as NSString).pathExtension) ?? .data
      // A type that the system made up for an unknown ending cannot be promised.
      let promise = NSFilePromiseProvider(fileType: (type.isDynamic || !(type.conforms(to: .data) || folder) ? UTType.data : type).identifier, delegate: self)
      promise.userInfo = Promise(index: index, name: name)
      let item = NSDraggingItem(pasteboardWriter: promise), lower = CGFloat(min(index, 4)) * 4
      item.setDraggingFrame(NSRect(x: at.x - 16 + lower, y: at.y - 16 + (view.isFlipped ? lower : -lower), width: 32, height: 32), contents: NSWorkspace.shared.icon(for: type))
      return item
    }
    view.beginDraggingSession(with: items, event: mouse, source: self).draggingFormation = .stack
  }

  private struct Promise {
    let index: Int, name: String
  }

  func filePromiseProvider(_ provider: NSFilePromiseProvider, fileNameForType type: String) -> String { (provider.userInfo as? Promise)?.name ?? "Plexus" }
  func operationQueue(for provider: NSFilePromiseProvider) -> OperationQueue { waiting }

  func filePromiseProvider(_ provider: NSFilePromiseProvider, writePromiseTo url: URL, completionHandler done: @escaping (Error?) -> Void) {
    guard let promise = provider.userInfo as? Promise else { return done(CocoaError(.fileWriteUnknown)) }
    DispatchQueue.main.async { [channel] in
      guard let channel else { return done(CocoaError(.fileWriteUnknown)) }
      channel.invokeMethod("promise", arguments: ["item": promise.index, "path": url.path]) { answer in
        // The app itself has said why, if it did not work.
        done(answer is FlutterError ? CocoaError(.fileWriteUnknown) : nil)
      }
    }
  }

  func draggingSession(_ session: NSDraggingSession, sourceOperationMaskFor context: NSDraggingContext) -> NSDragOperation { context == .outsideApplication ? .copy : [] }

  /// Flutter does not hear the button go up during a drag, and would wait for it.
  func draggingSession(_ session: NSDraggingSession, endedAt point: NSPoint, operation: NSDragOperation) {
    guard let flutter, let window = flutter.view.window,
          let up = NSEvent.mouseEvent(with: .leftMouseUp, location: window.convertPoint(fromScreen: point), modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime, windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 0)
    else { return }
    flutter.mouseUp(with: up)
  }

  // ——— Into the window ———
  func hover(_ on: Bool) { channel?.invokeMethod("hover", arguments: on) }

  func take(_ board: NSPasteboard) -> Bool {
    if let urls = board.readObjects(forClasses: [NSURL.self], options: [.urlReadingFileURLsOnly: true]) as? [URL], !urls.isEmpty {
      channel?.invokeMethod("drop", arguments: urls.map(\.path))
      return true
    }
    // Some apps, such as Photos and Mail, only make the file when it is asked for.
    guard let promised = board.readObjects(forClasses: [NSFilePromiseReceiver.self]) as? [NSFilePromiseReceiver], !promised.isEmpty else { return false }
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("dropped-" + UUID().uuidString)
    try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    for one in promised {
      one.receivePromisedFiles(atDestination: folder, options: [:], operationQueue: waiting) { [channel] url, error in
        guard error == nil else { return }
        DispatchQueue.main.async { channel?.invokeMethod("drop", arguments: [url.path]) }
      }
    }
    return true
  }

  /// What was made for an earlier drop is of no more use when the app starts.
  static func tidy() {
    let folder = FileManager.default.temporaryDirectory
    for name in (try? FileManager.default.contentsOfDirectory(atPath: folder.path)) ?? [] where name.hasPrefix("dropped-") { try? FileManager.default.removeItem(at: folder.appendingPathComponent(name)) }
  }
}

/// The ground of the window, which also takes files. The Flutter view on top does not ask for them.
final class DropView: NSVisualEffectView {
  override init(frame: NSRect) {
    super.init(frame: frame)
    registerForDraggedTypes([.fileURL] + NSFilePromiseReceiver.readableDraggedTypes.map { NSPasteboard.PasteboardType($0) })
  }

  required init?(coder: NSCoder) { fatalError("not in a nib") }

  override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
    // Not what comes from this window itself.
    guard FileBridge.shared.accepts, sender.draggingSource == nil, window?.attachedSheet == nil else { return [] }
    FileBridge.shared.hover(true)
    return .copy
  }

  override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation { FileBridge.shared.accepts && sender.draggingSource == nil ? .copy : [] }
  override func draggingExited(_ sender: NSDraggingInfo?) { FileBridge.shared.hover(false) }
  override func draggingEnded(_ sender: NSDraggingInfo) { FileBridge.shared.hover(false) }
  override func performDragOperation(_ sender: NSDraggingInfo) -> Bool { FileBridge.shared.take(sender.draggingPasteboard) }
}
