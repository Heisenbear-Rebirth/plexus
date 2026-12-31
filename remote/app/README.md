# Plexus 手机应用

用 Flutter 编写，目前面向 Android 9 及以上。

- `lib/link/`：中继登录、端到端加密（Noise_IKpsk2，与电脑端 `src/remote/noise.mjs` 使用同一组公开测试向量核对）、配对和自动重连。
- `lib/session_model.dart`：一个会话的内容。电脑端只发送差异。
- `lib/ui/motion.dart`：动效。内容的出现、消失和高度变化都用弹簧，列表末尾在同一帧内跟随，所以新内容不会让已有内容跳动；系统关闭动画时只做淡入淡出。
- `lib/updates.dart`：应用自己的更新。从电脑上的 Plexus 分段下载，可以续传；安装由 `Updates.kt` 交给系统完成。
- `RingIcons.kt`：状态栏和岛里的圆环图标，最多三个并排。每种样子都是一个资源，由 `android/app/build.gradle.kts` 的 `drawRings` 在构建时画出；有的系统会把运行时现画的图标换成应用图标。
- `Island.kt`：展开的灵动岛。系统的岛只接受固定模板，会去掉文字的颜色，也放不进自己画的圆环，所以展开的部分由应用用悬浮窗画出，样式照 `public/island.css`，弹簧（`Spring.kt`）照 `public/spring.mjs`。没有展开时没有窗口。
- `Rings.kt`：圆环，与 `public/context-ring.mjs` 的尺寸和颜色相同。
- `Notices.kt`：通知。常驻的一条在通知栏里列出每个会话；系统会画岛或胶囊时，它让给系统的固定模板，列表另用一条。提醒由 `Island.kt` 弹出；不能弹出时发一条短暂的通知，让系统展开（岛只为新出现的内容展开，更新已有的不会）。
- `lib/ui/`：界面。会话内容按 VS Code 里 Claude Code 面板的新外观绘制；各工具显示什么文字由电脑端决定（`src/remote/present.mjs`），Claude Code 新增工具时一般不需要更新应用。

```
flutter test
flutter build apk --release --split-per-abi --target-platform android-arm64
```

构建后，在仓库根目录运行 `node scripts/pack-phone-app.mjs`，把它放进 `phone/`。电脑上的 Plexus 会把那里的版本提供给配对过的手机，桌面安装包也会带上它。每次发布都要提高 `pubspec.yaml` 里 `+` 后面的编号，手机只安装编号更大的版本。

发布版本用 `android/key.properties` 里指定的密钥签名，该文件和密钥都不进仓库；没有它时使用调试密钥，只能用于自己测试。

`test/fixtures/session-view.json` 由电脑端代码生成，用来保证两边的格式一致。
设置环境变量 `PLEXUS_SHOTS=<目录>` 后运行 `flutter test`，会把各页面渲染成图片。
