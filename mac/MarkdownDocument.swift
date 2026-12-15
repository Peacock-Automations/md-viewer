import AppKit
import UniformTypeIdentifiers

/// One Markdown file. Owns the on-disk state; the editor buffer lives in the
/// web view (see EditorWindowController and CONTRACT.md).
///
/// Dirty tracking
/// --------------
/// NSDocument's change count is driven only by the web side's `dirty`
/// messages (there is no NSUndoManager on the document, so WebKit's own
/// undo registrations cannot move it). We never write a file unless an edit
/// was reported, and even then we skip the write when the serialized text is
/// identical to what is already on disk.
///
/// Saving without blocking the main thread
/// ---------------------------------------
/// `data(ofType:)` is synchronous but the text lives in JavaScript. We never
/// spin a run loop to wait for WebKit. Instead the save ENTRY points
/// (`autosave(withImplicitCancellability:completionHandler:)`, the
/// delegate-style `save(to:ofType:for:delegate:didSave:contextInfo:)` used by
/// Save / Save As / close, and `duplicate`) first fetch `mdv.getText()` with
/// `callAsyncJavaScript`, keep it in `preparedText`, and then call super inside
/// `continueActivity` so NSDocument treats it as the same activity. The write
/// funnel `save(to:ofType:for:completionHandler:)` and `data(ofType:)` then
/// only read that snapshot. Fetching inside the funnel and calling super later
/// deadlocked (super waits on the file access its own caller holds).
/// Quitting needs one more step; see DocumentController.
final class MarkdownDocument: NSDocument {
    static let markdownType = "net.daringfireball.markdown"

    /// Text exactly as last read from or written to `fileURL`.
    private(set) var diskText: String = ""
    /// Snapshot taken by a save entry point, consumed by the save funnel.
    private var preparedText: String?
    /// `dirtyReports` when `preparedText` was requested.
    private var preparedAtReport = 0
    /// Count of `dirty: true` messages. A save compares it with
    /// `preparedAtReport` to notice an edit reported after its text was fetched.
    private var dirtyReports = 0
    /// Snapshot handed to `data(ofType:)` while a write is in flight.
    private var pendingSaveText: String?
    /// Last state the page reported via `{type: "dirty"}`.
    private var jsDirty = false
    /// True once we have saved since the last load. The contract does not say
    /// whether the page resets its dirty baseline on save, so after a save we
    /// cannot rely on a fresh `dirty: true` for later edits; see `flushUnreportedEdits`.
    private var savedSinceLoad = false
    /// Read Mode (Cmd+E). Rule-3 read-only ("Editing would reformat") is JS-side.
    var readOnly = false

    var editor: EditorWindowController? {
        windowControllers.first { $0 is EditorWindowController } as? EditorWindowController
    }

    override init() {
        super.init()
        // No document undo manager: WebKit would otherwise register edits on it
        // and NSDocument would change the edited state behind the page's back.
        hasUndoManager = false
    }

    /// Settings > Editor > Autosave: on (default) saves in place; off asks on close.
    override class var autosavesInPlace: Bool { SettingsStore.shared.settings.autosave }

    /// Read Mode default from Settings applies once, on the first read.
    private var hasReadOnce = false

    override func makeWindowControllers() {
        addWindowController(EditorWindowController())
    }

    // MARK: Reading

    override func read(from data: Data, ofType typeName: String) throws {
        // Lossless decode (keeps a BOM as U+FEFF) plus a strict validity check:
        // a non-UTF-8 file is refused instead of being silently repaired and
        // later written back changed.
        let text = String(decoding: data, as: UTF8.self)
        guard Data(text.utf8) == data else {
            throw NSError(domain: NSCocoaErrorDomain,
                          code: NSFileReadInapplicableStringEncodingError,
                          userInfo: [NSStringEncodingErrorKey: String.Encoding.utf8.rawValue,
                                     NSLocalizedDescriptionKey: "This file is not valid UTF-8 text."])
        }
        diskText = text
        jsDirty = false
        savedSinceLoad = false
        if !hasReadOnce {
            hasReadOnce = true
            readOnly = SettingsStore.shared.settings.openInReadMode
        }
        DebugLog.info("read \(fileURL?.path ?? "(untitled)") bytes=\(data.count)")
        // On first open there is no window yet; the editor loads on `ready`.
        // On revert / external reload this pushes the new text into the page.
        editor?.loadDocumentIntoPage()
    }

    // MARK: Writing

    override func data(ofType typeName: String) throws -> Data {
        if let text = pendingSaveText { return Data(text.utf8) }
        if !hasReportedEdits { return Data(diskText.utf8) }
        throw snapshotError
    }

