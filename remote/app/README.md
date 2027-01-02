# Plexus 手机和 Mac 应用

用 Flutter 编写，面向 Android 9 及以上和 macOS 13 及以上。下面的 `.kt` 文件属于 Android，`.swift` 文件属于 macOS。

- `lib/link/`：中继登录、端到端加密（Noise_IKpsk2，与电脑端 `src/remote/noise.mjs` 使用同一组公开测试向量核对）、配对和自动重连。
- `lib/session_model.dart`：一个会话的内容。电脑端只发送差异。
- `lib/ui/motion.dart`：动效。内容的出现、消失和高度变化都用弹簧，列表末尾在同一帧内跟随，所以新内容不会让已有内容跳动；系统关闭动画时只做淡入淡出。
- `lib/updates.dart`：应用自己的更新。从电脑上的 Plexus 分段下载，可以续传；安装由 `Updates.kt` 交给系统完成。
- `RingIcons.kt`：状态栏和岛里的圆环图标，最多三个并排。每种样子都是一个资源，由 `android/app/build.gradle.kts` 的 `drawRings` 在构建时画出；有的系统会把运行时现画的图标换成应用图标。
- `Island.kt`：展开的灵动岛。系统的岛只接受固定模板，会去掉文字的颜色，也放不进自己画的圆环，所以展开的部分由应用用悬浮窗画出，样式照 `public/island.css`，弹簧（`Spring.kt`）照 `public/spring.mjs`。没有展开时没有窗口。
- `Rings.kt`：圆环，与 `public/context-ring.mjs` 的尺寸和颜色相同。
- `Notices.kt`：通知。常驻的一条在通知栏里列出每个会话；系统会画岛或胶囊时，它让给系统的固定模板，列表另用一条。提醒由 `Island.kt` 弹出；不能弹出时发一条短暂的通知，让系统展开（岛只为新出现的内容展开，更新已有的不会）。
- `lib/ui/desk.dart`：Mac 窗口的布局。左边是列表，右边是页面；手机上从底部升起的面板，在 Mac 上从按钮旁弹出。`theme.dart` 的 `onMac` 决定用哪种样子，`pt` 和 `hit` 把手机的字号和按钮高度换算成 Mac 的。
- `MacBridge.swift`：Mac 的通知、程序坞数字、登录时启动、联网变化和窗口移动，与 Android 的 `PhoneBridge.kt` 用同一个通道。`MainFlutterWindow.swift` 是窗口，列表后面是系统的边栏材质；它还告诉 Flutter 窗口是否看得见（Flutter 自己看的是整个应用，菜单栏图标会让它以为窗口一直开着）。`MainMenu.swift` 是菜单栏。
- `Island.swift`、`IslandView.swift`：Mac 的灵动岛，样式照 `public/island.css`。收起时是系统的菜单栏项目，展开时从刘海弹出；收起的窗口正好与刘海一样大，看不见也挡不住别的东西。启动参数 `-notch 185x32` 在没有刘海的机器上假装有一个。
- `lib/draft.dart`：输入框与电脑同步（`src/message-box.mjs`）。正在写的永远优先，输入法组词时不替换；两边同时写时由电脑保留两段。
- `lib/transfers.dart`：文件的传送。一个接一个，断线后从停下的地方继续，传完核对整个内容。`lib/ui/files_page.dart` 是页面。
- `lib/file_bridge.dart`、`FileBridge.kt`、`FileBridge.swift`：与这台设备上的文件打交道，都不需要存储权限。Android 用系统的选择页和“下载”目录，没传完的文件其他应用看不到；Mac 用系统的拖放和存储面板，沙盒只开放用户拖来或选中的那些。
- `lib/ui/traffic_page.dart`：流量统计。由电脑计数（`src/remote/traffic.mjs`），数字和文字与电脑上的 `public/traffic-pane.mjs` 相同，两边的测试用同一组例子核对。
- `lib/ui/`：界面。会话内容按 VS Code 里 Claude Code 面板的新外观绘制；各工具显示什么文字由电脑端决定（`src/remote/present.mjs`），Claude Code 新增工具时一般不需要更新应用。

