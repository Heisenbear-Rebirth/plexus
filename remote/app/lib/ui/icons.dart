import 'dart:math' as math;

import 'package:flutter/material.dart';

/// The panel's own icons, drawn from their path data.
enum PanelIcon {
  arrowUp('M8 13.375L8 3M4 7L8 3L12 7'),
  stop('M3.625 6.82L3.625 9.18C3.625 10.3 3.625 10.86 3.843 11.28C4.035 11.66 4.341 11.97 4.717 12.16C5.145 12.38 5.705 12.38 6.825 12.38L9.175 12.38C10.295 12.38 10.855 12.38 11.283 12.16C11.659 11.97 11.965 11.66 12.157 11.28C12.375 10.86 12.375 10.3 12.375 9.18L12.375 6.83C12.375 5.7 12.375 5.14 12.157 4.72C11.965 4.34 11.659 4.03 11.283 3.84C10.855 3.62 10.295 3.62 9.175 3.62L6.825 3.62C5.705 3.62 5.145 3.62 4.717 3.84C4.341 4.03 4.035 4.34 3.843 4.72C3.625 5.14 3.625 5.7 3.625 6.82Z', filled: true),
  trash('M2.625 4.62L13.375 4.62M3.625 4.62L4.404 12.22C4.482 12.98 4.521 13.36 4.695 13.65C4.847 13.9 5.072 14.11 5.339 14.23C5.643 14.38 6.026 14.38 6.791 14.38L9.209 14.38C9.974 14.38 10.357 14.38 10.661 14.23C10.928 14.11 11.153 13.9 11.305 13.65C11.479 13.36 11.518 12.98 11.596 12.22L12.375 4.62M5.625 4.62L6.148 2.53C6.229 2.21 6.27 2.05 6.36 1.93C6.44 1.82 6.547 1.74 6.67 1.68C6.809 1.62 6.977 1.62 7.312 1.62L8.688 1.62C9.023 1.62 9.191 1.62 9.33 1.68C9.453 1.74 9.56 1.82 9.64 1.93C9.73 2.05 9.771 2.21 9.852 2.53L10.375 4.62'),
  edit('M5.915 12.52L3.825 13.18C3.352 13.33 3.115 13.4 2.956 13.35C2.817 13.3 2.708 13.19 2.657 13.05C2.599 12.89 2.673 12.65 2.821 12.18L3.476 10.09C3.541 9.88 3.574 9.77 3.621 9.68C3.663 9.59 3.713 9.51 3.771 9.43C3.836 9.34 3.914 9.26 4.07 9.11L9.768 3.41C10.094 3.09 10.256 2.93 10.425 2.83C10.891 2.56 11.466 2.56 11.931 2.83C12.1 2.93 12.263 3.09 12.588 3.41C12.914 3.74 13.077 3.9 13.175 4.07C13.446 4.54 13.446 5.11 13.175 5.58C13.077 5.75 12.914 5.91 12.588 6.24L6.889 11.93C6.735 12.08 6.657 12.16 6.571 12.23C6.494 12.28 6.412 12.33 6.325 12.38C6.228 12.42 6.124 12.46 5.915 12.52Z'),
  copy('M8.775 2.625L4.225 2.625C3.665 2.625 3.385 2.625 3.171 2.734C2.983 2.83 2.83 2.983 2.734 3.171C2.625 3.385 2.625 3.665 2.625 4.225L2.625 8.775C2.625 9.335 2.625 9.615 2.734 9.829C2.83 10.017 2.983 10.17 3.171 10.266C3.385 10.375 3.665 10.375 4.225 10.375L8.775 10.375C9.335 10.375 9.615 10.375 9.829 10.266C10.017 10.17 10.17 10.017 10.266 9.829C10.375 9.615 10.375 9.335 10.375 8.775L10.375 4.225C10.375 3.665 10.375 3.385 10.266 3.171C10.17 2.983 10.017 2.83 9.829 2.734C9.615 2.625 9.335 2.625 8.775 2.625ZM10.375 5.625L11.775 5.625C12.335 5.625 12.615 5.625 12.829 5.734C13.017 5.83 13.17 5.983 13.266 6.171C13.375 6.385 13.375 6.665 13.375 7.225L13.375 11.775C13.375 12.335 13.375 12.615 13.266 12.829C13.17 13.017 13.017 13.17 12.829 13.266C12.615 13.375 12.335 13.375 11.775 13.375L7.225 13.375C6.665 13.375 6.385 13.375 6.171 13.266C5.983 13.17 5.83 13.017 5.734 12.829C5.625 12.615 5.625 12.335 5.625 11.775L5.625 10.375'),
  check('M2.625 8L6.75 12.375L13.375 3.625'),
  caretRight('M6 4L10 8L6 12'),
  caretDown('M4 6L8 10L12 6'),
  close('M3.625 3.62L12.375 12.38M12.375 3.62L3.625 12.38'),
  clock('O8 8 6.375M8 4.625L8 8L10 9.25'),
  hand('M16.375 10.35L16.375 7.406C16.375 6.75 15.843 6.218 15.188 6.218C14.532 6.218 14 6.75 14 7.406L14 10.5L14 5.677C14 5.021 13.468 4.489 12.813 4.489C12.157 4.489 11.625 5.021 11.625 5.677L11.625 9.75L11.625 4.813C11.625 4.157 11.093 3.625 10.438 3.625C9.782 3.625 9.25 4.157 9.25 4.813L9.25 9.75L9.25 5.677C9.25 5.021 8.718 4.489 8.063 4.489C7.407 4.489 6.875 5.021 6.875 5.677L6.875 10.7C5.65 8.8 3.29 8.98 3.66 10.28C4.8 14.6 7.3 17.375 10.625 17.375C13.9 17.375 16.375 14.6 16.375 11.2L16.375 8.33', origin: 2),
  code('M6.5 6.5L3 10L6.5 13.5M13.5 6.5L17 10L13.5 13.5M9 16.375L11 3.625', origin: 1, grid: 18),
  scroll('M14.375 12.62L14.375 5.22C14.375 4.66 14.375 4.38 14.266 4.17C14.17 3.98 14.017 3.83 13.829 3.73C13.615 3.62 13.335 3.62 12.775 3.62L6.225 3.62C5.665 3.62 5.385 3.62 5.171 3.73C4.983 3.83 4.83 3.98 4.734 4.17C4.625 4.38 4.625 4.66 4.625 5.23L4.625 13.18C4.625 14.3 4.625 14.86 4.843 15.28C5.035 15.66 5.341 15.97 5.717 16.16C6.145 16.38 6.705 16.38 7.825 16.38L14.125 16.38C14.824 16.38 15.173 16.38 15.449 16.26C15.817 16.11 16.109 15.82 16.261 15.45C16.375 15.17 16.375 14.82 16.375 14.12C16.375 13.66 16.375 13.43 16.299 13.24C16.197 13 16 12.8 15.758 12.7C15.574 12.62 15.341 12.62 14.875 12.62L9.312 12.62C8.795 12.62 8.375 13.04 8.375 13.56L8.375 14.88C8.375 15.7 7.703 16.38 6.875 16.38M7.5 6.88L10.5 6.88M7.5 9.38L8.813 9.38', origin: 2),
  automatic('O8 8 6.375M5.5 10.625L8 4.875L10.5 10.625M6.375 8.875L9.625 8.875'),
  shieldSlash('M5.9 3.05c.75-.25 1.45-.6 2.1-1.05 1.4 1 3 1.5 5 1.6v4.1c0 .9-.18 1.72-.52 2.47M10.95 12.2C10.13 12.95 9.13 13.56 8 14c-3-1.1-5-3.3-5-6.3V4.3M2.25 2.25l11.5 11.5'),
  prohibit('O8 8 6.377M3.492 3.49L12.508 12.51'),
  slash('M10.675 2.125L5.325 2.125C4.205 2.125 3.645 2.125 3.217 2.343C2.841 2.535 2.535 2.841 2.343 3.217C2.125 3.645 2.125 4.205 2.125 5.325L2.125 10.675C2.125 11.795 2.125 12.355 2.343 12.783C2.535 13.159 2.841 13.465 3.217 13.657C3.645 13.875 4.205 13.875 5.325 13.875L10.675 13.875C11.795 13.875 12.355 13.875 12.783 13.657C13.159 13.465 13.465 13.159 13.657 12.783C13.875 12.355 13.875 11.795 13.875 10.675L13.875 5.325C13.875 4.205 13.875 3.645 13.657 3.217C13.465 2.841 13.159 2.535 12.783 2.343C12.355 2.125 11.795 2.125 10.675 2.125ZM9.875 5.375L6.125 10.625'),
  warning('M13.196 9.45L10.163 4.65C9.445 3.52 9.086 2.95 8.627 2.75C8.226 2.58 7.773 2.58 7.373 2.75C6.914 2.95 6.555 3.52 5.836 4.65L2.804 9.45C2 10.73 1.588 11.37 1.629 11.9C1.664 12.36 1.897 12.78 2.268 13.06C2.694 13.37 3.451 13.37 4.967 13.37L11.033 13.37C12.549 13.37 13.306 13.37 13.732 13.06C14.103 12.78 14.336 12.36 14.371 11.9C14.412 11.37 14 10.73 13.196 9.45ZM8 6.13L8 7.88O8 10.5 .375'),
  info('O8 8 6.376O8 5 .375M8 7.88L8 11.12');

