import Cocoa
import SwiftUI

/// The island, looking and moving as on the computer (public/island.css), in
/// the places macOS has for such things. Closed it is an item in the menu bar,
/// which the system arranges and the user can move or take away. Open it hangs
/// from the notch, for news and for the list of sessions. It looks at no other
/// app, never takes the keyboard, and is not there over apps that fill the
/// screen. At rest nothing moves and nothing runs.
final class Island: NSObject {
  static let shared = Island()
  private let prefs = UserDefaults.standard
  private let model = IslandModel()
  private var item: NSStatusItem?
  private var removal: NSKeyValueObservation?
  private var panel: IslandPanel?
  private var marker: NSWindow?
  private var timer: Timer?
  private var dwell: Timer?
  private var fitting: DispatchWorkItem?
  private var outside: Any?
  private var inside = false
  private var rings: [Ring] = []

  /// Where it hangs: the notch, or the middle of the menu bar on a display without one.
  private var place: NSRect = .zero

  /// News opens at the notch. Null on a Mac without one; there the system's notifications do it.
  var wanted: Bool? { Island.notch() == nil ? nil : prefs.object(forKey: "island") as? Bool ?? true }
  var listed: Bool { prefs.object(forKey: "menubar") as? Bool ?? true }

  private override init() {
    super.init()
    model.open = { [weak self] session in
      self?.close()
      MacBridge.shared.enter(session)
    }
    NotificationCenter.default.addObserver(forName: NSApplication.didChangeScreenParametersNotification, object: nil, queue: .main) { [weak self] _ in
      self?.leave()
      self?.settle()
    }
    NSWorkspace.shared.notificationCenter.addObserver(forName: NSWorkspace.activeSpaceDidChangeNotification, object: nil, queue: .main) { [weak self] _ in
      guard let self else { return }
      if let notch = Island.notch(), !self.free(notch) { self.leave() }
      self.settle()
    }
  }

  func want(_ on: Bool) {
    prefs.set(on, forKey: "island")
    settle()
  }

  func list(_ on: Bool) {
    prefs.set(on, forKey: "menubar")
    settle()
  }

  /// What there is to show; nothing once notifications are off.
  func show(_ content: [String: Any]?) {
    model.rows = (content?["rows"] as? [[String: Any]] ?? []).map(Row.init)
    model.counts = content?["counts"] as? String ?? ""
    rings = (content?["rings"] as? [[String: Any]] ?? []).map(Ring.init)
    settle()
    if content == nil { item = nil }
  }

  /// One session's news for a few seconds. False if nobody would see it here.
  func alert(_ content: [String: Any]) -> Bool {
    // Not over an app that fills the screen; there a notification does it, as far as the user lets it.
    guard wanted == true, let notch = Island.notch(), !Island.locked, free(notch) else { return false }
    let kind = content["kind"] as? String ?? "done"
    if model.mode == .list { return true } // It is in the list.
    if kind == "message", model.mode == .alert, model.alert?.kind == "attention" { return true }
    let fresh = panel == nil
    hang(at: notch)
    guard let panel, fresh || panel.occlusionState.contains(.visible) else {
      leave()
      settle()
      return false
    }
    model.alert = News(content)
    go(.alert, bounce: true)
    stay(kind == "attention" ? 10 : kind == "message" ? 3.2 : 4.2)
    return true
  }

  func dismiss(_ address: String?) {
    if model.mode == .alert, address == nil || model.alert?.address == address { close() }
  }

  private func stay(_ seconds: TimeInterval) {
    timer?.invalidate()
    timer = Timer.scheduledTimer(withTimeInterval: seconds, repeats: false) { [weak self] _ in
      guard let self, !self.inside else { return }
      self.close()
    }
    timer?.tolerance = 0.3
  }

  private static var locked: Bool { (CGSessionCopyCurrentDictionary() as? [String: Any])?["CGSSessionScreenIsLocked"] as? Bool ?? false }

  /// The notch of the built-in display. The preference `notch`, such as 185x32, makes one up for trying.
  private static func notch() -> NSRect? {
    if let made = UserDefaults.standard.string(forKey: "notch")?.split(separator: "x").compactMap({ Double($0) }), made.count == 2, let screen = NSScreen.screens.first {
      return NSRect(x: screen.frame.midX - made[0] / 2, y: screen.frame.maxY - made[1], width: made[0], height: made[1])
    }
    for screen in NSScreen.screens where screen.safeAreaInsets.top > 0 {
      guard let left = screen.auxiliaryTopLeftArea, let right = screen.auxiliaryTopRightArea else { continue }
      let height = screen.safeAreaInsets.top
      return NSRect(x: screen.frame.minX + left.width, y: screen.frame.maxY - height, width: screen.frame.width - left.width - right.width, height: height)
    }
    return nil
  }