```
flutter test
flutter build apk --release --split-per-abi --target-platform android-arm64
```

构建后，在仓库根目录运行 `node scripts/pack-phone-app.mjs`，把它放进 `phone/`。电脑上的 Plexus 会把那里的版本提供给配对过的手机，桌面安装包也会带上它。每次发布都要提高 `pubspec.yaml` 里 `+` 后面的编号，手机只安装编号更大的版本。

发布版本用 `android/key.properties` 里指定的密钥签名，该文件和密钥都不进仓库；没有它时使用调试密钥，只能用于自己测试。

## Mac 应用

由 GitHub 构建，不需要自己有 Mac：把应用代码的改动推送到 `mac-app` 分支，或手动运行 [Mac app](../../.github/workflows/mac-app.yml) 流程后，产物里的 `Plexus-Mac-*.dmg` 就是安装文件。流程里没有密钥，应用用临时签名，所以没有苹果公证。应用只有 Apple 芯片的版本，开启沙盒和强化运行时，权限写在 `macos/Runner/Release.entitlements`。

同一个流程还会在构建机上使用它，五项并行，都用真实的中继和 `tool/demo-computer.mjs`（一台虚构的电脑）：

- `tool/mac-try.sh`：用鼠标和键盘走一遍登录、配对、发送、批准、设置、拼音输入、灵动岛、全屏、关窗和退出，确认它不抢焦点、不挡别的应用，并留下截图。
- `tool/mac-files.sh`：用鼠标把文件和文件夹从访达拖进窗口，再从窗口拖到访达，逐字节核对。
- `tool/mac-measure.sh`：在同一台机器上与上一个版本对比 CPU、内存和唤醒次数。
- `tool/mac-later.sh`：关窗很久以后提醒是否及时，以及升级时的钥匙串询问。

- `tool/mac-update.sh`：让应用从虚构的电脑下载并安装新版。没点“更新”时不下载，被改动过的和更旧的包都被拒绝，装好后只剩新版在运行，也没有留下临时文件。

### 应用自己的更新

`macos/Updater/main.swift` 是应用里的一个 XPC 服务，由 `tool/mac-package.sh` 编译并放进应用。应用在沙盒里，不能替换自己，所以由它来做，而且只做这一件事：

- 只有 Plexus 应用能启动它，别的程序连不上。
- 它只收一个已打开的文件和签名。要替换哪个应用、信任哪把公钥、应用标识是什么，都写在它自己里面。
- 依次核对 Ed25519 签名、应用内部的代码签名、应用标识，以及编号是否更大，再一步交换新旧两个应用。应用不属于当前用户或位置不可写时拒绝，不会要求管理员密码。

不用 Sparkle：应用没有开发者签名，它的安装程序就分不清是谁在指挥它（2026 年 12 月的 GHSA-x8vx-9cjg-vr2f 和 GHSA-rw5q-p75w-q253）。

发布时从流程的产物里取 `Plexus-Mac-<版本>.zip`，在仓库根目录运行 `node scripts/pack-phone-app.mjs --mac <所在目录>`。它用 `.plexus/mac-key/update-key.pem` 签名，写进 `phone/`，配对过的 Mac 就会提示有新版本。私钥只留在本机，不进仓库，也不交给 GitHub；丢了它，已安装的应用就只能手动更新。

本机也可以预览 Mac 的样子：`flutter test test/desk_test.dart`，设置 `PLEXUS_SHOTS` 后会生成图片。图标由 `npx electron scripts/make-icons.mjs mac`（在 `desktop/` 里运行）从 `public/logo.svg` 生成。

## 测试

`test/fixtures/session-view.json` 由电脑端代码生成，用来保证两边的格式一致。
设置环境变量 `PLEXUS_SHOTS=<目录>` 后运行 `flutter test`，会把各页面渲染成图片。
