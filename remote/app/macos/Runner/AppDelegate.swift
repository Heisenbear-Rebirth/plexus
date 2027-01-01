import Cocoa
import FlutterMacOS

@main
class AppDelegate: FlutterAppDelegate {
  override func applicationDidFinishLaunching(_ notification: Notification) {
    NSApp.mainMenu = MainMenu.make(for: self)
  }

  /// Closing the window leaves the app in the Dock, where it goes on telling what happens.
  override func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }

  override func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
    if !hasVisibleWindows { MacBridge.shared.show() }
    return true
  }

  /// Flutter first says no, asks the Dart side, and then quits by itself. That
  /// would stop the Mac from shutting down; there is nothing to ask here.
  override func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply { .terminateNow }

  override func applicationSupportsSecureRestorableState(_ app: NSApplication) -> Bool { true }

  /// What a menu item stands for is its identifier; the Dart side knows what to do.
  @objc func choose(_ item: NSMenuItem) {
    MacBridge.shared.show()
    MacBridge.shared.tell("menu", item.identifier?.rawValue)
  }

  @objc func help(_ item: NSMenuItem) { NSWorkspace.shared.open(MacBridge.project) }
}
