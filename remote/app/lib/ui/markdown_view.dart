import 'dart:async';

import 'package:flutter/gestures.dart';
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:markdown/markdown.dart' as md;

import '../phone.dart';
import 'icons.dart';
import 'theme.dart';
import 'widgets.dart';

/// Claude's Markdown in the panel's style. Tapping a link on the phone copies
/// its address, so a page Claude quotes is never visited by accident; a click on
/// a Mac opens it in the browser.
class MarkdownView extends StatefulWidget {
  const MarkdownView(this.text, {super.key, this.live = false, this.quiet = false});
  final String text;
  final bool live, quiet;
  @override
  State<MarkdownView> createState() => _MarkdownViewState();
}

class _MarkdownViewState extends State<MarkdownView> {
  List<md.Node> _nodes = const [];
  final List<TapGestureRecognizer> _links = [];

  @override
  void initState() {
    super.initState();
    _parse();
  }

  @override
  void didUpdateWidget(MarkdownView old) {
    super.didUpdateWidget(old);
    if (old.text != widget.text || old.live != widget.live) _parse();
  }

  @override
  void dispose() {
    _clearLinks();
    super.dispose();
  }

  void _clearLinks() {
    for (final link in _links) {
      link.dispose();
    }
    _links.clear();
  }

  void _parse() => _nodes = md.Document(extensionSet: md.ExtensionSet.gitHubFlavored, encodeHtml: false).parse(widget.live ? settled(widget.text) : widget.text);

