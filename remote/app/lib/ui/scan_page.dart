import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:mobile_scanner/mobile_scanner.dart';

import '../link/pairing.dart';
import 'theme.dart';
import 'widgets.dart';

/// How a Mac gets the code, which has no camera at hand that could look at another screen.
const List<String> pairingSteps = ['在电脑上打开 Plexus 的“设置 → 远程控制”。', '打开开关，登录同一个服务器和账号。', '开始配对，点“复制配对码”，把它发到这台 Mac。'];

/// The code from the computer: read by the camera of a phone, pasted on a Mac.
Future<PairingCode?> askForCode(BuildContext context) async {
  Future<PairingCode?> scan() => Navigator.of(context, rootNavigator: true).push(MaterialPageRoute<PairingCode>(builder: (_) => const ScanPage()));
  if (!onMac) return scan();
  final answer = await showPanelSheet<Object>(context, width: 420, (_) => const _CodeSheet());
  return answer == 'scan' && context.mounted ? scan() : answer is PairingCode ? answer : null;
}

/// Reads the pairing code from the computer's screen, or from a pasted text.
class ScanPage extends StatefulWidget {
  const ScanPage({super.key});
  @override
  State<ScanPage> createState() => _ScanPageState();
}

class _ScanPageState extends State<ScanPage> {
  final MobileScannerController _camera = MobileScannerController(formats: const [BarcodeFormat.qrCode]);
  bool _done = false, _noCamera = false;
  String? _error;
  Timer? _clear;

  @override
  void dispose() {
    _clear?.cancel();
    unawaited(_camera.dispose());
    super.dispose();
  }

  void _use(String? text) {
    if (_done || text == null) return;
    final code = PairingCode.parse(text);
    if (code == null) {
      setState(() => _error = '这不是 Plexus 的配对码。');
      _clear?.cancel();
      _clear = Timer(const Duration(seconds: 3), () => setState(() => _error = null));
      return;
    }
    _done = true;
    HapticFeedback.mediumImpact();
    Navigator.of(context).pop(code);
  }

  @override
  Widget build(BuildContext context) {
    const ink = Color(0xFFFFFFFF);
    return Scaffold(
      backgroundColor: Colors.black,
      extendBodyBehindAppBar: true,
      appBar: AppBar(backgroundColor: Colors.transparent, foregroundColor: ink, leadingWidth: onMac ? 140 : null, leading: onMac ? const Padding(padding: EdgeInsets.only(left: 84), child: BackButton()) : null, systemOverlayStyle: SystemUiOverlayStyle.light),
      body: Stack(fit: StackFit.expand, children: [
        MobileScanner(controller: _camera, onDetect: (capture) => _use(capture.barcodes.firstOrNull?.rawValue), errorBuilder: (context, error) {
          if (!_noCamera) WidgetsBinding.instance.addPostFrameCallback((_) => mounted ? setState(() => _noCamera = true) : null);
          return const Center(child: Padding(padding: EdgeInsets.all(40), child: Text('无法使用相机。请在系统设置里允许 Plexus 使用相机，或粘贴配对码。', textAlign: TextAlign.center, style: TextStyle(color: ink, fontSize: 16, height: 1.5))));
        }),
        if (!_noCamera) const IgnorePointer(child: CustomPaint(painter: _FramePainter())),
        SafeArea(
          child: Padding(
            padding: const EdgeInsets.fromLTRB(32, 0, 32, 32),
            child: Column(mainAxisAlignment: MainAxisAlignment.end, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
              AnimatedSwitcher(duration: const Duration(milliseconds: 160), child: Text(_error ?? '在电脑的 Plexus 里打开“设置 → 远程控制”，点“配对新手机”，对准显示的二维码。', key: ValueKey(_error), textAlign: TextAlign.center, style: const TextStyle(color: ink, fontSize: 16, height: 1.5))),
              const SizedBox(height: 20),
              Pressable(
                radius: 14,
                onTap: () async => _use((await Clipboard.getData(Clipboard.kTextPlain))?.text ?? ''),
                child: Container(height: 50, alignment: Alignment.center, decoration: BoxDecoration(color: const Color(0x33FFFFFF), borderRadius: BorderRadius.circular(14)), child: const Text('粘贴配对码', style: TextStyle(color: ink, fontSize: 16, fontWeight: FontWeight.w600))),
              ),
            ]),
          ),
        ),
      ]),
    );
  }
}

