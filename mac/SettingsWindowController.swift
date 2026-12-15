import AppKit
import UniformTypeIdentifiers

// Settings window (Command-comma): a standard toolbar-tab preferences window
// with four panes. Every control writes through SettingsStore, which persists
// and broadcasts the change; open editor windows apply it live. No control
// here can touch a document.

final class SettingsWindowController: NSWindowController, NSWindowDelegate {
    static let shared = SettingsWindowController()

    enum Pane: Int, CaseIterable {
        case appearance, typography, editor, files
        var title: String {
            switch self {
            case .appearance: return "Appearance"
            case .typography: return "Typography"
            case .editor: return "Editor"
            case .files: return "Files"
            }
        }
        var symbol: String {
            switch self {
            case .appearance: return "paintpalette"
            case .typography: return "textformat"
            case .editor: return "square.and.pencil"
            case .files: return "folder"
            }
        }
    }

    private let tabs = NSTabViewController()

    private init() {
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 640, height: 480),
                              styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: true)
        window.title = "Settings"
        window.toolbarStyle = .preference
        window.isReleasedWhenClosed = false
        super.init(window: window)
        window.delegate = self

        tabs.tabStyle = .toolbar
        tabs.canPropagateSelectedChildViewControllerTitle = true
        let panes: [(Pane, NSViewController)] = [
            (.appearance, AppearancePane()),
            (.typography, TypographyPane()),
            (.editor, EditorPane()),
            (.files, FilesPane()),
        ]
        for (pane, controller) in panes {
            controller.title = pane.title
            let item = NSTabViewItem(viewController: controller)
            item.label = pane.title
            item.image = NSImage(systemSymbolName: pane.symbol, accessibilityDescription: pane.title)
            tabs.addTabViewItem(item)
        }
        window.contentViewController = tabs
        window.center()
        if SettingsStore.testSuiteName == nil { window.setFrameAutosaveName("MDViewerSettings") }
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    func show(_ pane: Pane? = nil) {
        if let pane { tabs.selectedTabViewItemIndex = pane.rawValue }
        showWindow(nil)
        window?.makeKeyAndOrderFront(nil)
    }

    func windowWillClose(_ notification: Notification) {
        // Detach the shared colour panel from our wells.
        SwatchWell.deactivateAll()
        NSColorPanel.shared.orderOut(nil)
    }

    /// Test hook: drives the Appearance controls the way a user would (a hex
    /// field edit, an invalid hex, the theme JSON round trip, Restore
    /// Defaults) and logs what the store holds after each.
    func exerciseControlsForTest() {
        _ = window?.contentViewController?.view
        guard let pane = tabs.tabViewItems.first?.viewController as? AppearancePane else {
            return DebugLog.error("selftest: no appearance pane")
        }
        _ = pane.view
        let store = SettingsStore.shared
        let before = store.settings.themePreset
        pane.testTypeHex("light.background", store.settings.resolvedTheme.light.background)
        DebugLog.info("selftest: ui unchanged hex -> preset \(before.rawValue) -> \(store.settings.themePreset.rawValue)"
            + " \(before == store.settings.themePreset ? "KEPT" : "CHANGED")")
        pane.testTypeHex("light.text", "#112233")
        DebugLog.info("selftest: ui hex -> preset=\(store.settings.themePreset.rawValue) customLight.text=\(store.settings.customLight.text)")
        pane.testTypeHex("light.text", "not-a-colour")
        DebugLog.info("selftest: ui bad hex -> customLight.text=\(store.settings.customLight.text)")
        if let data = ThemeFile.export(store.settings), let parsed = ThemeFile.parse(data) {
            let same = parsed.light == store.settings.customLight && parsed.dark == store.settings.customDark
            DebugLog.info("selftest: theme json round trip \(same ? "SAME" : "DIFF") bytes=\(data.count)")
        } else {
            DebugLog.error("selftest: theme json round trip failed")
        }
        let bogus = Data(#"{"format":"mdviewer-theme","light":{"background":"red;}"}}"#.utf8)
        DebugLog.info("selftest: theme json bad input rejected=\(ThemeFile.parse(bogus) == nil)")
        pane.testRestoreDefaults()
        DebugLog.info("selftest: ui restore -> preset=\(store.settings.themePreset.rawValue) customLight.text=\(store.settings.customLight.text)")
        exerciseFocusedHexForTest(pane)
    }

    /// Regression: with a hex field being edited (focused,
    /// a live field editor), Restore Defaults or a preset click must not be
    /// undone when the field later loses focus. Logs FOCUSHEX PASS/FAIL.
    private func exerciseFocusedHexForTest(_ pane: AppearancePane) {
        let store = SettingsStore.shared
        show(.appearance)
        guard let window else { return }
        DebugLog.info("selftest: focushex initial responder is hex field=\(pane.testHexFieldIsEditing("light.background"))")
        let cream = "#fdf6e3"
        let cases: [(String, ThemePreset, () -> Void)] = [
            ("restore", AppSettings.defaults.themePreset, { pane.testRestoreDefaults() }),
            ("preset", .sepia, { pane.testPickPreset(.sepia) }),
        ]
        for (name, expected, action) in cases {
            window.makeFirstResponder(nil)
            store.update { s in
                s.themePreset = .custom
                s.customLight = Theme.defaultLight
                s.customLight.background = cream
            }
            let focused = pane.testFocusHex("light.background")
            action()
            let shown = pane.testHexText("light.background")
            window.makeFirstResponder(nil)   // the field loses focus (tab switch, click elsewhere)
            let wantBackground = store.settings.resolvedTheme.light.background
            let pass = focused && store.settings.themePreset == expected && shown == wantBackground
                && wantBackground != cream
            DebugLog.info("selftest: focushex \(name) editing=\(focused) fieldAfterAction=\(shown)"
                + " preset=\(store.settings.themePreset.rawValue) lightBackground=\(wantBackground)"
                + " FOCUSHEX \(pass ? "PASS" : "FAIL")")
        }
    }

    /// Test hook: select `pane`, lay out, and write a PNG of the window
    /// (cacheDisplay works on a locked screen).
    func snapshot(_ pane: Pane, appearance: NSAppearance?, to url: URL, done: @escaping (Bool) -> Void) {
        guard let window else { return done(false) }
        window.appearance = appearance
        show(pane)
        // NSTabViewController animates the size change; wait for it.
        DispatchQueue.main.asyncAfter(deadline: .now() + 1.5) { [tabs] in
            guard let frameView = window.contentView?.superview else { return done(false) }
            DebugLog.info("selftest: settings tab selected=\(tabs.selectedTabViewItemIndex) wanted=\(pane.rawValue)"
                + " appearance=\(window.effectiveAppearance.name.rawValue)")
            frameView.layoutSubtreeIfNeeded()
            frameView.displayIfNeeded()
            guard let rep = frameView.bitmapImageRepForCachingDisplay(in: frameView.bounds) else { return done(false) }
            frameView.cacheDisplay(in: frameView.bounds, to: rep)
            let ok = (try? rep.representation(using: .png, properties: [:])?.write(to: url)) != nil
            DebugLog.info("selftest: settings snapshot \(pane.title) \(ok ? "ok" : "failed") size=\(Int(window.frame.width))x\(Int(window.frame.height)) \(url.path)")
            done(ok)
        }
    }
}

