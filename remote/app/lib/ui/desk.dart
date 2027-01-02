import 'dart:async';
import 'dart:math' as math;

import 'package:flutter/gestures.dart' show kDoubleTapTimeout;
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../app_state.dart';
import '../phone.dart';
import 'icons.dart';
import 'theme.dart';
import 'widgets.dart';

/// What the app looks like in a window: the list on the left, on the system's
/// sidebar material, and a page next to it.
class DeskShell extends StatefulWidget {
  const DeskShell({super.key, required this.app, required this.sidebar, required this.onCommand});
  final AppState app;
  final Widget sidebar;

  /// An item of the menu bar that is about the list.
  final ValueChanged<String> onCommand;

  /// As high as the window's own buttons expect it (MainFlutterWindow.swift).
  static const double bar = 52;

  /// The shell on screen, for what opens a page from elsewhere. While one takes
  /// the place of another there are two for a moment; the newest counts.
  static final List<DeskShellState> _all = [];
  static DeskShellState? get current => _all.lastOrNull;
  @override
  State<DeskShell> createState() => DeskShellState();
}

class DeskShellState extends State<DeskShell> {
  final GlobalKey<NavigatorState> _pages = GlobalKey();
  late final StreamSubscription<String> _commands;
  bool _hidden = false;

  /// How wide the list is; null while it has not been dragged since the start.
  double? _drag;
  double get _width => (_drag ?? widget.app.sidebar).clamp(240, 400);

  @override
  void initState() {
    super.initState();
    DeskShell._all.add(this);
    _commands = widget.app.commands.listen((command) => command == 'sidebar' ? setState(() => _hidden = !_hidden) : widget.onCommand(command));
  }

  @override
  void dispose() {
    DeskShell._all.remove(this);
    unawaited(_commands.cancel());
    super.dispose();
  }

  Future<T?> open<T>(Widget page, {bool top = false, bool above = false}) {
    final pages = _pages.currentState!;
    if (above) pages.popUntil((route) => route.isFirst);
    // What is chosen in the list is simply there. It happens too often to be a journey.
    if (top) return pages.pushAndRemoveUntil(PageRouteBuilder<T>(transitionDuration: Duration.zero, reverseTransitionDuration: Duration.zero, pageBuilder: (_, _, _) => page), (_) => false);
    return pages.push(PageRouteBuilder<T>(
      transitionDuration: const Duration(milliseconds: 180),
      reverseTransitionDuration: const Duration(milliseconds: 140),
      pageBuilder: (_, _, _) => page,
      transitionsBuilder: (context, animation, _, child) {
        final t = CurvedAnimation(parent: animation, curve: easeOut, reverseCurve: easeOut.flipped);
        return FadeTransition(opacity: t, child: MediaQuery.disableAnimationsOf(context) ? child : SlideTransition(position: Tween(begin: const Offset(.02, 0), end: Offset.zero).animate(t), child: child));
      },
    ));
  }

  /// To the chosen session, from whatever lies over it.
  void back() => _pages.currentState?.popUntil((route) => route.isFirst);

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Material(
      type: MaterialType.transparency,
      child: ListenableBuilder(
        listenable: widget.app,
        builder: (context, _) => Stack(children: [
          Row(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            if (!_hidden) SizedBox(width: _width, child: Flat(child: widget.sidebar)),
            Expanded(
              child: DecoratedBox(
                decoration: BoxDecoration(color: c.ground, border: _hidden ? null : Border(left: BorderSide(color: c.hairline))),
                // The window's own buttons are above the page while the list is away.
                child: PageInset(inset: _hidden && !widget.app.fullscreen ? 88 : gutter, child: ClipRect(child: Navigator(key: _pages, onGenerateInitialRoutes: (_, _) => [PageRouteBuilder<void>(pageBuilder: (_, _, _) => const _Nothing())]))),
              ),
            ),
          ]),
          if (!_hidden)
            Positioned(
              left: _width - 4,
              width: 8,
              top: 0,
              bottom: 0,
              child: MouseRegion(
                cursor: SystemMouseCursors.resizeLeftRight,
                child: GestureDetector(
                  behavior: HitTestBehavior.translucent,
                  onHorizontalDragUpdate: (d) => setState(() => _drag = (_drag ?? _width) + d.delta.dx),
                  onHorizontalDragEnd: (_) => unawaited(widget.app.setSidebar(_width)),
                ),
              ),
            ),
        ]),
      ),
    );
  }
}

