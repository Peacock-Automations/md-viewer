// Native unit checks for settings sanitising (not part of the app bundle:
// build.sh compiles mac/*.swift only). Run:
//   swiftc -module-name MDViewer -o /tmp/mdv-settings-test mac/tests/main.swift \
//     mac/Settings.swift mac/DebugLog.swift && /tmp/mdv-settings-test
// Exits 1 on a failed check.
import Foundation
var fails = 0
func expect(_ ok: Bool, _ label: String) { print(ok ? "ok  " : "FAIL", label); if !ok { fails += 1 } }
let ff = AppSettings.pageFamily("x\u{0C}}body{display:none}</style>", fallback: "-apple-system")
expect(!ff.unicodeScalars.contains { $0.value < 0x20 || (0x7F...0x9F).contains($0.value) } && !ff.contains("{") && !ff.contains("<"), "form feed + braces stripped -> \(ff.debugDescription)")
for cc in ["\u{0}", "\u{9}", "\u{B}", "\u{C}", "\u{1F}", "\u{7F}", "\u{85}", "\n", "\r"] {
  let out = AppSettings.pageFamily("Geo\(cc)rgia", fallback: "fb")
  expect(out == "Georgia", "control U+\(String(cc.unicodeScalars.first!.value, radix: 16)) dropped -> \(out.debugDescription)")
}
expect(AppSettings.pageFamily("\u{C}\u{C}", fallback: "fb") == "fb", "only controls -> fallback")
expect(AppSettings.pageFamily("Iowan Old Style", fallback: "fb") == "Iowan Old Style", "normal name kept")
expect(AppSettings.pageFamily("Café 文字", fallback: "fb") == "Café 文字", "non-ASCII kept")
var s = AppSettings(); s.bodyFont = "x\u{C}}body{display:none}"; s.headingFont = "Georgia"
let typo = s.pageObject["typography"] as! [String: Any]
expect((typo["headingFont"] as! String) == "Georgia", "heading font unaffected")
print(fails == 0 ? "all passed" : "\(fails) failed"); exit(fails == 0 ? 0 : 1)