  /// Whether no app fills the screen. macOS shows a panel that takes no focus
  /// over such an app too, but not a plain window, so an empty one tells.
  private func free(_ notch: NSRect) -> Bool {
    let plain = marker ?? NSWindow(contentRect: .zero, styleMask: .borderless, backing: .buffered, defer: false)
    if marker == nil {
      plain.isReleasedWhenClosed = false
      plain.level = .statusBar
      plain.collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
      plain.backgroundColor = .clear
      plain.isOpaque = false
      plain.ignoresMouseEvents = true
      plain.isExcludedFromWindowsMenu = true
      marker = plain
    }
    let spot = NSRect(x: notch.midX, y: notch.midY, width: 1, height: 1)
    if plain.frame != spot {
      plain.setFrame(spot, display: false)
      plain.orderFrontRegardless()
    }
    return plain.isOnActiveSpace
  }

  // ——— Closed ———

  private func settle() {
    if listed, !model.rows.isEmpty {
      if item == nil {
        let next = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        next.autosaveName = "sessions"
        next.behavior = .removalAllowed
        next.isVisible = true
        next.button?.target = self
        next.button?.action = #selector(pressed)
        next.button?.sendAction(on: .leftMouseDown)
        // Dragged out of the menu bar, it stays away until the settings bring it back.
        removal = next.observe(\.isVisible, options: [.new]) { [weak self] _, change in
          if change.newValue == false { DispatchQueue.main.async { self?.list(false) } }
        }
        item = next
      }
      item?.button?.image = Ring.picture(rings)
      item?.button?.toolTip = model.counts.isEmpty ? "Plexus" : "Plexus：" + model.counts
      item?.button?.setAccessibilityLabel("Plexus，" + model.counts)
    } else {
      removal = nil
      item = nil
    }
    // Over the notch, where there is nothing to see or to press, the pointer can open the list.
    if wanted == true, !model.rows.isEmpty, let notch = Island.notch(), free(notch) {
      if model.mode == .closed, place != notch || panel == nil { hang(at: notch) }
    } else if model.mode == .closed {
      leave()
    } else if model.rows.isEmpty {
      close()
    }
    if wanted != true {
      marker?.orderOut(nil)
      marker = nil
    }
  }

  @objc private func pressed() {
    if model.mode == .list { return close() }
    guard let screen = item?.button?.window?.screen ?? NSScreen.main else { return }
    let bar = screen.frame.maxY - screen.visibleFrame.maxY, notch = Island.notch()
    hang(at: notch.map { screen.frame.contains(NSPoint(x: $0.midX, y: $0.midY)) } == true ? notch! : NSRect(x: screen.frame.midX - 90, y: screen.frame.maxY - bar, width: 180, height: bar))
    openList()
  }

  // ——— Open ———

  private func hang(at where_: NSRect) {
    if panel == nil {
      let next = IslandPanel(model)
      next.pointer = { [weak self] in self?.pointer($0) }
      next.pressed = { [weak self] in self?.openList() }
      panel = next
    }
    place = where_
    model.notch = place.size
    if model.mode == .closed { shrink() }
    panel?.orderFrontRegardless()
  }

  private func leave() {
    timer?.invalidate()
    dwell?.invalidate()
    fitting?.cancel()
    watch(false)
    panel?.orderOut(nil)
    panel = nil
    inside = false
    model.mode = .closed
  }

  /// The pointer rests on it: passing through the menu bar does not count.
  private func pointer(_ now: Bool) {
    guard inside != now else { return }
    inside = now
    dwell?.invalidate()
    if now, model.mode == .list { return }
    dwell = Timer.scheduledTimer(withTimeInterval: now ? 0.3 : 0.26, repeats: false) { [weak self] _ in
      guard let self, self.inside == now else { return }
      now ? self.openList() : self.close()
    }
  }

  private func openList() {
    guard !model.rows.isEmpty, model.mode != .list else { return }
    timer?.invalidate()
    go(.list)
    watch(true)
  }

  private func close() {
    timer?.invalidate()
    watch(false)
    go(.closed)
  }

