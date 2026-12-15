// Run: swiftc -module-name MDViewer mac/AssetSchemeHandler.swift mac/DebugLog.swift mac/tests/vet-images/main.swift -o /tmp/vettest && /tmp/vettest <fixture dir with doc/ and work/>. Expected: only in-folder images become img-N copies; traversal, symlinks out, non-images, absolute, file:, remote and control-character sources become alt text.
import Foundation
let T = CommandLine.arguments[1]
let html = """
<html><head><title>t</title></head><body>
<img src="ok.png" alt="ok"><img src="sub/nested.png" alt="nested"><img src="my pic.png" alt="space"><img src="my%20pic.png" alt="pct">
<img src="../outside/secret.png" alt="dotdot"><img src="sub/../../outside/secret.png" alt="dotdot2"><img src="%2e%2e/outside/secret.png" alt="enc">
<img src="hosts.png" alt="symetc"><img src="link-out.png" alt="symout"><img src="notes.txt" alt="txt">
<img src="/etc/hosts" alt="abs"><img src="file:///etc/hosts" alt="file"><img src="https://example.com/a.png" alt="remote">
<img src="data:image/png;base64,iVBORw0KGgo=" alt="data"><img src="java&#9;script:x" alt="js">
<img src="ok.png" alt="x><iframe src=file:///etc/hosts></iframe><link rel=stylesheet href=file:///etc/hosts><object data=file:///etc/hosts></object><embed src=file:///etc/hosts>">
<img alt='y><iframe src=file:///etc/passwd>' src="ok.png">
</body></html>
"""
let out = AssetSchemeHandler.vetImages(in: html, folder: URL(fileURLWithPath: T + "/doc"), into: URL(fileURLWithPath: T + "/work"))
print(out)
// A '>' inside a quoted alt must not end the tag and let markup through unvetted.
// Escaped text inside alt (&lt;iframe ...) is harmless; a live tag or a URL attribute pointing outside the folder is not.
for bad in ["<iframe", "<link", "<object", "<embed", "<script", "<base"] {
    if out.lowercased().contains(bad) { print("FAIL: output contains a live \(bad) tag"); exit(1) }
}
// Only real tags count: escaped text (&lt;iframe src=file:...) in alt values and alt-text spans is inert.
let tagRE = try! NSRegularExpression(pattern: "<[a-zA-Z][^>]*>")
let tags = tagRE.matches(in: out, range: NSRange(out.startIndex..., in: out)).map { String(out[Range($0.range, in: out)!]) }.joined(separator: "\n")
let noAlt = tags.replacingOccurrences(of: "\\salt=\"[^\"]*\"", with: "", options: .regularExpression)
if noAlt.range(of: "(src|href|data)=[\"']?[^\"' >]*(/etc/|\\.\\./|file:)", options: [.regularExpression, .caseInsensitive]) != nil {
    print("FAIL: a URL attribute still points outside the document folder"); exit(1)
}
print("PASS: no iframe/link/object/embed or /etc paths in the vetted output")