/// Before a session is chosen.
class _Nothing extends StatelessWidget {
  const _Nothing();
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context);
    return Scaffold(appBar: const PageBar(title: SizedBox()), body: Padding(padding: const EdgeInsets.only(bottom: DeskShell.bar), child: Center(child: Text('在左边选择一个会话', style: c.body.copyWith(color: c.quiet)))));
  }
}

/// Opens a page: over this one on a phone, and next to the list on a Mac. There
/// `top` takes the place of everything before it, as a chosen session does, and
/// `above` lies over that session, so going back leads to it.
Future<T?> openPage<T>(BuildContext context, Widget page, {bool top = false, bool above = false}) {
  final shell = DeskShell.current;
  if (!onMac || shell == null) return Navigator.of(context).push(MaterialPageRoute<T>(builder: (_) => page));
  // What opened it, a popover for example, is done.
  Navigator.of(context, rootNavigator: true).popUntil((route) => route.isFirst);
  return shell.open(page, top: top, above: above);
}

/// Inside the list next to the page: rows without cards around them.
class Flat extends InheritedWidget {
  const Flat({super.key, required super.child});
  static bool of(BuildContext context) => context.getInheritedWidgetOfExactType<Flat>() != null;
  @override
  bool updateShouldNotify(Flat old) => false;
}

/// How far in a page's title starts.
class PageInset extends InheritedWidget {
  const PageInset({super.key, required this.inset, required super.child});
  final double inset;
  static double of(BuildContext context) => context.dependOnInheritedWidgetOfExactType<PageInset>()?.inset ?? 88;
  @override
  bool updateShouldNotify(PageInset old) => old.inset != inset;
}

/// The bar above a page. In a window it also is what the window is moved by.
class PageBar extends StatelessWidget implements PreferredSizeWidget {
  const PageBar({super.key, required this.title, this.actions = const [], this.spacing});
  final Widget title;
  final List<Widget> actions;
  final double? spacing;
  @override
  Size get preferredSize => Size.fromHeight(onMac ? DeskShell.bar : kToolbarHeight);

  @override
  Widget build(BuildContext context) {
    if (!onMac) return AppBar(title: title, titleSpacing: spacing, actions: actions);
    final back = ModalRoute.of(context)?.canPop ?? false, inset = PageInset.of(context);
    // The bar keeps its height, so its text grows only a little.
    return MediaQuery.withClampedTextScaling(maxScaleFactor: 1.15, child: SizedBox(
      height: DeskShell.bar,
      child: Stack(children: [
        const Positioned.fill(child: WindowHandle()),
        Positioned.fill(child: Row(children: [
          SizedBox(width: back ? inset - 8 : inset),
          if (back) Padding(padding: const EdgeInsets.only(right: 6), child: RotatedBox(quarterTurns: 2, child: GlyphButton(PanelIcon.caretRight, label: '返回', size: 15, extent: 28, onTap: () => Navigator.of(context).maybePop()))),
          Expanded(child: IgnorePointer(child: DefaultTextStyle(style: Theme.of(context).appBarTheme.titleTextStyle!, maxLines: 1, overflow: TextOverflow.ellipsis, child: title))),
          ...actions,
          const SizedBox(width: 10),
        ])),
      ]),
    ));
  }
}

/// Moves the window, and does on a double click what the user has chosen for title bars.
class WindowHandle extends StatefulWidget {
  const WindowHandle({super.key});
  @override
  State<WindowHandle> createState() => _WindowHandleState();
}

class _WindowHandleState extends State<WindowHandle> {
  Duration? _last;
  Offset _at = Offset.zero;

  @override
  Widget build(BuildContext context) => Listener(
    onPointerDown: (event) {
      final again = _last != null && event.timeStamp - _last! < kDoubleTapTimeout && (event.position - _at).distance < 6;
      _last = again ? null : event.timeStamp;
      _at = event.position;
      if (again) unawaited(Phone.window('zoom'));
    },
    child: GestureDetector(behavior: HitTestBehavior.opaque, onPanStart: (_) => unawaited(Phone.window('drag'))),
  );
}

/// The space on both sides of a page that should not get wider than this.
double sideOf(double width, [double most = 680]) => onMac ? math.max(0, (width - most) / 2) : 0;

