import AppKit

/// Application delegate: builds the menu bar in code (there is no nib).
/// Quit flushes pending edits through DocumentController.
final class AppDelegate: NSObject, NSApplicationDelegate {

    func applicationWillFinishLaunching(_ notification: Notification) {
        NSApp.mainMenu = buildMainMenu()
        // Test aid: start from a settings file (only inside a -MDVSettingsSuite
        // test suite, so the user's own settings are never replaced).
        if SettingsStore.testSuiteName != nil,
           let path = UserDefaults.standard.string(forKey: "MDVSelfTestSettingsFile"),
           let data = FileManager.default.contents(atPath: path), let value = SettingsStore.decode(data) {
            SettingsStore.shared.replace(with: value)
            DebugLog.info("selftest: initial settings from \(path)")
        }
        // Testing aid: `--args -MDVAppearance light|dark` forces the app's
        // appearance (screenshots of both themes without touching the system
        // setting). Absent or any other value: follow the system.
        switch DebugLog.testHooksEnabled ? UserDefaults.standard.string(forKey: "MDVAppearance") : nil {
        case "light": NSApp.appearance = NSAppearance(named: .aqua)
        case "dark": NSApp.appearance = NSAppearance(named: .darkAqua)
        default: break
        }
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        DebugLog.info("launched pid=\(ProcessInfo.processInfo.processIdentifier)")
        if DebugLog.isEnabled {
            let keys = ["WebAutomaticQuoteSubstitutionEnabled", "WebAutomaticDashSubstitutionEnabled",
                        "WebAutomaticTextReplacementEnabled", "WebAutomaticSpellingCorrectionEnabled",
                        "NSAutomaticQuoteSubstitutionEnabled", "NSAutomaticDashSubstitutionEnabled"]
            let values = keys.map { "\($0)=\(UserDefaults.standard.bool(forKey: $0))" }
            DebugLog.info("substitutions: \(values.joined(separator: " "))")
        }
        runSettingsShotsIfRequested()
    }

    /// Test aid (debug log only): `-MDVSelfTestSettingsShots DIR` opens
    /// Settings on each tab in light then dark and writes
    /// DIR/settings-<tab>-<light|dark>.png (window-only capture).
    private func runSettingsShotsIfRequested() {
        guard DebugLog.testHooksEnabled,
              let dir = UserDefaults.standard.string(forKey: "MDVSelfTestSettingsShots"), !dir.isEmpty else { return }
        let folder = URL(fileURLWithPath: dir, isDirectory: true)
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        var jobs: [(SettingsWindowController.Pane, String)] = []
        for mode in ["light", "dark"] {
            for pane in SettingsWindowController.Pane.allCases { jobs.append((pane, mode)) }
        }
        func next() {
            guard !jobs.isEmpty else { return DebugLog.info("selftest: settings shots done") }
            let (pane, mode) = jobs.removeFirst()
            let url = folder.appendingPathComponent("settings-\(pane.title.lowercased())-\(mode).png")
            SettingsWindowController.shared.snapshot(
                pane, appearance: NSAppearance(named: mode == "dark" ? .darkAqua : .aqua), to: url) { _ in next() }
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { next() }
    }

    func applicationWillTerminate(_ notification: Notification) {
        // WebKit persisted its substitution state when it was changed; the
        // setting is the only source of truth, so leave nothing behind.
        TextSubstitution.dropStoredState()
    }

    /// Stay running after the last window closes, like Preview.
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        guard let controller = NSDocumentController.shared as? DocumentController else { return .terminateNow }
        let started = controller.flushBeforeTermination { ok in
            sender.reply(toApplicationShouldTerminate: ok)
        }
        return started ? .terminateLater : .terminateNow
    }

    // MARK: About and Dock menu

    @objc func showSettings(_ sender: Any?) {
        SettingsWindowController.shared.show()
    }

    @objc func showAbout(_ sender: Any?) {
        let info = Bundle.main.infoDictionary ?? [:]
        let version = info["CFBundleShortVersionString"] as? String ?? "1.0"
        let build = info["CFBundleVersion"] as? String ?? "1"
        let credits = NSAttributedString(
            string: "A quiet Markdown reader and editor that keeps your files exactly as written.",
            attributes: [.font: NSFont.systemFont(ofSize: NSFont.smallSystemFontSize),
                         .foregroundColor: NSColor.secondaryLabelColor])
        NSApp.orderFrontStandardAboutPanel(options: [
            .applicationName: "MD Viewer",
            .applicationIcon: NSImage(named: "AppIcon") ?? NSApp.applicationIconImage as Any,
            .applicationVersion: version,
            .version: build,
            .credits: credits,
        ])
    }

