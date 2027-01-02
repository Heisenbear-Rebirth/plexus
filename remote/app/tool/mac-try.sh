#!/usr/bin/env bash
# Uses the built app on the Mac that built it: pairs it with a made-up computer
# through a real relay, writes, answers, opens the island, and makes sure that
# it stays out of the way of everything else.
# usage: mac-try.sh <Plexus.app> <folder for the pictures and the log>
set -u
app=$1 out=$2; mkdir -p "$out"; . "$(dirname "$0")/mac-lib.sh"; touch "$work/before"
tools; computer
check 'the made-up computer is online' '[ -s "$work/demo/code.txt" ]'

echo "— what it may do —"
codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -convert json -o - - ; echo
check 'it runs in the sandbox, with the network as its only way out, and only the files that the user hands it' '[ "$(codesign -d --entitlements - --xml "$app" 2>/dev/null | plutil -convert json -o - - | tr -d "{}\" " | tr , "\n" | grep -v false | sort | tr "\n" " ")" = "com.apple.security.app-sandbox:true com.apple.security.cs.disable-library-validation:true com.apple.security.files.user-selected.read-write:true com.apple.security.network.client:true " ]'
check 'the hardened runtime is on' 'codesign -dv "$app" 2>&1 | grep -q "flags=.*runtime"'
check 'it asks for no camera, microphone, screen, contacts or files' '! plutil -p "$app/Contents/Info.plist" | grep -q UsageDescription'

# A notch is made up: these Macs have none.
start "$app" -notch 185x32
check 'the app stays open' running
shot 1-login .2
# Right after the start, and with a tool that the system sees for the first time.
for n in 1 2 3 4 5 6; do
  hand=$work/mouse; [ $((n % 2)) = 0 ] && { cp "$work/mouse" "$work/mouse$n"; hand=$work/mouse$n; }
  first_click "$hand"; echo "first click $n with ${hand##*/}: $([ $? = 0 ] && echo opened || { echo nothing; screencapture -x "$out/click-$n.png"; })"
  ends; open /Applications/Plexus.app --args -notch 185x32; for _ in $(seq 40); do windows 2>/dev/null | grep -q '^layer 0 ' && break; sleep .2; done; sleep 1
done
check 'one click is enough on the page to sign in' first_click; key 'key code 53'; sleep 1
pair; shot 2-list .5
check 'paired with the computer' 'did "^connected"'
mouse click 244 296; sleep 2
check 'notifications are on' "did '^alerts {\"on\":true'"
check 'the system was asked for permission' "log show --last 1m --predicate 'process == \"usernoted\"' 2>/dev/null | grep -q 'request for permission for dev.plexus.remote'"

key 'key code 125 using {command down, option down}'; shot 3-session 3 # The next session, from the menu bar.
check 'a session opened' 'did "^open "'
paste '你好，从 Mac 发来'; key 'key code 36'; sleep 1.5
check 'Return sent it' 'did "你好，从 Mac 发来"'
happen '{"ask":"npm run build"}'; shot 4-permission .2; happen '{"status":{"permissions":[]}}'
key 'keystroke "," using command down'; shot 5-settings 1
list() { screencapture -x -R 345,130,250,110 "$work/list.png"; md5 -q "$work/list.png"; }
usual=$(list); key 'keystroke "=" using command down'; sleep .8; larger=$(list); shot 5b-larger .2; key 'keystroke "0" using command down'; sleep .8
check 'the text grows with Command = and goes back with Command 0' "[ $usual != $larger ] && [ $usual = $(list) ]"
osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to true'; shot 6-dark 2
osascript -e 'tell application "System Events" to tell appearance preferences to set dark mode to false'
mouse click 100 334; sleep 1 # The session that works, in place of the settings.

# With the system's Pinyin, Return first ends the choice of characters. TextEdit wakes the input method up.
pinyin() { for code in 45 34 4 0 31; do key "key code $code"; sleep .2; done; sleep 1; }
sent() { grep -c '"action":"send"' "$work/demo/log.txt"; }
cat > "$work/input.swift" <<'SWIFT'
import Carbon
let all = TISCreateInputSourceList([kTISPropertyInputSourceID: CommandLine.arguments[1]] as CFDictionary, true).takeRetainedValue() as! [TISInputSource]
guard let source = all.first else { print("no input source"); exit(1) }
TISEnableInputSource(source); TISSelectInputSource(source)
SWIFT
swiftc -O "$work/input.swift" -o "$work/input"; "$work/input" com.apple.inputmethod.SCIM; "$work/input" com.apple.inputmethod.SCIM.ITABC; sleep 2
printf '' > "$work/other.txt"; open -a TextEdit "$work/other.txt"; sleep 4; pinyin; key 'key code 53'; sleep .5
open /Applications/Plexus.app; sleep 1; mouse click 640 585; sleep 1; pinyin; shot 7-pinyin .2; before=$(sent)
key 'key code 36'; sleep 1.5
check 'Return in Pinyin does not send' "[ $(sent) = $before ]"
key 'key code 36'; sleep 1.5
check 'the next Return does' "[ $(sent) = $((before + 1)) ]"
"$work/input" com.apple.keylayout.ABC; sleep 1

