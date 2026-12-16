import AppKit
import UniformTypeIdentifiers
import WebKit

// Phase 2 actions of the editor window: formatting, export, share, and the
// validation of the toolbar and menu items that send them. They live on the
// window controller so menus and toolbar reach them through the responder
// chain (target nil).

extension EditorWindowController {
    private var mdDocument: MarkdownDocument? { document as? MarkdownDocument }

    // MARK: Formatting

    @objc func mdvFormat(_ sender: Any?) {
        var command: String?
        if let item = sender as? NSMenuItem {
            command = item.representedObject as? String
        } else if let item = sender as? NSToolbarItem {
            let raw = item.itemIdentifier.rawValue
            if raw.hasPrefix("mdv.format.") { command = String(raw.dropFirst("mdv.format.".count)) }
        }
        guard let command, FormatCommand.named(command) != nil else { return }
        guard chrome.formattingEnabled else {
            NSSound.beep()
            return
        }
        callPage("""
            if (!window.mdv || typeof window.mdv.format !== 'function') { return 'missing'; }
            return window.mdv.format(cmd) ? 'applied' : 'not applied';
            """, arguments: ["cmd": command]) { result in
            DebugLog.info("format \(command) -> \(result ?? "error")")
        }
    }

    /// `callPage` with the script's string result (nil on failure).
    func callPage(_ body: String, arguments: [String: Any], result: @escaping (String?) -> Void) {
        guard isReady else { return result(nil) }
        webView.callAsyncJavaScript(body, arguments: arguments, in: nil, in: .page) { outcome in
            switch outcome {
            case .success(let value): result(value as? String)
            case .failure(let error):
                DebugLog.error("JS call failed: \(error.localizedDescription)")
                result(nil)
            }
        }
    }

    // MARK: Validation

    @objc func validateToolbarItem(_ item: NSToolbarItem) -> Bool {
        switch item.action {
        case #selector(mdvFormat(_:)):
            return chrome.formattingEnabled
        case #selector(toggleReadMode(_:)):
            let reading = mdDocument?.readOnly == true
            item.label = reading ? "Edit" : "Read"
            item.image = WindowChrome.symbol(reading ? "pencil" : "book", item.label)
            return isReady
        case #selector(findInPage(_:)):
            return isReady
        case #selector(openInVSCode(_:)):
            return mdDocument?.fileURL != nil
        default:
            return true
        }
    }

