import Foundation
import WebKit

/// Serves the open document's images to the page on `mdv-asset://doc/<path>`
/// (CONTRACT.md, "Document images"), so the web view's file read access can
/// stay at Resources/web instead of widening to the document's folder (or `/`).
///
/// Only image files inside the document's folder are served: the path is
/// decoded, `.`/`..` components are refused, symlinks are resolved on both
/// the folder and the file, and the resolved file must still be inside the
/// resolved folder with an image extension. Everything else answers 404.
final class AssetSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "mdv-asset"
    static let host = "doc"
    static let maxBytes = 50 * 1024 * 1024

    /// SVG is served as an image type only; `<img>` renders it without scripts.
    private static let mimeTypes: [String: String] = [
        "png": "image/png", "jpg": "image/jpeg", "jpeg": "image/jpeg",
        "gif": "image/gif", "webp": "image/webp", "svg": "image/svg+xml",
    ]

    /// Exported HTML made safe for a converter that reads files (textutil for Word and RTF).
    /// Every `<img>` whose `src` is a relative path that `resolve(_:in:)` accepts inside `folder` is copied into `dir`
    /// under a generated name and its `src` rewritten to that name; a raster `data:` image is kept as is; every other
    /// image is replaced by its alt text. The caller then points `<base>` at `dir`, which holds nothing but those copies,
    /// so the converter can never read a file outside the document's folder or a non-image.
    static func vetImages(in html: String, folder: URL?, into dir: URL) -> String {
        // Quote-aware: a '>' inside a quoted value does not end the tag (export.ts also never emits a raw '<' or '>' in a value).
        guard let tagRE = try? NSRegularExpression(pattern: "<img\\b(?:[^>\"']|\"[^\"]*\"|'[^']*')*>", options: [.caseInsensitive]) else { return html }
        let ns = html as NSString
        var out = ""
        var last = 0
        var copied = 0
        for match in tagRE.matches(in: html, range: NSRange(location: 0, length: ns.length)) {
            out += ns.substring(with: NSRange(location: last, length: match.range.location - last))
            last = match.range.location + match.range.length
            let tag = ns.substring(with: match.range)
            let src = attribute("src", in: tag).map(htmlUnescape) ?? ""
            if src.range(of: "^data:image/(png|jpeg|gif|webp);base64,", options: [.regularExpression, .caseInsensitive]) != nil {
                out += tag
                continue
            }
            if let folder, let file = relativeImage(src, in: folder),
               let size = (try? file.resourceValues(forKeys: [.fileSizeKey]))?.fileSize, size <= maxBytes {
                copied += 1
                let name = "img-\(copied).\(file.pathExtension.lowercased())"
                if (try? FileManager.default.copyItem(at: file, to: dir.appendingPathComponent(name))) != nil {
                    out += "<img src=\"\(name)\" alt=\"\(htmlEscape(attribute("alt", in: tag).map(htmlUnescape) ?? ""))\">"
                    continue
                }
            }
            let alt = attribute("alt", in: tag).map(htmlUnescape) ?? ""
            out += alt.isEmpty ? "" : "<span>\(htmlEscape(alt))</span>"
        }
        out += ns.substring(from: last)
        return out
    }

    /// A relative image path as written in the Markdown, resolved inside `folder` by the same rules as the scheme handler.
    private static func relativeImage(_ src: String, in folder: URL) -> URL? {
        let trimmed = src.trimmingCharacters(in: .whitespaces)
        guard !trimmed.isEmpty, trimmed.range(of: "^[^/?#]*:", options: .regularExpression) == nil,
              !trimmed.hasPrefix("/"), !trimmed.hasPrefix("\\"), trimmed.unicodeScalars.allSatisfy({ $0.value >= 0x20 && $0.value != 0x7F }) else { return nil }
        let encoded = trimmed.contains("%") ? trimmed : (trimmed.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? trimmed)
        guard let base = URL(string: "\(scheme)://\(host)/"), let url = URL(string: encoded, relativeTo: base)?.absoluteURL else { return nil }
        return resolve(url, in: folder)
    }

    private static func attribute(_ name: String, in tag: String) -> String? {
        guard let re = try? NSRegularExpression(pattern: "\\s\(name)=\"([^\"]*)\"", options: [.caseInsensitive]),
              let m = re.firstMatch(in: tag, range: NSRange(location: 0, length: (tag as NSString).length)) else { return nil }
        return (tag as NSString).substring(with: m.range(at: 1))
    }

    private static func htmlUnescape(_ s: String) -> String {
        s.replacingOccurrences(of: "&quot;", with: "\"").replacingOccurrences(of: "&#39;", with: "'")
            .replacingOccurrences(of: "&lt;", with: "<").replacingOccurrences(of: "&gt;", with: ">")
            .replacingOccurrences(of: "&amp;", with: "&")
    }

    private static func htmlEscape(_ s: String) -> String {
        s.replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "<", with: "&lt;")
            .replacingOccurrences(of: ">", with: "&gt;").replacingOccurrences(of: "\"", with: "&quot;")
    }

    /// Folder of the open document, asked on every request (nil: untitled).
    var documentFolder: () -> URL? = { nil }

    // WebKit calls start/stop on the main thread. Each request is answered
    // synchronously inside `start`, so there is never a task left to stop.
    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let request = urlSchemeTask.request
        guard let url = request.url else { return respond(urlSchemeTask, status: 400, url: nil) }
        guard (request.httpMethod ?? "GET").uppercased() == "GET" else {
            return respond(urlSchemeTask, status: 405, url: url)
        }
        guard let folder = documentFolder(), let file = Self.resolve(url, in: folder) else {
            DebugLog.info("mdv-asset refused \(url.path)")
            return respond(urlSchemeTask, status: 404, url: url)
        }
        let values = try? file.resourceValues(forKeys: [.isRegularFileKey, .fileSizeKey])
        guard values?.isRegularFile == true else { return respond(urlSchemeTask, status: 404, url: url) }
        guard (values?.fileSize ?? 0) <= Self.maxBytes else { return respond(urlSchemeTask, status: 413, url: url) }
        guard let data = try? Data(contentsOf: file) else { return respond(urlSchemeTask, status: 404, url: url) }
        let mime = Self.mimeTypes[file.pathExtension.lowercased()] ?? "application/octet-stream"
        respond(urlSchemeTask, status: 200, url: url, mime: mime, body: data)
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {}

    /// The file `url` names inside `folder`, or nil when it is not an allowed
    /// image inside that folder. Pure: depends only on its arguments and the file system.
    static func resolve(_ url: URL, in folder: URL) -> URL? {
        guard url.scheme?.lowercased() == scheme, url.host?.lowercased() == host else { return nil }
        guard url.query == nil || url.query == "" else { return nil }
        // Decoded path: %2e%2e and %2f arrive here as "..", "/".
        let path = url.path(percentEncoded: false)
        guard !path.contains("\0"), !path.contains("\\") else { return nil }
        let parts = path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        guard !parts.isEmpty, !parts.contains(where: { $0 == "." || $0 == ".." }) else { return nil }
        guard mimeTypes[(parts.last! as NSString).pathExtension.lowercased()] != nil else { return nil }

        let root = folder.standardizedFileURL.resolvingSymlinksInPath()
        var candidate = root
        for part in parts { candidate.appendPathComponent(part) }
        let resolved = candidate.standardizedFileURL.resolvingSymlinksInPath()
        let rootPath = root.path.hasSuffix("/") ? root.path : root.path + "/"
        guard resolved.path.hasPrefix(rootPath) else { return nil }
        // A symlink named a.png may point at a non-image: check the target too.
        guard mimeTypes[resolved.pathExtension.lowercased()] != nil else { return nil }
        return resolved
    }

    private func respond(_ task: WKURLSchemeTask, status: Int, url: URL?, mime: String = "text/plain",
                         body: Data = Data()) {
        let responseURL = url ?? URL(string: "\(Self.scheme)://\(Self.host)/")!
        let headers = [
            "Content-Type": mime,
            "Content-Length": String(body.count),
            "X-Content-Type-Options": "nosniff",
            "Cache-Control": "no-store",
        ]
        guard let response = HTTPURLResponse(url: responseURL, statusCode: status, httpVersion: "HTTP/1.1",
                                             headerFields: headers) else { return }
        task.didReceive(response)
        if !body.isEmpty { task.didReceive(body) }
        task.didFinish()
    }
}
