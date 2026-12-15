#!/bin/bash
# Builds "build/MD Viewer.app": web editor bundle + native shell, ad-hoc signed.
#
#   ./build.sh                 normal build (runs node web/build.mjs first)
#   ./build.sh --web-dir DIR   shell-only build: skip the web build and bundle
#                              DIR/index.html + DIR/dist instead (testing only)
#   ./build.sh --app-out PATH  write the bundle to PATH (a .app path) instead of
#                              build/MD Viewer.app (testing only; lets parallel
#                              test builds avoid deleting the shared bundle)
#
#   --selftest                   compile the test hooks below in (-D MDV_SELFTEST).
#                              The default build has none of them; that is the
#                              build to install.
#
# Testing launch arguments (selftest builds only; open -g -a "build/MD Viewer.app"
# COPY.md --args ...). All of them need -MDVDebugLog; never point them at a
# real file, only at copies.
#   -MDVDebugLog FILE             append diagnostics to FILE (launch argument only;
#                              in a default build this adds log lines, nothing else)
#   -MDVAppearance light|dark     force the app appearance (default: system)
#   -MDVSelfTestSaveAfter S       File > Save (saveDocument:) after S seconds
#   -MDVSelfTestTypeAfter S       type "X" at the end after S s and again 6 s later
#   -MDVSelfTestExportDir DIR     export PDF, HTML, DOCX, RTF and TXT into DIR
#                                 without save panels, plus the share PDF
#   -MDVSelfTestSteps "a;b;..."   in-process window steps 2.5 s apart: size:WxH,
#                                 toggleSidebar, read, format:CMD, zoomIn, zoomOut,
#                                 actual, outline:ROW, share, export:FMT:PATH,
#                                 verifyText (getText() vs disk, no write),
#                                 snapshot:PNG (window image, works when locked),
#                                 save, close; phase 3: settings:JSON (replace all
#                                 settings), columnWidths:KEY:W,W,.. (as if the page
#                                 posted a resize), resetColumns, dumpColumns,
#                                 toggleStatusBar, toggleToolbar, contrastReport,
#                                 settingsShot:PANE:light|dark:PNG, settingsUI
#                                 (drive the Appearance controls), pageProbe,
#                                 pageColumnWidths:KEY:W,.. (posted by the page
#                                 itself), dragColumn:COL:DX (real mouse drag
#                                 on a column grip of the first table, events
#                                 sent in-process), scrollTo:FRACTION,
#                                 typeQuotes (insertText, no substitution),
#                                 typeKeys (real key events in-process: smart
#                                 quotes/dashes apply when that setting is on),
#                                 getTextTail, quit; settingsUI also runs the
#                                 focused-hex-field check (FOCUSHEX PASS/FAIL)
#   -MDVSelfTestSettingsShots DIR open Settings on each tab, light then dark,
#                                 and write DIR/settings-<tab>-<mode>.png
#   -MDVSelfTestResize DIR        set the window to 500x600, 800x700, 1200x900,
#                                 1600x1000 and back to 500x600; per size wait
#                                 for the page's layout tick, snapshot the whole
#                                 window to DIR/resize-N-WxH.png (plus .raw.png,
#                                 the capture before the web area is replaced,
#                                 and .web.png) and log PASS/FAIL
#   -MDVSettingsSuite NAME        keep settings + column widths in the NAME
#                                 defaults suite and do not autosave window,
#                                 split or toolbar state (always use in tests)
#   -MDVSelfTestSettingsFile JSON start with these settings (needs the suite)
#   -ApplePersistenceIgnoreState YES   do not reopen windows from earlier runs
#
# Command Line Tools only: swiftc, plutil, codesign. No Xcode.
set -euo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
cd "$root"

web_dir="$root/web"
skip_web_build=0
app_out=""
selftest=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --web-dir) web_dir="$(cd "$2" && pwd)"; skip_web_build=1; shift 2 ;;
    --app-out) app_out="$2"; shift 2 ;;
    --selftest) selftest=1; shift ;;
    *) echo "build.sh: unknown argument: $1" >&2; exit 2 ;;
  esac
done

app="${app_out:-$root/build/MD Viewer.app}"
case "$app" in
  *.app) ;;
  *) echo "build.sh: --app-out must end in .app: $app" >&2; exit 2 ;;
esac
mkdir -p "$(dirname "$app")"
contents="$app/Contents"

# 1. Web bundle
if [[ $skip_web_build -eq 0 ]]; then
  if [[ ! -f "$root/web/build.mjs" ]]; then
    echo "build.sh: web/build.mjs is missing; the web editor has not been built yet." >&2
    echo "          (for a shell-only test build use: ./build.sh --web-dir <dir with index.html and dist/>)" >&2
    exit 1
  fi
  echo "==> web: node web/build.mjs"
  node "$root/web/build.mjs"
fi
for required in "$web_dir/index.html" "$web_dir/dist"; do
  if [[ ! -e "$required" ]]; then
    echo "build.sh: missing $required after the web build" >&2
    exit 1
  fi
done

# 2. Fresh bundle skeleton
echo "==> assembling $app"
rm -rf "$app"
mkdir -p "$contents/MacOS" "$contents/Resources/web"
plutil -lint "$root/mac/Info.plist" >/dev/null
cp "$root/mac/Info.plist" "$contents/Info.plist"
printf 'APPL????' > "$contents/PkgInfo"
# App icon (also the .md document icon): design/icon-1024.png -> AppIcon.icns
# with sips at every standard iconset size, then iconutil.
icon_src="$root/design/icon-1024.png"
if [[ ! -f "$icon_src" ]]; then
  echo "build.sh: missing $icon_src (the app icon source)" >&2
  exit 1
fi
icon_work="$(mktemp -d)"
trap 'rm -rf "$icon_work"' EXIT
iconset="$icon_work/AppIcon.iconset"
mkdir -p "$iconset"
for s in 16 32 128 256 512; do
  sips -z "$s" "$s" "$icon_src" --out "$iconset/icon_${s}x${s}.png" >/dev/null
  d=$((s * 2))
  sips -z "$d" "$d" "$icon_src" --out "$iconset/icon_${s}x${s}@2x.png" >/dev/null
done
iconutil -c icns "$iconset" -o "$contents/Resources/AppIcon.icns"
if [[ ! -s "$contents/Resources/AppIcon.icns" ]]; then
  echo "build.sh: iconutil produced no AppIcon.icns" >&2
  exit 1
fi
cp "$web_dir/index.html" "$contents/Resources/web/index.html"
cp -R "$web_dir/dist" "$contents/Resources/web/dist"

# 3. Native shell (module name must match NSDocumentClass in Info.plist)
echo "==> swiftc"
# Test hooks (-MDVSelfTest*, settings suites, web inspection) exist only in a --selftest build; the default build has none.
swift_flags=()
if [[ "${selftest:-0}" == 1 ]]; then swift_flags+=(-D MDV_SELFTEST); echo "    (selftest build: test hooks compiled in)"; fi
swiftc -O -swift-version 5 -module-name MDViewer -target arm64-apple-macos14.0 ${swift_flags[@]+"${swift_flags[@]}"} \
  "$root"/mac/*.swift -o "$contents/MacOS/MD Viewer"

# 4. Permissions, ad-hoc signature, verification
find "$app" -type d -exec chmod 755 {} +
find "$app" -type f -exec chmod 644 {} +
chmod 755 "$contents/MacOS/MD Viewer"
echo "==> codesign (ad-hoc)"
codesign -s - --force --deep "$app"
codesign --verify --deep --strict --verbose=1 "$app"
echo "==> built $app"
