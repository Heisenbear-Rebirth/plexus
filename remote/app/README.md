# Plexus 手机应用

用 Flutter 编写，目前面向 Android 9 及以上。

- `lib/link/`：中继登录、端到端加密（Noise_IKpsk2，与电脑端 `src/remote/noise.mjs` 使用同一组公开测试向量核对）、配对和自动重连。
- `lib/session_model.dart`：一个会话的内容。电脑端只发送差异。
- `lib/ui/motion.dart`：动效。内容的出现、消失和高度变化都用弹簧，列表末尾在同一帧内跟随，所以新内容不会让已有内容跳动；系统关闭动画时只做淡入淡出。
- `lib/updates.dart`：应用自己的更新。从电脑上的 Plexus 分段下载，可以续传；安装由 `Updates.kt` 交给系统完成。
- `tool/ring_icons.py`：生成状态栏里的状态圈图标（外圈是上下文用量，中间表示工作中或需要你）。
- `lib/ui/`：界面。会话内容按 VS Code 里 Claude Code 面板的新外观绘制；各工具显示什么文字由电脑端决定（`src/remote/present.mjs`），Claude Code 新增工具时一般不需要更新应用。

```
flutter test
flutter build apk --release --split-per-abi --target-platform android-arm64
```

构建后，在仓库根目录运行 `node scripts/pack-phone-app.mjs`，把它放进 `phone/`。电脑上的 Plexus 会把那里的版本提供给配对过的手机，桌面安装包也会带上它。每次发布都要提高 `pubspec.yaml` 里 `+` 后面的编号，手机只安装编号更大的版本。

发布版本用 `android/key.properties` 里指定的密钥签名，该文件和密钥都不进仓库；没有它时使用调试密钥，只能用于自己测试。

`test/fixtures/session-view.json` 由电脑端代码生成，用来保证两边的格式一致。
设置环境变量 `PLEXUS_SHOTS=<目录>` 后运行 `flutter test`，会把各页面渲染成图片。
