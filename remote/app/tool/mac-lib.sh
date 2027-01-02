# Shared by the other mac-*.sh: a made-up computer behind a real
# relay, and hands on the mouse and the keyboard.
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd); work=$(mktemp -d); failed=0
shot() { sleep "${2:-1.5}"; screencapture -x "$out/$1.png"; }
ui() { osascript -e "tell application \"System Events\" to tell process \"Plexus\" to $1"; }
key() { osascript -e "tell application \"System Events\" to $1"; }
mouse() { "$work/mouse" "$@"; }
paste() { printf %s "$1" | pbcopy; sleep .3; key 'keystroke "v" using command down'; sleep .5; }
happen() { printf '%s\n' "$1" > "$work/demo/do.tmp"; mv "$work/demo/do.tmp" "$work/demo/do.txt"; sleep "${2:-1.5}"; }
check() { if eval "$2"; then echo "ok    $1"; else echo "FAIL  $1"; failed=1; fi; }
did() { grep -q "$1" "$work/demo/log.txt"; }
running() { pgrep -qf /Applications/Plexus.app/Contents/MacOS; }

tools() {
  cat > "$work/mouse.swift" <<'SWIFT'
import Cocoa
// click x y | move x y | sweep x y x y ms | windows <process id>
let a = CommandLine.arguments, n = a.dropFirst(2).compactMap { Double($0) }
func post(_ kind: CGEventType, _ x: Double, _ y: Double) { CGEvent(mouseEventSource: nil, mouseType: kind, mouseCursorPosition: CGPoint(x: x, y: y), mouseButton: .left)?.post(tap: .cghidEventTap) }
switch a[1] {
case "click": for (kind, wait) in [(CGEventType.mouseMoved, 120_000), (.leftMouseDown, 60_000), (.leftMouseUp, 200_000)] { post(kind, n[0], n[1]); usleep(UInt32(wait)) }
case "move": post(.mouseMoved, n[0], n[1]); usleep(50_000)
case "sweep": for i in 0...20 { let t = Double(i) / 20; post(.mouseMoved, n[0] + (n[2] - n[0]) * t, n[1] + (n[3] - n[1]) * t); usleep(UInt32(n[4] * 50)) }
default:
  for w in CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as! [[String: Any]] where Int(n[0]) == w["kCGWindowOwnerPID"] as? Int {
    let b = w["kCGWindowBounds"] as! [String: Double]
    print("layer \(w["kCGWindowLayer"]!) at \(Int(b["X"]!)),\(Int(b["Y"]!)) size \(Int(b["Width"]!))x\(Int(b["Height"]!))")
  }
}
SWIFT
  swiftc -O "$work/mouse.swift" -o "$work/mouse" & (cd "$here/../../relay" && go build -o "$work/relay" .) & wait
  mouse move 900 700 # The system takes its time with the first use.
}
windows() { mouse windows "$(pgrep -f /Applications/Plexus.app/Contents/MacOS)"; }

computer() {
  export PLEXUS_RELAY_DATA="$work/relay-data"
  "$work/relay" user add demo <<< 'correct horse 42' > /dev/null
  "$work/relay" serve -listen 127.0.0.1:18788 > "$out/relay.log" 2>&1 & relay=$!
  sleep 1; node "$here/demo-computer.mjs" "$work/demo" http://127.0.0.1:18788 demo 'correct horse 42' > "$out/demo.out" 2>&1 & demo=$!
  for _ in $(seq 50); do [ -s "$work/demo/code.txt" ] && break; sleep .2; done
}

# first_click [tool]: on the page to sign in, whether one click opens the field for the code. It covers what is below.
field() { screencapture -x -R 352,440,320,120 "$work/field.png"; md5 -q "$work/field.png"; }
first_click() { local before; before=$(field); "${1:-$work/mouse}" click 512 317; sleep 1.2; [ "$(field)" != "$before" ]; }
# start <app> [arguments]: installs it, opens it, and puts its window in a known place.
start() {
  local app=$1; shift
  rm -rf /Applications/Plexus.app; cp -R "$app" /Applications/Plexus.app; open /Applications/Plexus.app --args "$@"; sleep 8
  ui 'set position of window "Plexus" to {12, 36}'; ui 'set size of window "Plexus" to {1000, 640}'
}
pair() {
  mouse click 512 317; sleep 1
  paste "$(cat "$work/demo/code.txt")"; sleep 1
  paste 'correct horse 42'; key 'key code 36'; sleep 4
}
ends() { osascript -e 'quit app "Plexus"'; for _ in $(seq 20); do running || return 0; sleep .2; done; return 1; }
