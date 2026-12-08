#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."

npm run tauri -- ios build --target aarch64 --export-method release-testing --ci

ipa_paths=()
while IFS= read -r -d '' ipa; do
  ipa_paths+=("$ipa")
done < <(find src-tauri/gen/apple -type f -name '*.ipa' -print0)
if [ "${#ipa_paths[@]}" -ne 1 ]; then
  echo "Expected exactly one device IPA from the signed Tauri build." >&2
  exit 1
fi

stage=$(mktemp -d)
trap 'rm -rf "$stage"' EXIT
unzip -tq "${ipa_paths[0]}"
unzip -q "${ipa_paths[0]}" -d "$stage"
apps=("$stage"/Payload/*.app)
if [ "${#apps[@]}" -ne 1 ] || [ ! -d "${apps[0]}" ]; then
  echo "Expected one application in the IPA payload." >&2
  exit 1
fi
app="${apps[0]}"
plist=/usr/libexec/PlistBuddy
bundle_id=$("$plist" -c 'Print :CFBundleIdentifier' "$app/Info.plist")
[ "$bundle_id" = "com.teledrive.app" ]
executable=$("$plist" -c 'Print :CFBundleExecutable' "$app/Info.plist")
xcrun lipo -archs "$app/$executable" | grep -qw arm64
[ "$("$plist" -c 'Print :DTPlatformName' "$app/Info.plist")" = iphoneos ]
codesign --verify --deep --strict "$app"
security cms -D -i "$app/embedded.mobileprovision" > "$stage/profile.plist"
# Ad hoc profiles must authorize at least one registered device.
"$plist" -c 'Print :ProvisionedDevices:0' "$stage/profile.plist" >/dev/null

version=$(node -p "require('./package.json').version")
out="release-dist/ios/TeleDrive-v${version}-signed.ipa"
mkdir -p "$(dirname "$out")"
cp "${ipa_paths[0]}" "$out"
ls -lh "$out"