/// A page of rows, no wider than is good to read; it scrolls wherever the pointer is.
class PageList extends StatelessWidget {
  const PageList({super.key, required this.children, this.dismiss = ScrollViewKeyboardDismissBehavior.manual});
  final List<Widget> children;
  final ScrollViewKeyboardDismissBehavior dismiss;
  @override
  Widget build(BuildContext context) => LayoutBuilder(
    builder: (context, box) {
      final side = sideOf(box.maxWidth);
      return ListView(keyboardDismissBehavior: dismiss, padding: EdgeInsets.fromLTRB(side, 0, side, 32 + MediaQuery.paddingOf(context).bottom), children: children);
    },
  );
}

/// What a phone shows as a sheet: next to what was pressed, or in the middle if
/// that is not known. It grows out of where it belongs.
class PopoverRoute<T> extends PopupRoute<T> {
  PopoverRoute({required this.builder, required this.themes, this.anchor, this.width = 340});
  final WidgetBuilder builder;
  final CapturedThemes themes;
  final Rect? anchor;
  final double width;
  static const double _edge = 10;

  @override
  Color? get barrierColor => anchor == null ? const Color(0x40000000) : const Color(0x00000000);
  @override
  bool get barrierDismissible => true;
  @override
  String get barrierLabel => '关闭';
  @override
  Duration get transitionDuration => const Duration(milliseconds: 160);
  @override
  Duration get reverseTransitionDuration => const Duration(milliseconds: 100);

  @override
  Widget buildPage(BuildContext context, Animation<double> animation, Animation<double> _) {
    final c = PanelColors.of(context), size = MediaQuery.sizeOf(context), dark = Theme.of(context).brightness == Brightness.dark, at = anchor;
    final wide = math.min(width, size.width - 2 * _edge), left = at == null ? (size.width - wide) / 2 : (at.center.dx < size.width / 2 ? at.left - 6 : at.right + 6 - wide).clamp(_edge, size.width - wide - _edge).toDouble(), above = at != null && at.center.dy > size.height / 2;
    final surface = Container(
      clipBehavior: Clip.antiAlias,
      decoration: BoxDecoration(color: c.raised, borderRadius: BorderRadius.circular(12), border: Border.all(color: c.hairlineStrong, strokeAlign: BorderSide.strokeAlignOutside), boxShadow: [BoxShadow(color: Color(dark ? 0x80000000 : 0x2E000000), blurRadius: 32, offset: const Offset(0, 12))]),
      child: Material(type: MaterialType.transparency, child: Padding(padding: const EdgeInsets.only(top: 16), child: builder(context))),
    );
    final moved = ScaleTransition(
      scale: MediaQuery.disableAnimationsOf(context) ? const AlwaysStoppedAnimation(1) : Tween(begin: .96, end: 1.0).animate(CurvedAnimation(parent: animation, curve: easeOut)),
      alignment: at == null ? Alignment.center : Alignment((at.center.dx - left) / wide * 2 - 1, above ? 1 : -1),
      child: FadeTransition(opacity: CurvedAnimation(parent: animation, curve: easeOut), child: surface),
    );
    return themes.wrap(Stack(children: [
      if (at == null)
        Center(child: ConstrainedBox(constraints: BoxConstraints(maxWidth: wide, maxHeight: size.height * .8), child: moved))
      else
        Positioned(
          left: left,
          width: wide,
          top: above ? null : at.bottom + 6,
          bottom: above ? size.height - at.top + 6 : null,
          child: ConstrainedBox(constraints: BoxConstraints(maxHeight: math.max(160, (above ? at.top : size.height - at.bottom) - 6 - _edge)), child: moved),
        ),
    ]));
  }
}

/// Where something is in the window.
Rect? placeOf(BuildContext? context) {
  final box = context?.findRenderObject();
  return box is RenderBox && box.hasSize ? box.localToGlobal(Offset.zero) & box.size : null;
}

/// Return sends and Shift makes a new line, except while an input method is
/// still at work: then the key is the input method's.
KeyEventResult sendOnReturn(KeyEvent event, TextEditingController text, VoidCallback send) {
  final key = event.logicalKey, keys = HardwareKeyboard.instance;
  if (!onMac || key != LogicalKeyboardKey.enter && key != LogicalKeyboardKey.numpadEnter || keys.isShiftPressed || keys.isAltPressed) return KeyEventResult.ignored;
  if (text.value.composing.isValid && !text.value.composing.isCollapsed) return KeyEventResult.ignored;
  if (event is KeyDownEvent) send();
  return KeyEventResult.handled;
}
