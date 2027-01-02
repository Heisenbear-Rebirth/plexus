#!/usr/bin/env bash
# Puts the update service (macos/Updater) into a built app and signs all of it,
# without a developer account. Only the app itself is in the sandbox.
# usage: mac-package.sh <Plexus.app> [build number] [public key]   the last two only for trying updates
set -eu
app=$1 build=${2:-} publisher=${3:-}; mac=$(cd "$(dirname "$0")/../macos" && pwd); work=$(mktemp -d)
[ -z "$build" ] || { plutil -replace CFBundleVersion -string "$build" "$app/Contents/Info.plist"; plutil -replace CFBundleShortVersionString -string "$build.0" "$app/Contents/Info.plist"; }
source=$mac/Updater/main.swift
[ -z "$publisher" ] || { mkdir "$work/src"; sed "s|^let publisher = .*|let publisher = \"$publisher\"|" "$source" > "$work/src/main.swift"; source=$work/src/main.swift; }

xpc=$app/Contents/XPCServices/dev.plexus.remote.updater.xpc; rm -rf "$xpc"; mkdir -p "$xpc/Contents/MacOS"
swiftc -O -module-name Plexus -target arm64-apple-macos13.0 "$source" -o "$xpc/Contents/MacOS/updater"
cat > "$xpc/Contents/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
	<key>CFBundleIdentifier</key>
	<string>dev.plexus.remote.updater</string>
	<key>CFBundleExecutable</key>
	<string>updater</string>
	<key>CFBundleName</key>
	<string>Plexus</string>
	<key>CFBundlePackageType</key>
	<string>XPC!</string>
	<key>LSMinimumSystemVersion</key>
	<string>13.0</string>
	<key>XPCService</key>
	<dict>
		<key>ServiceType</key>
		<string>Application</string>
	</dict>
</dict>
</plist>
PLIST
for key in CFBundleVersion CFBundleShortVersionString; do plutil -insert $key -string "$(plutil -extract $key raw "$app/Contents/Info.plist")" "$xpc/Contents/Info.plist"; done

codesign --force --options runtime --sign - "$app"/Contents/Frameworks/* "$xpc"
codesign --force --options runtime --entitlements "$mac/Runner/Release.entitlements" --sign - "$app"
codesign --verify --deep --strict "$app"; rm -rf "$work"
