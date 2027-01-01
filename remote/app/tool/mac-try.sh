#!/usr/bin/env bash
# Starts the built app on the Mac that built it, pairs it with a made-up computer
# through a real relay, and uses it with the mouse and the keyboard.
# usage: mac-try.sh <folder for the pictures and the log>
set -u
out=$1; here=$(cd "$(dirname "$0")" && pwd); work=$(mktemp -d); failed=0
mkdir -p "$out"; touch "$work/before"
shot() { sleep "${2:-1.5}"; screencapture -x "$out/$1.png"; }
ui() { osascript -e "tell application \"System Events\" to tell process \"Plexus\" to $1"; }
key() { osascript -e "tell application \"System Events\" to $1"; }
click() { "$work/click" "$1" "$2"; }
paste() { printf %s "$1" | pbcopy; sleep .3; key 'keystroke "v" using command down'; sleep .5; }
happen() { printf '%s\n' "$1" > "$work/demo/do.tmp"; mv "$work/demo/do.tmp" "$work/demo/do.txt"; sleep "${2:-1.5}"; }
check() { if eval "$2"; then echo "ok    $1"; else echo "FAIL  $1"; failed=1; fi; }
did() { grep -q "$1" "$work/demo/log.txt"; }

cat > "$work/click.swift" <<'SWIFT'
import CoreGraphics
import Foundation
let at = CGPoint(x: Double(CommandLine.arguments[1])!, y: Double(CommandLine.arguments[2])!)
for (kind, wait) in [(CGEventType.mouseMoved, 120_000), (.leftMouseDown, 60_000), (.leftMouseUp, 200_000)] {
  CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: at, mouseButton: .left)?.post(tap: .cghidEventTap)
  usleep(UInt32(wait))
}
SWIFT
cat > "$work/input.swift" <<'SWIFT'
import Carbon
// Switches to an input method, and turns it on first.
let wanted = CommandLine.arguments[1]
let all = TISCreateInputSourceList([kTISPropertyInputSourceID: wanted] as CFDictionary, true).takeRetainedValue() as! [TISInputSource]
guard let source = all.first else { print("no input source", wanted); exit(1) }
print(wanted, TISEnableInputSource(source), TISSelectInputSource(source))
SWIFT
swiftc -O "$work/click.swift" -o "$work/click" & swiftc -O "$work/input.swift" -o "$work/input" & (cd "$here/../../relay" && go build -o "$work/relay" .) & wait

export PLEXUS_RELAY_DATA="$work/relay-data"
"$work/relay" user add demo <<< 'correct horse 42' > /dev/null
"$work/relay" serve -listen 127.0.0.1:18788 > "$out/relay.log" 2>&1 & relay=$!
sleep 1; node "$here/demo-computer.mjs" "$work/demo" http://127.0.0.1:18788 demo 'correct horse 42' > "$out/demo.out" 2>&1 & demo=$!
for _ in $(seq 50); do [ -s "$work/demo/code.txt" ] && break; sleep .2; done
check 'the made-up computer is online' '[ -s "$work/demo/code.txt" ]'

cp -R "$here/../build/macos/Build/Products/Release/Plexus.app" /Applications/Plexus.app
open /Applications/Plexus.app; sleep 8
check 'the app stays open' 'pgrep -qf Plexus.app/Contents/MacOS'
ui 'set position of window 1 to {12, 36}'; ui 'set size of window 1 to {1000, 640}'
echo "window: $(ui 'get {position, size} of window 1')"
shot 1-login
click 512 317; sleep 1; shot 2-code .3
paste "$(cat "$work/demo/code.txt")"; shot 3-known 1
paste 'correct horse 42'; key 'key code 36'; shot 4-list 4
check 'paired with the computer' 'did "^connected"'

