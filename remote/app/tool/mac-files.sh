#!/usr/bin/env bash
# Files between the Finder and the app, with a real pointer: dragged into a
# folder of the made-up computer, and out of it again, whole and byte for byte.
# usage: mac-files.sh <Plexus.app> <folder for the pictures and the log>
set -u
app=$1 out=$2; mkdir -p "$out"; . "$(dirname "$0")/mac-lib.sh"; tools; computer
in=$HOME/Desktop/plexus-in to=$HOME/Desktop/plexus-out; rm -rf "$in" "$to"; mkdir -p "$in/相册/一月" "$to"
head -c 3000000 /dev/urandom > "$in/照片.bin"; echo 一月 > "$in/相册/一月/说明.txt"; head -c 200000 /dev/urandom > "$in/相册/封面.png"
sum() { shasum -a 256 "$1" 2>/dev/null | cut -d' ' -f1; }
brought() { find "$work/demo/computer" -name "$1" -type f 2>/dev/null | head -1; }
until_there() { for _ in $(seq 60); do eval "$1" && return 0; sleep .25; done; return 1; }

# finder <folder> <x> <y>: a bare window of 360x300.
finder() {
  osascript - "$1" "$2" "$3" <<'OSA'
on run {folder_, x, y}
  tell application "Finder"
    activate
    set w to make new Finder window to (POSIX file folder_ as alias)
    set toolbar visible of w to false
    set statusbar visible of w to false
    set current view of w to icon view
    set bounds of w to {x as integer, y as integer, (x as integer) + 360, (y as integer) + 300}
    delay 1
  end tell
end run
OSA
}
cat > "$work/drag.swift" <<'SWIFT'
import Cocoa
// drag x y x y: as slow as a hand, so that both ends see it come.
let n = CommandLine.arguments.dropFirst().compactMap { Double($0) }
func post(_ kind: CGEventType, _ x: Double, _ y: Double) { CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)?.post(tap: .cghidEventTap) }
post(.mouseMoved, n[0], n[1]); usleep(300_000); post(.leftMouseDown, n[0], n[1]); usleep(250_000)
for i in 1...40 { let t = Double(i) / 40; post(.leftMouseDragged, n[0] + (n[2] - n[0]) * t, n[1] + (n[3] - n[1]) * t); usleep(25_000) }
for _ in 0..<12 { post(.leftMouseDragged, n[2], n[3]); usleep(40_000) }
if n.count > 4 { usleep(1_200_000) }
post(.leftMouseUp, n[2], n[3])
SWIFT
swiftc -O "$work/drag.swift" -o "$work/drag"

start "$app"; ui 'set position of window "Plexus" to {12, 36}'; ui 'set size of window "Plexus" to {760, 640}'; pair; mouse click 190 296; sleep 1
shot 1-home .5
# The only tool in the computer's row, then the only usual place, 文档.
mouse click 277 102; shot 2-places 1.5; mouse click 540 168; shot 3-folder 1.5
check 'the folder of the computer is open' "did '^files {\"path\":'"
check 'looking needs no permission and opens nothing of this Mac' '[ "$(codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -convert json -o - - | tr -d "{}\" " | tr , "\n" | grep files)" = "com.apple.security.files.user-selected.read-write:true" ]'

# Where the Finder puts the icons of a bare window: 照片.bin, then the folder 相册.
finder "$in" 800 120; shot 4-finder 1
"$work/drag" 866 202 540 420 1 & dragging=$!; sleep 2.9; screencapture -x "$out/5-over.png"; wait $dragging; sleep 3
"$work/drag" 977 202 540 420; sleep 3
shot 6-brought 1
until_there '[ "$(sum "$(brought 照片.bin)")" = "$(sum "$in/照片.bin")" ]'
check 'a file dropped on the window is on the computer, byte for byte' '[ "$(sum "$(brought 照片.bin)")" = "$(sum "$in/照片.bin")" ]'
until_there '[ -n "$(brought 说明.txt)" ]'
check 'a folder arrives with all that is in it' '[ "$(sum "$(brought 封面.png)")" = "$(sum "$in/相册/封面.png")" ] && [ "$(cat "$(brought 说明.txt)")" = 一月 ] && [ "$(basename "$(dirname "$(brought 说明.txt)")")" = 一月 ]'

osascript -e 'tell application "Finder" to close every Finder window'; finder "$to" 800 120 > /dev/null; osascript -e 'tell application "Plexus" to activate'; sleep 1
# Below 相册, which was just brought: the folder 资料 and 大文件.bin. Each to a place of its own: what is let go over a folder's icon goes into it.
shot 7-before-out .5; "$work/drag" 420 136 850 350; sleep 2.5; "$work/drag" 420 166 980 190; sleep 3; shot 8-out 1
ls -laR "$to" | tail -n +2 | head -40
until_there '[ -n "$(find "$to" -name "大文件.bin" -size +5000k)" ]'
check 'a row dragged to the Finder becomes the file, byte for byte' '[ "$(sum "$(find "$to" -name 大文件.bin | head -1)")" = "$(sum "$(brought 大文件.bin)")" ]'
check 'a folder dragged out comes with all that is in it' '[ "$(cat "$(find "$to" -path "*资料/里面/深处.txt" | head -1)")" = 深处 ]'
check 'nothing half done is left' '[ -z "$(find "$to" "$work/demo/computer" -name "*.plexus-part" -o -name "dropped-*")" ]'
before=$(grep -c '^files ' "$work/demo/log.txt"); mouse click 744 66; sleep 1; check 'the window still listens to the mouse after a drag' '[ "$(grep -c "^files " "$work/demo/log.txt")" -gt "$before" ]'
echo "the system asks: $(osascript -e 'tell application "System Events" to get name of every process whose visible is true' | grep -oE 'SecurityAgent|UserNotificationCenter' | head -1)"
cp "$work/demo/log.txt" "$out/demo.log"; kill $demo $relay; pkill Plexus; rm -rf "$in" "$to"
exit $failed
