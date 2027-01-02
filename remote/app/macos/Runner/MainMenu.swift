import Cocoa

/// The menu bar. The usual items go to whatever is in front; those of Plexus go to the Dart side.
enum MainMenu {
  static func make(for target: AppDelegate) -> NSMenu {
    func own(_ title: String, _ id: String, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
      let item = NSMenuItem(title: title, action: #selector(AppDelegate.choose(_:)), keyEquivalent: key)
      item.keyEquivalentModifierMask = modifiers
      item.identifier = NSUserInterfaceItemIdentifier(id)
      item.target = target
      return item
    }
    func usual(_ title: String, _ action: String, _ key: String = "", _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
      let item = NSMenuItem(title: title, action: NSSelectorFromString(action), keyEquivalent: key)
      item.keyEquivalentModifierMask = modifiers
      return item
    }
    func menu(_ title: String, _ items: [NSMenuItem]) -> NSMenu {
      let menu = NSMenu(title: title)
      items.forEach(menu.addItem)
      return menu
    }
    let line = { NSMenuItem.separator() }
    let up = String(UnicodeScalar(NSUpArrowFunctionKey)!), down = String(UnicodeScalar(NSDownArrowFunctionKey)!)

    let services = NSMenuItem(title: "服务", action: nil, keyEquivalent: "")
    services.submenu = NSMenu(title: "服务")
    NSApp.servicesMenu = services.submenu

    let help = NSMenuItem(title: "Plexus 项目主页", action: #selector(AppDelegate.help(_:)), keyEquivalent: "")
    help.target = target

    // ⌘= without the shift key does the same as ⌘+, as in the system's own apps.
    let plain = own("放大文字", "larger", "=")
    plain.isHidden = true
    plain.allowsKeyEquivalentWhenHidden = true

    let windows = menu("窗口", [
      usual("最小化", "performMiniaturize:", "m"), usual("缩放", "performZoom:"), usual("关闭", "performClose:", "w"),
      line(), usual("全部置于最前", "arrangeInFront:"),
    ])
    let helps = menu("帮助", [help])
    let all = [
      menu("Plexus", [
        usual("关于 Plexus", "orderFrontStandardAboutPanel:"), line(),
        own("设置…", "settings", ","), line(), services, line(),
        usual("隐藏 Plexus", "hide:", "h"), usual("隐藏其他", "hideOtherApplications:", "h", [.command, .option]), usual("全部显示", "unhideAllApplications:"), line(),
        usual("退出 Plexus", "terminate:", "q"),
      ]),
      menu("编辑", [
        usual("撤销", "undo:", "z"), usual("重做", "redo:", "z", [.command, .shift]), line(),
        usual("剪切", "cut:", "x"), usual("拷贝", "copy:", "c"), usual("粘贴", "paste:", "v"), usual("全选", "selectAll:", "a"),
      ]),
      menu("显示", [own("显示或隐藏边栏", "sidebar", "s", [.command, .control]), own("重新载入会话", "refresh", "r"), line(), own("放大文字", "larger", "+"), plain, own("缩小文字", "smaller", "-"), own("标准大小", "standard", "0"), line(), usual("进入或退出全屏幕", "toggleFullScreen:", "f", [.command, .control])]),
      menu("会话", [
        own("搜索会话", "search", "f"), line(),
        own("上一个会话", "previous", up, [.command, .option]), own("下一个会话", "next", down, [.command, .option]), line(),
        own("停止回复", "stop", "."),
      ]),
      windows,
      helps,
    ]
    NSApp.windowsMenu = windows
    NSApp.helpMenu = helps

    let bar = NSMenu()
    for submenu in all {
      let item = NSMenuItem(title: submenu.title, action: nil, keyEquivalent: "")
      item.submenu = submenu
      bar.addItem(item)
    }
    return bar
  }
}