// MARK: - Shared pane building blocks

class SettingsPane: NSViewController {
    private var observer: NSObjectProtocol?
    var store: SettingsStore { .shared }
    var settings: AppSettings { store.settings }

    static let width: CGFloat = 660

    override func loadView() {
        let root = NSView()
        let content = buildContent()
        content.translatesAutoresizingMaskIntoConstraints = false
        root.addSubview(content)
        NSLayoutConstraint.activate([
            content.topAnchor.constraint(equalTo: root.topAnchor, constant: 20),
            content.leadingAnchor.constraint(equalTo: root.leadingAnchor, constant: 24),
            content.trailingAnchor.constraint(equalTo: root.trailingAnchor, constant: -24),
            content.bottomAnchor.constraint(equalTo: root.bottomAnchor, constant: -20),
            root.widthAnchor.constraint(equalToConstant: Self.width),
        ])
        view = root
        refresh()
        observer = NotificationCenter.default.addObserver(forName: SettingsStore.didChange, object: nil,
                                                          queue: .main) { [weak self] _ in self?.refresh() }
    }

    override func viewWillAppear() {
        super.viewWillAppear()
        view.layoutSubtreeIfNeeded()
        preferredContentSize = view.fittingSize
    }

    deinit {
        if let observer { NotificationCenter.default.removeObserver(observer) }
    }

    /// Subclasses: the pane's controls.
    func buildContent() -> NSView { NSView() }
    /// Subclasses: read the store into the controls.
    func refresh() {}

    // Builders

    static func label(_ text: String, secondary: Bool = false, small: Bool = false) -> NSTextField {
        let label = NSTextField(labelWithString: text)
        label.font = .systemFont(ofSize: small ? NSFont.smallSystemFontSize : NSFont.systemFontSize)
        label.textColor = secondary ? .secondaryLabelColor : .labelColor
        return label
    }

    static func note(_ text: String) -> NSTextField {
        let label = NSTextField(wrappingLabelWithString: text)
        label.font = .systemFont(ofSize: NSFont.smallSystemFontSize)
        label.textColor = .secondaryLabelColor
        label.preferredMaxLayoutWidth = 380
        return label
    }

    static func checkbox(_ title: String, _ target: AnyObject, _ action: Selector) -> NSButton {
        NSButton(checkboxWithTitle: title, target: target, action: action)
    }

    static func popup(_ titles: [String], _ target: AnyObject, _ action: Selector) -> NSPopUpButton {
        let popup = NSPopUpButton(frame: .zero, pullsDown: false)
        popup.addItems(withTitles: titles)
        popup.target = target
        popup.action = action
        return popup
    }

    static func stack(_ views: [NSView], spacing: CGFloat = 8) -> NSStackView {
        let stack = NSStackView(views: views)
        stack.orientation = .horizontal
        stack.alignment = .centerY
        stack.spacing = spacing
        return stack
    }

    static func column(_ views: [NSView], spacing: CGFloat = 6) -> NSStackView {
        let stack = NSStackView(views: views)
        stack.orientation = .vertical
        stack.alignment = .leading
        stack.spacing = spacing
        return stack
    }

    /// Two-column form: right-aligned labels, controls on the right.
    static func form(_ rows: [(String, NSView)]) -> NSGridView {
        let grid = NSGridView(views: rows.map { [label($0.0 + ($0.0.isEmpty ? "" : ":")), $0.1] })
        grid.rowSpacing = 10
        grid.columnSpacing = 10
        grid.column(at: 0).xPlacement = .trailing
        grid.rowAlignment = .firstBaseline
        for index in 0..<grid.numberOfRows { grid.row(at: index).rowAlignment = .firstBaseline }
        return grid
    }

    func restoreButton(_ action: Selector) -> NSView {
        let button = NSButton(title: "Restore Defaults", target: self, action: action)
        let spacer = NSView()
        spacer.setContentHuggingPriority(.init(1), for: .horizontal)
        let row = Self.stack([spacer, button])
        row.translatesAutoresizingMaskIntoConstraints = false
        return row
    }

    static func separator() -> NSBox {
        let box = NSBox()
        box.boxType = .separator
        return box
    }
}

// MARK: - Appearance

/// A small live preview of a theme: page background, heading, text lines and
/// an accent link, light and dark halves when the theme follows the system.
final class ThemeTileView: NSControl {
    let preset: ThemePreset
    var isSelected = false { didSet { needsDisplay = true; setAccessibilityValue(isSelected ? "selected" : "") } }
    var palettes: (light: Palette, dark: Palette, appearance: String) { didSet { needsDisplay = true } }

