#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
ROOT="$PWD"
OUT="$ROOT/release-dist/ios"
mkdir -p "$OUT"
VERSION=$(node -p "require('./package.json').version")
STAGE=$(mktemp -d)
trap 'rm -rf "$STAGE"' EXIT
# Use the installed Tauri CLI's supported flags; never compile a simulator.
HELP=$(npx --no-install tauri ios build --help)
ARGS=(ios build --target aarch64 --no-sign --ci)
if grep -q -- '--archive-only' <<< "$HELP"; then
  ARGS+=(--archive-only)
fi
if ! npx --no-install tauri "${ARGS[@]}" 2>&1 | tee "$OUT/tauri-build.log"; then
  echo "Tauri build/export returned an error; only a verified device app may be recovered."
fi

valid_app() {
  local app="$1" exe platform
  [ -f "$app/Info.plist" ] || return 1
  exe=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$app/Info.plist") || return 1
  [ -f "$app/$exe" ] || return 1
  xcrun lipo -archs "$app/$exe" | grep -qw arm64 || return 1
  platform=$(xcrun vtool -arch arm64 -show-build "$app/$exe") || return 1
  grep -Eq '^[[:space:]]*platform[[:space:]]+(IOS|2)[[:space:]]*$' <<< "$platform"
}

APP=""
# Prefer a validated app from the archive or device build.
while IFS= read -r -d '' candidate; do
  if valid_app "$candidate"; then APP="$candidate"; break; fi
done < <(find "$ROOT/src-tauri/gen/apple" "$HOME/Library/Developer/Xcode/DerivedData" -type d -name TeleDrive.app -print0 2>/dev/null || true)

if [ -z "$APP" ]; then
  while IFS= read -r -d '' ipa; do
    rm -rf "$STAGE/extracted"
    mkdir -p "$STAGE/extracted"
    unzip -q "$ipa" -d "$STAGE/extracted" || continue
    for candidate in "$STAGE"/extracted/Payload/*.app; do
      if valid_app "$candidate"; then APP="$candidate"; break 2; fi
    done
  done < <(find "$ROOT/src-tauri/gen/apple" -type f -name '*.ipa' -print0)
fi

if [ -z "$APP" ]; then
  echo "No verified physical iOS app from Tauri; attempting unsigned Xcode build."
  xcodebuild -project src-tauri/gen/apple/teledrive.xcodeproj \
    -scheme teledrive_iOS -configuration release -sdk iphoneos \
    -destination 'generic/platform=iOS' -derivedDataPath "$STAGE/derived" \
    ARCHS=arm64 IPHONEOS_DEPLOYMENT_TARGET=15.0 CODE_SIGNING_ALLOWED=NO CODE_SIGNING_REQUIRED=NO \
    CODE_SIGN_IDENTITY="" build 2>&1 | tee "$OUT/xcode-build.log"
  while IFS= read -r -d '' candidate; do
    if valid_app "$candidate"; then APP="$candidate"; break; fi
  done < <(find "$STAGE/derived/Build/Products" -type d -name TeleDrive.app -print0)
fi

[ -n "$APP" ] && valid_app "$APP" || { echo "ERROR: No valid arm64 physical iOS application."; exit 1; }
mkdir -p "$STAGE/package/Payload"
ditto "$APP" "$STAGE/package/Payload/TeleDrive.app"
PACKAGED="$STAGE/package/Payload/TeleDrive.app"
# Remove existing provisioning and signature metadata for external signing.
rm -f "$PACKAGED/embedded.mobileprovision"
find "$PACKAGED" -type d -name _CodeSignature -prune -exec rm -rf {} +
EXE=$(/usr/libexec/PlistBuddy -c 'Print :CFBundleExecutable' "$PACKAGED/Info.plist")
if codesign -d "$PACKAGED/$EXE" >/dev/null 2>&1; then
  codesign --remove-signature "$PACKAGED/$EXE"
fi
valid_app "$PACKAGED"
# Fail the build rather than publish an IPA without the background audio mode.
/usr/libexec/PlistBuddy -c "Print :UIBackgroundModes" "$PACKAGED/Info.plist" | grep -Eq "^[[:space:]]*audio[[:space:]]*$"
IPA="TeleDrive-v${VERSION}-unsigned.ipa"
ZIP="TeleDrive-v${VERSION}-ESign.zip"
(cd "$STAGE/package" && zip -qry "$OUT/$IPA" Payload)
(cd "$OUT" && zip -q "$ZIP" "$IPA")
unzip -tq "$OUT/$IPA"
unzip -tq "$OUT/$ZIP"
[ "$(unzip -Z1 "$OUT/$ZIP")" = "$IPA" ]
unzip -p "$OUT/$ZIP" "$IPA" | cmp - "$OUT/$IPA"
ls -lh "$OUT/$IPA" "$OUT/$ZIP"
