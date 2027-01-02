import 'package:flutter/material.dart';

import '../app_state.dart';
import 'desk.dart';
import 'markdown_view.dart';
import 'theme.dart';
import 'widgets.dart';

/// The text size with a sample above and the slider below, where it stays
/// under the finger while everything else changes.
class TextSizePage extends StatelessWidget {
  const TextSizePage({super.key, required this.app});
  final AppState app;

  @override
  Widget build(BuildContext context) => ListenableBuilder(
    listenable: app,
    builder: (context, _) {
      final c = PanelColors.of(context), at = textSizes.indexOf(app.textSize);
      return Scaffold(
        appBar: const PageBar(title: Text('字体大小')),
        body: Column(children: [
          Expanded(child: PageList(children: [
            Group(title: '预览', children: [
              GroupRow(title: '登录限速', detail: 'api · 刚刚', leading: WorkingDots(color: c.waiting)),
              Padding(padding: const EdgeInsets.fromLTRB(16, 12, 16, 16), child: MarkdownView('改好了，现在**连续失败 5 次**才会锁定，成功一次就清零。\n\n- 修改了 `login.ts`\n- 补了两个测试，全部通过')),
            ]),
          ])),
          // Not in the chosen size itself: what is being dragged does not move.
          MediaQuery(
            data: MediaQuery.of(context).copyWith(textScaler: TextScaler.noScaling),
            child: LayoutBuilder(
              builder: (context, box) => Padding(
                padding: EdgeInsets.fromLTRB(gutter + sideOf(box.maxWidth), 10, gutter + sideOf(box.maxWidth), 18 + MediaQuery.paddingOf(context).bottom),
                child: Column(children: [
                  Row(children: [
                    ExcludeSemantics(child: Text('A', style: c.body.copyWith(fontSize: 13, height: 1.2))),
                    Expanded(
                      child: SliderTheme(
                        data: SliderThemeData(
                          trackHeight: 4, activeTrackColor: c.plexus, inactiveTrackColor: c.fillHover, activeTickMarkColor: c.onPlexus.withValues(alpha: .7), inactiveTickMarkColor: c.controlBorder,
                          thumbColor: Colors.white, thumbShape: RoundSliderThumbShape(enabledThumbRadius: onMac ? 9 : 13, elevation: 2), overlayColor: c.plexus.withValues(alpha: .14), overlayShape: RoundSliderOverlayShape(overlayRadius: onMac ? 15 : 22),
                          showValueIndicator: ShowValueIndicator.never,
                        ),
                        child: Slider(
                          value: at.toDouble(), max: textSizes.length - 1, divisions: textSizes.length - 1,
                          semanticFormatterCallback: (value) => textSizeName(textSizes[value.round()]),
                          onChanged: (value) => app.setTextSize(textSizes[value.round()]),
                        ),
                      ),
                    ),
                    ExcludeSemantics(child: Text('A', style: c.body.copyWith(fontSize: 22, height: 1.2))),
                  ]),
                  const SizedBox(height: 2),
                  Text(textSizeName(app.textSize), style: c.secondary),
                ]),
              ),
            ),
          ),
        ]),
      );
    },
  );
}