    /// Called from `validateMenuItem` for every action it does not handle.
    func validateChromeMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(mdvFormat(_:)):
            return chrome.formattingEnabled
        case #selector(exportDocument(_:)), #selector(shareDocument(_:)), #selector(shareDocumentAsPDF(_:)):
            return isReady
        case #selector(toggleStatusBar(_:)):
            item.title = chrome.content.isStatusBarVisible ? "Hide Status Bar" : "Show Status Bar"
            return true
        case #selector(NSSplitViewController.toggleSidebar(_:)):
            item.title = chrome.isSidebarCollapsed ? "Show Sidebar" : "Hide Sidebar"
            return true
        default:
            return true
        }
    }

    override func setDocumentEdited(_ dirtyFlag: Bool) {
        super.setDocumentEdited(dirtyFlag)
        chrome?.documentEditedDidChange()
    }

    // MARK: Export

    @objc func exportDocument(_ sender: Any?) {
        guard let raw = (sender as? NSMenuItem)?.representedObject as? String,
              let format = ExportFormat(rawValue: raw) else { return }
        guard let window else { return }
        let panel = NSSavePanel()
        panel.title = "Export as \(format.displayName)"
        panel.prompt = "Export"
        panel.canCreateDirectories = true
        panel.isExtensionHidden = false
        panel.allowedContentTypes = [Self.contentType(for: format)]
        if let chosen = SettingsStore.shared.settings.exportFolderPath,
           FileManager.default.fileExists(atPath: chosen) {
            panel.directoryURL = URL(fileURLWithPath: chosen, isDirectory: true)
        } else if let folder = mdDocument?.fileURL?.deletingLastPathComponent() {
            panel.directoryURL = folder
        }
        panel.nameFieldStringValue = exportBaseName + "." + format.fileExtension
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, let url = panel.url, let self else { return }
            self.export(format, to: url) { error in
                if let error { self.presentExportError(error, format: format) }
            }
        }
    }

    private static func contentType(for format: ExportFormat) -> UTType {
        switch format {
        case .pdf: return .pdf
        case .html: return .html
        case .rtf: return .rtf
        case .txt: return .plainText
        case .docx: return UTType(filenameExtension: "docx") ?? .data
        }
    }

    /// Document name without extension ("Untitled" for a new document).
    var exportBaseName: String {
        if let url = mdDocument?.fileURL { return url.deletingPathExtension().lastPathComponent }
        return mdDocument?.displayName ?? "Untitled"
    }

    private func presentExportError(_ error: Error, format: ExportFormat) {
        DebugLog.error("export \(format.rawValue) failed: \(error.localizedDescription)")
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "The document could not be exported as \(format.displayName)."
        alert.informativeText = error.localizedDescription
        alert.addButton(withTitle: "OK")
        if let window, window.isVisible {
            alert.beginSheetModal(for: window, completionHandler: nil)
        } else {
            alert.runModal()
        }
    }

    private static func exportError(_ message: String) -> NSError {
        NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError,
                userInfo: [NSLocalizedDescriptionKey: message])
    }

    /// Refuses any destination that is the document itself or another
    /// Markdown file: exporting never writes Markdown.
    private func checkExportDestination(_ url: URL) -> NSError? {
        let target = url.standardizedFileURL.resolvingSymlinksInPath()
        if let source = mdDocument?.fileURL?.standardizedFileURL.resolvingSymlinksInPath(), source == target {
            return Self.exportError("Export cannot replace the document itself.")
        }
        if MDVWebView.markdownExtensions.contains(target.pathExtension.lowercased()) {
            return Self.exportError("Export does not write Markdown files. Use Save As instead.")
        }
        return nil
    }

    /// Writes `format` to `url` (no panel). Completion on the main thread.
    func export(_ format: ExportFormat, to url: URL, completion: @escaping (Error?) -> Void) {
        if let error = checkExportDestination(url) { return completion(error) }
        DebugLog.info("export \(format.rawValue) -> \(url.path)")
        switch format {
        case .pdf:
            renderPDF(to: url, completion: completion)
        case .html:
            pageString("exportHTML", what: "HTML") { result in
                completion(Self.write(result, to: url))
            }
        case .txt:
            pageString("plainText", what: "plain text") { result in
                completion(Self.write(result, to: url))
            }
        case .docx, .rtf:
            // Diagrams stay as their mermaid source here: textutil keeps no SVG images.
            pageString("exportHTMLPlain", what: format.displayName) { [weak self] result in
                switch result {
                case .failure(let error): completion(error)
                case .success(let html):
                    let folder = self?.mdDocument?.fileURL?.deletingLastPathComponent()
                    Self.convertWithTextutil(html: html, baseFolder: folder, format: format, to: url, completion: completion)
                }
            }
        }
    }

    /// Calls `mdv.<name>()` (which may return a Promise) and expects a string.
    private func pageString(_ name: String, what: String, _ done: @escaping (Result<String, Error>) -> Void) {
        guard isReady else { return done(.failure(Self.exportError("The editor is not ready yet."))) }
        let script = """
            const fn = window.mdv && window.mdv[name];
            if (typeof fn !== 'function') { return null; }
            return await fn.call(window.mdv);
            """
        webView.callAsyncJavaScript(script, arguments: ["name": name], in: nil, in: .page) { outcome in
            switch outcome {
            case .success(let value as String):
                done(.success(value))
            case .success:
                done(.failure(Self.exportError("This version of the editor cannot export \(what) (mdv.\(name) is missing).")))
            case .failure(let error):
                done(.failure(error))
            }
        }
    }

    private static func write(_ result: Result<String, Error>, to url: URL) -> Error? {
        switch result {
        case .failure(let error): return error
        case .success(let text):
            do {
                try Data(text.utf8).write(to: url, options: .atomic)
                return nil
            } catch {
                return error
            }
        }
    }

    /// HTML -> .docx / .rtf with the system's /usr/bin/textutil. The HTML is
    /// written to a private temp folder; relative images that pass the
    /// document-folder check are copied beside it and only they resolve. The output is produced in the
    /// temp folder and then moved over the destination.
    private static func convertWithTextutil(html: String, baseFolder: URL?, format: ExportFormat, to url: URL,
                                            completion: @escaping (Error?) -> Void) {
        DispatchQueue.global(qos: .userInitiated).async {
            let fm = FileManager.default
            let work = fm.temporaryDirectory.appendingPathComponent("MDViewerExport-\(UUID().uuidString)", isDirectory: true)
            var failure: Error?
            do {
                try fm.createDirectory(at: work, withIntermediateDirectories: true)
                defer { try? fm.removeItem(at: work) }
                // Images are vetted and copied into `assets` (AssetSchemeHandler.vetImages); <base> points there, never at
                // the document's folder, so textutil reads only those copies.
                let assets = work.appendingPathComponent("assets", isDirectory: true)
                try fm.createDirectory(at: assets, withIntermediateDirectories: true)
                var source = AssetSchemeHandler.vetImages(in: html, folder: baseFolder, into: assets)
                source = source.replacingOccurrences(of: "<base\\b[^>]*>", with: "", options: [.regularExpression, .caseInsensitive])
                if let head = source.range(of: "<head>", options: .caseInsensitive) {
                    let href = assets.absoluteString.replacingOccurrences(of: "\"", with: "%22")
                    source.insert(contentsOf: "<base href=\"\(href)\">", at: head.upperBound)
                }
                let input = work.appendingPathComponent("export.html")
                let output = work.appendingPathComponent("export.\(format.fileExtension)")
                try Data(source.utf8).write(to: input)
                let process = Process()
                process.executableURL = URL(fileURLWithPath: "/usr/bin/textutil")
                process.arguments = ["-convert", format.fileExtension, "-inputencoding", "UTF-8",
                                     "-output", output.path, input.path]
                let errors = Pipe()
                process.standardError = errors
                process.standardOutput = FileHandle.nullDevice
                try process.run()
                let message = errors.fileHandleForReading.readDataToEndOfFile()
                process.waitUntilExit()
                guard process.terminationStatus == 0, fm.fileExists(atPath: output.path) else {
                    let detail = String(decoding: message, as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
                    throw exportError("textutil failed (status \(process.terminationStatus)). \(detail)")
                }
                if fm.fileExists(atPath: url.path) {
                    _ = try fm.replaceItemAt(url, withItemAt: output)
                } else {
                    try fm.moveItem(at: output, to: url)
                }
            } catch {
                failure = error
            }
            DispatchQueue.main.async { completion(failure) }
        }
    }

    /// Paginated PDF through WebKit's print path (print styles apply);
    /// `createPDF` would give one tall page.
    func renderPDF(to url: URL, completion: @escaping (Error?) -> Void) {
        guard let doc = mdDocument, let window, isReady else {
            return completion(Self.exportError("The editor is not ready yet."))
        }
        let info = doc.printInfo.copy() as! NSPrintInfo
        info.jobDisposition = .save
        info.dictionary()[NSPrintInfo.AttributeKey.jobSavingURL] = url
        info.topMargin = 36
        info.bottomMargin = 36
        info.leftMargin = 36
        info.rightMargin = 36
        let op = makePrintOperation(info)
        op.showsPrintPanel = false
        op.showsProgressPanel = false
        op.jobTitle = exportBaseName
        PrintCompletion.run(op, for: window) { success in
            if success, FileManager.default.fileExists(atPath: url.path) {
                completion(nil)
            } else {
                completion(Self.exportError("The PDF could not be created."))
            }
        }
    }

    // MARK: Share

    @objc func shareDocument(_ sender: Any?) {
        guard let doc = mdDocument, let window else { return }
        doc.flushUnreportedEdits { [weak self] in
            guard let self else { return }
            if doc.fileURL != nil && !doc.isDocumentEdited {
                self.presentFilePicker()
                return
            }
            let alert = NSAlert()
            alert.messageText = doc.fileURL == nil
                ? "Save the document before sharing?"
                : "Save your changes before sharing?"
            alert.informativeText = "Sharing sends the file as it is saved on disk."
            alert.addButton(withTitle: "Save and Share")
            alert.addButton(withTitle: "Cancel")
            alert.beginSheetModal(for: window) { response in
                guard response == .alertFirstButtonReturn else { return }
                doc.save(withDelegate: self, didSave: #selector(self.document(_:didSaveForShare:contextInfo:)),
                         contextInfo: nil)
            }
        }
    }

    @objc func document(_ document: NSDocument, didSaveForShare didSave: Bool,
                        contextInfo: UnsafeMutableRawPointer?) {
        guard didSave, document.fileURL != nil, !document.isDocumentEdited else {
            DebugLog.info("share: save did not complete; not sharing")
            return
        }
        presentFilePicker()
    }

    private func presentFilePicker() {
        guard let url = mdDocument?.fileURL, let (view, rect) = chrome.shareAnchor() else { return }
        let picker = NSSharingServicePicker(items: [url])
        chrome.shareAsPDFHandler = { [weak self] in self?.shareAsPDF() }
        picker.delegate = chrome
        DebugLog.info("share: picker for \(url.path)")
        picker.show(relativeTo: rect, of: view, preferredEdge: .minY)
    }

    /// Reached when focus is outside the split view (the split view
    /// controller handles it first otherwise).
    @objc func toggleSidebar(_ sender: Any?) {
        chrome.split.toggleSidebar(sender)
    }

    /// View > Show/Hide Status Bar (this window only; Settings sets the default).
    @objc func toggleStatusBar(_ sender: Any?) {
        chrome.content.setStatusBarVisible(!chrome.content.isStatusBarVisible)
    }

    /// File > Share as PDF...
    @objc func shareDocumentAsPDF(_ sender: Any?) { shareAsPDF() }

    /// Renders a temporary PDF and offers it in a second picker.
    func shareAsPDF() {
        makeTemporaryPDF { [weak self] result in
            guard let self else { return }
            switch result {
            case .failure(let error):
                self.presentExportError(error, format: .pdf)
            case .success(let pdf):
                guard let (view, rect) = self.chrome.shareAnchor() else { return }
                let picker = NSSharingServicePicker(items: [pdf])
                DebugLog.info("share: PDF picker for \(pdf.path)")
                picker.show(relativeTo: rect, of: view, preferredEdge: .minY)
            }
        }
    }

    /// `<tmp>/MD Viewer Share/<uuid>/<name>.pdf`
    func makeTemporaryPDF(_ done: @escaping (Result<URL, Error>) -> Void) {
        let folder = FileManager.default.temporaryDirectory
            .appendingPathComponent("MD Viewer Share", isDirectory: true)
            .appendingPathComponent(UUID().uuidString, isDirectory: true)
        do {
            try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        } catch {
            return done(.failure(error))
        }
        let url = folder.appendingPathComponent(exportBaseName + ".pdf")
        renderPDF(to: url) { error in
            if let error { done(.failure(error)) } else { done(.success(url)) }
        }
    }

    // MARK: Test hook

    /// With a debug log configured, `-MDVSelfTestExportDir <dir>` exports every
    /// format into <dir> (no panels) a few seconds after the page is ready, and
    /// renders the share PDF; results go to the debug log.
    func runChromeSelfTestIfRequested() {
        runStepSelfTestIfRequested()
        runResizeSelfTestIfRequested()
        guard DebugLog.testHooksEnabled,
              let dir = UserDefaults.standard.string(forKey: "MDVSelfTestExportDir"), !dir.isEmpty else { return }
        let folder = URL(fileURLWithPath: dir, isDirectory: true)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in
            self?.selfTestExport(ExportFormat.allCases, into: folder)
        }
    }

    /// `-MDVSelfTestSteps "step;step;..."` (debug log only): runs window
    /// actions in-process, 2.5 s apart, logging the chrome state after each.
    /// Steps: toggleSidebar, size:WxH, read, format:<cmd>, zoomIn, zoomOut,
    /// actual, outline:<row>, export:<format>:<path>, state, verifyText
    /// (compare mdv.getText() with the disk bytes; never writes),
    /// snapshot:<png path>, save (saveDocument:), close (performClose:).
    func runStepSelfTestIfRequested() {
        guard DebugLog.testHooksEnabled,
              let raw = UserDefaults.standard.string(forKey: "MDVSelfTestSteps"), !raw.isEmpty else { return }
        let steps = raw.split(separator: ";").map(String.init)
        for (offset, step) in steps.enumerated() {
            DispatchQueue.main.asyncAfter(deadline: .now() + 2.5 * Double(offset + 1)) { [weak self] in
                self?.runSelfTestStep(step, number: offset + 1)
            }
        }
    }

    private func runSelfTestStep(_ step: String, number: Int) {
        let parts = step.split(separator: ":", maxSplits: 2).map(String.init)
        switch parts.first ?? "" {
        case "toggleSidebar": chrome.split.toggleSidebar(nil)
        case "size":
            let dims = (parts.count > 1 ? parts[1] : "").split(separator: "x").compactMap { Double($0) }
            if dims.count == 2, let window {
                var frame = window.frame
                frame.origin.y += frame.height - dims[1]
                frame.size = NSSize(width: dims[0], height: dims[1])
                window.setFrame(frame, display: true)
            }
        case "read": toggleReadMode(nil)
        case "format":
            let item = NSMenuItem()
            item.representedObject = parts.count > 1 ? parts[1] : ""
            mdvFormat(item)
        case "zoomIn": mdvZoomIn(nil)
        case "zoomOut": mdvZoomOut(nil)
        case "actual": mdvActualSize(nil)
        case "outline": chrome.outline.selectRowAsUser(Int(parts.count > 1 ? parts[1] : "") ?? 0)
        case "share": shareDocument(nil)
        case "toolbarFormat", "overflowFormat":
            let id = WindowChrome.formatID(parts.count > 1 ? parts[1] : "")
            if let item = window?.toolbar?.items.first(where: { $0.itemIdentifier == id }) {
                mdvFormat(parts[0] == "toolbarFormat" ? item as Any : item.menuFormRepresentation as Any)
            }
        case "chainSidebar":
            let responder = window?.firstResponder
            let handled = responder?.tryToPerform(#selector(NSSplitViewController.toggleSidebar(_:)), with: nil) ?? false
            DebugLog.info("selftest: firstResponder=\(responder.map { String(describing: type(of: $0)) } ?? "nil") toggleSidebar handled=\(handled)")
        case "verifyText": verifyTextAgainstDisk()
        case "snapshot": if parts.count > 1 { snapshotWindow(to: URL(fileURLWithPath: parts[1])) { _ in } }
        case "save":
            DebugLog.info("selftest: step saveDocument")
            (document as? NSDocument)?.save(nil)
        case "close":
            DebugLog.info("selftest: step performClose")
            window?.performClose(nil)
        case "export":
            if parts.count == 3, let format = ExportFormat(rawValue: parts[1]) {
                let url = URL(fileURLWithPath: parts[2])
                export(format, to: url) { error in
                    DebugLog.info("selftest: step export \(format.rawValue) -> \(error?.localizedDescription ?? "ok")")
                }
            }
        default:
            if !runPhase3Step(parts) { DebugLog.error("selftest: unknown step \(step)") }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.2) { [weak self] in
            self?.logChromeState("step \(number) \(step)")
        }
    }

    /// Non-writing check: what a save WOULD write (`mdv.getText()` from the
    /// real WKWebView) against the file's bytes on disk. Logs SAME or DIFF
    /// with lengths and the first differing line number (never content).
    private func verifyTextAgainstDisk() {
        guard let url = (document as? NSDocument)?.fileURL else {
            return DebugLog.error("selftest: verifyText no file")
        }
        let disk = (try? Data(contentsOf: url)).map { String(decoding: $0, as: UTF8.self) } ?? ""
        fetchText { result in
            switch result {
            case .success(let text):
                if text == disk {
                    DebugLog.info("selftest: verifyText SAME bytes=\(disk.utf8.count) \(url.path)")
                } else {
                    let a = text.components(separatedBy: "\n"), b = disk.components(separatedBy: "\n")
                    let line = (zip(a, b).enumerated().first { $0.element.0 != $0.element.1 }?.offset ?? min(a.count, b.count)) + 1
                    DebugLog.error("selftest: verifyText DIFF page=\(text.utf8.count) disk=\(disk.utf8.count)"
                        + " firstDiffLine=\(line) \(url.path)")
                }
            case .failure(let error):
                DebugLog.error("selftest: verifyText failed \(error.localizedDescription)")
            }
        }
    }

    /// In-process window image for tests on a locked screen (where
    /// `screencapture -l` gets no WebKit pixels): the window frame view via
    /// cacheDisplay (toolbar, sidebar, status bar), with a fresh
    /// `WKWebView.takeSnapshot` of the web view composited over the web area.
    /// The web area is cleared first, so pixels cached from an earlier frame
    /// can never show through; a snapshot whose size does not match the web
    /// view (taken before WebKit caught up with a resize) is reported, not
    /// stretched into place.
    func snapshotWindow(to url: URL, done: @escaping (Bool) -> Void) {
        guard let window, let frameView = window.contentView?.superview else { return done(false) }
        frameView.layoutSubtreeIfNeeded()
        frameView.displayIfNeeded()
        let rep = frameView.bitmapImageRepForCachingDisplay(in: frameView.bounds)
        guard let rep else {
            DebugLog.error("selftest: snapshot no bitmap")
            return done(false)
        }
        frameView.cacheDisplay(in: frameView.bounds, to: rep)
        // The raw capture, before the web area is replaced: shows whether any
        // stale pixels came from the capture itself.
        try? rep.representation(using: .png, properties: [:])?
            .write(to: url.deletingPathExtension().appendingPathExtension("raw.png"))
        var webRect = frameView.convert(webView.bounds, from: webView)
        if frameView.isFlipped { webRect.origin.y = frameView.bounds.height - webRect.maxY }
        // Web area in top-left window coordinates (points).
        let topLeft = "web=\(Int(webRect.minX)),\(Int(frameView.bounds.height - webRect.maxY)),\(Int(webRect.width)),\(Int(webRect.height))"
        let config = WKSnapshotConfiguration()
        config.rect = webView.bounds
        config.afterScreenUpdates = true
        let expected = webView.bounds.size
        webView.takeSnapshot(with: config) { image, error in
            let sizeOK = image.map { abs($0.size.width - expected.width) < 1 && abs($0.size.height - expected.height) < 1 } ?? false
            if let image, let tiff = image.tiffRepresentation, let webRep = NSBitmapImageRep(data: tiff) {
                try? webRep.representation(using: .png, properties: [:])?
                    .write(to: url.deletingPathExtension().appendingPathExtension("web.png"))
            }
            if let context = NSGraphicsContext(bitmapImageRep: rep) {
                NSGraphicsContext.saveGraphicsState()
                NSGraphicsContext.current = context
                context.compositingOperation = .copy
                (window.backgroundColor ?? .textBackgroundColor).setFill()
                webRect.fill()
                context.compositingOperation = .sourceOver
                if let image, sizeOK { image.draw(in: webRect) }
                context.flushGraphics()
                NSGraphicsContext.restoreGraphicsState()
            }
            let ok = (try? rep.representation(using: .png, properties: [:])?.write(to: url)) != nil
            DebugLog.info("selftest: snapshot \(ok ? "ok" : "failed") page=\(image != nil ? "yes" : "no")"
                + " pageSize=\(image.map { "\(Int($0.size.width))x\(Int($0.size.height))" } ?? "none")"
                + " webView=\(Int(expected.width))x\(Int(expected.height)) sizeMatch=\(sizeOK) \(topLeft)"
                + " \(error?.localizedDescription ?? "") appearance=\(window.effectiveAppearance.name.rawValue) \(url.path)")
            done(ok && sizeOK)
        }
    }

    func logChromeState(_ label: String) {
        guard let window else { return }
        let bold = FormatCommand.named("bold")!.menuItem()
        let read = NSMenuItem(title: "Read Mode", action: #selector(toggleReadMode(_:)), keyEquivalent: "")
        let readEnabled = validateMenuItem(read)
        let items = window.toolbar?.items ?? []
        let toolbar = items.map { item -> String in
            let enabled = item.action != nil ? validateToolbarItem(item) : item.isEnabled
            return "\(item.itemIdentifier.rawValue.replacingOccurrences(of: "mdv.", with: ""))=\(enabled ? 1 : 0)"
        }
        let visible = window.toolbar?.visibleItems?.count ?? 0
        let bar = chrome.statusBar
        let selected = chrome.outline.selectedHeadingIndex.map(String.init) ?? "none"
        DebugLog.info("selftest: \(label) | frame=\(Int(window.frame.width))x\(Int(window.frame.height))"
            + " sidebarCollapsed=\(chrome.isSidebarCollapsed) canFormat=\(chrome.canFormat)"
            + " formatMenu=\(validateChromeMenuItem(bold)) readMenu=\(readEnabled)/\(read.state == .on)"
            + " zoom=\(webView.pageZoom) outlineSel=\(selected)"
            + " status=[\(bar.statsLabel.stringValue)] [\(bar.reasonLabel.stringValue)] [\(bar.saveLabel.stringValue)]"
            + " toolbarVisible=\(visible)/\(items.count) \(toolbar.joined(separator: ","))")
    }

    private func selfTestExport(_ formats: [ExportFormat], into folder: URL) {
        guard let format = formats.first else {
            makeTemporaryPDF { result in
                switch result {
                case .success(let url): DebugLog.info("selftest: share pdf ok \(url.path)")
                case .failure(let error): DebugLog.error("selftest: share pdf failed \(error.localizedDescription)")
                }
            }
            return
        }
        let url = folder.appendingPathComponent("selftest-\(exportBaseName).\(format.fileExtension)")
        export(format, to: url) { [weak self] error in
            if let error {
                DebugLog.error("selftest: export \(format.rawValue) failed: \(error.localizedDescription)")
            } else {
                DebugLog.info("selftest: export \(format.rawValue) ok \(url.path)")
            }
            self?.selfTestExport(Array(formats.dropFirst()), into: folder)
        }
    }
}

/// Bridges NSPrintOperation's didRun selector to a closure and keeps itself
/// alive until the operation finishes.
private final class PrintCompletion: NSObject {
    private var done: ((Bool) -> Void)?
    private var keepAlive: PrintCompletion?

    static func run(_ op: NSPrintOperation, for window: NSWindow, done: @escaping (Bool) -> Void) {
        let bridge = PrintCompletion()
        bridge.done = done
        bridge.keepAlive = bridge
        op.runModal(for: window, delegate: bridge,
                    didRun: #selector(printOperationDidRun(_:success:contextInfo:)), contextInfo: nil)
    }

    /// AppKit may call this on the print operation's own thread; hop to main.
    @objc func printOperationDidRun(_ op: NSPrintOperation, success: Bool, contextInfo: UnsafeMutableRawPointer?) {
        DispatchQueue.main.async {
            self.done?(success)
            self.done = nil
            self.keepAlive = nil
        }
    }
}