    init(preset: ThemePreset, palettes: (light: Palette, dark: Palette, appearance: String)) {
        self.preset = preset
        self.palettes = palettes
        super.init(frame: NSRect(x: 0, y: 0, width: 76, height: 54))
        setAccessibilityElement(true)
        setAccessibilityRole(.radioButton)
        setAccessibilityLabel("\(preset.title) theme")
        toolTip = preset.title
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var intrinsicContentSize: NSSize { NSSize(width: 76, height: 54) }
    override var acceptsFirstResponder: Bool { true }

    override func mouseDown(with event: NSEvent) { sendAction(action, to: target) }
    override func keyDown(with event: NSEvent) {
        if event.charactersIgnoringModifiers == " " { sendAction(action, to: target) } else { super.keyDown(with: event) }
    }
    override func accessibilityPerformPress() -> Bool { sendAction(action, to: target) }

    override func draw(_ dirtyRect: NSRect) {
        let rect = bounds.insetBy(dx: 2, dy: 2)
        let shape = NSBezierPath(roundedRect: rect, xRadius: 6, yRadius: 6)
        NSGraphicsContext.saveGraphicsState()
        shape.addClip()
        let split = palettes.light != palettes.dark
        drawPage(palettes.light, in: split ? NSRect(x: rect.minX, y: rect.minY, width: rect.width / 2, height: rect.height) : rect)
        if split {
            drawPage(palettes.dark, in: NSRect(x: rect.midX, y: rect.minY, width: rect.width / 2, height: rect.height))
        }
        NSGraphicsContext.restoreGraphicsState()
        if isSelected {
            NSColor.controlAccentColor.setStroke()
            let ring = NSBezierPath(roundedRect: bounds.insetBy(dx: 1, dy: 1), xRadius: 7, yRadius: 7)
            ring.lineWidth = 2.5
            ring.stroke()
        } else {
            NSColor.separatorColor.setStroke()
            shape.lineWidth = 1
            shape.stroke()
        }
        if window?.firstResponder === self {
            NSColor.keyboardFocusIndicatorColor.setStroke()
            let ring = NSBezierPath(roundedRect: bounds.insetBy(dx: 0.5, dy: 0.5), xRadius: 8, yRadius: 8)
            ring.lineWidth = 1
            ring.stroke()
        }
    }

    private func drawPage(_ palette: Palette, in rect: NSRect) {
        func fill(_ hex: String, _ r: NSRect) {
            (ColorHex.color(hex) ?? .gray).setFill()
            NSBezierPath(roundedRect: r, xRadius: 1, yRadius: 1).fill()
        }
        (ColorHex.color(palette.background) ?? .white).setFill()
        rect.fill()
        let x = rect.minX + 7
        let w = rect.width - 14
        let top = rect.maxY - 11
        fill(palette.heading, NSRect(x: x, y: top, width: w * 0.7, height: 5))
        fill(palette.text, NSRect(x: x, y: top - 9, width: w, height: 2.5))
        fill(palette.text, NSRect(x: x, y: top - 15, width: w * 0.85, height: 2.5))
        fill(palette.accent, NSRect(x: x, y: top - 21, width: w * 0.45, height: 2.5))
        fill(palette.codeBackground, NSRect(x: x, y: rect.minY + 5, width: w, height: 8))
        fill(palette.codeText, NSRect(x: x + 3, y: rect.minY + 8, width: w * 0.4, height: 2))
    }
}

/// A colour swatch with square-ish corners (the system NSColorWell styles
/// are capsules, and the app has no pill shapes). Clicking it connects the
/// shared colour panel to it; colour changes send the action.
final class SwatchWell: NSControl {
    private static weak var active: SwatchWell?

    var color: NSColor = .white { didSet { needsDisplay = true } }
    var isActive: Bool { Self.active === self && NSColorPanel.shared.isVisible }

    override init(frame: NSRect) {
        super.init(frame: frame)
        setAccessibilityElement(true)
        setAccessibilityRole(.colorWell)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("init(coder:) is not used") }

    override var acceptsFirstResponder: Bool { true }
    override func mouseDown(with event: NSEvent) { activate() }
    override func keyDown(with event: NSEvent) {
        if event.charactersIgnoringModifiers == " " { activate() } else { super.keyDown(with: event) }
    }
    override func accessibilityPerformPress() -> Bool { activate(); return true }
    override func accessibilityValue() -> Any? { ColorHex.hex(color) }

    func activate() {
        let panel = NSColorPanel.shared
        let previous = Self.active
        Self.active = self
        previous?.needsDisplay = true
        panel.showsAlpha = true
        panel.setTarget(nil)
        panel.setAction(nil)
        panel.color = color
        panel.setTarget(self)
        panel.setAction(#selector(panelChanged(_:)))
        panel.orderFront(nil)
        needsDisplay = true
    }

    static func deactivateAll() {
        let panel = NSColorPanel.shared
        panel.setTarget(nil)
        panel.setAction(nil)
        active?.needsDisplay = true
        active = nil
    }

    @objc private func panelChanged(_ sender: NSColorPanel) {
        guard Self.active === self else { return }
        color = sender.color
        sendAction(action, to: target)
    }

    override func draw(_ dirtyRect: NSRect) {
        let rect = bounds.insetBy(dx: 1, dy: 1)
        let shape = NSBezierPath(roundedRect: rect, xRadius: 4, yRadius: 4)
        NSGraphicsContext.saveGraphicsState()
        shape.addClip()
        if color.alphaComponent < 0.999 {
            // Checkerboard under translucent colours.
            NSColor.white.setFill()
            rect.fill()
            NSColor(white: 0.78, alpha: 1).setFill()
            let size: CGFloat = 5
            var y = rect.minY
            var row = 0
            while y < rect.maxY {
                var x = rect.minX + (row % 2 == 0 ? 0 : size)
                while x < rect.maxX {
                    NSRect(x: x, y: y, width: size, height: size).fill()
                    x += size * 2
                }
                y += size
                row += 1
            }
        }
        color.setFill()
        rect.fill()
        NSGraphicsContext.restoreGraphicsState()
        (isActive ? NSColor.controlAccentColor : NSColor.separatorColor).setStroke()
        shape.lineWidth = isActive ? 2 : 1
        shape.stroke()
        if window?.firstResponder === self {
            NSColor.keyboardFocusIndicatorColor.setStroke()
            let ring = NSBezierPath(roundedRect: bounds, xRadius: 5, yRadius: 5)
            ring.lineWidth = 1
            ring.stroke()
        }
    }
}

final class AppearancePane: SettingsPane {
    private var tiles: [ThemeTileView] = []
    private let appearancePopup = NSPopUpButton(frame: .zero, pullsDown: false)
    private var wells: [String: SwatchWell] = [:]      // "light.background"
    private var hexFields: [String: NSTextField] = [:]
    /// The hex each field last showed from the store: a focused field whose
    /// text still equals it holds no typing of its own and follows the store.
    private var shownHex: [String: String] = [:]
    private let contrastLight = NSStackView()
    private let contrastDark = NSStackView()
    private let customHint = SettingsPane.note("")

