import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

/// Colours of the Claude Code panel's new look, as computed for VS Code's
/// default themes ("Dark 2026" and "Light 2026").
@immutable
class PanelColors extends ThemeExtension<PanelColors> {
  const PanelColors({
    required this.ground, required this.ink, required this.strong, required this.quiet, required this.raised, required this.well, required this.wellBorder,
    required this.hairline, required this.hairlineStrong, required this.divider, required this.rail, required this.fill, required this.fillControl, required this.fillHover,
    required this.controlBorder, required this.link, required this.brand, required this.accent, required this.success, required this.error, required this.errorText,
    required this.warning, required this.waiting, required this.button, required this.buttonText, required this.bubble, required this.inlineCode, required this.inlineCodeFill,
    required this.dotRest, required this.addedFill, required this.removedFill, required this.addedText, required this.removedText, required this.bypass, required this.failedPill,
    required this.neutralPill, required this.scrim, required this.plexus, required this.onPlexus,
  });

  final Color ground, ink, strong, quiet, raised, well, wellBorder, hairline, hairlineStrong, divider, rail, fill, fillControl, fillHover, controlBorder, link, brand, accent,
      success, error, errorText, warning, waiting, button, buttonText, bubble, inlineCode, inlineCodeFill, dotRest, addedFill, removedFill, addedText, removedText, bypass,
      failedPill, neutralPill, scrim, plexus, onPlexus;

  // Plexus's own colour is for its own pages and actions; Claude's orange is
  // for the conversation, as in the panel.
  static const Color sendFill = Color(0xFFC6613F);
  static const Color sendIcon = Color(0xFFFAF9F5);

  static const PanelColors dark = PanelColors(
    ground: Color(0xFF121314), ink: Color(0xFFBFBFBF), strong: Color(0xFFD6D6D6), quiet: Color(0xFF989899), raised: Color(0xFF1D1E1F), well: Color(0x0BFFFFFF), wellBorder: Color(0xFF323334),
    hairline: Color(0x1CBFBFBF), hairlineStrong: Color(0x30BFBFBF), divider: Color(0x24BFBFBF), rail: Color(0x1FBFBFBF), fill: Color(0x14BFBFBF), fillControl: Color(0x1ABFBFBF), fillHover: Color(0x24BFBFBF),
    controlBorder: Color(0xBF989899), link: Color(0xFF48A0C7), brand: Color(0xFFD97757), accent: Color(0xFF3D97BF), success: Color(0xFF5FB983), error: Color(0xFFF75C66), errorText: Color(0xFFFF7C80),
    warning: Color(0xFFE1C08D), waiting: Color(0xFF609DFF), button: Color(0xFF297AA0), buttonText: Color(0xFFFFFFFF), bubble: Color(0xFF232425), inlineCode: Color(0xFFC9C9C9), inlineCodeFill: Color(0x14BFBFBF),
    dotRest: Color(0xFF686869), addedFill: Color(0x2E42AD68), removedFill: Color(0x23F47067), addedText: Color(0xFF86C79C), removedText: Color(0xFFE09D9C), bypass: Color(0xFFF75C66),
    failedPill: Color(0x3DF75C66), neutralPill: Color(0x2BBFBFBF), scrim: Color(0x80000000), plexus: Color(0xFF2EC4B0), onPlexus: Color(0xFF062B26),
  );
  static const PanelColors light = PanelColors(
    ground: Color(0xFFFFFFFF), ink: Color(0xFF202020), strong: Color(0xFF171717), quiet: Color(0xFF606060), raised: Color(0xFFFFFFFF), well: Color(0x08000000), wellBorder: Color(0x1C202020),
    hairline: Color(0x1C202020), hairlineStrong: Color(0x30202020), divider: Color(0x24202020), rail: Color(0x1F202020), fill: Color(0x0F202020), fillControl: Color(0x12202020), fillHover: Color(0x1C202020),
    controlBorder: Color(0xBF606060), link: Color(0xFF0069CC), brand: Color(0xFFC6613F), accent: Color(0xFF0069CC), success: Color(0xFF2B9459), error: Color(0xFFAD0707), errorText: Color(0xFFAC0506),
    warning: Color(0xFFA87A00), waiting: Color(0xFF246BDD), button: Color(0xFF0069CC), buttonText: Color(0xFFFFFFFF), bubble: Color(0xFFEFEFEF), inlineCode: Color(0xFF1C1C1C), inlineCodeFill: Color(0x14202020),
    dotRest: Color(0xFF8D8D8D), addedFill: Color(0x2464C381), removedFill: Color(0x14FF0000), addedText: Color(0xFF007234), removedText: Color(0xFF980B0B), bypass: Color(0xFFAD002A),
    failedPill: Color(0x26AD0707), neutralPill: Color(0x26171717), scrim: Color(0x80000000), plexus: Color(0xFF0A8A7B), onPlexus: Color(0xFFFFFFFF),
  );