    func applicationDockMenu(_ sender: NSApplication) -> NSMenu? {
        let menu = NSMenu()
        menu.addItem(NSMenuItem(title: "New Document", action: #selector(NSDocumentController.newDocument(_:)),
                                keyEquivalent: ""))
        let open = NSMenuItem(title: "Open…", action: #selector(NSDocumentController.openDocument(_:)),
                              keyEquivalent: "")
        menu.addItem(open)
        // Recent documents are added to the Dock menu by AppKit.
        return menu
    }

    // MARK: Menu bar

    private func buildMainMenu() -> NSMenu {
        let main = NSMenu()
        main.addItem(submenu(appMenu()))
        main.addItem(submenu(fileMenu()))
        main.addItem(submenu(editMenu()))
        main.addItem(submenu(formatMenu()))
        main.addItem(submenu(viewMenu()))
        let window = windowMenu()
        main.addItem(submenu(window))
        NSApp.windowsMenu = window
        return main
    }

    private func submenu(_ menu: NSMenu) -> NSMenuItem {
        let item = NSMenuItem(title: menu.title, action: nil, keyEquivalent: "")
        item.submenu = menu
        return item
    }

    private func item(_ title: String, _ action: Selector?, _ key: String = "",
                      _ modifiers: NSEvent.ModifierFlags = .command) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: key)
        item.keyEquivalentModifierMask = modifiers
        return item
    }

    private func appMenu() -> NSMenu {
        let name = "MD Viewer"
        let menu = NSMenu(title: name)
        let about = item("About \(name)", #selector(showAbout(_:)))
        about.target = self
        menu.addItem(about)
        menu.addItem(.separator())
        let settings = item("Settings…", #selector(showSettings(_:)), ",")
        settings.target = self
        menu.addItem(settings)
        menu.addItem(.separator())
        let services = NSMenu(title: "Services")
        let servicesItem = NSMenuItem(title: "Services", action: nil, keyEquivalent: "")
        servicesItem.submenu = services
        NSApp.servicesMenu = services
        menu.addItem(servicesItem)
        menu.addItem(.separator())
        menu.addItem(item("Hide \(name)", #selector(NSApplication.hide(_:)), "h"))
        menu.addItem(item("Hide Others", #selector(NSApplication.hideOtherApplications(_:)), "h", [.command, .option]))
        menu.addItem(item("Show All", #selector(NSApplication.unhideAllApplications(_:))))
        menu.addItem(.separator())
        menu.addItem(item("Quit \(name)", #selector(NSApplication.terminate(_:)), "q"))
        return menu
    }

    private func fileMenu() -> NSMenu {
        let menu = NSMenu(title: "File")
        menu.addItem(item("New", #selector(NSDocumentController.newDocument(_:)), "n"))
        menu.addItem(item("Open…", #selector(NSDocumentController.openDocument(_:)), "o"))
        // No Open Recent item here: AppKit inserts its own, managed "Open Recent"
        // submenu after Open... (adding one in code produced a second copy).
        menu.addItem(.separator())
        menu.addItem(item("Close", #selector(NSWindow.performClose(_:)), "w"))
        menu.addItem(item("Save", #selector(NSDocument.save(_:)), "s"))
        menu.addItem(item("Duplicate", #selector(NSDocument.duplicate(_:)), "s", [.command, .shift]))
        let saveAs = item("Save As…", #selector(NSDocument.saveAs(_:)), "s", [.command, .shift, .option])
        saveAs.isAlternate = true  // shown while Option is held, as in TextEdit
        menu.addItem(saveAs)
        menu.addItem(item("Rename…", #selector(NSDocument.rename(_:))))
        menu.addItem(item("Move To…", #selector(NSDocument.move(_:))))
        menu.addItem(item("Revert to Saved", #selector(NSDocument.revertToSaved(_:))))
        menu.addItem(.separator())
        // Retitled "Open in <app>" from Settings > Files by validateMenuItem.
        menu.addItem(item("Open in VS Code", #selector(EditorWindowController.openInVSCode(_:)), "e", [.command, .shift]))
        menu.addItem(.separator())
        let export = NSMenuItem(title: "Export", action: nil, keyEquivalent: "")
        export.submenu = ExportFormat.menu()
        menu.addItem(export)
        menu.addItem(item("Share…", #selector(EditorWindowController.shareDocument(_:))))
        menu.addItem(item("Share as PDF…", #selector(EditorWindowController.shareDocumentAsPDF(_:))))
        menu.addItem(.separator())
        menu.addItem(item("Page Setup…", #selector(NSDocument.runPageLayout(_:)), "p", [.command, .shift]))
        menu.addItem(item("Print…", #selector(NSDocument.printDocument(_:)), "p"))
        return menu
    }

    private func editMenu() -> NSMenu {
        let menu = NSMenu(title: "Edit")
        menu.addItem(item("Undo", Selector(("undo:")), "z"))
        menu.addItem(item("Redo", Selector(("redo:")), "z", [.command, .shift]))
        menu.addItem(.separator())
        menu.addItem(item("Cut", #selector(NSText.cut(_:)), "x"))
        menu.addItem(item("Copy", #selector(NSText.copy(_:)), "c"))
        menu.addItem(item("Copy as Markdown", #selector(EditorWindowController.copyAsMarkdown(_:)), "c", [.command, .option]))
        menu.addItem(item("Paste", #selector(NSText.paste(_:)), "v"))
        menu.addItem(item("Paste and Match Style", #selector(NSTextView.pasteAsPlainText(_:)), "v", [.command, .option, .shift]))
        menu.addItem(item("Delete", #selector(NSText.delete(_:))))
        menu.addItem(item("Select All", #selector(NSText.selectAll(_:)), "a"))
        menu.addItem(.separator())
        let find = NSMenu(title: "Find")
        find.addItem(item("Find…", #selector(EditorWindowController.findInPage(_:)), "f"))
        find.addItem(item("Find Next", #selector(EditorWindowController.findNextInPage(_:)), "g"))
        find.addItem(item("Find Previous", #selector(EditorWindowController.findPreviousInPage(_:)), "g", [.command, .shift]))
        menu.addItem(submenu(find))
        return menu
    }

    private func viewMenu() -> NSMenu {
        let menu = NSMenu(title: "View")
        // AppKit retitles toggleSidebar: / toggleToolbarShown: (Show/Hide ...).
        menu.addItem(item("Show Sidebar", #selector(NSSplitViewController.toggleSidebar(_:)), "s", [.command, .control]))
        menu.addItem(item("Show Toolbar", #selector(NSWindow.toggleToolbarShown(_:)), "t", [.command, .option]))
        menu.addItem(item("Customize Toolbar…", #selector(NSWindow.runToolbarCustomizationPalette(_:))))
        menu.addItem(item("Hide Status Bar", #selector(EditorWindowController.toggleStatusBar(_:)), "/", [.command, .option]))
        menu.addItem(.separator())
        menu.addItem(item("Reset Column Widths", #selector(EditorWindowController.resetColumnWidths(_:))))
        menu.addItem(.separator())
        menu.addItem(item("Read Mode", #selector(EditorWindowController.toggleReadMode(_:)), "e"))
        menu.addItem(.separator())
        // Command-0 belongs to Format > Body Text (PHASE2 shortcut list).
        menu.addItem(item("Actual Size", #selector(EditorWindowController.mdvActualSize(_:)), "0", [.command, .option]))
        menu.addItem(item("Zoom In", #selector(EditorWindowController.mdvZoomIn(_:)), "="))
        menu.addItem(item("Zoom Out", #selector(EditorWindowController.mdvZoomOut(_:)), "-"))
        menu.addItem(.separator())
        // AppKit appends "Enter Full Screen" and the tab bar items to this menu.
        return menu
    }

    /// Paragraph styles, inline styles, blocks and inserts; each sends
    /// `mdv.format(command)` through EditorWindowController.mdvFormat(_:).
    private func formatMenu() -> NSMenu {
        let menu = NSMenu(title: "Format")
        for group in [FormatCommand.headings, FormatCommand.inline, FormatCommand.blocks, FormatCommand.inserts] {
            if !menu.items.isEmpty { menu.addItem(.separator()) }
            for command in group { menu.addItem(command.menuItem()) }
        }
        return menu
    }

    private func windowMenu() -> NSMenu {
        let menu = NSMenu(title: "Window")
        menu.addItem(item("Minimize", #selector(NSWindow.performMiniaturize(_:)), "m"))
        menu.addItem(item("Zoom", #selector(NSWindow.performZoom(_:))))
        menu.addItem(.separator())
        menu.addItem(item("Bring All to Front", #selector(NSApplication.arrangeInFront(_:))))
        return menu
    }
}
