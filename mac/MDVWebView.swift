import AppKit
import WebKit

/// The editor's web view. Dropping Markdown files onto the window opens them
/// as documents (in this app) instead of letting WebKit try to navigate to
/// them. Every other drag (text, images, links) goes to the page unchanged.
final class MDVWebView: WKWebView {
    static let markdownExtensions: Set<String> = ["md", "markdown", "mdown", "mkd"]

    /// Markdown file URLs on the pasteboard, or nil when there are none.
    static func markdownFiles(on pasteboard: NSPasteboard) -> [URL]? {
        let options: [NSPasteboard.ReadingOptionKey: Any] = [.urlReadingFileURLsOnly: true]
        guard let urls = pasteboard.readObjects(forClasses: [NSURL.self], options: options) as? [URL] else {
            return nil
        }
        let markdown = urls.filter { markdownExtensions.contains($0.pathExtension.lowercased()) }
        return markdown.isEmpty ? nil : markdown
    }

    static func open(_ urls: [URL]) {
        for url in urls {
            NSDocumentController.shared.openDocument(withContentsOf: url, display: true) { _, _, error in
                if let error { NSApp.presentError(error) }
            }
        }
    }

    override func draggingEntered(_ sender: NSDraggingInfo) -> NSDragOperation {
        if Self.markdownFiles(on: sender.draggingPasteboard) != nil { return .copy }
        return super.draggingEntered(sender)
    }

    override func draggingUpdated(_ sender: NSDraggingInfo) -> NSDragOperation {
        if Self.markdownFiles(on: sender.draggingPasteboard) != nil { return .copy }
        return super.draggingUpdated(sender)
    }

    override func prepareForDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if Self.markdownFiles(on: sender.draggingPasteboard) != nil { return true }
        return super.prepareForDragOperation(sender)
    }

    override func performDragOperation(_ sender: NSDraggingInfo) -> Bool {
        if let urls = Self.markdownFiles(on: sender.draggingPasteboard) {
            DebugLog.info("drop: opening \(urls.count) markdown file(s)")
            Self.open(urls)
            return true
        }
        return super.performDragOperation(sender)
    }
}
