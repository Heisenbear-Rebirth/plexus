# Plexus 手机应用

用 Flutter 编写，目前面向 Android 9 及以上。

- `lib/link/`：中继登录、端到端加密（Noise_IKpsk2，与电脑端 `src/remote/noise.mjs` 使用同一组公开测试向量核对）、配对和自动重连。
- `lib/session_model.dart`：一个会话的内容。电脑端只发送差异。
- `lib/ui/motion.dart`：动效。内容的出现、消失和高度变化都用弹簧，列表末尾在同一帧内跟随，所以新内容不会让已有内容跳动；系统关闭动画时只做淡入淡出。
- `lib/ui/`：界面。会话内容按 VS Code 里 Claude Code 面板的新外观绘制；各工具显示什么文字由电脑端决定（`src/remote/present.mjs`），Claude Code 新增工具时一般不需要更新应用。

```
flutter test
flutter build apk --release --split-per-abi --target-platform android-arm64
```

发布版本用 `android/key.properties` 里指定的密钥签名，该文件和密钥都不进仓库；没有它时使用调试密钥，只能用于自己测试。

`test/fixtures/session-view.json` 由电脑端代码生成，用来保证两边的格式一致。
设置环境变量 `PLEXUS_SHOTS=<目录>` 后运行 `flutter test`，会把各页面渲染成图片。