  /// On Plexus's own pages a state has the colour it has on the computer:
  /// orange needs the user, blue works, green is idle.
  Color get attention => ground == dark.ground ? const Color(0xFFFF9F43) : const Color(0xFFD97706);
  Color get working => waiting;

  /// How full a context is, by the thresholds of its session, as on the computer.
  Color level(String? name) => switch (name) {
    'warm' => ground == dark.ground ? const Color(0xFFFFD60A) : const Color(0xFFB7791F),
    'high' => ground == dark.ground ? const Color(0xFFFF5A4F) : const Color(0xFFD63B2F),
    _ => plexus,
  };

  static PanelColors of(BuildContext context) => Theme.of(context).extension<PanelColors>()!;

  @override
  PanelColors copyWith() => this;
  @override
  PanelColors lerp(PanelColors? other, double t) => t < .5 || other == null ? this : other;
}

/// A window with a pointer and a keyboard instead of a screen under a finger.
bool get onMac => defaultTargetPlatform == TargetPlatform.macOS;

/// What this app runs on, in a sentence.
String get device => onMac ? '这台 Mac' : '这台手机';

/// A text size. They are given for the phone; a Mac has the sizes of its own apps.
double pt(double phone) => !onMac ? phone : switch (phone) { >= 32 => 26, >= 22 => 18, >= 19 => 15, >= 17 => 14, _ => phone * 13 / 14.5 };

/// The height of something to press: a pointer needs less than a finger.
double hit(double phone) => onMac ? (phone * .66).roundToDouble() : phone;

/// The panel uses 13 px on a desktop screen; a phone is held closer but needs
/// a little more. All other sizes keep the panel's proportions.
double get chatSize => onMac ? 13 : 14.5;
double get secondarySize => chatSize * 12 / 13;
double get metaSize => chatSize * .85;
double get codeSize => chatSize * .87;
String get monoFont => onMac ? 'Menlo' : 'monospace';
const double gutter = 16;

