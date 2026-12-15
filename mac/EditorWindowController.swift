import AppKit
import WebKit

/// Forwards script messages without the content controller retaining the
/// window controller (WKUserContentController holds handlers strongly).
private final class WeakScriptHandler: NSObject, WKScriptMessageHandler {
    weak var target: EditorWindowController?
    init(_ target: EditorWindowController) { self.target = target }
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
        target?.didReceive(message)
    }
}

/// One window: a WKWebView running the bundled editor (Resources/web), wired
/// to its MarkdownDocument through the bridge in CONTRACT.md.
final class EditorWindowController: NSWindowController, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate {
    private static let messageName = "mdv"
    private static let zoomSteps: [CGFloat] = [0.5, 0.67, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75, 2.0, 2.5, 3.0]

    let webView: WKWebView
    /// The page has sent `ready`; `window.mdv` exists.
    private(set) var isReady = false
    /// `index.html` inside the app bundle.
    private let pageURL: URL
    /// Directory the web content process may read: always Resources/web.
    private var readAccessURL: URL?
    /// Serves the document's images on `mdv-asset:` (see AssetSchemeHandler).
    private let assetHandler = AssetSchemeHandler()
    /// Only the navigation we start ourselves (loading index.html) is allowed.
    private var expectingPageLoad = false

    private var markdownDocument: MarkdownDocument? { document as? MarkdownDocument }
    /// Split view (outline sidebar), status bar and toolbar (WindowChrome.swift).
    private(set) var chrome: WindowChrome!
    private var settingsObserver: NSObjectProtocol?
    private var appearanceObservation: NSKeyValueObservation?
    /// Last appearance name sent with applySettings (resend only on change).
    private var lastAppliedAppearance: String?

    init() {
        let webDir = Bundle.main.resourceURL!.appendingPathComponent("web", isDirectory: true)
        pageURL = webDir.appendingPathComponent("index.html")

        let config = WKWebViewConfiguration()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        config.websiteDataStore = .nonPersistent()  // nothing of the page persists to disk
        let content = WKUserContentController()
        config.userContentController = content
        // Must be registered before the web view is created.
        config.setURLSchemeHandler(assetHandler, forURLScheme: AssetSchemeHandler.scheme)
        webView = MDVWebView(frame: .zero, configuration: config)
        webView.allowsLinkPreview = false
        webView.allowsBackForwardNavigationGestures = false
        webView.isInspectable = DebugLog.testHooksEnabled
        webView.alphaValue = 0  // revealed on `ready` to avoid a white flash in dark mode

        let window = NSWindow(contentRect: Self.defaultContentRect(),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: true)
        window.minSize = NSSize(width: 480, height: 400)
        window.collectionBehavior.insert(.fullScreenPrimary)
        window.backgroundColor = .textBackgroundColor
        window.tabbingMode = .automatic
        window.tabbingIdentifier = "MDViewerDocument"
        super.init(window: window)
        chrome = WindowChrome(controller: self, webView: webView)
        chrome.install(in: window)  // before the frame autosave name below
        window.initialFirstResponder = webView  // typing goes to the editor, not the outline

        content.add(WeakScriptHandler(self), name: Self.messageName)
        assetHandler.documentFolder = { [weak self] in
            self?.markdownDocument?.fileURL?.deletingLastPathComponent()
        }
        webView.navigationDelegate = self
        webView.uiDelegate = self
        window.delegate = self
        shouldCascadeWindows = true
        shouldCloseDocument = true
        // Test runs (-MDVSettingsSuite) never overwrite the user's saved frame.
        if SettingsStore.testSuiteName == nil { windowFrameAutosaveName = "MDViewerDocumentWindow" }

        applyWindowAppearance()
        syncTextSubstitution()
        settingsObserver = NotificationCenter.default.addObserver(
            forName: SettingsStore.didChange, object: nil, queue: .main) { [weak self] _ in
            self?.settingsDidChange()
        }
        // Page colours follow the window's effective appearance (System
        // theme): resend the settings when it flips.
        appearanceObservation = webView.observe(\.effectiveAppearance, options: [.new]) { [weak self] _, _ in
            DispatchQueue.main.async { self?.appearanceDidChange() }
        }
    }

