import AppKit
import WebKit

// Phase 2 window chrome: split view (outline sidebar + editor), bottom status
// bar and the NSToolbar. EditorWindowController owns one WindowChrome; the
// actions the toolbar and menus send live in EditorWindowController+Chrome.swift
// so they travel the normal responder chain.

/// A formatting command sent to the page as `mdv.format(command)`.
struct FormatCommand {
    let command: String
    let title: String       // menu title
    let label: String       // toolbar label
    let symbol: String      // SF Symbol
    let key: String
    let modifiers: NSEvent.ModifierFlags

    static let headings: [FormatCommand] = [
        FormatCommand(command: "body", title: "Body Text", label: "Body", symbol: "text.alignleft", key: "0", modifiers: .command),
        FormatCommand(command: "h1", title: "Heading 1", label: "Heading 1", symbol: "textformat.size", key: "1", modifiers: .command),
        FormatCommand(command: "h2", title: "Heading 2", label: "Heading 2", symbol: "textformat.size", key: "2", modifiers: .command),
        FormatCommand(command: "h3", title: "Heading 3", label: "Heading 3", symbol: "textformat.size", key: "3", modifiers: .command),
    ]
    static let inline: [FormatCommand] = [
        FormatCommand(command: "bold", title: "Bold", label: "Bold", symbol: "bold", key: "b", modifiers: .command),
        FormatCommand(command: "italic", title: "Italic", label: "Italic", symbol: "italic", key: "i", modifiers: .command),
        FormatCommand(command: "strike", title: "Strikethrough", label: "Strikethrough", symbol: "strikethrough", key: "x", modifiers: [.command, .shift]),
        FormatCommand(command: "code", title: "Inline Code", label: "Code", symbol: "chevron.left.forwardslash.chevron.right", key: "", modifiers: .command),
        FormatCommand(command: "link", title: "Link…", label: "Link", symbol: "link", key: "k", modifiers: .command),
    ]
    static let blocks: [FormatCommand] = [
        FormatCommand(command: "bullet", title: "Bulleted List", label: "Bullets", symbol: "list.bullet", key: "8", modifiers: [.command, .shift]),
        FormatCommand(command: "ordered", title: "Numbered List", label: "Numbers", symbol: "list.number", key: "7", modifiers: [.command, .shift]),
        FormatCommand(command: "task", title: "Task List", label: "Tasks", symbol: "checklist", key: "9", modifiers: [.command, .shift]),
        FormatCommand(command: "quote", title: "Quote", label: "Quote", symbol: "text.quote", key: "", modifiers: .command),
    ]
    static let inserts: [FormatCommand] = [
        FormatCommand(command: "table", title: "Table", label: "Table", symbol: "tablecells", key: "", modifiers: .command),
        FormatCommand(command: "codeblock", title: "Code Block", label: "Code Block", symbol: "curlybraces", key: "", modifiers: .command),
        FormatCommand(command: "divider", title: "Divider", label: "Divider", symbol: "minus", key: "", modifiers: .command),
    ]

    static let all = headings + inline + blocks + inserts
    static func named(_ command: String) -> FormatCommand? { all.first { $0.command == command } }

    /// Menu item that sends `mdvFormat(_:)` up the responder chain.
    func menuItem(withKey: Bool = true) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: #selector(EditorWindowController.mdvFormat(_:)),
                              keyEquivalent: withKey ? key : "")
        if withKey && !key.isEmpty { item.keyEquivalentModifierMask = modifiers }
        item.representedObject = command
        return item
    }
}

/// Export targets (File > Export and the toolbar Export menu).
enum ExportFormat: String, CaseIterable {
    case pdf, html, docx, rtf, txt

    var menuTitle: String {
        switch self {
        case .pdf: return "PDF…"
        case .html: return "HTML…"
        case .docx: return "Word (.docx)…"
        case .rtf: return "Rich Text (.rtf)…"
        case .txt: return "Plain Text (.txt)…"
        }
    }

    var displayName: String {
        switch self {
        case .pdf: return "PDF"
        case .html: return "HTML"
        case .docx: return "Word"
        case .rtf: return "Rich Text"
        case .txt: return "Plain Text"
        }
    }

    var fileExtension: String { rawValue }

