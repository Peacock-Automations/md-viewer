import AppKit
import WebKit

// Phase 3 test hooks (debug log only, see build.sh): the resize self-test and
// the settings / column-width steps of -MDVSelfTestSteps. None of them writes
// to a document; they exist to prove exactly that on copies.

extension EditorWindowController {
    // MARK: -MDVSelfTestResize <dir>

    static let resizeTestSizes: [NSSize] = [
        NSSize(width: 500, height: 600), NSSize(width: 800, height: 700),
        NSSize(width: 1200, height: 900), NSSize(width: 1600, height: 1000),
        // and straight back down: the shrink is where stale pixels used to show
        NSSize(width: 500, height: 600),
    ]

    func runResizeSelfTestIfRequested() {
        guard DebugLog.testHooksEnabled,
              let dir = UserDefaults.standard.string(forKey: "MDVSelfTestResize"), !dir.isEmpty else { return }
        let folder = URL(fileURLWithPath: dir, isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        DispatchQueue.main.asyncAfter(deadline: .now() + 2.5) { [weak self] in
            self?.resizeStep(Self.resizeTestSizes, into: folder, failures: 0, number: 1)
        }
    }

    private func resizeStep(_ sizes: [NSSize], into folder: URL, failures: Int, number: Int) {
        guard let size = sizes.first, let window else {
            DebugLog.info("selftest: resize done failures=\(failures)")
            return
        }
        var frame = window.frame
        frame.origin.y += frame.height - size.height  // keep the top edge
        frame.size = size
        window.setFrame(frame, display: true)
        window.contentView?.superview?.layoutSubtreeIfNeeded()
        let achieved = "\(Int(window.frame.width))x\(Int(window.frame.height))"
        waitForPageLayout(attempt: 0) { [weak self] layout in
            guard let self else { return }
            let name = "resize-\(number)-\(Int(size.width))x\(Int(size.height)).png"
            self.snapshotWindow(to: folder.appendingPathComponent(name)) { ok in
                let pass = ok && layout.matches && layout.noHorizontalScroll
                    && self.chrome.isSidebarCollapsed == (window.frame.width < WindowChrome.sidebarAutoCollapseWidth)
                DebugLog.info("selftest: resize \(Int(size.width))x\(Int(size.height)) achieved=\(achieved)"
                    + " webView=\(Int(self.webView.bounds.width))x\(Int(self.webView.bounds.height))"
                    + " page=\(layout.summary) sidebarCollapsed=\(self.chrome.isSidebarCollapsed)"
                    + " toolbarVisible=\(window.toolbar?.visibleItems?.count ?? 0)/\(window.toolbar?.items.count ?? 0)"
                    + " \(pass ? "PASS" : "FAIL")")
                self.resizeStep(Array(sizes.dropFirst()), into: folder, failures: failures + (pass ? 0 : 1),
                                number: number + 1)
            }
        }
    }

    struct PageLayout {
        var matches = false
        var noHorizontalScroll = false
        var summary = "none"
    }

    /// Asks the page for its viewport after two animation frames (with a
    /// timer fallback: rAF does not fire in an occluded window) until its
    /// width matches the web view (CSS px x pageZoom), max ~3 s.
    private func waitForPageLayout(attempt: Int, done: @escaping (PageLayout) -> Void) {
        let script = """
            return await new Promise((resolve) => {
              let sent = false;
              const reply = () => {
                if (sent) return; sent = true;
                const root = document.documentElement;
                resolve([window.innerWidth, window.innerHeight, root.scrollWidth, root.clientWidth]);
              };
              requestAnimationFrame(() => requestAnimationFrame(reply));
              setTimeout(reply, 200);
            });
            """
        webView.callAsyncJavaScript(script, arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self else { return }
            var layout = PageLayout()
            if case .success(let value) = result, let numbers = value as? [NSNumber], numbers.count == 4 {
                let zoom = self.webView.pageZoom
                let inner = numbers[0].doubleValue * zoom
                layout.matches = abs(inner - self.webView.bounds.width) <= 1.5
                layout.noHorizontalScroll = numbers[2].doubleValue <= numbers[3].doubleValue + 0.5
                layout.summary = "inner=\(numbers[0].intValue)x\(numbers[1].intValue) scrollWidth=\(numbers[2].intValue)"
                    + " clientWidth=\(numbers[3].intValue) attempts=\(attempt + 1)"
            }
            if layout.matches || attempt >= 15 {
                done(layout)
            } else {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
                    self.waitForPageLayout(attempt: attempt + 1, done: done)
                }
            }
        }
    }

    // MARK: Phase 3 steps for -MDVSelfTestSteps