    override func buildContent() -> NSView {
        // Theme presets
        var tileColumns: [NSView] = []
        for preset in ThemePreset.allCases {
            let tile = ThemeTileView(preset: preset, palettes: palettes(for: preset))
            tile.target = self
            tile.action = #selector(pickPreset(_:))
            tiles.append(tile)
            let caption = Self.label(preset.title, small: true)
            let column = Self.column([tile, caption], spacing: 4)
            column.alignment = .centerX
            tileColumns.append(column)
        }
        let tileRow = Self.stack(tileColumns, spacing: 10)
        tileRow.alignment = .top

        // Custom colours
        appearancePopup.addItems(withTitles: ["Follow System", "Always Light", "Always Dark"])
        appearancePopup.target = self
        appearancePopup.action = #selector(pickCustomAppearance(_:))

        var rows: [[NSView]] = [[NSGridCell.emptyContentView, Self.label("Light", secondary: true, small: true),
                                 Self.label("Dark", secondary: true, small: true)]]
        for field in Palette.fields {
            var row: [NSView] = [Self.label(field.label + ":")]
            for variant in ["light", "dark"] {
                let id = "\(variant).\(field.name)"
                let well = SwatchWell(frame: NSRect(x: 0, y: 0, width: 44, height: 22))
                well.target = self
                well.action = #selector(colorWellChanged(_:))
                well.identifier = NSUserInterfaceItemIdentifier(id)
                well.setAccessibilityLabel("\(field.label), \(variant)")
                well.translatesAutoresizingMaskIntoConstraints = false
                well.widthAnchor.constraint(equalToConstant: 44).isActive = true
                well.heightAnchor.constraint(equalToConstant: 22).isActive = true
                let hex = NSTextField(string: "")
                hex.font = .monospacedSystemFont(ofSize: NSFont.smallSystemFontSize, weight: .regular)
                hex.controlSize = .small
                hex.identifier = NSUserInterfaceItemIdentifier(id)
                hex.target = self
                hex.action = #selector(hexChanged(_:))
                hex.setAccessibilityLabel("\(field.label), \(variant), hex")
                hex.translatesAutoresizingMaskIntoConstraints = false
                hex.widthAnchor.constraint(equalToConstant: 86).isActive = true
                wells[id] = well
                hexFields[id] = hex
                row.append(Self.stack([well, hex], spacing: 6))
            }
            rows.append(row)
        }
        let colorGrid = NSGridView(views: rows)
        colorGrid.rowSpacing = 5
        colorGrid.columnSpacing = 14
        colorGrid.column(at: 0).xPlacement = .trailing
        for index in 0..<colorGrid.numberOfRows { colorGrid.row(at: index).yPlacement = .center }

        for stack in [contrastLight, contrastDark] {
            stack.orientation = .vertical
            stack.alignment = .leading
            stack.spacing = 3
        }
        let contrast = Self.stack([contrastLight, contrastDark], spacing: 24)
        contrast.alignment = .top
        contrast.distribution = .fillEqually

        let importButton = NSButton(title: "Import Theme…", target: self, action: #selector(importTheme(_:)))
        let exportButton = NSButton(title: "Export Theme…", target: self, action: #selector(exportTheme(_:)))
        let restore = NSButton(title: "Restore Defaults", target: self, action: #selector(restoreDefaults(_:)))
        let spacer = NSView()
        spacer.setContentHuggingPriority(.init(1), for: .horizontal)
        let buttons = Self.stack([importButton, exportButton, spacer, restore])

        let customHeader = Self.stack([Self.label("Colours", secondary: false), NSView(),
                                       Self.label("Custom theme appearance:", small: true), appearancePopup])
        customHeader.setHuggingPriority(.defaultLow, for: .horizontal)

        let root = Self.column([
            Self.label("Theme"), tileRow, customHint,
            Self.separator(),
            customHeader, colorGrid,
            Self.label("Contrast (text needs at least 4.5:1)", secondary: true, small: true), contrast,
            Self.separator(),
            buttons,
        ], spacing: 10)
        for view in [buttons, customHeader, contrast] {
            view.translatesAutoresizingMaskIntoConstraints = false
            view.widthAnchor.constraint(equalTo: root.widthAnchor).isActive = true
        }
        for view in root.arrangedSubviews where view is NSBox {
            view.widthAnchor.constraint(equalTo: root.widthAnchor).isActive = true
        }
        return root
    }

    private func palettes(for preset: ThemePreset) -> (light: Palette, dark: Palette, appearance: String) {
        preset == .custom ? (settings.customLight, settings.customDark, settings.customAppearance) : Theme.builtIn(preset)
    }

    override func refresh() {
        let current = settings.resolvedTheme
        for tile in tiles {
            tile.palettes = palettes(for: tile.preset)
            tile.isSelected = tile.preset == settings.themePreset
        }
        customHint.stringValue = settings.themePreset == .custom
            ? "Custom: pick any colour below; each change applies to open windows right away."
            : "Changing a colour below starts a Custom theme from \(settings.themePreset.title)."
        appearancePopup.selectItem(at: ["system", "light", "dark"].firstIndex(of: current.appearance) ?? 0)
        for field in Palette.fields {
            for (variant, palette) in [("light", current.light), ("dark", current.dark)] {
                let id = "\(variant).\(field.name)"
                let hex = palette[keyPath: field.key]
                if let color = ColorHex.color(hex), let well = wells[id], ColorHex.hex(well.color) != hex {
                    well.color = color
                }
                guard let field = hexFields[id] else { continue }
                // A change made elsewhere (Restore Defaults, a preset, an
                // import, a colour well) must reach a focused field too, or
                // its stale text is written back when it loses focus.
                if let editor = field.currentEditor() as? NSTextView {
                    if editor.string == shownHex[id] {
                        editor.string = hex
                        field.stringValue = hex
                    }
                } else {
                    field.stringValue = hex
                }
                shownHex[id] = hex
            }
        }
        fillContrast(contrastLight, title: "Light", palette: current.light)
        fillContrast(contrastDark, title: "Dark", palette: current.dark)
    }

    private func fillContrast(_ stack: NSStackView, title: String, palette: Palette) {
        stack.arrangedSubviews.forEach { $0.removeFromSuperview() }
        stack.addArrangedSubview(Self.label(title, secondary: true, small: true))
        for pair in palette.contrastPairs {
            let ratio = ColorHex.contrast(pair.foreground, pair.background)
            let low = ratio < 4.5
            let text = String(format: "%@  %.1f:1%@", pair.label, ratio, low ? "  Low contrast" : "")
            let label = Self.label(text, small: true)
            var views: [NSView] = []
            if low, let image = NSImage(systemSymbolName: "exclamationmark.triangle.fill",
                                        accessibilityDescription: "Warning") {
                let icon = NSImageView(image: image)
                icon.contentTintColor = .systemOrange
                icon.symbolConfiguration = .init(pointSize: 10, weight: .regular)
                views.append(icon)
            }
            views.append(label)
            stack.addArrangedSubview(Self.stack(views, spacing: 4))
        }
    }

    /// Switches to Custom, seeded from the theme in effect.
    private func editCustom(_ change: @escaping (inout AppSettings) -> Void) {
        store.update { settings in
            if settings.themePreset != .custom {
                let theme = settings.resolvedTheme
                settings.customLight = theme.light
                settings.customDark = theme.dark
                settings.customAppearance = theme.appearance
                settings.themePreset = .custom
            }
            change(&settings)
        }
    }

    /// Before a whole-theme change (preset, appearance, restore, import):
    /// drop any half-typed hex so it cannot be committed over the new theme
    /// when the field later loses focus. abortEditing sends no action.
    private func discardHexEditing() {
        for field in hexFields.values where field.currentEditor() != nil {
            field.abortEditing()
        }
    }

    override func viewDidAppear() {
        super.viewDidAppear()
        // The tab view picks the first key view (a hex field) on every tab
        // switch; start with nothing focused so no field holds stale text.
        if let window = view.window, let editor = window.firstResponder as? NSTextView,
           hexFields.values.contains(where: { $0.currentEditor() === editor }) {
            window.makeFirstResponder(nil)
        }
    }

    @objc private func pickPreset(_ sender: ThemeTileView) {
        discardHexEditing()
        store.update { $0.themePreset = sender.preset }
    }

    @objc private func pickCustomAppearance(_ sender: NSPopUpButton) {
        let value = ["system", "light", "dark"][max(0, sender.indexOfSelectedItem)]
        guard value != settings.resolvedTheme.appearance else { return }
        discardHexEditing()
        editCustom { $0.customAppearance = value }
    }

    private func setColor(_ id: String, _ hex: String) {
        let parts = id.split(separator: ".").map(String.init)
        guard parts.count == 2, let field = Palette.fields.first(where: { $0.name == parts[1] }) else { return }
        // A hex field also sends its action when it merely loses focus (tab
        // switch, window close): an unchanged value must not turn the theme
        // into Custom.
        let current = settings.resolvedTheme
        guard hex != (parts[0] == "light" ? current.light : current.dark)[keyPath: field.key] else { return }
        editCustom { settings in
            if parts[0] == "light" { settings.customLight[keyPath: field.key] = hex }
            else { settings.customDark[keyPath: field.key] = hex }
        }
    }

    @objc private func colorWellChanged(_ sender: SwatchWell) {
        guard let id = sender.identifier?.rawValue else { return }
        setColor(id, ColorHex.hex(sender.color))
    }

    @objc private func hexChanged(_ sender: NSTextField) {
        guard let id = sender.identifier?.rawValue else { return }
        guard let hex = ColorHex.normalize(sender.stringValue) else {
            NSSound.beep()
            refresh()
            return
        }
        setColor(id, hex)
        sender.stringValue = hex
    }

    func testTypeHex(_ id: String, _ value: String) {
        guard let field = hexFields[id] else { return }
        field.stringValue = value
        hexChanged(field)
    }

    func testRestoreDefaults() { restoreDefaults(nil) }

    func testPickPreset(_ preset: ThemePreset) {
        guard let tile = tiles.first(where: { $0.preset == preset }) else { return }
        pickPreset(tile)
    }

    /// Focus a hex field the way a click would (a live field editor).
    func testFocusHex(_ id: String) -> Bool {
        guard let field = hexFields[id], let window = view.window else { return false }
        window.makeFirstResponder(field)
        return field.currentEditor() != nil
    }

    func testHexFieldIsEditing(_ id: String) -> Bool { hexFields[id]?.currentEditor() != nil }

    /// What the field shows (the field editor's text while editing).
    func testHexText(_ id: String) -> String {
        guard let field = hexFields[id] else { return "" }
        return (field.currentEditor() as? NSTextView)?.string ?? field.stringValue
    }

    @objc private func restoreDefaults(_ sender: Any?) {
        discardHexEditing()
        store.update { settings in
            settings.themePreset = AppSettings.defaults.themePreset
            settings.customLight = AppSettings.defaults.customLight
            settings.customDark = AppSettings.defaults.customDark
            settings.customAppearance = AppSettings.defaults.customAppearance
        }
    }

    @objc private func exportTheme(_ sender: Any?) {
        guard let window = view.window, let data = ThemeFile.export(settings) else { return }
        let panel = NSSavePanel()
        panel.title = "Export Theme"
        panel.allowedContentTypes = [.json]
        panel.nameFieldStringValue = "\(settings.themePreset.title) theme.json"
        panel.beginSheetModal(for: window) { response in
            guard response == .OK, let url = panel.url else { return }
            do {
                try data.write(to: url, options: .atomic)
                try? FileManager.default.setAttributes([.posixPermissions: 0o644], ofItemAtPath: url.path)
            } catch {
                NSAlert(error: error).beginSheetModal(for: window)
            }
        }
    }

    @objc private func importTheme(_ sender: Any?) {
        guard let window = view.window else { return }
        let panel = NSOpenPanel()
        panel.title = "Import Theme"
        panel.allowedContentTypes = [.json]
        panel.allowsMultipleSelection = false
        panel.beginSheetModal(for: window) { [weak self] response in
            guard response == .OK, let url = panel.url else { return }
            guard let data = try? Data(contentsOf: url), let theme = ThemeFile.parse(data) else {
                let alert = NSAlert()
                alert.messageText = "This file is not an MD Viewer theme."
                alert.informativeText = "A theme file has \"format\": \"mdviewer-theme\" and a hex colour for every entry of \"light\" and \"dark\"."
                alert.beginSheetModal(for: window)
                return
            }
            self?.discardHexEditing()
            self?.store.update { settings in
                settings.themePreset = .custom
                settings.customLight = theme.light
                settings.customDark = theme.dark
                settings.customAppearance = theme.appearance
            }
        }
    }
}

// MARK: - Typography

final class TypographyPane: SettingsPane {
    private let bodyPopup = NSPopUpButton(frame: .zero, pullsDown: false)
    private let headingPopup = NSPopUpButton(frame: .zero, pullsDown: false)
    private let monoPopup = NSPopUpButton(frame: .zero, pullsDown: false)
    private let sizeSlider = NSSlider()
    private let sizeValue = SettingsPane.label("", secondary: true)
    private let lineSlider = NSSlider()
    private let lineValue = SettingsPane.label("", secondary: true)
    private let spacingSlider = NSSlider()
    private let spacingValue = SettingsPane.label("", secondary: true)
    private let widthSlider = NSSlider()
    private let widthValue = SettingsPane.label("", secondary: true)
    private var fullWidth: NSButton!
    private let scale = NSSegmentedControl(labels: ["Compact", "Normal", "Large"], trackingMode: .selectOne,
                                           target: nil, action: nil)

    private static let systemTitle = "System Font"
    private static let sameAsBodyTitle = "Same as Body"
    private static let systemMonoTitle = "System Monospaced"

    private static let families: [String] = NSFontManager.shared.availableFontFamilies
        .filter { !$0.hasPrefix(".") }.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }

    private static let monoFamilies: [String] = {
        let names = NSFontManager.shared.availableFontNames(with: .fixedPitchFontMask) ?? []
        let families = Set(names.compactMap { NSFont(name: $0, size: 12)?.familyName }.filter { !$0.hasPrefix(".") })
        return families.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
    }()

    private func fill(_ popup: NSPopUpButton, first: String, families: [String]) {
        popup.removeAllItems()
        popup.addItem(withTitle: first)
        popup.menu?.addItem(.separator())
        for family in families { popup.addItem(withTitle: family) }
        popup.target = self
        popup.action = #selector(fontChanged(_:))
    }

    private func slider(_ slider: NSSlider, _ range: ClosedRange<Double>, ticks: Int) {
        slider.minValue = range.lowerBound
        slider.maxValue = range.upperBound
        slider.numberOfTickMarks = ticks
        slider.allowsTickMarkValuesOnly = false
        slider.isContinuous = true
        slider.target = self
        slider.action = #selector(sliderChanged(_:))
        slider.translatesAutoresizingMaskIntoConstraints = false
        slider.widthAnchor.constraint(equalToConstant: 240).isActive = true
    }

    override func buildContent() -> NSView {
        fill(bodyPopup, first: Self.systemTitle, families: Self.families)
        fill(headingPopup, first: Self.sameAsBodyTitle, families: Self.families)
        fill(monoPopup, first: Self.systemMonoTitle, families: Self.monoFamilies)
        slider(sizeSlider, AppSettings.sizeRange, ticks: 13)
        slider(lineSlider, AppSettings.lineHeightRange, ticks: 8)
        slider(spacingSlider, AppSettings.paragraphSpacingRange, ticks: 9)
        slider(widthSlider, AppSettings.measureRange, ticks: 10)
        for value in [sizeValue, lineValue, spacingValue, widthValue] {
            value.font = .monospacedDigitSystemFont(ofSize: NSFont.systemFontSize, weight: .regular)
            value.translatesAutoresizingMaskIntoConstraints = false
            value.widthAnchor.constraint(equalToConstant: 64).isActive = true
        }
        fullWidth = Self.checkbox("Full width", self, #selector(fullWidthChanged(_:)))
        scale.target = self
        scale.action = #selector(scaleChanged(_:))

        let grid = Self.form([
            ("Body font", bodyPopup),
            ("Heading font", headingPopup),
            ("Code font", monoPopup),
            ("Text size", Self.stack([sizeSlider, sizeValue])),
            ("Line height", Self.stack([lineSlider, lineValue])),
            ("Paragraph spacing", Self.stack([spacingSlider, spacingValue])),
            ("Reading width", Self.stack([widthSlider, widthValue, fullWidth])),
            ("Heading sizes", scale),
        ])
        let note = Self.note("Display only: these never change the Markdown in your files.")
        let root = Self.column([grid, note, Self.separator(), restoreButton(#selector(restoreDefaults(_:)))], spacing: 14)
        for view in root.arrangedSubviews.suffix(2) {
            view.widthAnchor.constraint(equalTo: root.widthAnchor).isActive = true
        }
        return root
    }

    override func refresh() {
        let s = settings
        select(bodyPopup, s.bodyFont, first: Self.systemTitle)
        select(headingPopup, s.headingFont, first: Self.sameAsBodyTitle)
        select(monoPopup, s.monoFont, first: Self.systemMonoTitle)
        sizeSlider.doubleValue = s.sizePt
        sizeValue.stringValue = String(format: "%.0f pt", s.sizePt)
        lineSlider.doubleValue = s.lineHeight
        lineValue.stringValue = String(format: "%.2f", s.lineHeight)
        spacingSlider.doubleValue = s.paragraphSpacing
        spacingValue.stringValue = String(format: "%.2f em", s.paragraphSpacing)
        widthSlider.doubleValue = s.measurePx ?? AppSettings.measureRange.upperBound
        widthSlider.isEnabled = s.measurePx != nil
        widthValue.stringValue = s.measurePx.map { String(format: "%.0f px", $0) } ?? "Full"
        fullWidth.state = s.measurePx == nil ? .on : .off
        scale.selectedSegment = AppSettings.headingScales.firstIndex(of: s.headingScale) ?? 1
    }

    private func select(_ popup: NSPopUpButton, _ family: String, first: String) {
        if family.isEmpty || popup.item(withTitle: family) == nil {
            popup.selectItem(withTitle: first)
        } else {
            popup.selectItem(withTitle: family)
        }
    }

    @objc private func fontChanged(_ sender: NSPopUpButton) {
        let title = sender.titleOfSelectedItem ?? ""
        let value = [Self.systemTitle, Self.sameAsBodyTitle, Self.systemMonoTitle].contains(title) ? "" : title
        store.update { settings in
            if sender === bodyPopup { settings.bodyFont = value }
            else if sender === headingPopup { settings.headingFont = value }
            else { settings.monoFont = value }
        }
    }

    @objc private func sliderChanged(_ sender: NSSlider) {
        store.update { settings in
            switch sender {
            case sizeSlider: settings.sizePt = sender.doubleValue.rounded()
            case lineSlider: settings.lineHeight = (sender.doubleValue * 20).rounded() / 20
            case spacingSlider: settings.paragraphSpacing = (sender.doubleValue * 8).rounded() / 8
            default: settings.measurePx = (sender.doubleValue / 10).rounded() * 10
            }
        }
    }

    @objc private func fullWidthChanged(_ sender: NSButton) {
        store.update { $0.measurePx = sender.state == .on ? nil : (AppSettings.defaults.measurePx ?? 760) }
    }

    @objc private func scaleChanged(_ sender: NSSegmentedControl) {
        store.update { $0.headingScale = AppSettings.headingScales[max(0, sender.selectedSegment)] }
    }

    @objc private func restoreDefaults(_ sender: Any?) {
        let d = AppSettings.defaults
        store.update { s in
            s.bodyFont = d.bodyFont; s.headingFont = d.headingFont; s.monoFont = d.monoFont
            s.sizePt = d.sizePt; s.lineHeight = d.lineHeight; s.paragraphSpacing = d.paragraphSpacing
            s.measurePx = d.measurePx; s.headingScale = d.headingScale
        }
    }
}

// MARK: - Editor

final class EditorPane: SettingsPane {
    private var openMode: NSPopUpButton!
    private var spellcheck: NSButton!
    private var smartQuotes: NSButton!
    private var saving: NSPopUpButton!
    private var sidebar: NSButton!
    private var statusBar: NSButton!
    private var toolbar: NSButton!
    private var typewriter: NSButton!
    private var focus: NSButton!

    override func buildContent() -> NSView {
        openMode = Self.popup(["Edit Mode", "Read Mode"], self, #selector(changed(_:)))
        spellcheck = Self.checkbox("Check spelling while typing", self, #selector(changed(_:)))
        smartQuotes = Self.checkbox("Smart quotes and dashes", self, #selector(changed(_:)))
        saving = Self.popup(["Save Changes Automatically", "Ask When Closing"], self, #selector(changed(_:)))
        sidebar = Self.checkbox("Outline sidebar", self, #selector(changed(_:)))
        statusBar = Self.checkbox("Status bar", self, #selector(changed(_:)))
        toolbar = Self.checkbox("Toolbar", self, #selector(changed(_:)))
        typewriter = Self.checkbox("Typewriter scrolling (keep the current line centred)", self, #selector(changed(_:)))
        focus = Self.checkbox("Focus mode (dim everything but the current paragraph)", self, #selector(changed(_:)))

        let grid = Self.form([
            ("Open documents in", openMode),
            ("Typing", Self.column([spellcheck, smartQuotes,
                                    Self.note("Off by default: with smart quotes off, what you type is saved exactly as typed.")])),
            ("Saving", Self.column([saving,
                                    Self.note("Files are only ever written after you edit them.")])),
            ("New windows show", Self.column([sidebar, statusBar, toolbar])),
            ("Writing", Self.column([typewriter, focus])),
        ])
        let root = Self.column([grid, Self.separator(), restoreButton(#selector(restoreDefaults(_:)))], spacing: 14)
        for view in root.arrangedSubviews.suffix(2) {
            view.widthAnchor.constraint(equalTo: root.widthAnchor).isActive = true
        }
        return root
    }

    override func refresh() {
        let s = settings
        openMode.selectItem(at: s.openInReadMode ? 1 : 0)
        spellcheck.state = s.spellcheck ? .on : .off
        smartQuotes.state = s.smartQuotes ? .on : .off
        saving.selectItem(at: s.autosave ? 0 : 1)
        sidebar.state = s.showSidebar ? .on : .off
        statusBar.state = s.showStatusBar ? .on : .off
        toolbar.state = s.showToolbar ? .on : .off
        typewriter.state = s.typewriter ? .on : .off
        focus.state = s.focusMode ? .on : .off
    }

    @objc private func changed(_ sender: Any?) {
        store.update { s in
            s.openInReadMode = openMode.indexOfSelectedItem == 1
            s.spellcheck = spellcheck.state == .on
            s.smartQuotes = smartQuotes.state == .on
            s.autosave = saving.indexOfSelectedItem == 0
            s.showSidebar = sidebar.state == .on
            s.showStatusBar = statusBar.state == .on
            s.showToolbar = toolbar.state == .on
            s.typewriter = typewriter.state == .on
            s.focusMode = focus.state == .on
        }
    }

    @objc private func restoreDefaults(_ sender: Any?) {
        let d = AppSettings.defaults
        store.update { s in
            s.openInReadMode = d.openInReadMode; s.spellcheck = d.spellcheck; s.smartQuotes = d.smartQuotes
            s.autosave = d.autosave
            s.showSidebar = d.showSidebar; s.showStatusBar = d.showStatusBar; s.showToolbar = d.showToolbar
            s.typewriter = d.typewriter; s.focusMode = d.focusMode
        }
    }
}

// MARK: - Files

final class FilesPane: SettingsPane {
    private let editorPopup = NSPopUpButton(frame: .zero, pullsDown: false)
    private var reload: NSPopUpButton!
    private let exportPopup = NSPopUpButton(frame: .zero, pullsDown: false)

    override func buildContent() -> NSView {
        editorPopup.target = self
        editorPopup.action = #selector(editorChanged(_:))
        exportPopup.target = self
        exportPopup.action = #selector(exportChanged(_:))
        reload = Self.popup(["Reload Silently", "Ask Before Reloading"], self, #selector(reloadChanged(_:)))
        let defaultApp = NSButton(title: "Set as Default Markdown App…", target: self,
                                  action: #selector(explainDefaultApp(_:)))

        let grid = Self.form([
            ("Open in Editor", Self.column([editorPopup,
                                            Self.note("Used by the toolbar button and File > Open in (Shift-Command-E).")])),
            ("When a file changes on disk", Self.column([reload,
                                                         Self.note("Applies when you have no unsaved edits. With unsaved edits you are always asked.")])),
            ("Export to", exportPopup),
            ("Default Markdown app", Self.column([defaultApp,
                                                  Self.note("MD Viewer never changes your default apps itself.")])),
        ])
        let root = Self.column([grid, Self.separator(), restoreButton(#selector(restoreDefaults(_:)))], spacing: 14)
        for view in root.arrangedSubviews.suffix(2) {
            view.widthAnchor.constraint(equalTo: root.widthAnchor).isActive = true
        }
        return root
    }

    private static func appName(_ path: String) -> String {
        FileManager.default.displayName(atPath: path).replacingOccurrences(of: ".app", with: "")
    }

    override func refresh() {
        let s = settings
        editorPopup.removeAllItems()
        let vsCodeInstalled = NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.microsoft.VSCode") != nil
        editorPopup.addItem(withTitle: vsCodeInstalled ? "VS Code (default)" : "VS Code (not installed)")
        if let path = s.externalEditorPath {
            editorPopup.addItem(withTitle: Self.appName(path))
            editorPopup.lastItem?.toolTip = path
            editorPopup.lastItem?.image = icon(path)
        }
        editorPopup.menu?.addItem(.separator())
        editorPopup.addItem(withTitle: "Choose Another App…")
        editorPopup.selectItem(at: s.externalEditorPath == nil ? 0 : 1)

        reload.selectItem(at: s.askBeforeReload ? 1 : 0)

        exportPopup.removeAllItems()
        exportPopup.addItem(withTitle: "Same Folder as the Document")
        if let path = s.exportFolderPath {
            exportPopup.addItem(withTitle: FileManager.default.displayName(atPath: path))
            exportPopup.lastItem?.toolTip = path
            exportPopup.lastItem?.image = icon(path)
        }
        exportPopup.menu?.addItem(.separator())
        exportPopup.addItem(withTitle: "Choose Folder…")
        exportPopup.selectItem(at: s.exportFolderPath == nil ? 0 : 1)
    }

    private func icon(_ path: String) -> NSImage {
        let image = NSWorkspace.shared.icon(forFile: path)
        image.size = NSSize(width: 16, height: 16)
        return image
    }

    @objc private func editorChanged(_ sender: NSPopUpButton) {
        if sender.indexOfSelectedItem == 0 {
            store.update { $0.externalEditorPath = nil }
        } else if sender.indexOfSelectedItem == sender.numberOfItems - 1 {
            let panel = NSOpenPanel()
            panel.title = "Choose the App for Open in Editor"
            panel.prompt = "Choose"
            panel.directoryURL = URL(fileURLWithPath: "/Applications", isDirectory: true)
            panel.allowedContentTypes = [.application]
            panel.canChooseDirectories = false
            panel.allowsMultipleSelection = false
            guard let window = view.window else { return }
            panel.beginSheetModal(for: window) { [weak self] response in
                if response == .OK, let url = panel.url {
                    self?.store.update { $0.externalEditorPath = url.path }
                }
                self?.refresh()
            }
        }
    }

    @objc private func exportChanged(_ sender: NSPopUpButton) {
        if sender.indexOfSelectedItem == 0 {
            store.update { $0.exportFolderPath = nil }
        } else if sender.indexOfSelectedItem == sender.numberOfItems - 1 {
            let panel = NSOpenPanel()
            panel.title = "Choose the Default Export Folder"
            panel.prompt = "Choose"
            panel.canChooseFiles = false
            panel.canChooseDirectories = true
            panel.canCreateDirectories = true
            panel.allowsMultipleSelection = false
            guard let window = view.window else { return }
            panel.beginSheetModal(for: window) { [weak self] response in
                if response == .OK, let url = panel.url {
                    self?.store.update { $0.exportFolderPath = url.path }
                }
                self?.refresh()
            }
        }
    }

    @objc private func reloadChanged(_ sender: NSPopUpButton) {
        store.update { $0.askBeforeReload = sender.indexOfSelectedItem == 1 }
    }

    /// Only explains: the app never changes the system default itself.
    @objc private func explainDefaultApp(_ sender: Any?) {
        guard let window = view.window else { return }
        let alert = NSAlert()
        alert.messageText = "MD Viewer does not change your default apps"
        alert.informativeText = """
            Which app opens .md files on double-click is a system setting that MD Viewer never changes on its own.

            To make MD Viewer the default: select any .md file in Finder, choose File > Get Info, pick MD Viewer \
            under "Open with", then click "Change All…".
            """
        alert.addButton(withTitle: "OK")
        alert.beginSheetModal(for: window)
    }

    @objc private func restoreDefaults(_ sender: Any?) {
        let d = AppSettings.defaults
        store.update { s in
            s.externalEditorPath = d.externalEditorPath
            s.askBeforeReload = d.askBeforeReload
            s.exportFolderPath = d.exportFolderPath
        }
    }
}