    static func menu() -> NSMenu {
        let menu = NSMenu(title: "Export")
        for format in allCases {
            let item = NSMenuItem(title: format.menuTitle,
                                  action: #selector(EditorWindowController.exportDocument(_:)), keyEquivalent: "")
            item.representedObject = format.rawValue
            menu.addItem(item)
        }
        return menu
    }
}

/// Split view controller whose sidebar toggles (toolbar button, View menu)
/// are reported, so automatic collapsing stops overriding the user.
final class EditorSplitViewController: NSSplitViewController {
    var onUserToggledSidebar: (() -> Void)?

    override func toggleSidebar(_ sender: Any?) {
        onUserToggledSidebar?()
        super.toggleSidebar(sender)
    }
}

/// Editor pane: the web view under the toolbar, the status bar below it.
final class EditorContentViewController: NSViewController {
    let webView: WKWebView
    let statusBar: StatusBarView

    init(webView: WKWebView, statusBar: StatusBarView) {
        self.webView = webView
        self.statusBar = statusBar
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    /// Web view bottom: on the status bar, or on the window edge when hidden.
    private var bottomToStatusBar: NSLayoutConstraint!
    private var bottomToEdge: NSLayoutConstraint!

    var isStatusBarVisible: Bool { !statusBar.isHidden }

    func setStatusBarVisible(_ visible: Bool) {
        _ = view
        statusBar.isHidden = !visible
        // Deactivate before activating so the two never conflict.
        if visible {
            bottomToEdge.isActive = false
            bottomToStatusBar.isActive = true
        } else {
            bottomToStatusBar.isActive = false
            bottomToEdge.isActive = true
        }
    }

    override func loadView() {
        let root = NSView(frame: NSRect(x: 0, y: 0, width: 700, height: 600))
        webView.translatesAutoresizingMaskIntoConstraints = false
        statusBar.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(webView)
        root.addSubview(statusBar)
        bottomToStatusBar = webView.bottomAnchor.constraint(equalTo: statusBar.topAnchor)
        bottomToEdge = webView.bottomAnchor.constraint(equalTo: root.bottomAnchor)
        NSLayoutConstraint.activate([
            // Below the unified toolbar (the window uses a full-size content view).
            webView.topAnchor.constraint(equalTo: root.safeAreaLayoutGuide.topAnchor),
            webView.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            bottomToStatusBar,
            statusBar.leadingAnchor.constraint(equalTo: root.leadingAnchor),
            statusBar.trailingAnchor.constraint(equalTo: root.trailingAnchor),
            statusBar.bottomAnchor.constraint(equalTo: root.bottomAnchor),
            statusBar.heightAnchor.constraint(equalToConstant: StatusBarView.height),
        ])
        view = root
    }
}

/// Bottom strip: counts on the left; read-only reason and save state on the right.
final class StatusBarView: NSView {
    static let height: CGFloat = 24

    let statsLabel = StatusBarView.makeLabel()
    let reasonLabel = StatusBarView.makeLabel()
    let saveLabel = StatusBarView.makeLabel()

    private static func makeLabel() -> NSTextField {
        let label = NSTextField(labelWithString: "")
        label.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        label.textColor = .secondaryLabelColor
        label.lineBreakMode = .byTruncatingTail
        label.maximumNumberOfLines = 1
        label.translatesAutoresizingMaskIntoConstraints = false
        return label
    }

    override init(frame: NSRect) {
        super.init(frame: frame)
        setAccessibilityElement(true)
        setAccessibilityRole(.group)
        setAccessibilityLabel("Status bar")
        for label in [statsLabel, reasonLabel, saveLabel] { addSubview(label) }
        statsLabel.setContentCompressionResistancePriority(.defaultLow - 10, for: .horizontal)
        reasonLabel.setContentCompressionResistancePriority(.defaultLow, for: .horizontal)
        saveLabel.setContentCompressionResistancePriority(.defaultHigh, for: .horizontal)
        saveLabel.setContentHuggingPriority(.required, for: .horizontal)
        reasonLabel.setContentHuggingPriority(.defaultHigh, for: .horizontal)
        NSLayoutConstraint.activate([
            statsLabel.leadingAnchor.constraint(equalTo: leadingAnchor, constant: 12),
            statsLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
            reasonLabel.leadingAnchor.constraint(greaterThanOrEqualTo: statsLabel.trailingAnchor, constant: 16),
            reasonLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
            saveLabel.leadingAnchor.constraint(equalTo: reasonLabel.trailingAnchor, constant: 12),
            saveLabel.trailingAnchor.constraint(equalTo: trailingAnchor, constant: -12),
            saveLabel.centerYAnchor.constraint(equalTo: centerYAnchor),
        ])
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override func draw(_ dirtyRect: NSRect) {
        NSColor.windowBackgroundColor.setFill()
        bounds.fill()
        NSColor.separatorColor.setFill()
        NSRect(x: 0, y: isFlipped ? 0 : bounds.maxY - 1, width: bounds.width, height: 1).fill()
    }
}

/// Owns and updates the split view, outline, status bar and toolbar of one
/// editor window.
final class WindowChrome: NSObject, NSToolbarDelegate, NSSharingServicePickerDelegate {
    static let sidebarAutoCollapseWidth: CGFloat = 820
    static let toolbarIdentifier = "MDViewerToolbar"