    /// Returns false for an unknown step.
    /// - `settings:<json file>`: replace all settings (AppSettings JSON).
    /// - `columnWidths:<tableKey>:<w,w,...>`: as if the page posted a resize.
    /// - `resetColumns`: View > Reset Column Widths.
    /// - `dumpColumns`: log the stored widths for this file.
    /// - `toggleStatusBar`, `toggleToolbar`.
    /// - `settingsShot:<pane>:<light|dark>:<png>`: snapshot a Settings tab.
    /// - `contrastReport`: log contrast of every preset's text pairs.
    /// - `pageProbe`: log what the page reports for applied settings.
    /// - `typeQuotes`: type straight quotes and a double hyphen via insertText.
    /// - `typeKeys`: caret to the end, then type ` "q" 's' a -- b teh end.`
    ///   as real key events (NSEvent keyDown/keyUp sent in-process), so
    ///   WebKit's smart quote / dash substitution applies when it is on.
    func runPhase3Step(_ parts: [String]) -> Bool {
        switch parts.first ?? "" {
        case "settings":
            guard parts.count > 1, let data = FileManager.default.contents(atPath: parts[1]),
                  let value = SettingsStore.decode(data) else {
                DebugLog.error("selftest: settings file unreadable")
                return true
            }
            SettingsStore.shared.replace(with: value)
            DebugLog.info("selftest: settings applied preset=\(SettingsStore.shared.settings.themePreset.rawValue)")
        case "columnWidths":
            guard parts.count == 3 else { return true }
            let widths = parts[2].split(separator: ",").compactMap { Double($0) }.map { NSNumber(value: $0) }
            storeColumnWidths(["type": "columnWidths", "tableKey": parts[1], "widths": widths])
        case "pageColumnWidths":
            // Posted from the page itself: the real JS -> Swift message path.
            guard parts.count == 3 else { return true }
            let widths = parts[2].split(separator: ",").compactMap { Double($0) }
            webView.callAsyncJavaScript(
                "window.webkit.messageHandlers.mdv.postMessage({ type: 'columnWidths', tableKey: k, widths: w }); return 'posted';",
                arguments: ["k": parts[1], "w": widths], in: nil, in: .page) { result in
                DebugLog.info("selftest: pageColumnWidths -> \(result)")
            }
        case "dragColumn":
            // dragColumn:<column>:<dx>: a real mouse drag (NSEvents sent to
            // this window in-process) on the grip of the first table's column.
            guard parts.count == 3, let column = Int(parts[1]), let dx = Double(parts[2]) else { return true }
            dragColumnGrip(column: column, dx: dx)
        case "scrollTo":
            // scrollTo:<0..1>: scroll the page to that fraction of its height.
            let fraction = Double(parts.count > 1 ? parts[1] : "") ?? 0
            webView.callAsyncJavaScript(
                "window.scrollTo(0, f * (document.documentElement.scrollHeight - window.innerHeight)); return window.scrollY;",
                arguments: ["f": fraction], in: nil, in: .page) { result in
                DebugLog.info("selftest: scrollTo \(fraction) -> \(result)")
            }
        case "settingsUI":
            SettingsWindowController.shared.exerciseControlsForTest()
        case "quit":
            DebugLog.info("selftest: quit")
            // From the run loop, not from inside this main-queue block: the
            // quit flush waits on main-queue callbacks, which cannot run while
            // a main-queue block is still executing (a real Command-Q comes
            // from event handling, never from a dispatch block).
            NSApp.perform(#selector(NSApplication.terminate(_:)), with: nil, afterDelay: 0)
        case "resetColumns":
            resetColumnWidths(nil)
        case "dumpColumns":
            let path = (document as? NSDocument)?.fileURL?.path ?? ""
            let widths = ColumnWidthStore.shared.widths(for: path)
            DebugLog.info("selftest: columns \(widths.keys.sorted().map { "\($0)=\(widths[$0]!)" }.joined(separator: " "))"
                + " files=\(ColumnWidthStore.shared.fileCount)")
        case "toggleStatusBar":
            toggleStatusBar(nil)
        case "toggleToolbar":
            window?.toggleToolbarShown(nil)
        case "settingsShot":
            guard parts.count == 3 else { return true }
            let rest = parts[2].split(separator: ":", maxSplits: 1).map(String.init)
            guard rest.count == 2,
                  let pane = SettingsWindowController.Pane.allCases.first(where: { $0.title.lowercased() == parts[1].lowercased() })
            else { return true }
            let appearance = NSAppearance(named: rest[0] == "dark" ? .darkAqua : .aqua)
            SettingsWindowController.shared.snapshot(pane, appearance: appearance, to: URL(fileURLWithPath: rest[1])) { _ in }
        case "contrastReport":
            for preset in ThemePreset.allCases where preset != .custom {
                let theme = Theme.builtIn(preset)
                for (variant, palette) in [("light", theme.light), ("dark", theme.dark)] {
                    let pairs = palette.contrastPairs.map { pair -> String in
                        let ratio = ColorHex.contrast(pair.foreground, pair.background)
                        return String(format: "%@=%.2f%@", pair.label.replacingOccurrences(of: " ", with: "_"),
                                      ratio, ratio < 4.5 ? "(LOW)" : "")
                    }
                    DebugLog.info("selftest: contrast \(preset.rawValue).\(variant) \(pairs.joined(separator: " "))")
                }
            }
        case "pageProbe":
            webView.callAsyncJavaScript("""
                const root = document.documentElement, cs = getComputedStyle(root);
                const pm = document.querySelector('.ProseMirror');
                const p = document.querySelector('.ProseMirror p');
                return JSON.stringify({
                  bg: getComputedStyle(document.body).backgroundColor,
                  color: p ? getComputedStyle(p).color : null,
                  font: p ? getComputedStyle(p).fontFamily : null,
                  size: p ? getComputedStyle(p).fontSize : null,
                  lineHeight: p ? getComputedStyle(p).lineHeight : null,
                  spellcheck: pm ? pm.getAttribute('spellcheck') : null,
                  scheme: matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light',
                  editorTopButtons: Array.from(document.querySelectorAll('.mdv-top button')).map(b => b.textContent).filter(Boolean),
                  tableCols: Array.from(document.querySelectorAll('table')).map(t =>
                    Array.from((t.querySelector('tr') || { children: [] }).children).map(c => Math.round(c.getBoundingClientRect().width))),
                  colgroup: Array.from(document.querySelectorAll('table col')).map(c => c.style.width || ''),
                  clippedTokens: Array.from(document.querySelectorAll('.mdv-nowrap')).filter(c => c.scrollWidth > c.clientWidth + 1).map(c => c.textContent),
                  measure: cs.getPropertyValue('--mdv-measure').trim(),
                  codeBg: (() => { const e = document.querySelector('.cm-editor, pre'); return e ? getComputedStyle(e).backgroundColor : null })(),
                  syn: Array.from(new Set(Array.from(document.querySelectorAll('.cm-line span')).map(x => getComputedStyle(x).color))).slice(0, 8),
                  hasApplySettings: typeof (window.mdv && window.mdv.applySettings) === 'function',
                  hasResetColumnWidths: typeof (window.mdv && window.mdv.resetColumnWidths) === 'function',
                  rafFires: await new Promise((r) => { requestAnimationFrame(() => r(true)); setTimeout(() => r(false), 500); }),
                  codeLineTops: Array.from(document.querySelectorAll('.cm-content .cm-line')).slice(0, 3).map(e => Math.round(e.getBoundingClientRect().top)),
                  gutterTops: Array.from(document.querySelectorAll('.cm-lineNumbers .cm-gutterElement')).slice(1, 4).map(e => Math.round(e.getBoundingClientRect().top)),
                });
                """, arguments: [:], in: nil, in: .page) { result in
                switch result {
                case .success(let value): DebugLog.info("selftest: pageProbe \(value as? String ?? "?")")
                case .failure(let error): DebugLog.error("selftest: pageProbe failed \(error.localizedDescription)")
                }
            }
        case "typeQuotes":
            webView.callAsyncJavaScript("""
                const el = document.querySelector('.ProseMirror');
                if (!el) return 'no .ProseMirror';
                el.focus();
                const sel = window.getSelection();
                sel.selectAllChildren(el);
                sel.collapseToEnd();
                document.execCommand('insertText', false, ' "q" \\'s\\' a -- b');
                return 'typed';
                """, arguments: [:], in: nil, in: .page) { result in
                DebugLog.info("selftest: typeQuotes -> \(result)")
            }
        case "typeKeys":
            typeKeyEvents(" \"q\" 's' a -- b teh end.")
        case "getTextTail":
            // Last 40 characters of what a save would write (test documents only).
            fetchText { result in
                if case .success(let text) = result {
                    DebugLog.info("selftest: getTextTail [\(String(text.suffix(40)))]")
                }
            }
        default:
            return false
        }
        return true
    }

    /// Finds the grip of `column` in the first table, then sends mouse down,
    /// dragged and up events through the window, so the page's own pointer
    /// handlers run and post `columnWidths` exactly as a user drag would.
    private func typeKeyEvents(_ text: String) {
        webView.callAsyncJavaScript("""
            const el = document.querySelector('.ProseMirror');
            if (!el) return 'no .ProseMirror';
            el.focus();
            const sel = window.getSelection();
            sel.selectAllChildren(el);
            sel.collapseToEnd();
            return 'caret at end';
            """, arguments: [:], in: nil, in: .page) { [weak self] result in
            guard let self, let window = self.window else { return }
            window.makeFirstResponder(self.webView)
            DebugLog.info("selftest: typeKeys \(result) substitution quote=\(self.webView.value(forKey: "automaticQuoteSubstitutionEnabled") ?? "?")")
            var delay = 0.0
            for character in text {
                let chars = String(character)
                delay += 0.06
                DispatchQueue.main.asyncAfter(deadline: .now() + delay) {
                    for type in [NSEvent.EventType.keyDown, .keyUp] {
                        if let event = NSEvent.keyEvent(with: type, location: .zero, modifierFlags: [],
                                                        timestamp: ProcessInfo.processInfo.systemUptime,
                                                        windowNumber: window.windowNumber, context: nil,
                                                        characters: chars, charactersIgnoringModifiers: chars,
                                                        isARepeat: false, keyCode: chars == " " ? 49 : 0) {
                            window.sendEvent(event)
                        }
                    }
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + delay + 0.5) {
                DebugLog.info("selftest: typeKeys sent \(text.count) keys")
            }
        }
    }

    private func dragColumnGrip(column: Int, dx: Double) {
        webView.callAsyncJavaScript("""
            const block = document.querySelector('.milkdown-table-block');
            if (!block) return null;
            const cell = block.querySelectorAll('table tr')[0]?.children[c];
            if (!cell) return null;
            // Bring the header row into view (setTimeout, not rAF: rAF does
            // not fire in an occluded window).
            for (let i = 0; i < 4; i++) {
              const box = cell.getBoundingClientRect();
              if (box.top >= 0 && box.bottom <= window.innerHeight) break;
              window.scrollTo(0, window.scrollY + box.top - window.innerHeight / 3);
              await new Promise((r) => setTimeout(r, 150));
            }
            block.dispatchEvent(new PointerEvent('pointerenter'));
            if (!window.__mdvDragProbe) {
              window.__mdvDragProbe = true;
              for (const t of ['pointerdown', 'pointerup']) {
                document.addEventListener(t, (e) => window.webkit.messageHandlers.mdv.postMessage({ type: 'log', level: 'info',
                  message: 'probe ' + t + ' ' + Math.round(e.clientX) + ',' + Math.round(e.clientY) + ' on ' + (e.target.className || e.target.nodeName) }), true);
              }
            }
            const r = cell.getBoundingClientRect();
            return [r.right, r.top + r.height / 2];
            """, arguments: ["c": column], in: nil, in: .page) { [weak self] result in
            guard let self, let window = self.window else { return }
            guard case .success(let value) = result, let xy = value as? [NSNumber], xy.count == 2 else {
                return DebugLog.info("selftest: dragColumn no table/grip")
            }
            let zoom = self.webView.pageZoom
            let local = NSPoint(x: xy[0].doubleValue * zoom,
                                y: self.webView.isFlipped ? xy[1].doubleValue * zoom
                                    : self.webView.bounds.height - xy[1].doubleValue * zoom)
            let start = self.webView.convert(local, to: nil)
            func send(_ type: NSEvent.EventType, _ offset: Double) {
                let point = NSPoint(x: start.x + offset, y: start.y)
                if let event = NSEvent.mouseEvent(with: type, location: point, modifierFlags: [],
                                                  timestamp: ProcessInfo.processInfo.systemUptime,
                                                  windowNumber: window.windowNumber, context: nil, eventNumber: 0,
                                                  clickCount: 1, pressure: type == .leftMouseUp ? 0 : 1) {
                    // Straight to the web view: window.sendEvent treats a
                    // click in an inactive window as an activation click.
                    switch type {
                    case .leftMouseDown: self.webView.mouseDown(with: event)
                    case .leftMouseDragged: self.webView.mouseDragged(with: event)
                    case .leftMouseUp: self.webView.mouseUp(with: event)
                    default: self.webView.mouseMoved(with: event)
                    }
                }
            }
            DebugLog.info("selftest: dragColumn \(column) from css=\(xy[0]),\(xy[1]) dx=\(dx)")
            send(.mouseMoved, 0)
            send(.leftMouseDown, 0)
            let steps = 8
            for i in 1...steps {
                DispatchQueue.main.asyncAfter(deadline: .now() + 0.05 * Double(i)) {
                    send(.leftMouseDragged, dx * Double(i) / Double(steps))
                }
            }
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.05 * Double(steps + 2)) {
                send(.leftMouseUp, dx)
            }
        }
    }
}