  const PanelIcon(this.data, {this.filled = false, this.origin = 0, this.grid = 16});
  final String data;
  final bool filled;
  final double origin, grid;
}

class PanelGlyph extends StatelessWidget {
  const PanelGlyph(this.icon, {super.key, this.size = 18, this.color, this.stroke = 1.25});
  final PanelIcon icon;
  final double size, stroke;
  final Color? color;
  @override
  Widget build(BuildContext context) => CustomPaint(size: Size.square(size), painter: _GlyphPainter(icon, color ?? IconTheme.of(context).color ?? Colors.grey, stroke));
}

class _GlyphPainter extends CustomPainter {
  const _GlyphPainter(this.icon, this.color, this.stroke);
  final PanelIcon icon;
  final Color color;
  final double stroke;
  static final Map<PanelIcon, Path> _paths = {};

  @override
  void paint(Canvas canvas, Size size) {
    final scale = size.width / icon.grid;
    canvas..scale(scale)..translate(-icon.origin, -icon.origin);
    final paint = Paint()
      ..color = color
      ..style = icon.filled ? PaintingStyle.fill : PaintingStyle.stroke
      ..strokeWidth = stroke
      ..strokeCap = StrokeCap.round
      ..strokeJoin = StrokeJoin.round;
    canvas.drawPath(_paths.putIfAbsent(icon, () => parsePath(icon.data)), paint);
  }

