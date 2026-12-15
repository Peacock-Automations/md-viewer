import AppKit

/// Shared document controller (instantiated in main.swift before the app runs,
/// which makes it `NSDocumentController.shared`).
///
/// On Quit, AppKit's own review autosaves every *edited* document (our
/// MarkdownDocument.autosave override fetches the page text first). What AppKit
/// cannot see are edits the page made after a save without re-posting
/// `dirty: true`; the document then looks clean. `flushBeforeTermination` is
/// called from `applicationShouldTerminate` to catch those: it compares each
/// such document's page text with disk, autosaves the ones that differ, and
/// then lets termination continue.
final class DocumentController: NSDocumentController {
    /// Returns false when there is nothing to do; otherwise starts the flush and
    /// calls `reply(true)` (or `reply(false)` after presenting a save error).
    func flushBeforeTermination(reply: @escaping (Bool) -> Void) -> Bool {
        if !MarkdownDocument.autosavesInPlace { return flushAskingBeforeTermination(reply: reply) }
        let docs = documents.compactMap { $0 as? MarkdownDocument }
            .filter { $0.isDocumentEdited || $0.mayHaveUnreportedEdits }
        guard !docs.isEmpty else { return false }
        DebugLog.info("quit: flushing \(docs.count) document(s)")
        let group = DispatchGroup()
        var ok = true
        for doc in docs {
            group.enter()
            doc.flushUnreportedEdits {
                guard doc.isDocumentEdited, doc.hasUnautosavedChanges else { return group.leave() }
                doc.autosave(withImplicitCancellability: false) { error in
                    if let error {
                        ok = false
                        DebugLog.error("quit: autosave failed: \(error.localizedDescription)")
                        doc.presentError(error)
                    }
                    group.leave()
                }
            }
        }
        group.notify(queue: .main) {
            DebugLog.info("quit: flush finished ok=\(ok)")
            reply(ok)
        }
        return true
    }

    /// Settings > Editor > Autosave off ("ask on close"). AppKit's own quit
    /// review has already asked about every document it knows is edited; only
    /// documents whose edits went unreported can still hold changes. Find
    /// those, and ask about them with the standard review instead of
    /// autosaving (which would write elsewhere, not to the file).
    private var askReply: ((Bool) -> Void)?

    private func flushAskingBeforeTermination(reply: @escaping (Bool) -> Void) -> Bool {
        let docs = documents.compactMap { $0 as? MarkdownDocument }.filter { $0.mayHaveUnreportedEdits }
        guard !docs.isEmpty else { return false }
        let group = DispatchGroup()
        for doc in docs {
            group.enter()
            doc.flushUnreportedEdits { group.leave() }
        }
        group.notify(queue: .main) {
            guard docs.contains(where: { $0.isDocumentEdited }) else { return reply(true) }
            DebugLog.info("quit: unreported edits found; asking (autosave off)")
            self.askReply = reply
            self.reviewUnsavedDocuments(withAlertTitle: nil, cancellable: true, delegate: self,
                                        didReviewAllSelector: #selector(self.documentController(_:didReviewAll:contextInfo:)),
                                        contextInfo: nil)
        }
        return true
    }

    @objc private func documentController(_ controller: NSDocumentController, didReviewAll: Bool,
                                          contextInfo: UnsafeMutableRawPointer?) {
        let reply = askReply
        askReply = nil
        reply?(didReviewAll)
    }
}