    private weak var controller: EditorWindowController?
    let split = EditorSplitViewController()
    let outline = OutlineViewController()
    let statusBar = StatusBarView(frame: .zero)
    let content: EditorContentViewController
    private var sidebarItem: NSSplitViewItem!
    private var resizeObserver: NSObjectProtocol?

    /// From the page's `state` message; false until the first one arrives.
    private(set) var canFormat = false
    private(set) var receivedState = false
    /// Once the user shows or hides the sidebar, window width stops deciding.
    private var userToggledSidebar = false
    private var applyingAutoCollapse = false

    private var words = 0
    private var chars = 0
    private var readingMinutes = 0
    private var hasStats = false

    // Toolbar identifiers
    static let headingID = NSToolbarItem.Identifier("mdv.heading")
    static let readModeID = NSToolbarItem.Identifier("mdv.readMode")
    static let findID = NSToolbarItem.Identifier("mdv.find")
    static let shareID = NSToolbarItem.Identifier("mdv.share")
    static let exportID = NSToolbarItem.Identifier("mdv.export")
    static let openInEditorID = NSToolbarItem.Identifier("mdv.openInEditor")
    static func formatID(_ command: String) -> NSToolbarItem.Identifier {
        NSToolbarItem.Identifier("mdv.format.\(command)")
    }
    static let toolbarFormatCommands = FormatCommand.inline + FormatCommand.blocks + FormatCommand.inserts

    init(controller: EditorWindowController, webView: WKWebView) {
        self.controller = controller
        content = EditorContentViewController(webView: webView, statusBar: statusBar)
        super.init()
    }

    deinit {
        if let resizeObserver { NotificationCenter.default.removeObserver(resizeObserver) }
    }

    // MARK: Installation

    func install(in window: NSWindow) {
        let contentSize = window.contentRect(forFrameRect: window.frame).size

        sidebarItem = NSSplitViewItem(sidebarWithViewController: outline)
        sidebarItem.minimumThickness = 180
        sidebarItem.maximumThickness = 320
        sidebarItem.canCollapse = true
        sidebarItem.holdingPriority = NSLayoutConstraint.Priority(260)
        let contentItem = NSSplitViewItem(viewController: content)
        contentItem.minimumThickness = 300
        split.addSplitViewItem(sidebarItem)
        split.addSplitViewItem(contentItem)
        if SettingsStore.testSuiteName == nil { split.splitView.autosaveName = "MDViewerOutlineSplit" }
        split.onUserToggledSidebar = { [weak self] in self?.userToggledSidebar = true }
        split.view.frame = NSRect(origin: .zero, size: contentSize)

        outline.onSelectHeading = { [weak self] index in
            self?.controller?.callPage("if (window.mdv && window.mdv.scrollToHeading) window.mdv.scrollToHeading(index)",
                                       arguments: ["index": index])
        }

        window.contentViewController = split
        // contentViewController resizes the window to the controller's size;
        // put the intended size back (the frame autosave applies afterwards).
        window.setContentSize(contentSize)

        let toolbar = NSToolbar(identifier: Self.toolbarIdentifier)
        toolbar.delegate = self
        toolbar.allowsUserCustomization = true
        toolbar.autosavesConfiguration = SettingsStore.testSuiteName == nil
        toolbar.displayMode = .iconAndLabel
        window.toolbar = toolbar
        window.toolbarStyle = .unified
        window.titlebarSeparatorStyle = .automatic

        // Settings > Editor: what a new window shows. Hiding the sidebar by
        // default counts as the user's choice (width no longer decides).
        let settings = SettingsStore.shared.settings
        toolbar.isVisible = settings.showToolbar
        content.setStatusBarVisible(settings.showStatusBar)
        if !settings.showSidebar {
            sidebarItem.isCollapsed = true
            userToggledSidebar = true
        }

        resizeObserver = NotificationCenter.default.addObserver(
            forName: NSWindow.didResizeNotification, object: window, queue: .main) { [weak self] _ in
            self?.applyAutoCollapse()
        }
        applyAutoCollapse()
        refreshStatus()
    }