  @override
  bool shouldRepaint(_GlyphPainter old) => old.icon != icon || old.color != color || old.stroke != stroke;
}

/// The part of SVG path syntax these icons use, plus `O cx cy r` for a circle.
Path parsePath(String data) {
  final path = Path(), tokens = RegExp(r'[A-Za-z]|-?(?:\d*\.\d+|\d+)').allMatches(data).map((m) => m[0]!).toList();
  var at = 0, command = '', x = 0.0, y = 0.0;
  double number() => double.parse(tokens[at++]);
  while (at < tokens.length) {
    if (RegExp('[A-Za-z]').hasMatch(tokens[at])) command = tokens[at++];
    final relative = command == command.toLowerCase(), dx = relative ? x : 0, dy = relative ? y : 0;
    switch (command.toUpperCase()) {
      case 'M':
        x = number() + dx; y = number() + dy;
        path.moveTo(x, y);
        command = relative ? 'l' : 'L';
      case 'L':
        x = number() + dx; y = number() + dy;
        path.lineTo(x, y);
      case 'H':
        x = number() + dx;
        path.lineTo(x, y);
      case 'V':
        y = number() + dy;
        path.lineTo(x, y);
      case 'C':
        final a = number() + dx, b = number() + dy, c = number() + dx, d = number() + dy;
        x = number() + dx; y = number() + dy;
        path.cubicTo(a, b, c, d, x, y);
      case 'O':
        path.addOval(Rect.fromCircle(center: Offset(number(), number()), radius: number()));
      case 'Z':
        path.close();
      default:
        throw FormatException('Unknown path command', command);
    }
  }
  return path;
}

/// The panel's context ring: an arc on a track, starting at twelve o'clock.
class ContextRing extends StatelessWidget {
  const ContextRing({super.key, required this.percent, required this.color, required this.track, this.size = 18});
  final double percent, size;
  final Color color, track;
  @override
  Widget build(BuildContext context) => CustomPaint(size: Size.square(size), painter: _RingPainter(percent, color, track));
}

/// A context ring that moves to a new value and takes on its colour on the way.
class LevelRing extends StatelessWidget {
  const LevelRing({super.key, required this.percent, required this.color, required this.track, this.size = 20, this.from, this.duration = const Duration(milliseconds: 500)});
  final double percent, size;
  final double? from;
  final Color color, track;
  final Duration duration;
  @override
  Widget build(BuildContext context) => TweenAnimationBuilder(
    tween: ColorTween(end: color),
    duration: duration,
    builder: (_, tint, _) => TweenAnimationBuilder(tween: Tween(begin: from, end: percent), duration: duration, curve: const Cubic(.23, 1, .32, 1), builder: (_, value, _) => ContextRing(percent: value, size: size, color: tint ?? color, track: track)),
  );
}

class _RingPainter extends CustomPainter {
  const _RingPainter(this.percent, this.color, this.track);
  final double percent;
  final Color color, track;
  @override
  void paint(Canvas canvas, Size size) {
    canvas.scale(size.width / 16);
    final paint = Paint()..style = PaintingStyle.stroke..strokeWidth = 1.75..strokeCap = StrokeCap.round;
    canvas.drawCircle(const Offset(8, 8), 6, paint..color = track);
    if (percent > 0) canvas.drawArc(Rect.fromCircle(center: const Offset(8, 8), radius: 6), -math.pi / 2, 2 * math.pi * percent.clamp(6, 100) / 100, false, paint..color = color);
  }

  @override
  bool shouldRepaint(_RingPainter old) => old.percent != percent || old.color != color || old.track != track;
}