    deinit {
        if let settingsObserver { NotificationCenter.default.removeObserver(settingsObserver) }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// ~900x1000 points, clamped to the main screen's visible area.
    private static func defaultContentRect() -> NSRect {
        let visible = NSScreen.main?.visibleFrame ?? NSRect(x: 0, y: 0, width: 1440, height: 900)
        let width = min(900, visible.width - 40)
        let height = min(1000, visible.height - 40)
        return NSRect(x: visible.midX - width / 2, y: visible.maxY - height - 20, width: width, height: height)
    }

    override var document: AnyObject? {
        didSet {
            if document != nil && readAccessURL == nil { loadPage() }
        }
    }

    // MARK: Page loading and read access

    /// Loads index.html with read access to Resources/web only. The
    /// document's images reach the page through the `mdv-asset:` scheme
    /// (AssetSchemeHandler), so access never widens to the document's folder.
    private func loadPage() {
        let access = pageURL.deletingLastPathComponent()
        readAccessURL = access
        isReady = false
        expectingPageLoad = true
        DebugLog.info("loading page, read access \(access.path)")
        webView.loadFileURL(pageURL, allowingReadAccessTo: access)
    }

    /// Push the document text into the page (initial load, revert, external
    /// reload), with the remembered column widths of its tables.
    func loadDocumentIntoPage() {
        guard let doc = markdownDocument else { return }
        guard isReady else { return }  // `ready` will call us again
        let path: Any = doc.fileURL?.path ?? NSNull()
        let widths = doc.fileURL.map { ColumnWidthStore.shared.widths(for: $0.path) } ?? [:]
        callPage("window.mdv.load({ text: text, path: path, readOnly: readOnly, columnWidths: columnWidths })",
                 arguments: ["text": doc.diskText, "path": path, "readOnly": doc.readOnly, "columnWidths": widths])
        DebugLog.info("mdv.load path=\(doc.fileURL?.path ?? "null") chars=\(doc.diskText.count) readOnly=\(doc.readOnly)"
            + " columnWidthTables=\(widths.count)")
    }

    // MARK: Settings (phase 3)

    /// `mdv.applySettings(s)` with the resolved settings. Display only: the
    /// page must never mark the document edited for it.
    func applySettingsToPage() {
        guard isReady else { return }
        lastAppliedAppearance = webView.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua])?.rawValue
        webView.callAsyncJavaScript("""
            if (!window.mdv || typeof window.mdv.applySettings !== 'function') { return 'missing'; }
            window.mdv.applySettings(s);
            return 'applied';
            """, arguments: ["s": SettingsStore.shared.settings.pageObject], in: nil, in: .page) { result in
            switch result {
            case .success(let value): DebugLog.info("applySettings -> \(value as? String ?? "?")")
            case .failure(let error): DebugLog.error("applySettings failed: \(error.localizedDescription)")
            }
        }
    }

    /// Forced light/dark for the Light, Dark, Sepia and Night themes; nil
    /// (follow the system) otherwise. `-MDVAppearance` overrides app-wide.
    private func applyWindowAppearance() {
        guard !DebugLog.testHooksEnabled || UserDefaults.standard.string(forKey: "MDVAppearance") == nil else { return }
        window?.appearance = SettingsStore.shared.windowAppearance
    }

    private func settingsDidChange() {
        syncTextSubstitution()
        applyWindowAppearance()
        applySettingsToPage()
        chrome.settingsDidChange()
    }

    /// Smart quotes and dashes: set WebKit's (process-wide) state from the
    /// setting whenever it differs, never toggled blindly.
    func syncTextSubstitution() {
        let on = SettingsStore.shared.settings.smartQuotes
        for key in TextSubstitution.viewKeys where (webView.value(forKey: key) as? Bool) != on {
            webView.setValue(on, forKey: key)
            DebugLog.info("text substitution \(key) -> \(on)")
        }
    }

    private func appearanceDidChange() {
        let name = webView.effectiveAppearance.bestMatch(from: [.aqua, .darkAqua])?.rawValue
        guard isReady, name != lastAppliedAppearance else { return }
        DebugLog.info("appearance changed -> \(name ?? "?"); resending settings")
        applySettingsToPage()
    }

    /// View > Reset Column Widths: forget this file's widths and tell the page.
    @objc func resetColumnWidths(_ sender: Any?) {
        if let path = markdownDocument?.fileURL?.path { ColumnWidthStore.shared.clear(for: path) }
        callPage("""
            if (!window.mdv || typeof window.mdv.resetColumnWidths !== 'function') { return 'missing'; }
            window.mdv.resetColumnWidths();
            return 'applied';
            """, arguments: [:]) { result in
            DebugLog.info("resetColumnWidths -> \(result ?? "error")")
        }
    }

    /// `{ type: "columnWidths", tableKey, widths }` from the page.
    func storeColumnWidths(_ body: [String: Any]) {
        guard let path = markdownDocument?.fileURL?.path else { return }  // untitled: nothing to key on
        guard let key = body["tableKey"] as? String, let raw = body["widths"] as? [Any],
              let widths = ColumnWidthStore.validated(tableKey: key, widths: raw) else {
            DebugLog.error("ignored malformed columnWidths message")
            return
        }
        ColumnWidthStore.shared.set(widths, tableKey: key, for: path)
        DebugLog.info("columnWidths stored \(key) count=\(widths.count)")
    }

    // MARK: Swift -> JS

    /// Runs a snippet on the page. Values are passed as `arguments` (never
    /// interpolated into source) so any text survives intact.
    func callPage(_ body: String, arguments: [String: Any] = [:]) {
        guard isReady else { return }
        webView.callAsyncJavaScript(body, arguments: arguments, in: nil, in: .page) { result in
            if case .failure(let error) = result {
                DebugLog.error("JS call failed (\(body)): \(error.localizedDescription)")
            }
        }
    }

    /// `mdv.getText()`; result delivered on the main thread.
    func fetchText(_ done: @escaping (Result<String, Error>) -> Void) {
        webView.callAsyncJavaScript("return window.mdv.getText();", arguments: [:], in: nil, in: .page) { result in
            switch result {
            case .success(let value as String):
                done(.success(value))
            case .success:
                done(.failure(NSError(domain: NSCocoaErrorDomain, code: NSFileWriteUnknownError,
                                      userInfo: [NSLocalizedDescriptionKey: "The editor returned no text."])))
            case .failure(let error):
                done(.failure(error))
            }
        }
    }

    /// Test hooks, active only with a debug log configured (`-MDVDebugLog`):
    /// - `-MDVSelfTestSaveAfter <s>`: File > Save (saveDocument:) after a delay,
    ///   the same path as Cmd+S, without UI scripting.
    /// - `-MDVSelfTestTypeAfter <s>`: types "X" at the end of the editor (as a
    ///   keyboard would, via execCommand insertText) after a delay and again 6 s
    ///   later, to exercise dirty -> autosave -> second edit on the real bundle.
    private func runSelfTestIfRequested() {
        guard DebugLog.testHooksEnabled else { return }
        let defaults = UserDefaults.standard
        let saveDelay = defaults.double(forKey: "MDVSelfTestSaveAfter")
        if saveDelay > 0 {
            DispatchQueue.main.asyncAfter(deadline: .now() + saveDelay) { [weak self] in
                DebugLog.info("selftest: saveDocument")
                self?.markdownDocument?.save(nil)
            }
        }
        let typeDelay = defaults.double(forKey: "MDVSelfTestTypeAfter")
        if typeDelay > 0 {
            let script = """
                const el = document.querySelector('.ProseMirror');
                if (!el) return 'no .ProseMirror';
                el.focus();
                const sel = window.getSelection();
                sel.selectAllChildren(el);
                sel.collapseToEnd();
                return document.execCommand('insertText', false, 'X') ? 'typed' : 'execCommand false';
                """
            for delay in [typeDelay, typeDelay + 6] {
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) { [weak self] in
                    self?.webView.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { result in
                        DebugLog.info("selftest: type -> \(result)")
                    }
                }
            }
        }
    }

    // MARK: JS -> Swift

    fileprivate func didReceive(_ message: WKScriptMessage) {
        guard message.frameInfo.isMainFrame,
              let body = message.body as? [String: Any],
              let type = body["type"] as? String else {
            DebugLog.error("ignored malformed bridge message")
            return
        }
        switch type {
        case "ready":
            isReady = true
            webView.alphaValue = 1
            DebugLog.info("page ready")
            applySettingsToPage()
            loadDocumentIntoPage()
            chrome.pageDidBecomeReady()
            runSelfTestIfRequested()
            runChromeSelfTestIfRequested()
        case "dirty":
            let dirty = body["dirty"] as? Bool ?? false
            DebugLog.info("dirty=\(dirty)")
            markdownDocument?.pageReportedDirty(dirty)
            chrome.documentEditedDidChange()
        case "openLink":
            if let string = body["url"] as? String, let url = URL(string: string) { Self.openExternally(url) }
        case "reload":
            markdownDocument?.reloadFromDisk()
        case "editAnyway":
            DebugLog.info("user chose Edit anyway (reformat warning)")
        case "openInEditor":
            markdownDocument?.openInExternalEditor()
        case "columnWidths":
            storeColumnWidths(body)
        case "log":
            let text = "page: \(body["message"] as? String ?? "")"
            if (body["level"] as? String) == "error" { DebugLog.error(text) } else { DebugLog.info(text) }
        default:
            if !chrome.handle(type: type, body: body) {
                DebugLog.error("unknown bridge message type \(type)")
            }
        }
    }

    /// Default browser / mail client, for http, https and mailto only.
    static func openExternally(_ url: URL) {
        guard let scheme = url.scheme?.lowercased(), ["http", "https", "mailto"].contains(scheme) else {
            DebugLog.info("blocked link with scheme \(url.scheme ?? "none")")
            return
        }
        NSWorkspace.shared.open(url)
    }

    // MARK: Navigation policy: nothing but our own index.html ever loads

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let url = navigationAction.request.url
        if expectingPageLoad, navigationAction.targetFrame?.isMainFrame == true,
           url?.standardizedFileURL == pageURL.standardizedFileURL {
            decisionHandler(.allow)
            return
        }
        if navigationAction.navigationType == .linkActivated, let url { Self.openExternally(url) }
        DebugLog.info("cancelled navigation to \(url?.absoluteString ?? "nil")")
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
        expectingPageLoad = false
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        DebugLog.error("page load failed: \(error.localizedDescription)")
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        expectingPageLoad = false
        DebugLog.error("page provisional load failed: \(error.localizedDescription)")
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        // The buffer lived in that process: unsaved edits are gone. Reload what
        // is on disk, and say so instead of letting the reload's dirty:false
        // quietly clear the edited state.
        let lostEdits = markdownDocument?.editorProcessDidTerminate() ?? false
        DebugLog.error("web content process terminated; reloading page (lost edits: \(lostEdits))")
        loadPage()
        if lostEdits { showEditorCrashAlert() }
    }

    private func showEditorCrashAlert() {
        let alert = NSAlert()
        alert.alertStyle = .warning
        alert.messageText = "The editor stopped unexpectedly"
        let saved = markdownDocument?.fileModificationDate.map {
            DateFormatter.localizedString(from: $0, dateStyle: .none, timeStyle: .short)
        }
        alert.informativeText = saved.map {
            "Changes made since the document was last saved (\($0)) could not be recovered. The window now shows the saved version."
        } ?? "Changes that were not saved could not be recovered."
        alert.addButton(withTitle: "OK")
        if let window, window.isVisible {
            alert.beginSheetModal(for: window, completionHandler: nil)
        } else {
            alert.runModal()
        }
    }

    /// target=_blank and window.open never create windows.
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                 for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url { Self.openExternally(url) }
        return nil
    }

    // MARK: Window

    func windowDidResignKey(_ notification: Notification) {
        markdownDocument?.flushUnreportedEdits {}
    }

    // MARK: Printing

    func makePrintOperation(_ info: NSPrintInfo) -> NSPrintOperation {
        info.horizontalPagination = .fit
        info.verticalPagination = .automatic
        info.isHorizontallyCentered = false
        info.isVerticallyCentered = false
        let op = webView.printOperation(with: info)
        // WKWebView's print view has a zero frame unless set; output is blank otherwise.
        op.view?.frame = webView.bounds
        op.showsPrintPanel = true
        op.showsProgressPanel = true
        return op
    }

    // MARK: Menu actions (reached through the responder chain)

    @objc func findInPage(_ sender: Any?) { callPage("window.mdv.find()") }
    @objc func findNextInPage(_ sender: Any?) { callPage("window.mdv.findNext()") }
    @objc func findPreviousInPage(_ sender: Any?) { callPage("window.mdv.findPrev()") }

    @objc func toggleReadMode(_ sender: Any?) {
        guard let doc = markdownDocument else { return }
        doc.readOnly.toggle()
        callPage("window.mdv.setReadOnly(readOnly)", arguments: ["readOnly": doc.readOnly])
        chrome.readModeDidChange()
    }

    @objc func copyAsMarkdown(_ sender: Any?) { markdownDocument?.copyAsMarkdown() }
    @objc func openInVSCode(_ sender: Any?) { markdownDocument?.openInExternalEditor() }

    @objc func mdvActualSize(_ sender: Any?) { webView.pageZoom = 1.0 }

    @objc func mdvZoomIn(_ sender: Any?) {
        if let next = Self.zoomSteps.first(where: { $0 > webView.pageZoom + 0.001 }) { webView.pageZoom = next }
    }

    @objc func mdvZoomOut(_ sender: Any?) {
        if let next = Self.zoomSteps.last(where: { $0 < webView.pageZoom - 0.001 }) { webView.pageZoom = next }
    }

    func validateMenuItem(_ item: NSMenuItem) -> Bool {
        switch item.action {
        case #selector(toggleReadMode(_:)):
            item.state = markdownDocument?.readOnly == true ? .on : .off
            return isReady
        case #selector(findInPage(_:)), #selector(findNextInPage(_:)), #selector(findPreviousInPage(_:)),
             #selector(copyAsMarkdown(_:)):
            return isReady
        case #selector(openInVSCode(_:)):
            item.title = "Open in \(SettingsStore.shared.externalEditorName)"
            return markdownDocument?.fileURL != nil
        case #selector(resetColumnWidths(_:)):
            return isReady
        case #selector(mdvActualSize(_:)):
            return abs(webView.pageZoom - 1.0) > 0.001
        case #selector(mdvZoomIn(_:)):
            return webView.pageZoom < (Self.zoomSteps.last ?? 3) - 0.001
        case #selector(mdvZoomOut(_:)):
            return webView.pageZoom > (Self.zoomSteps.first ?? 0.5) + 0.001
        default:
            return validateChromeMenuItem(item)
        }
    }
}