  @override
  Widget build(BuildContext context) {
    _clearLinks();
    final c = PanelColors.of(context), style = c.body.copyWith(color: widget.quiet ? c.quiet : c.ink);
    return SelectionArea(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: _blocks(_nodes, style, c)));
  }

  List<Widget> _blocks(List<md.Node> nodes, TextStyle style, PanelColors c) {
    final out = <Widget>[], inline = <md.Node>[];
    void add(Widget child, double gap) => out.add(out.isEmpty ? child : Padding(padding: EdgeInsets.only(top: gap * chatSize), child: child));
    void flush() {
      if (inline.isEmpty) return;
      add(Text.rich(_span(List.of(inline), style, c)), .65);
      inline.clear();
    }

    for (final node in nodes) {
      if (node is! md.Element || !_blockTags.contains(node.tag)) {
        if (node is! md.Text || node.text.trim().isNotEmpty) inline.add(node);
        continue;
      }
      flush();
      final children = node.children ?? const <md.Node>[];
      switch (node.tag) {
        case 'h1' || 'h2' || 'h3' || 'h4' || 'h5' || 'h6':
          final size = const {'h1': 1.38, 'h2': 1.21, 'h3': 1.08, 'h4': 1.0}[node.tag] ?? .92;
          add(Text.rich(_span(children, style.copyWith(fontSize: chatSize * size, height: 1.35, fontWeight: FontWeight.w600, color: widget.quiet ? c.quiet : c.strong), c)), node.tag == 'h1' ? 1.1 : 1.2);
        case 'ul' || 'ol':
          add(_list(node, style, c), .35);
        case 'blockquote':
          add(Container(decoration: BoxDecoration(border: Border(left: BorderSide(color: c.controlBorder, width: 2))), padding: const EdgeInsets.only(left: 10), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: _blocks(children, style, c))), .65);
        case 'pre':
          final code = children.whereType<md.Element>().firstOrNull, language = code?.attributes['class']?.replaceFirst('language-', '') ?? '';
          add(CodeBlock((code ?? node).textContent.replaceFirst(RegExp(r'\n$'), ''), language: language), .85);
        case 'table':
          add(_table(node, style, c), .85);
        case 'hr':
          add(Divider(height: 1, thickness: 1, color: c.controlBorder), 1.1);
        default:
          add(Text.rich(_span(children, style, c)), .65);
      }
    }
    flush();
    return out;
  }

  static const _blockTags = {'p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'blockquote', 'pre', 'table', 'hr', 'div', 'section'};

  Widget _list(md.Element list, TextStyle style, PanelColors c) {
    final items = (list.children ?? const []).whereType<md.Element>().toList(), start = int.tryParse(list.attributes['start'] ?? '') ?? 1;
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      for (final (index, item) in items.indexed)
        Padding(
          padding: EdgeInsets.only(top: index == 0 ? 0 : .25 * chatSize),
          child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Container(constraints: BoxConstraints(minWidth: 1.5 * chatSize), padding: const EdgeInsets.only(right: 6), child: _marker(item, list.tag == 'ol' ? '${start + index}.' : '•', style, c)),
            Expanded(child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: _blocks((item.children ?? const []).where((n) => !(n is md.Element && n.tag == 'input')).toList(), style, c))),
          ]),
        ),
    ]);
  }

  Widget _marker(md.Element item, String text, TextStyle style, PanelColors c) {
    final box = (item.children ?? const []).whereType<md.Element>().where((e) => e.tag == 'input').firstOrNull;
    if (box == null) return Text(text, textAlign: TextAlign.right, style: style.copyWith(color: c.quiet));
    return Padding(padding: const EdgeInsets.only(top: 4), child: CheckMark(checked: box.attributes['checked'] != null));
  }

  Widget _table(md.Element table, TextStyle style, PanelColors c) {
    final rows = <md.Element>[];
    void collect(md.Node node) {
      if (node is! md.Element) return;
      if (node.tag == 'tr') return rows.add(node);
      node.children?.forEach(collect);
    }

    collect(table);
    final columns = rows.fold(0, (most, row) => (row.children?.length ?? 0) > most ? row.children!.length : most);
    return Align(alignment: Alignment.centerLeft, child: DecoratedBox(
      decoration: BoxDecoration(color: c.well, border: Border.all(color: c.wellBorder), borderRadius: BorderRadius.circular(8)),
      child: ClipRRect(
        borderRadius: BorderRadius.circular(8),
        child: SingleChildScrollView(
          scrollDirection: Axis.horizontal,
          child: Table(defaultColumnWidth: const _CellWidth(), children: [
            for (final (index, row) in rows.indexed)
              TableRow(
                decoration: BoxDecoration(border: index == rows.length - 1 ? null : Border(bottom: BorderSide(color: index == 0 ? c.hairlineStrong : c.divider))),
                children: [
                  for (var column = 0; column < columns; column++)
                    Padding(
                      padding: EdgeInsets.fromLTRB(column == 0 ? 10 : 7, 5, column == columns - 1 ? 10 : 7, 5),
                      child: column < (row.children?.length ?? 0) ? Text.rich(_span((row.children![column] as md.Element).children ?? const [], index == 0 ? style.copyWith(fontSize: secondarySize, fontWeight: FontWeight.w600) : style.copyWith(fontSize: secondarySize), c)) : const SizedBox(),
                    ),
                ],
              ),
          ]),
        ),
      ),
    ));
  }

  TextSpan _span(List<md.Node> nodes, TextStyle style, PanelColors c) => TextSpan(style: style, children: [for (final node in nodes) _inline(node, style, c)]);

  InlineSpan _inline(md.Node node, TextStyle style, PanelColors c) {
    if (node is! md.Element) return TextSpan(text: node.textContent, style: style);
    final children = node.children ?? const <md.Node>[];
    switch (node.tag) {
      case 'strong':
        return _span(children, style.copyWith(fontWeight: FontWeight.w600, color: widget.quiet ? c.quiet : c.strong), c);
      case 'em':
        return _span(children, style.copyWith(fontStyle: FontStyle.italic), c);
      case 'del':
        return _span(children, style.copyWith(decoration: TextDecoration.lineThrough), c);
      case 'code':
        return TextSpan(text: node.textContent, style: style.copyWith(fontFamily: monoFont, fontSize: (style.fontSize ?? chatSize) * .9, color: c.inlineCode, backgroundColor: c.inlineCodeFill));
      case 'br':
        return const TextSpan(text: '\n');
      case 'img':
        return TextSpan(text: '[Image: ${node.attributes['alt'] ?? ''}]', style: style.copyWith(color: c.quiet));
      case 'a':
        final address = node.attributes['href'] ?? '', tap = TapGestureRecognizer()..onTap = () => _copyLink(address);
        _links.add(tap);
        return TextSpan(style: style.copyWith(color: c.link), recognizer: tap, children: [for (final child in children) TextSpan(text: child.textContent, recognizer: tap)]);
      default:
        return _span(children, style, c);
    }
  }

  /// A Mac has a browser at hand; on the phone the address is for wherever it is wanted.
  Future<void> _copyLink(String address) async {
    if (onMac && await Phone.browse(address) || !mounted) return;
    unawaited(Clipboard.setData(ClipboardData(text: address)));
    notify(ScaffoldMessenger.of(context), '已复制：$address');
  }
}

