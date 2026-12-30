"""Draws the status icons of the lasting notification: a ring that shows how full
the context is, around a dot (at work) or an exclamation mark (needs the user).
They are resources, one per 5 %, because some systems (HyperOS among them) show
the app's own icon instead of one that was drawn while running.
Run it in remote/app: python tool/ring_icons.py"""
import pathlib

OUT = pathlib.Path('android/app/src/main/res/drawable')
CIRCLE = 'M12,3 a9,9 0 1,1 -0.01,0 z'  # Clockwise from the top.
MARKS = {'working': '<path android:pathData="M12,8.6 a3.4,3.4 0 1,1 -0.01,0 z" android:fillColor="#FFFFFFFF"/>',
         'attention': '<path android:pathData="M12,7.6 L12,12.6 M12,16.1 L12,16.2" android:strokeColor="#FFFFFFFF" android:strokeWidth="2.6" android:strokeLineCap="round"/>'}
for mark, inner in MARKS.items():
    for percent in range(0, 101, 5):
        arc = f'\n    <path android:pathData="{CIRCLE}" android:strokeColor="#FFFFFFFF" android:strokeWidth="3" android:strokeLineCap="round" android:trimPathEnd="{percent / 100:g}"/>' if percent else ''
        (OUT / f'ic_ring_{mark}_{percent}.xml').write_text(f'''<!-- Made by tool/ring_icons.py -->
<vector xmlns:android="http://schemas.android.com/apk/res/android" android:width="24dp" android:height="24dp" android:viewportWidth="24" android:viewportHeight="24">
    <path android:pathData="{CIRCLE}" android:strokeColor="#FFFFFFFF" android:strokeAlpha="0.35" android:strokeWidth="3"/>{arc}
    {inner}
</vector>
''', encoding='utf-8', newline='\n')
rows = ',\n        '.join('intArrayOf(' + ', '.join(f'R.drawable.ic_ring_{mark}_{p}' for p in range(0, 101, 5)) + ')' for mark in MARKS)
pathlib.Path('android/app/src/main/kotlin/dev/plexus/plexus_remote/RingIcons.kt').write_text(f'''package dev.plexus.plexus_remote

/** Made by tool/ring_icons.py: named one by one, so that none is taken for unused and left out. */
object RingIcons {{
    private val ICONS = arrayOf(
        {rows},
    )

    /** The ring for a context that is `percent` full, in steps of five. */
    fun of(percent: Int, attention: Boolean) = ICONS[if (attention) 1 else 0][((percent + 2) / 5).coerceIn(0, 20)]
}}
''', encoding='utf-8', newline='\n')
