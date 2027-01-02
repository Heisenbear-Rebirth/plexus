#!/usr/bin/env bash
# The app fetches a newer version from the made-up computer and lets its service
# install it: only when asked, only what is signed, and nothing else.
# usage: mac-update.sh <Plexus.app> <folder for the pictures and the log>
set -u
app=$1 out=$2; mkdir -p "$out"; . "$(dirname "$0")/mac-lib.sh"; tools; computer
# The same app as an old and as a new version, with a key that only exists here.
node -e '
const c = require("crypto"), fs = require("fs"), k = c.generateKeyPairSync("ed25519"); fs.writeFileSync(process.argv[1], k.privateKey.export({ type: "pkcs8", format: "pem" }));
console.log(k.publicKey.export({ type: "spki", format: "der" }).subarray(-32).toString("base64"))' "$work/key.pem" > "$work/key.pub"
packing=(); for build in 1 2 3; do mkdir "$work/$build"; cp -R "$app" "$work/$build/Plexus.app"; bash "$here/mac-package.sh" "$work/$build/Plexus.app" $build "$(cat "$work/key.pub")" & packing+=($!); done; wait "${packing[@]}" # Not for the relay and the computer.
mkdir "$work/demo/phone"
# Where the card's button is: the only text in the app's own green at the top of the list.
cat > "$work/button.swift" <<'SWIFT'
import Cocoa
let picture = NSBitmapImageRep(data: try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1])))!
var found: [(x: Int, y: Int)] = [], pixel = [Int](repeating: 0, count: 5)
for y in 90..<330 { for x in 14..<300 {
  picture.getPixel(&pixel, atX: x, y: y)
  if abs(pixel[0] - 10) + abs(pixel[1] - 138) + abs(pixel[2] - 123) < 60 { found.append((x, y)) }
} }
if !found.isEmpty { print(found.map(\.x).reduce(0, +) / found.count, found.map(\.y).reduce(0, +) / found.count) }
SWIFT
swiftc -O "$work/button.swift" -o "$work/button"
# offer <build named> <build inside> [spoil]
offer() {
  ditto -c -k --keepParent "$work/$2/Plexus.app" "$work/next.zip"
  node -e '
const c = require("crypto"), fs = require("fs"), [zip, key, folder, build, spoil] = process.argv.slice(1), data = fs.readFileSync(zip), signature = c.sign(null, data, fs.readFileSync(key)).toString("base64");
if (spoil) data[data.length >> 1] ^= 1;
fs.writeFileSync(folder + "/plexus-mac.zip", data); fs.writeFileSync(folder + "/mac.json", JSON.stringify({ version: build + ".0", code: Number(build), size: data.length, sha256: c.createHash("sha256").update(data).digest("hex"), signature }))' "$work/next.zip" "$work/key.pem" "$work/demo/phone" "$1" ${3:-}
}
build() { plutil -extract CFBundleVersion raw /Applications/Plexus.app/Contents/Info.plist; }
again() { ends; open /Applications/Plexus.app; sleep 7; }
fetched() { grep -c '^update-part' "$work/demo/log.txt"; }
ready() { before=$(build) parts=$(fetched); }
# Presses the card's button and waits for the new version, or until nothing more can come.
# The system starts a service only 10 s after it has ended.
press() { local still=0 last now at; screencapture -x "$work/now.png"; at=$("$work/button" "$work/now.png"); echo "the button is at ${at:-nowhere}"; [ -n "$at" ] || return; mouse click $at; last=$(fetched); for _ in $(seq 120); do sleep .25; [ "$(build)" != "$before" ] && return; now=$(fetched); [ "$now" = "$last" ] && still=$((still + 1)) || still=0; last=$now; [ $still = 52 ] && return; done; }

start "$work/2/Plexus.app"; pair; mouse click 190 296; sleep 1 # No notifications.
offer 9 2 spoil; again; ready; shot 1-offered .5
check 'nothing is fetched before the user asks' "[ $parts = 0 ]"
press; shot 2-changed .5
check 'a package that was changed on its way is fetched' '[ "$(fetched)" -gt 100 ]'
check 'and refused' '[ "$(build)" = 2 ]'
offer 9 1; again; ready; press; shot 3-older .5
check 'an older version is refused, whatever it is called' '[ "$(build)" = 2 ]'
offer 3 3; again; ready; shot 4-newer .5; old=$(pgrep -f /Applications/Plexus.app/Contents/MacOS); from=$(date +%s); press; took=$(($(date +%s) - from)); sleep 4; shot 5-new 1
check "the newer one is installed (${took} s with the download)" '[ "$(build)" = 3 ]'
new=$(pgrep -f /Applications/Plexus.app/Contents/MacOS); check 'the new app runs, and the old one has ended' '[ -n "$new" ] && [ "$new" != "$old" ] && [ "$(echo "$new" | wc -l | tr -d " ")" = 1 ]'
check 'nobody goes on trying to open it' '[ ! -e ~/Library/Containers/dev.plexus.remote/Data/tmp/reopening ] && ! pgrep -f "for pause in"'
check 'it is whole, and the system has no question about where it comes from' 'codesign --verify --deep --strict /Applications/Plexus.app && ! xattr -r /Applications/Plexus.app | grep -q quarantine'
check 'the service has ended' '! pgrep -f dev.plexus.remote.updater'
left=$(find "$(getconf DARWIN_USER_TEMP_DIR)" /Applications -maxdepth 4 -name 'NSIRD_*' 2>/dev/null); echo "temporary folders, of anyone: ${left:-none}"
check 'and left nothing behind' '! echo "$left" | grep -q NSIRD_updater && [ -z "$(find $left -name "Plexus.app" -o -name new.zip 2>/dev/null)" ]'
echo "the system asks: $(osascript -e 'tell application "System Events" to get name of every process whose visible is true' | grep -o SecurityAgent)"
key 'key code 53'; sleep 2; check 'the login is still there' 'security find-generic-password -s Plexus > /dev/null 2>&1'
log show --last 5m --style compact --predicate 'subsystem == "dev.plexus.remote"' 2>/dev/null | grep 'not installed' | cut -c1-200
cp "$work/demo/log.txt" "$out/demo.log"; kill $demo $relay; pkill Plexus
exit $failed