ThemeData panelTheme(Brightness brightness) {
  final c = brightness == Brightness.dark ? PanelColors.dark : PanelColors.light;
  final scheme = ColorScheme.fromSeed(seedColor: c.brand, brightness: brightness).copyWith(surface: c.ground, onSurface: c.ink, primary: c.button, onPrimary: c.buttonText, error: c.error, outline: c.controlBorder);
  final plain = ThemeData(brightness: brightness, colorScheme: scheme, useMaterial3: true, visualDensity: VisualDensity.standard);
  // Without it, a Mac set to English would take Chinese characters from a Japanese font.
  final words = plain.textTheme.apply(fontFamilyFallback: const ['PingFang SC']);
  final base = onMac ? plain.copyWith(textTheme: words.copyWith(bodyLarge: words.bodyLarge!.copyWith(fontSize: chatSize, letterSpacing: 0), labelLarge: words.labelLarge!.copyWith(fontSize: chatSize, letterSpacing: 0))) : plain;
  OutlineInputBorder border(Color color) => OutlineInputBorder(borderRadius: BorderRadius.circular(onMac ? 8 : 10), borderSide: BorderSide(color: color));
  return base.copyWith(
    scaffoldBackgroundColor: c.ground,
    splashFactory: InkSparkle.splashFactory,
    textTheme: base.textTheme.apply(bodyColor: c.ink, displayColor: c.strong).copyWith(bodyMedium: base.textTheme.bodyMedium!.copyWith(fontSize: chatSize, height: 1.5, letterSpacing: 0, color: c.ink)),
    appBarTheme: AppBarTheme(backgroundColor: c.ground, surfaceTintColor: Colors.transparent, foregroundColor: c.strong, elevation: 0, scrolledUnderElevation: 0, titleTextStyle: base.textTheme.titleMedium!.copyWith(fontSize: pt(16), height: 1.35, letterSpacing: -.1, fontWeight: FontWeight.w600, color: c.strong)),
    bottomSheetTheme: BottomSheetThemeData(backgroundColor: c.raised, surfaceTintColor: Colors.transparent, modalBarrierColor: c.scrim, showDragHandle: true, dragHandleColor: c.controlBorder),
    dialogTheme: DialogThemeData(backgroundColor: c.raised, surfaceTintColor: Colors.transparent),
    snackBarTheme: SnackBarThemeData(behavior: SnackBarBehavior.floating, elevation: 3, backgroundColor: c.strong, contentTextStyle: base.textTheme.bodyMedium!.copyWith(fontSize: chatSize, color: c.ground), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(12))),
    switchTheme: SwitchThemeData(
      thumbColor: const WidgetStatePropertyAll(Colors.white),
      trackColor: WidgetStateProperty.resolveWith((states) => states.contains(WidgetState.selected) ? c.plexus : c.ink.withValues(alpha: .2)),
      trackOutlineColor: const WidgetStatePropertyAll(Colors.transparent),
      thumbIcon: const WidgetStatePropertyAll(Icon(null)), // Keeps the knob the same size in both states.
    ),
    dividerColor: c.hairline,
    inputDecorationTheme: InputDecorationTheme(isDense: onMac, contentPadding: onMac ? const EdgeInsets.symmetric(horizontal: 10, vertical: 9) : null, filled: true, fillColor: c.raised, border: border(c.hairlineStrong), enabledBorder: border(c.hairlineStrong), focusedBorder: border(c.plexus), hintStyle: TextStyle(color: c.quiet, letterSpacing: 0), labelStyle: TextStyle(color: c.quiet, letterSpacing: 0)),
    filledButtonTheme: FilledButtonThemeData(style: FilledButton.styleFrom(minimumSize: Size(64, hit(46)), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(onMac ? 8 : 10)))),
    outlinedButtonTheme: OutlinedButtonThemeData(style: OutlinedButton.styleFrom(minimumSize: Size(64, hit(46)), foregroundColor: c.ink, side: BorderSide(color: c.hairlineStrong), shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10)))),
    textButtonTheme: onMac ? TextButtonThemeData(style: TextButton.styleFrom(minimumSize: const Size(0, 28), padding: const EdgeInsets.symmetric(horizontal: 8))) : null,
    extensions: [c],
  );
}

extension PanelText on PanelColors {
  TextStyle get body => TextStyle(fontSize: chatSize, height: 1.5, letterSpacing: 0, color: ink);
  TextStyle get secondary => TextStyle(fontSize: secondarySize, height: 1.5, color: quiet, fontFeatures: const [FontFeature.tabularFigures()]);
  TextStyle get meta => TextStyle(fontSize: metaSize, height: 1.45, color: quiet, fontFeatures: const [FontFeature.tabularFigures()]);
  TextStyle get code => TextStyle(fontSize: codeSize, height: 1.5, color: ink, fontFamily: monoFont);
}

/// The sizes that can be chosen, next to the usual one.
const List<double> textSizes = [.85, .92, 1, 1.1, 1.2, 1.35, 1.5];

String textSizeName(double size) => size == 1 ? '标准' : '${(size * 100).round()}%';

/// The system's own text size, and on top of it the one that was chosen here.
@immutable
class ChosenScaler extends TextScaler {
  const ChosenScaler(this.system, this.size);
  final TextScaler system;
  final double size;
  @override
  double scale(double fontSize) => system.scale(fontSize) * size;
  @override
  double get textScaleFactor => scale(14) / 14;
  @override
  bool operator ==(Object other) => other is ChosenScaler && other.system == system && other.size == size;
  @override
  int get hashCode => Object.hash(system, size);
}
