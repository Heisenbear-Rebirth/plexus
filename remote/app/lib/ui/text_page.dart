import 'package:flutter/material.dart';

import '../session_model.dart';
import 'markdown_view.dart';
import 'theme.dart';
import 'transcript.dart';

/// The whole input and output of a call that was shortened in the transcript.
class TextPage extends StatelessWidget {
  const TextPage({super.key, required this.title, required this.detail});
  final String title;
  final Json detail;

  @override
  Widget build(BuildContext context) {
    final c = PanelColors.of(context), diff = detail['diff'] as List?;
    // Drawn line by line, so a very long output stays smooth.
    final sections = [for (final (key, label) in const [('in', 'IN'), ('out', 'OUT')]) if ((detail[key] as String? ?? '').isNotEmpty) (label, detail[key] as String)];
    return Scaffold(
      appBar: AppBar(title: Text(title, overflow: TextOverflow.ellipsis)),
      body: SafeArea(
        child: SelectionArea(
          child: CustomScrollView(slivers: [
            if (diff != null) SliverPadding(padding: const EdgeInsets.symmetric(horizontal: gutter), sliver: SliverToBoxAdapter(child: DiffView(rows: diff, first: diff.length))),
            for (final (label, text) in sections) ...[
              SliverToBoxAdapter(child: Padding(padding: const EdgeInsets.fromLTRB(gutter, 8, gutter - 6, 0), child: Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, children: [Text(label, style: c.meta), CopyButton(text)]))),
              SliverPadding(
                padding: const EdgeInsets.fromLTRB(gutter, 0, gutter, 16),
                sliver: Builder(builder: (context) {
                  final lines = text.split('\n');
                  return SliverList.builder(itemCount: lines.length, itemBuilder: (_, i) => Text(lines[i].isEmpty ? ' ' : lines[i], style: c.code));
                }),
              ),
            ],
          ]),
        ),
      ),
    );
  }
}
