#!/usr/bin/env bash
# What shows only later: news long after the window was closed, and what a user
# meets who goes from the earlier version to this one.
# usage: mac-later.sh <Plexus.app> <earlier Plexus.app> <folder for the pictures and the log>
set -u
app=$1 earlier=$2 out=$3; mkdir -p "$out"; . "$(dirname "$0")/mac-lib.sh"
tools; computer
now() { perl -MTime::HiRes=time -e 'printf "%.2f", time'; }

echo "— news after a minute and a half without a window —"
start "$app" -notch 185x32; pair; mouse click 244 296; sleep 2
happen '{"island":[{"state":"running","name":"登录限速","address":"claude:11111111-1111-4111-8111-111111111111","client":"claude","percent":67,"level":"warm"}]}'
open /Applications/Plexus.app; sleep 1; key 'keystroke "w" using command down'; sleep 90; windows
sent=$(now); happen '{"alert":{"address":"claude:11111111-1111-4111-8111-111111111111","name":"登录限速","kind":"done","text":"Claude · 这一轮已完成","percent":71}}' .1
for _ in $(seq 40); do windows | grep -q 'size 428x' && break; sleep .05; done; took=$(echo "$(now) - $sent" | bc -l); windows; screencapture -x "$out/late-news.png"
check "it is at the notch within a second (${took} s)" "[ $(echo "$took < 1.2" | bc -l) = 1 ]"
check 'and the app ends at once' ends

echo "— from the earlier version to this one —"
security delete-generic-password -s Plexus > /dev/null 2>&1; rm -f "$work/demo/code.txt"; touch "$work/demo/again"; for _ in $(seq 50); do [ -s "$work/demo/code.txt" ] && break; sleep .2; done
start "$earlier"; pair; ends; before=$(grep -c '^connected' "$work/demo/log.txt")
rm -rf /Applications/Plexus.app; cp -R "$app" /Applications/Plexus.app; open /Applications/Plexus.app; shot upgrade-question 8
osascript -e 'tell application "System Events" to get name of every process whose visible is true'
# The system asks whether the changed app may read its entry. No: then nothing may be lost.
key 'key code 53'; shot upgrade-refused 3
echo "after a no: $(ui 'get name of every window')"; security find-generic-password -s Plexus > /dev/null 2>&1 && echo "ok    the entry is still there" || { echo "FAIL  the entry is gone"; failed=1; }
cp "$work/demo/log.txt" "$out/demo.log"; kill $demo $relay; pkill Plexus
exit $failed