  /// A click anywhere else closes the list. Only where it happens matters, and only while the list is open.
  private func watch(_ on: Bool) {
    if let outside { NSEvent.removeMonitor(outside) }
    outside = !on ? nil : NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .rightMouseDown]) { [weak self] _ in self?.close() }
  }

  private func go(_ mode: IslandModel.Mode, bounce: Bool = false) {
    guard let panel, model.mode != mode || mode == .alert else { return }
    fitting?.cancel()
    if mode != .closed {
      model.round += 1
      let size = model.size(mode), around = IslandModel.shade, width = size.width + 2 * (around + IslandModel.shoulder)
      panel.setFrame(NSRect(x: place.midX - width / 2, y: place.maxY - size.height - around, width: width, height: size.height + around), display: true)
    }
    panel.still(false)
    withAnimation(model.spring(bounce: bounce)) { model.mode = mode }
    panel.track()
    guard mode == .closed else { return }
    // Once the motion is over, the window is as small as the notch again, or gone.
    let work = DispatchWorkItem { [weak self] in
      guard let self, self.model.mode == .closed else { return }
      if self.wanted == true, self.place == Island.notch(), self.free(self.place), !self.model.rows.isEmpty { self.shrink() } else { self.leave() }
    }
    fitting = work
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.7, execute: work)
  }

  private func shrink() {
    panel?.still(true)
    panel?.setFrame(place, display: true)
    panel?.track()
  }
}

// ——— The window ———

final class IslandPanel: NSPanel {
  var pointer: (Bool) -> Void = { _ in }
  var pressed: () -> Void = {}
  private let content: IslandContent

  init(_ model: IslandModel) {
    content = IslandContent(model)
    super.init(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: false)
    level = NSWindow.Level(rawValue: NSWindow.Level.statusBar.rawValue + 1)
    collectionBehavior = [.canJoinAllSpaces, .stationary, .ignoresCycle]
    backgroundColor = .clear
    isOpaque = false
    hasShadow = false
    hidesOnDeactivate = false
    isMovable = false
    isExcludedFromWindowsMenu = true
    animationBehavior = .none
    contentView = content
    content.pointer = { [weak self] in self?.pointer($0) }
    content.pressed = { [weak self] in self?.pressed() }
  }

  override var canBecomeKey: Bool { false }
  override var canBecomeMain: Bool { false }
  // AppKit keeps windows below the menu bar otherwise.
  override func constrainFrameRect(_ frame: NSRect, to screen: NSScreen?) -> NSRect { frame }

  func track() { content.track() }
  func still(_ on: Bool) { content.still(on) }
}

/// Holds the drawing in the middle, so that a change of the window's size moves nothing.
final class IslandContent: NSView {
  var pointer: (Bool) -> Void = { _ in }
  var pressed: () -> Void = {}
  private let model: IslandModel
  private let drawing: FirstClick
  private var area: NSTrackingArea?

  init(_ model: IslandModel) {
    self.model = model
    drawing = FirstClick(rootView: IslandView(model: model))
    super.init(frame: .zero)
    addSubview(drawing)
  }

  required init?(coder: NSCoder) { fatalError("not in a nib") }

  override func layout() {
    super.layout()
    let full = IslandModel.full
    drawing.frame = NSRect(x: bounds.midX - full.width / 2, y: bounds.maxY - full.height, width: full.width, height: full.height)
  }

  /// Closed, with the motion over, nothing of it is drawn, so there is nothing
  /// in a picture of the screen. The system still tells that the pointer is there.
  func still(_ on: Bool) { drawing.alphaValue = on ? 0 : 1 }

  func track() {
    needsLayout = true
    if let area { removeTrackingArea(area) }
    let size = model.size(model.mode), shape = NSRect(x: bounds.midX - size.width / 2, y: bounds.maxY - size.height, width: size.width, height: size.height)
    let next = NSTrackingArea(rect: shape, options: [.mouseEnteredAndExited, .activeAlways], owner: self)
    addTrackingArea(next)
    area = next
    // The pointer may be in or out of the new shape without having moved.
    if let window { pointer(shape.contains(convert(window.mouseLocationOutsideOfEventStream, from: nil))) }
  }

  override func mouseEntered(with event: NSEvent) { pointer(true) }
  override func mouseExited(with event: NSEvent) { pointer(false) }
  override func mouseDown(with event: NSEvent) { if model.mode != .list { pressed() } }
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
  override func hitTest(_ point: NSPoint) -> NSView? { model.mode == .list ? super.hitTest(point) : frame.contains(point) ? self : nil }
}

/// Takes the click that reaches it while another app is in front.
final class FirstClick: NSHostingView<IslandView> {
  override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}
