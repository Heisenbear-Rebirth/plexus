import Cocoa
import FlutterMacOS

@main
class AppDelegate: FlutterAppDelegate {
  override func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.mainMenu = MainMenu.make(for: self)
    try? FileManager.default.removeItem(at: MacBridge.reopening)
    FileBridge.tidy()
  }

  /// Closing the window leaves the app in the Dock, where it goes on telling what happens.
  override func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  /// The icon in the Dock brings the window back. AppKit also counts the
  /// island's windows as visible ones, so its word is not asked for.
  override func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    MacBridge.shared.show()
    return false
  }

  /// Flutter first says no, asks the Dart side, and then quits by itself. That
  /// would stop the Mac from shutting down. There is nothing to ask here, and
  /// nothing unsaved: Info.plist also lets the system end the app without a word.
  override func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply { .terminateNow }

  override func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

  /// Flutter's engine would take the app for visible as long as any of its
  /// windows is, and the item in the menu bar always is. It hears from the
  /// main window instead (MainFlutterWindow.tellSight).
  override func addApplicationLifecycleDelegate(_ delegate: any FlutterAppLifecycleDelegate) {
    if !(delegate is FlutterEngine) { super.addApplicationLifecycleDelegate(delegate) }
  }

  /// What a menu item stands for is its identifier; the Dart side knows what to do.
  @objc func choose(_ item: NSMenuItem) {
    MacBridge.shared.show()
    MacBridge.shared.tell("menu", item.identifier?.rawValue)
  }

  @objc func help(_ item: NSMenuItem) { NSWorkspace.shared.open(MacBridge.project) }
}
