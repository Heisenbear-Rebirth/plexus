import Cocoa
import FlutterMacOS

/// One window without a title bar of its own: the list lies on the system's
/// sidebar material, and the Dart side draws everything else.
class MainFlutterWindow: NSWindow, NSWindowDelegate {
  /// As high as the bars that the Dart side draws (lib/ui/desk.dart).
  static let bar: CGFloat = 52

  private var messenger: FlutterBinaryMessenger?
  private var sight = ""

  override func awakeFromNib() {
    let flutter = FlutterViewController()
    messenger = flutter.engine.binaryMessenger
    flutter.backgroundColor = .clear
    contentViewController = PaneController(flutter)
    RegisterGeneratedPlugins(registry: flutter)
    MacBridge.shared.attach(flutter, window: self)
    FileBridge.shared.attach(flutter)

    title = "Plexus"
    titleVisibility = .hidden
    titlebarAppearsTransparent = true
    styleMask.insert(.fullSizeContentView)
    isOpaque = false
    backgroundColor = .clear
    isMovableByWindowBackground = false
    minSize = NSSize(width: 720, height: 480)
    setContentSize(NSSize(width: 1120, height: 760))
    center()
    setFrameAutosaveName("main")
    delegate = self
    initialFirstResponder = flutter.view
    placeLights()
    for name in [NSApplication.didBecomeActiveNotification, NSApplication.didResignActiveNotification] {
      NotificationCenter.default.addObserver(forName: name, object: nil, queue: nil) { [weak self] _ in self?.tellSight() }
    }

    super.awakeFromNib()
  }

  /// Closed, covered, minimized or hidden, the window is not in sight; then
  /// Flutter draws nothing and the Dart side lets the connection rest.
  private func tellSight() {
    let now = !(isVisible && occlusionState.contains(.visible)) ? "hidden" : NSApp.isActive ? "resumed" : "inactive"
    guard now != sight else { return }
    sight = now
    messenger?.send(onChannel: "flutter/lifecycle", message: Data("AppLifecycleState.\(now)".utf8))
  }

  func windowDidChangeOcclusionState(_ notification: Notification) { tellSight() }
  func windowWillClose(_ notification: Notification) { DispatchQueue.main.async { [weak self] in self?.tellSight() } }

  /// The three buttons stand in the middle of the bar, where the system's own apps have them.
  private func placeLights() {
    guard !styleMask.contains(.fullScreen), let close = standardWindowButton(.closeButton), let container = close.superview?.superview else { return }
    container.frame = NSRect(x: container.frame.minX, y: frame.height - Self.bar, width: container.frame.width, height: Self.bar)
    let buttons = [NSWindow.ButtonType.closeButton, .miniaturizeButton, .zoomButton].compactMap(standardWindowButton)
    let step = buttons.count > 1 ? buttons[1].frame.minX - buttons[0].frame.minX : 20
    for (index, button) in buttons.enumerated() {
      button.setFrameOrigin(NSPoint(x: 20 + CGFloat(index) * step, y: (Self.bar - button.frame.height) / 2))
    }
  }

  override func layoutIfNeeded() {
    super.layoutIfNeeded()
    placeLights()
  }

  func windowDidResize(_ notification: Notification) { placeLights() }
  func windowDidBecomeKey(_ notification: Notification) { placeLights() }
  func windowDidResignKey(_ notification: Notification) { placeLights() }
  func windowWillEnterFullScreen(_ notification: Notification) { MacBridge.shared.tell("fullscreen", true) }
  func windowWillExitFullScreen(_ notification: Notification) { MacBridge.shared.tell("fullscreen", false) }
  func windowDidExitFullScreen(_ notification: Notification) { placeLights() }
}

/// The Flutter view on top of the sidebar material. The Dart side leaves the list see-through.
final class PaneController: NSViewController {
  private let flutter: FlutterViewController

  init(_ flutter: FlutterViewController) {
    self.flutter = flutter
    super.init(nibName: nil, bundle: nil)
  }

  required init?(coder: NSCoder) { fatalError("not in a nib") }

  override func loadView() {
    let material = DropView()
    material.material = .sidebar
    material.blendingMode = .behindWindow
    material.state = .followsWindowActiveState
    view = material
    addChild(flutter)
    flutter.view.frame = material.bounds
    flutter.view.autoresizingMask = [.width, .height]
    material.addSubview(flutter.view)
  }
}