echo "— the island, with another app in front —"
rows='{"island":[{"state":"attention","name":"数据清洗","address":"claude:22222222-1111-4111-8111-111111111111","client":"claude","percent":88,"level":"high","detail":"等待权限确认"},{"state":"running","name":"登录限速","address":"claude:11111111-1111-4111-8111-111111111111","client":"claude","percent":67,"level":"warm","detail":"上下文 67%"},{"state":"idle","name":"论文修改","address":"claude:44444444-1111-4111-8111-111111111111","client":"claude","percent":12,"level":"normal","at":"2027-01-01T08:00:00Z"}]}'
news() { happen '{"alert":{"address":"claude:11111111-1111-4111-8111-111111111111","name":"登录限速","kind":"done","text":"Claude · 这一轮已完成","percent":71,"level":"warm"}}' "$1"; }
words() { osascript -e 'tell application "System Events" to tell process "TextEdit" to get value of text area 1 of scroll area 1 of window 1'; }
front() { osascript -e 'tell application "System Events" to get name of first process whose frontmost is true'; }
panel() { windows | grep '^layer 26 '; }
closed='layer 26 at 419,0 size 185x32'
happen "$rows"; open -a TextEdit; sleep 1; windows; shot 8-menu-bar .2
check 'closed, its window is exactly as large as the notch' '[ "$(panel)" = "$closed" ]'
news .25; shot 9a-news 0; shot 9b-news .8
check 'the news is at the notch' 'panel | grep -q "size 428x"'
key 'keystroke "typed"'; sleep .5
check 'the app in front stays in front' '[ "$(front)" = TextEdit ]'
check 'and has the keyboard' 'words | grep -q typed'
sleep 5; check 'afterwards it is as small as before' '[ "$(panel)" = "$closed" ]'
mouse sweep 300 12 760 12 150; sleep .8
check 'passing over the notch opens nothing' '[ "$(panel)" = "$closed" ]'
mouse move 512 12; shot 10-list 1.3
check 'resting on it opens the list' 'panel | grep -q "size 468x"'
mouse move 200 500; sleep 1.5
check 'leaving closes it' '[ "$(panel)" = "$closed" ]'
item=$(osascript -e 'tell application "System Events" to tell process "Plexus" to get position of menu bar item 1 of menu bar 2' | tr -d ' '); echo "menu bar item at $item"
mouse click $((${item%,*} + 12)) 14; shot 11-from-menu-bar 1
check 'the menu bar item opens it too' 'panel | grep -q "size 468x"'
mouse click 300 450; sleep 1.5
check 'a click elsewhere closes it' '[ "$(panel)" = "$closed" ]'
mouse move 512 12; sleep 1; opened=$(grep -c '^open ' "$work/demo/log.txt"); mouse click 512 95; sleep 2; shot 12-chosen .2
check 'a row opens its session in the app' '[ "$(front)" = Plexus ] && [ "$(grep -c "^open " "$work/demo/log.txt")" -gt '"$opened"' ]'
open -a TextEdit; sleep 1; key 'keystroke "f" using {command down, control down}'; sleep 3; news 1.5; shot 13-full-screen .2
check 'over an app that fills the screen there is nothing of it' '[ -z "$(panel)" ]'
check 'there the system shows the news' "log show --last 1m --predicate 'process == \"usernoted\"' 2>/dev/null | grep Presenting | grep -q 'app:\"dev.plexus.remote'"
key 'keystroke "f" using {command down, control down}'; sleep 3; pkill TextEdit

echo "— the Mac's own business —"
check 'it keeps the Mac from no sleep' '! pmset -g assertions | grep -i plexus'
lsappinfo info "$(lsappinfo find bundleid=dev.plexus.remote)" 2>/dev/null | grep -iE 'sudden|nap|type=' | head
open /Applications/Plexus.app; sleep 1; key 'keystroke "w" using command down'; sleep 1
check 'closing the window leaves the app' 'running && ! windows | grep -q "^layer 0 "'
open /Applications/Plexus.app; sleep 1.5; check 'it comes back' 'windows | grep -q "^layer 0 "'
key 'keystroke "m" using command down'; sleep 1.5; check 'minimized, it is out of sight' '! windows | grep -q "^layer 0 "'
open /Applications/Plexus.app; sleep 1.5; check 'and comes back too' 'windows | grep -q "^layer 0 "'
mouse move 512 12; sleep 1; check 'it quits at once, also with the island open' ends
open /Applications/Plexus.app; sleep 8
check 'signed in again from the keychain' '[ "$(grep -c "^connected" "$work/demo/log.txt")" -ge 2 ]'
# A Mac that shuts down ends apps like this one without asking.
kill -9 "$(pgrep -f /Applications/Plexus.app/Contents/MacOS)"; sleep 1; open /Applications/Plexus.app; sleep 7
check 'ended without a word, it loses nothing' '[ "$(grep -c "^connected" "$work/demo/log.txt")" -ge 3 ]'

echo "— what it left in the user's library —"
find ~/Library -newer "$work/before" -ipath '*plexus*' -maxdepth 3 2>/dev/null | grep -v DiagnosticReports
security find-generic-password -s Plexus > /dev/null 2>&1 && echo "one entry in the keychain: Plexus"
ls ~/Library/Logs/DiagnosticReports 2>/dev/null | grep -i plexus && { failed=1; head -60 ~/Library/Logs/DiagnosticReports/Plexus*; }
log show --last 6m --style compact --predicate 'process == "Plexus" OR (sender == "Sandbox" AND eventMessage CONTAINS "Plexus")' 2>/dev/null | grep -E 'Plexus: |flutter: |\[ERROR|deny' | sort | uniq -c | sort -rn | cut -c1-220 | head -30
cp "$work/demo/log.txt" "$out/demo.log"; osascript -e 'quit app "Plexus"'; kill $demo $relay
exit $failed
