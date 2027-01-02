#!/usr/bin/env bash
# What the app costs the Mac, next to an earlier version on the same machine.
# usage: mac-measure.sh <Plexus.app> <earlier Plexus.app> <folder for the pictures and the log>
set -u
app=$1 earlier=$2 out=$3; mkdir -p "$out"; . "$(dirname "$0")/mac-lib.sh"
tools; computer
rows='{"island":[{"state":"attention","name":"数据清洗","address":"claude:22222222-1111-4111-8111-111111111111","client":"claude","percent":88,"level":"high"},{"state":"running","name":"登录限速","address":"claude:11111111-1111-4111-8111-111111111111","client":"claude","percent":67,"level":"warm"}]}'
pid() { pgrep -f /Applications/Plexus.app/Contents/MacOS | head -1; }
spent() { ps -o time= -p "$(pid)" | awk -F: '{ s = 0; for (i = 1; i <= NF; i++) s = s * 60 + $i; printf "%.2f", s }'; }
cost() { # name
  sleep 6; local a b; a=$(spent); sudo powermetrics -n 1 -i 15000 --samplers tasks 2>/dev/null | grep -E '^Plexus ' | head -1 > "$work/power"; b=$(spent)
  printf '%-34s CPU %5.2f %%   memory %-7s wakeups/s %s\n' "$1" "$(echo "($b - $a) / 15 * 100" | bc -l)" "$(top -l 1 -pid "$(pid)" -stats mem | tail -1)" "$(awk '{ print $(NF-1) " + " $NF }' "$work/power")"
}
states() { # version, app, arguments
  echo "— $1 —"; security delete-generic-password -s Plexus > /dev/null 2>&1; rm -f "$work/demo/code.txt"; touch "$work/demo/again"
  for _ in $(seq 50); do [ -s "$work/demo/code.txt" ] && break; sleep .2; done
  start "$2" "${@:3}"; pair; mouse click 244 296; sleep 2; key 'key code 125 using {command down, option down}'; sleep 2; happen "$rows"
  mouse move 900 700; cost 'in front, a session works'
  happen '{"sessions":"idle"}'; cost 'in front, nothing works'; happen '{"sessions":"working"}'
  printf '' > "$work/other.txt"; open -a TextEdit "$work/other.txt"; sleep 3; cost 'behind another app, one works'; pkill TextEdit
  open /Applications/Plexus.app; sleep 1; key 'keystroke "w" using command down'; cost 'window closed, one works'
}
states "$(defaults read "$earlier/Contents/Info" CFBundleShortVersionString)" "$earlier"; ends
states "$(defaults read "$app/Contents/Info" CFBundleShortVersionString)" "$app" -notch 185x32

cp "$work/demo/log.txt" "$out/demo.log"; kill $demo $relay; pkill Plexus
exit $failed