    override func fileNameExtension(forType typeName: String,
                                    saveOperation: NSDocument.SaveOperationType) -> String? {
        "md"
    }

    override func writableTypes(for saveOperation: NSDocument.SaveOperationType) -> [String] {
        [Self.markdownType]
    }

    // Entry points. These run before NSDocument starts its file access for the
    // write, so waiting for WebKit here cannot deadlock. (Fetching the text
    // inside `save(to:ofType:for:completionHandler:)` and calling super later
    // did deadlock: super waits for the file access its own caller holds.)

    override func autosave(withImplicitCancellability autosavingIsImplicitlyCancellable: Bool,
                           completionHandler: @escaping (Error?) -> Void) {
        // An unedited document is never written: succeed without touching it.
        if fileURL != nil && !isDocumentEdited && !jsDirty {
            DebugLog.info("autosave skipped (not edited)")
            return completionHandler(nil)
        }
        prepareSnapshot {
            self.continueActivity {
                super.autosave(withImplicitCancellability: autosavingIsImplicitlyCancellable) { error in
                    self.preparedText = nil
                    completionHandler(error)
                }
            }
        }
    }

    override func save(to url: URL, ofType typeName: String, for saveOperation: NSDocument.SaveOperationType,
                       delegate: Any?, didSave didSaveSelector: Selector?, contextInfo: UnsafeMutableRawPointer?) {
        DebugLog.info("save requested op=\(saveOperation.rawValue) edited=\(isDocumentEdited) \(url.path)")
        prepareSnapshot {
            self.continueActivity {
                super.save(to: url, ofType: typeName, for: saveOperation, delegate: delegate,
                           didSave: didSaveSelector, contextInfo: contextInfo)
            }
        }
    }

    /// The funnel every write goes through. Synchronous with respect to the
    /// page: it only consumes the snapshot prepared by an entry point.
    override func save(to url: URL, ofType typeName: String,
                       for saveOperation: NSDocument.SaveOperationType,
                       completionHandler: @escaping (Error?) -> Void) {
        let inPlace = (saveOperation == .saveOperation || saveOperation == .autosaveInPlaceOperation)
            && url == fileURL
        // Never edited since it was read: complete successfully without
        // writing (no bytes, no mtime change, no page involvement).
        if inPlace && !isDocumentEdited && !jsDirty && !savedSinceLoad {
            DebugLog.info("save skipped (not edited) op=\(saveOperation.rawValue) \(url.path)")
            preparedText = nil
            return completionHandler(nil)
        }
        let text: String
        // Edits reported after this point are not in `text`.
        let fetchedAtReport = preparedText != nil ? preparedAtReport : dirtyReports
        if let prepared = preparedText {
            text = prepared
        } else if !hasReportedEdits {
            text = diskText
        } else {
            DebugLog.error("save without a snapshot op=\(saveOperation.rawValue)")
            return completionHandler(snapshotError)
        }
        if inPlace && text == diskText {
            // Nothing changed relative to disk: do not touch the file.
            DebugLog.info("save skipped (identical to disk) op=\(saveOperation.rawValue) \(url.path)")
            updateChangeCount(.changeCleared)
            return completionHandler(nil)
        }
        pendingSaveText = text
        super.save(to: url, ofType: typeName, for: saveOperation) { error in
            self.pendingSaveText = nil
            self.preparedText = nil
            if let error {
                DebugLog.error("save failed: \(error.localizedDescription)")
            } else if saveOperation != .saveToOperation && saveOperation != .autosaveElsewhereOperation {
                // The document now lives at `url` with this content.
                self.diskText = text
                self.savedSinceLoad = true
                // The page re-arms its dirty post on getText(); either way later
                // edits are caught by dirty:true or flushUnreportedEdits.
                if self.dirtyReports != fetchedAtReport {
                    // An edit was reported after the text was fetched (the page
                    // posts dirty only once per transition), so it is not on disk.
                    // NSDocument clears the change count when the save returns;
                    // mark the document edited again after that.
                    DebugLog.info("edit reported during save; keeping the document edited")
                    DispatchQueue.main.async {
                        if !self.isDocumentEdited { self.updateChangeCount(.changeDone) }
                    }
                } else if url == self.fileURL {
                    self.jsDirty = false
                }
                DebugLog.info("saved \(url.path) bytes=\(text.utf8.count) op=\(saveOperation.rawValue)")
            }
            completionHandler(error)
        }
    }

    /// Fetches the page text into `preparedText` (nil on failure; the save
    /// funnel then reports the error).
    private func prepareSnapshot(_ then: @escaping () -> Void) {
        preparedAtReport = dirtyReports
        snapshotText { result in
            switch result {
            case .success(let text): self.preparedText = text
            case .failure(let error):
                self.preparedText = nil
                DebugLog.error("snapshot failed: \(error.localizedDescription)")
            }
            then()
        }
    }