class _FramePainter extends CustomPainter {
  const _FramePainter();
  @override
  void paint(Canvas canvas, Size size) {
    final side = size.shortestSide * .68, frame = RRect.fromRectAndRadius(Rect.fromCenter(center: Offset(size.width / 2, size.height * .42), width: side, height: side), const Radius.circular(28));
    canvas.drawPath(Path.combine(PathOperation.difference, Path()..addRect(Offset.zero & size), Path()..addRRect(frame)), Paint()..color = const Color(0x8A000000));
    final corner = side * .16, line = Paint()..style = PaintingStyle.stroke..color = const Color(0xFFFFFFFF)..strokeWidth = 4..strokeCap = StrokeCap.round;
    canvas.save();
    // Only the corners of the frame are drawn.
    final r = frame.outerRect.inflate(4);
    canvas.clipPath(Path()..addRect(Rect.fromLTWH(r.left, r.top, corner, corner))..addRect(Rect.fromLTWH(r.right - corner, r.top, corner, corner))..addRect(Rect.fromLTWH(r.left, r.bottom - corner, corner, corner))..addRect(Rect.fromLTWH(r.right - corner, r.bottom - corner, corner, corner)));
    canvas..drawRRect(frame, line)..restore();
  }

  @override
  bool shouldRepaint(_FramePainter old) => false;
}

class _CodeSheet extends StatefulWidget {
  const _CodeSheet();
  @override
  State<_CodeSheet> createState() => _CodeSheetState();
}

class _CodeSheetState extends State<_CodeSheet> {
  final TextEditingController _text = TextEditingController();
  String? _error;

  @override
  void dispose() {
    _text.dispose();
    super.dispose();
  }

  void _use(String text) {
    final code = PairingCode.parse(text);
    if (code != null) return Navigator.of(context).pop(code);
    setState(() => _error = text.trim().isEmpty ? null : '这不是 Plexus 的配对码。');
  }

  Future<void> _paste() async {
    final text = (await Clipboard.getData(Clipboard.kTextPlain))?.text ?? '';
    if (!mounted) return;
    _text.text = text;
    _use(text);
    if (text.trim().isEmpty) setState(() => _error = '剪贴板是空的。');
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Padding(
      padding: const EdgeInsets.fromLTRB(20, 4, 20, 18),
      child: Column(mainAxisSize: MainAxisSize.min, crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text('输入配对码', style: c.body.copyWith(fontSize: pt(19), height: 1.35, fontWeight: FontWeight.w600, color: c.strong)),
        const SizedBox(height: 4),
        Text('在电脑的“设置 → 远程控制”里开始配对，再复制配对码。它只能用一次，十分钟内有效。', style: c.body.copyWith(color: c.quiet)),
        const SizedBox(height: 14),
        TextField(controller: _text, autofocus: true, minLines: 4, maxLines: 4, autocorrect: false, enableSuggestions: false, onChanged: _use, style: c.code, decoration: const InputDecoration(hintText: 'plexus1:…', isDense: true, contentPadding: EdgeInsets.all(10))),
        if (_error != null) Padding(padding: const EdgeInsets.only(top: 8), child: Text(_error!, style: c.secondary.copyWith(color: c.errorText))),
        const SizedBox(height: 16),
        Row(children: [
          TextButton(onPressed: () => Navigator.of(context).pop('scan'), child: Text('用摄像头扫描', style: c.body.copyWith(color: c.plexus))),
          const Spacer(),
          OutlinedButton(onPressed: () => Navigator.of(context).pop(), child: const Text('取消')),
          const SizedBox(width: 10),
          FilledButton(style: FilledButton.styleFrom(backgroundColor: c.plexus, foregroundColor: c.onPlexus), onPressed: _paste, child: const Text('粘贴')),
        ]),
      ]),
    );
  }
}