    /// Live settings changes that affect the chrome (the editor app's name).
    func settingsDidChange() {
        let name = SettingsStore.shared.externalEditorName
        for item in controller?.window?.toolbar?.items ?? [] where item.itemIdentifier == Self.openInEditorID {
            item.label = name
            item.toolTip = "Open in \(name) (Shift-Command-E)"
            item.menuFormRepresentation?.title = "Open in \(name)"
        }
    }

    /// Hides the sidebar below ~820 pt and shows it again above, until the
    /// user toggles it themselves.
    func applyAutoCollapse() {
        guard !userToggledSidebar, let window = controller?.window, let sidebarItem else { return }
        let shouldCollapse = window.frame.width < Self.sidebarAutoCollapseWidth
        guard sidebarItem.isCollapsed != shouldCollapse else { return }
        applyingAutoCollapse = true
        sidebarItem.isCollapsed = shouldCollapse
        applyingAutoCollapse = false
    }

    var isSidebarCollapsed: Bool { sidebarItem?.isCollapsed ?? true }

    // MARK: Messages from the page

    func pageDidBecomeReady() {
        refreshStatus()
        refreshToolbarEnabled()
    }

    /// Handles the Phase 2 JS -> Swift messages. Returns false for unknown types.
    func handle(type: String, body: [String: Any]) -> Bool {
        switch type {
        case "outline":
            let raw = body["items"] as? [[String: Any]] ?? []
            let items = raw.compactMap { entry -> OutlineItem? in
                guard let level = Self.int(entry["level"]), let index = Self.int(entry["index"]) else { return nil }
                return OutlineItem(level: level, text: entry["text"] as? String ?? "", index: index)
            }
            outline.setItems(items.filter { (1...3).contains($0.level) })
        case "stats":
            words = Self.int(body["words"]) ?? 0
            chars = Self.int(body["chars"]) ?? 0
            readingMinutes = Self.int(body["readingMinutes"]) ?? 0
            hasStats = true
            refreshStatus()
        case "state":
            receivedState = true
            canFormat = body["canFormat"] as? Bool ?? false
            refreshStatus()
            refreshToolbarEnabled()
        case "activeHeading":
            let index = Self.int(body["index"])
            if DebugLog.isEnabled { DebugLog.info("activeHeading \(index.map(String.init) ?? "nil")") }
            outline.setActiveHeading(index)
        default:
            return false
        }
        return true
    }

    private static func int(_ value: Any?) -> Int? {
        if let number = value as? NSNumber { return number.intValue }
        return nil
    }

    func readModeDidChange() {
        refreshStatus()
        refreshToolbarEnabled()
    }

    func documentEditedDidChange() {
        refreshStatus()
    }

    /// Format commands may run only when the page said so and the shell is
    /// not in read mode (the page's state message follows a mode change).
    var formattingEnabled: Bool {
        guard let controller, controller.isReady else { return false }
        let doc = controller.document as? MarkdownDocument
        return canFormat && doc?.readOnly != true
    }

    // MARK: Status bar

    private static let numberFormatter: NumberFormatter = {
        let formatter = NumberFormatter()
        formatter.numberStyle = .decimal
        return formatter
    }()

    private static func count(_ value: Int, _ singular: String, _ plural: String) -> String {
        let number = numberFormatter.string(from: NSNumber(value: value)) ?? String(value)
        return "\(number) \(value == 1 ? singular : plural)"
    }

    func refreshStatus() {
        if hasStats {
            var parts = [Self.count(words, "word", "words"), Self.count(chars, "character", "characters")]
            if words > 0 { parts.append("\(max(1, readingMinutes)) min read") }
            statusBar.statsLabel.stringValue = parts.joined(separator: "   ")
        } else {
            statusBar.statsLabel.stringValue = ""
        }

        let doc = controller?.document as? MarkdownDocument
        if doc?.readOnly == true {
            statusBar.reasonLabel.stringValue = "Read mode"
        } else if receivedState && !canFormat {
            statusBar.reasonLabel.stringValue = "Read only: editing would reformat this file"
        } else {
            statusBar.reasonLabel.stringValue = ""
        }

        if let doc {
            if doc.isDocumentEdited {
                statusBar.saveLabel.stringValue = "Edited"
            } else if doc.fileURL == nil {
                statusBar.saveLabel.stringValue = "Not saved"
            } else {
                statusBar.saveLabel.stringValue = "Saved"
            }
        } else {
            statusBar.saveLabel.stringValue = ""
        }
    }