/// While text streams in, an unfinished last line that would be drawn wrongly
/// (half a table row, a lone list marker, an opening fence) is held back.
String settled(String text) {
  final cut = text.lastIndexOf('\n') + 1, last = text.substring(cut);
  if (RegExp(r'^\s*(\||[-*+]\s*$|\d+\.?\s*$|#{1,6}\s*$|`{1,3}\w*$|[-=]{1,}\s*$)').hasMatch(last)) return text.substring(0, cut);
  return text;
}

/// As wide as its text, up to a readable width.
class _CellWidth extends TableColumnWidth {
  const _CellWidth();
  @override
  double maxIntrinsicWidth(Iterable<RenderBox> cells, double containerWidth) => cells.fold(0.0, (w, cell) => _max(w, cell.getMaxIntrinsicWidth(double.infinity))).clamp(0, 260);
  @override
  double minIntrinsicWidth(Iterable<RenderBox> cells, double containerWidth) => maxIntrinsicWidth(cells, containerWidth);
  static double _max(double a, double b) => a > b ? a : b;
}

class CheckMark extends StatelessWidget {
  const CheckMark({super.key, required this.checked, this.working = false});
  final bool checked, working;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), by = MediaQuery.textScalerOf(context).scale(chatSize) / chatSize;
    return Container(width: 14 * by, height: 14 * by, alignment: Alignment.center, decoration: BoxDecoration(border: Border.all(color: c.controlBorder), borderRadius: BorderRadius.circular(3)), child: checked ? PanelGlyph(PanelIcon.check, size: 11 * by, color: c.quiet, stroke: 1.8) : working ? Text('…', style: TextStyle(fontSize: pt(10), height: .6, color: c.ink)) : null);
  }
}

class CopyButton extends StatefulWidget {
  const CopyButton(this.text, {super.key, this.size = 16});
  final String text;
  final double size;
  @override
  State<CopyButton> createState() => _CopyButtonState();
}

class _CopyButtonState extends State<CopyButton> {
  Timer? _done;
  @override
  void dispose() {
    _done?.cancel();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), copied = _done != null;
    return Semantics(
      button: true,
      label: 'Copy',
      child: InkResponse(
        radius: 18,
        onTap: () {
          unawaited(Clipboard.setData(ClipboardData(text: widget.text)));
          _done?.cancel();
          setState(() => _done = Timer(const Duration(seconds: 2), () => setState(() => _done = null)));
        },
        child: Padding(padding: const EdgeInsets.all(6), child: PanelGlyph(copied ? PanelIcon.check : PanelIcon.copy, size: widget.size, color: copied ? c.success : c.quiet)),
      ),
    );
  }
}

class CodeBlock extends StatelessWidget {
  const CodeBlock(this.code, {super.key, this.language = ''});
  final String code, language;
  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), headed = language.isNotEmpty && code.contains('\n');
    return Container(
      decoration: BoxDecoration(color: c.well, border: Border.all(color: c.wellBorder), borderRadius: BorderRadius.circular(8)),
      child: Stack(children: [
        SingleChildScrollView(scrollDirection: Axis.horizontal, padding: EdgeInsets.fromLTRB(10, headed ? 26 : 8, 40, 8), child: Text(code, style: c.code, softWrap: false)),
        if (headed) Positioned(top: 6, left: 10, child: Text(language[0].toUpperCase() + language.substring(1), style: c.meta.copyWith(fontWeight: FontWeight.w500))),
        Positioned(top: 2, right: 2, child: CopyButton(code)),
      ]),
    );
  }
}
