#!/usr/bin/env bash
# Build the release app and zip it for a GitHub release: dist/MD-Viewer-<version>.zip
# The version comes from mac/Info.plist (CFBundleShortVersionString) and must match the latest CHANGELOG.md entry.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
cd "$root"

version="$(plutil -extract CFBundleShortVersionString raw -o - mac/Info.plist)"
if ! grep -q "^## \[$version\]" CHANGELOG.md; then
  echo "release.sh: CHANGELOG.md has no entry for $version" >&2
  exit 1
fi

./build.sh
app="build/MD Viewer.app"
codesign --verify --deep --strict "$app"
# build.sh without --selftest never compiles the test hooks in (MDV_SELFTEST).

mkdir -p dist
zip="dist/MD-Viewer-$version.zip"
rm -f "$zip"
ditto -c -k --keepParent "$app" "$zip"
# Bare filename in the checksum file so `shasum -a 256 -c` works from the download folder.
(cd dist && shasum -a 256 "MD-Viewer-$version.zip" | tee "MD-Viewer-$version.zip.sha256")
echo "release.sh: $zip"