    private var snapshotError: NSError {
        NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError,
                userInfo: [NSLocalizedDescriptionKey: "The editor text could not be read, so the document was not saved."])
    }

    override func duplicate(withDelegate delegate: Any?, didDuplicate didDuplicateSelector: Selector?,
                            contextInfo: UnsafeMutableRawPointer?) {
        snapshotText { result in
            switch result {
            case .failure(let error):
                self.presentError(error)
            case .success(let text):
                self.pendingSaveText = text
                self.continueActivity {
                    super.duplicate(withDelegate: delegate, didDuplicate: didDuplicateSelector, contextInfo: contextInfo)
                }
                // Clear on the next turn in case super finishes the write asynchronously.
                DispatchQueue.main.async { self.pendingSaveText = nil }
            }
        }
    }

    /// The page told us about an edit at some point since the last load.
    private var hasReportedEdits: Bool { jsDirty || savedSinceLoad || isDocumentEdited }

    /// Text to save. Clean documents use the exact disk bytes (no serializer
    /// involvement); edited ones ask the page.
    func snapshotText(_ done: @escaping (Result<String, Error>) -> Void) {
        guard hasReportedEdits else { return done(.success(diskText)) }
        guard let editor, editor.isReady else {
            return done(.failure(NSError(
                domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError,
                userInfo: [NSLocalizedDescriptionKey: "The editor is not ready; the document was not saved."])))
        }
        editor.fetchText(done)
    }

    // MARK: Dirty state from the page

    func pageReportedDirty(_ dirty: Bool) {
        // Every message is a real state change: getText() never posts one, and
        // the page posts only on transitions, so dropping one (e.g. while a
        // getText fetch is in flight) would leave a later edit unreported.
        jsDirty = dirty
        if dirty {
            dirtyReports += 1
            if !isDocumentEdited { updateChangeCount(.changeDone) }
        } else if !savedSinceLoad {
            // Back to the loaded text and nothing was written since: truly clean.
            updateChangeCount(.changeCleared)
        } else if !isDocumentEdited {
            // "Clean" means equal to the LOADED text, but disk now holds a later
            // save (e.g. the user undid back to the original). Mark edited; the
            // save funnel writes only if the text really differs from disk.
            updateChangeCount(.changeDone)
        }
    }

    /// Safety net for the contract gap: nothing tells the page a save finished,
    /// so after a save it may not send a new `dirty: true` for later edits
    /// (the current web/src re-arms its dirty post inside getText(), but the
    /// shell does not depend on that). Before closing, quitting or when the
    /// window loses focus, compare the page text to disk and mark the document
    /// edited if they differ. Only runs after a real reported edit.
    var mayHaveUnreportedEdits: Bool { savedSinceLoad && !isDocumentEdited }

    func flushUnreportedEdits(_ done: @escaping () -> Void) {
        guard savedSinceLoad, !isDocumentEdited, editor?.isReady == true else { return done() }
        snapshotText { [weak self] result in
            if let self, case .success(let text) = result, text != self.diskText {
                DebugLog.info("unreported edits found; marking edited")
                self.updateChangeCount(.changeDone)
            }
            done()
        }
    }

    override func canClose(withDelegate delegate: Any, shouldClose shouldCloseSelector: Selector?,
                           contextInfo: UnsafeMutableRawPointer?) {
        flushUnreportedEdits {
            super.canClose(withDelegate: delegate, shouldClose: shouldCloseSelector, contextInfo: contextInfo)
        }
    }

    /// The web content process died and the page is being reloaded from
    /// `diskText`. Whatever the page held is gone, so the document's state is
    /// reset to "page == disk" (clean, matching what the reloaded page shows). Returns true when unsaved edits were lost,
    /// so the caller can tell the user instead of discarding them silently.
    func editorProcessDidTerminate() -> Bool {
        let lostEdits = isDocumentEdited || jsDirty
        jsDirty = false
        savedSinceLoad = false
        preparedText = nil
        // Clear now, not on the reload's dirty:false: until the new page is
        // ready an autosave would otherwise try (and fail) to fetch its text.
        if isDocumentEdited { updateChangeCount(.changeCleared) }
        return lostEdits
    }

    // MARK: External changes

    /// Called by NSFileCoordination on NSDocument's presenter queue (not main).
    /// Our own coordinated saves do not trigger it, and metadata-only changes
    /// are filtered by comparing content.
    override func presentedItemDidChange() {
        guard let url = fileURL else { return }
        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            guard let self else { return }
            var coordinationError: NSError?
            var data: Data?
            NSFileCoordinator(filePresenter: self).coordinate(
                readingItemAt: url, options: [], error: &coordinationError) { readURL in
                data = try? Data(contentsOf: readURL)
            }
            DispatchQueue.main.async { self.diskDidChange(data) }
        }
    }

    private func diskDidChange(_ data: Data?) {
        guard let data else { return }  // deleted or unreadable: keep the buffer
        let text = String(decoding: data, as: UTF8.self)
        if text == diskText || text == pendingSaveText { return }  // our own save or metadata only
        // Decide on real buffer state: after a save the page may hold edits
        // it has not reported, so compare its text with disk first.
        flushUnreportedEdits { [weak self] in
            guard let self else { return }
            if self.isDocumentEdited {
                DebugLog.info("external change while dirty -> reload bar")
                self.editor?.callPage("window.mdv.externalChange()")
            } else if SettingsStore.shared.settings.askBeforeReload {
                DebugLog.info("external change while clean -> ask")
                self.askToReload()
            } else {
                DebugLog.info("external change while clean -> silent reload")
                self.reloadFromDisk()
            }
        }
    }

    /// Settings > Files > "Ask": a sheet instead of the silent reload. Keeping
    /// the current text leaves the window as it is (nothing is written).
    private var reloadAlertShown = false
    private func askToReload() {
        guard !reloadAlertShown else { return }
        guard let window = editor?.window, window.isVisible else { return reloadFromDisk() }
        reloadAlertShown = true
        let alert = NSAlert()
        alert.messageText = "\(displayName ?? "This document") changed on disk."
        alert.informativeText = "Reload it to see the new version, or keep showing the current text."
        alert.addButton(withTitle: "Reload")
        alert.addButton(withTitle: "Keep Current")
        alert.beginSheetModal(for: window) { [weak self] response in
            guard let self else { return }
            self.reloadAlertShown = false
            if response == .alertFirstButtonReturn { self.reloadFromDisk() }
        }
    }

    /// Re-read the file (coordinated) and push it to the page. Used for the
    /// silent reload and for the page's "Reload (lose edits)" button.
    func reloadFromDisk() {
        guard let url = fileURL, let type = fileType else { return }
        do {
            try revert(toContentsOf: url, ofType: type)  // calls read(from:) -> page load
        } catch {
            DebugLog.error("reload failed: \(error.localizedDescription)")
            presentError(error)
        }
    }

    // MARK: Commands

    /// "Open in Editor": the app chosen in Settings > Files (VS Code by default).
    func openInExternalEditor() {
        guard let url = fileURL else {
            NSSound.beep()
            DebugLog.info("open in editor: untitled document, nothing to open")
            return
        }
        let open = {
            let workspace = NSWorkspace.shared
            guard let app = SettingsStore.shared.externalEditorURL else {
                workspace.activateFileViewerSelecting([url])
                return
            }
            workspace.open([url], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration()) { _, error in
                if let error {
                    DebugLog.error("open in editor failed: \(error.localizedDescription)")
                    DispatchQueue.main.async { workspace.activateFileViewerSelecting([url]) }
                }
            }
        }
        // The other app reads the file from disk, so write pending edits first.
        guard isDocumentEdited else { return open() }
        if Self.autosavesInPlace {
            autosave(withImplicitCancellability: false) { _ in open() }
        } else {
            // Without autosave-in-place, autosave writes elsewhere: do a real
            // save of the file itself.
            pendingAfterSave = open
            save(withDelegate: self, didSave: #selector(document(_:didSaveForEditor:contextInfo:)), contextInfo: nil)
        }
    }

    private var pendingAfterSave: (() -> Void)?

    @objc private func document(_ document: NSDocument, didSaveForEditor didSave: Bool,
                                contextInfo: UnsafeMutableRawPointer?) {
        let action = pendingAfterSave
        pendingAfterSave = nil
        if didSave { action?() }
    }

    func copyAsMarkdown() {
        snapshotText { result in
            switch result {
            case .success(let text):
                let pasteboard = NSPasteboard.general
                pasteboard.clearContents()
                pasteboard.setString(text, forType: .string)
                pasteboard.setString(text, forType: NSPasteboard.PasteboardType(Self.markdownType))
            case .failure(let error):
                DebugLog.error("copy as markdown failed: \(error.localizedDescription)")
                NSSound.beep()
            }
        }
    }

    // MARK: Printing

    override func printOperation(withSettings printSettings: [NSPrintInfo.AttributeKey: Any]) throws -> NSPrintOperation {
        guard let editor else { throw NSError(domain: NSCocoaErrorDomain, code: NSFeatureUnsupportedError) }
        let info = printInfo.copy() as! NSPrintInfo
        info.dictionary().addEntries(from: printSettings)
        return editor.makePrintOperation(info)
    }
}