# The system asks in a corner of the screen, which a Mac without a screen does
# not show. So nobody answers here; what the app posts is looked at further down.
click 244 296; shot 4-notify 3
check 'the system was asked for permission' "log show --last 1m --predicate 'process == \"usernoted\"' 2>/dev/null | grep -q 'request for permission for dev.plexus.remote'"
key 'key code 125 using {command down, option down}'; shot 5-session 3 # The next session, from the menu bar.
check 'a session opened' 'did "^open "'
paste '你好，从 Mac 发来'; shot 6-typed .5
key 'key code 36'; sleep 1.5
check 'Return sent it' 'did "你好，从 Mac 发来"'
# With the system's Pinyin, Return first ends the choice of characters. TextEdit
# shows whether the input method works on this Mac at all, and wakes it up.
pinyin() { for code in 45 34 4 0 31; do key "key code $code"; sleep .2; done; sleep 1; }
sent() { grep -c '"action":"send"' "$work/demo/log.txt"; }
"$work/input" com.apple.inputmethod.SCIM; "$work/input" com.apple.inputmethod.SCIM.ITABC; sleep 2
printf '' > "$work/control.txt"; open -a TextEdit "$work/control.txt"; sleep 4; pinyin; shot 6a-textedit .2; key 'key code 49'; sleep 1; shot 6b-textedit-chosen .2
pkill TextEdit; sleep 1
open -a Plexus; sleep 1; click 640 585; sleep 1; pinyin; shot 6c-pinyin .2; before=$(sent)
key 'key code 36'; sleep 1.5; shot 6d-pinyin-return .2
check 'Return in Pinyin does not send' "[ $(sent) = $before ]"
pinyin; key 'key code 49'; sleep 1; shot 6e-pinyin-chosen .2; key 'key code 36'; sleep 1.5
check 'the next Return does' "[ $(sent) = $((before + 1)) ]"; grep '"action":"send"' "$work/demo/log.txt" | tail -1
"$work/input" com.apple.keylayout.ABC
happen '{"ask":"npm run build"}'; shot 7-permission
happen '{"status":{"permissions":[]}}'
key 'keystroke "," using command down'; shot 8-settings
osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to true'; shot 9-dark 2
osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to false'
key 'keystroke "f" using {command down, control down}'; shot 10-fullscreen 3
key 'keystroke "f" using {command down, control down}'; sleep 2
happen '{"island":[{"state":"attention","name":"数据清洗","address":"claude:22222222-1111-4111-8111-111111111111","client":"claude","percent":88,"level":"high"},{"state":"running","name":"登录限速","address":"claude:11111111-1111-4111-8111-111111111111","client":"claude","percent":67}]}'
happen '{"alert":{"address":"claude:11111111-1111-4111-8111-111111111111","name":"登录限速","kind":"done"}}' 2; shot 10a-alert .2
log show --last 1m --style compact --predicate 'process == "usernoted"' 2>/dev/null | grep 'dev.plexus.remote' | grep -iE 'deliver|present|add' | cut -c1-220 | tail -4
check 'the system took the notification' "log show --last 1m --predicate 'process == \"usernoted\"' 2>/dev/null | grep -i deliver | grep -q 'app:\"dev.plexus.remote'"
cp "$work/demo/log.txt" "$out/demo.log"

echo "— at rest —"; top -l 3 -s 3 -pid "$(pgrep -f Plexus.app/Contents/MacOS)" -stats pid,cpu,mem,power | tail -1
key 'keystroke "w" using command down'; sleep 1
check 'closing the window leaves the app' 'pgrep -qf Plexus.app/Contents/MacOS && [ "$(ui "count windows")" = 0 ]'
open -a Plexus; sleep 1.5
check 'it comes back' '[ "$(ui "count windows")" = 1 ]'
osascript -e 'quit app "Plexus"'; check 'quitting is not refused' "[ $? = 0 ]"; sleep 2
check 'it has ended' '! pgrep -qf Plexus.app/Contents/MacOS'
open /Applications/Plexus.app; shot 11-again 8
check 'signed in again from the keychain' '[ "$(grep -c "^connected" "$work/demo/log.txt")" -ge 2 ]'

echo "— what it left in the user's library —"
find ~/Library -newer "$work/before" -ipath '*plexus*' 2>/dev/null | grep -v DiagnosticReports
security find-generic-password -s Plexus > /dev/null 2>&1 && echo "one entry in the keychain: Plexus"
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i plexus && { failed=1; head -60 ~/Library/Logs/DiagnosticReports/Plexus*; }
log show --last 4m --style compact --predicate 'process == "Plexus"' 2>/dev/null | grep -E 'Plexus: |flutter: |\[ERROR' | head -40
cp "$work/demo/log.txt" "$out/demo.log"; kill $demo $relay
exit $failed