    // MARK: Toolbar

    /// Menu-style items do not autovalidate; set them by hand and revalidate
    /// the rest.
    func refreshToolbarEnabled() {
        guard let toolbar = controller?.window?.toolbar else { return }
        for item in toolbar.items where item.itemIdentifier == Self.headingID {
            item.isEnabled = formattingEnabled
        }
        for item in toolbar.items where item.itemIdentifier == Self.exportID {
            item.isEnabled = controller?.isReady == true
        }
        toolbar.validateVisibleItems()
    }

    private func defaultIdentifiers() -> [NSToolbarItem.Identifier] {
        [.toggleSidebar, .sidebarTrackingSeparator, Self.headingID]
            + Self.toolbarFormatCommands.map { Self.formatID($0.command) }
            + [.flexibleSpace, Self.readModeID, Self.findID, Self.shareID, Self.exportID, Self.openInEditorID]
    }

    func toolbarDefaultItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        defaultIdentifiers()
    }

    func toolbarAllowedItemIdentifiers(_ toolbar: NSToolbar) -> [NSToolbarItem.Identifier] {
        defaultIdentifiers() + [.space, .flexibleSpace]
    }

    func toolbar(_ toolbar: NSToolbar, itemForItemIdentifier identifier: NSToolbarItem.Identifier,
                 willBeInsertedIntoToolbar flag: Bool) -> NSToolbarItem? {
        switch identifier {
        case .sidebarTrackingSeparator:
            return NSTrackingSeparatorToolbarItem(identifier: identifier, splitView: split.splitView, dividerIndex: 0)
        case Self.headingID:
            let item = NSMenuToolbarItem(itemIdentifier: identifier)
            item.label = "Heading"
            item.paletteLabel = "Heading"
            item.toolTip = "Paragraph style: body text or heading 1 to 3"
            item.image = Self.largeSymbol("textformat.size", "Heading")
            item.showsIndicator = true
            item.isBordered = false
            let menu = NSMenu(title: "Heading")
            for command in FormatCommand.headings { menu.addItem(command.menuItem(withKey: false)) }
            item.menu = menu
            item.autovalidates = false
            item.isEnabled = formattingEnabled
            item.visibilityPriority = .high
            return item
        case Self.readModeID:
            let item = button(identifier, label: "Read", symbol: "book", tip: "Switch between reading and editing (Command-E)",
                              action: #selector(EditorWindowController.toggleReadMode(_:)))
            item.visibilityPriority = .high
            return item
        case Self.findID:
            return button(identifier, label: "Find", symbol: "magnifyingglass", tip: "Find in document (Command-F)",
                          action: #selector(EditorWindowController.findInPage(_:)))
        case Self.shareID:
            return shareItem(identifier)
        case Self.exportID:
            let item = NSMenuToolbarItem(itemIdentifier: identifier)
            item.label = "Export"
            item.paletteLabel = "Export"
            item.toolTip = "Export as PDF, HTML, Word, Rich Text or plain text"
            item.image = Self.largeSymbol("arrow.up.doc", "Export")
            item.showsIndicator = true
            item.isBordered = false
            item.menu = ExportFormat.menu()
            item.autovalidates = false
            item.isEnabled = controller?.isReady == true
            item.visibilityPriority = .high
            return item
        case Self.openInEditorID:
            let name = SettingsStore.shared.externalEditorName
            let item = button(identifier, label: name, symbol: "arrow.up.forward.app",
                              tip: "Open in \(name) (Shift-Command-E)",
                              action: #selector(EditorWindowController.openInVSCode(_:)))
            item.paletteLabel = "Open in Editor"
            return item
        default:
            let raw = identifier.rawValue
            guard raw.hasPrefix("mdv.format."),
                  let command = FormatCommand.named(String(raw.dropFirst("mdv.format.".count))) else { return nil }
            let item = button(identifier, label: command.label, symbol: command.symbol, tip: Self.tooltip(command),
                              action: #selector(EditorWindowController.mdvFormat(_:)))
            // The overflow menu sends this item, which carries the command.
            item.menuFormRepresentation = command.menuItem(withKey: false)
            // The less common inserts leave first when the window narrows.
            let low: Set<String> = ["strike", "code", "quote", "table", "codeblock", "divider"]
            item.visibilityPriority = low.contains(command.command) ? .low : .standard
            return item
        }
    }

    private static func tooltip(_ command: FormatCommand) -> String {
        guard !command.key.isEmpty else { return command.title.replacingOccurrences(of: "…", with: "") }
        var keys = ""
        if command.modifiers.contains(.control) { keys += "Control-" }
        if command.modifiers.contains(.option) { keys += "Option-" }
        if command.modifiers.contains(.shift) { keys += "Shift-" }
        keys += "Command-" + command.key.uppercased()
        return "\(command.title.replacingOccurrences(of: "…", with: "")) (\(keys))"
    }

    static func symbol(_ name: String, _ description: String) -> NSImage {
        if let image = NSImage(systemSymbolName: name, accessibilityDescription: description) { return image }
        DebugLog.error("missing SF Symbol \(name)")
        return NSImage(systemSymbolName: "square", accessibilityDescription: description) ?? NSImage()
    }

    /// Menu items and view-based items draw their glyph at its natural size;
    /// match the size the toolbar gives plain image items.
    static func largeSymbol(_ name: String, _ description: String) -> NSImage {
        let image = symbol(name, description)
        return image.withSymbolConfiguration(.init(pointSize: 17, weight: .regular)) ?? image
    }

    private func button(_ identifier: NSToolbarItem.Identifier, label: String, symbol: String, tip: String,
                        action: Selector) -> NSToolbarItem {
        let item = NSToolbarItem(itemIdentifier: identifier)
        item.label = label
        item.paletteLabel = label
        item.toolTip = tip
        item.image = Self.symbol(symbol, label)
        item.action = action
        item.target = nil
        item.isBordered = false  // quiet toolbar: plain glyphs, no capsule backgrounds
        item.autovalidates = true
        return item
    }

    /// Share uses a real button so the picker can anchor to it.
    private func shareItem(_ identifier: NSToolbarItem.Identifier) -> NSToolbarItem {
        let item = NSToolbarItem(itemIdentifier: identifier)
        item.label = "Share"
        item.paletteLabel = "Share"
        item.toolTip = "Share the file"
        let button = NSButton(image: Self.largeSymbol("square.and.arrow.up", "Share"), target: nil,
                              action: #selector(EditorWindowController.shareDocument(_:)))
        button.bezelStyle = .texturedRounded
        button.isBordered = false
        button.setAccessibilityLabel("Share")
        item.view = button
        let menuItem = NSMenuItem(title: "Share…", action: #selector(EditorWindowController.shareDocument(_:)),
                                  keyEquivalent: "")
        item.menuFormRepresentation = menuItem
        item.visibilityPriority = .high
        return item
    }

    /// Where a share picker should appear: the toolbar Share button when it
    /// is on screen, else the top centre of the editor.
    func shareAnchor() -> (NSView, NSRect)? {
        if let item = controller?.window?.toolbar?.items.first(where: { $0.itemIdentifier == Self.shareID }),
           let view = item.view, view.window != nil, !view.isHiddenOrHasHiddenAncestor, view.visibleRect.width > 0 {
            return (view, view.bounds)
        }
        let view = content.webView
        guard view.window != nil else { return nil }
        let y = view.isFlipped ? 0 : view.bounds.maxY - 1
        return (view, NSRect(x: view.bounds.midX - 1, y: y, width: 2, height: 1))
    }

    // MARK: Share picker

    /// Set while the file picker is open: its extra "Share as PDF" entry.
    var shareAsPDFHandler: (() -> Void)?

    func sharingServicePicker(_ sharingServicePicker: NSSharingServicePicker,
                              sharingServicesForItems items: [Any],
                              proposedSharingServices proposedServices: [NSSharingService]) -> [NSSharingService] {
        guard let handler = shareAsPDFHandler else { return proposedServices }
        let pdf = NSSharingService(title: "Share as PDF", image: Self.symbol("doc.richtext", "Share as PDF"),
                                   alternateImage: nil, handler: handler)
        return proposedServices + [pdf]
    }

    func sharingServicePicker(_ sharingServicePicker: NSSharingServicePicker,
                              didChoose service: NSSharingService?) {
        DebugLog.info("share: chose \(service?.title ?? "nothing")")
    }
}
