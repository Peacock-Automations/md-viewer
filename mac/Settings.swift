import AppKit

// Phase 3 settings: the model, the built-in themes, persistence in
// UserDefaults and the resolved object sent to the page as
// `mdv.applySettings(s)` (CONTRACT.md). Nothing here ever touches a document:
// settings are display-only and never mark a document edited.

/// One colour set for the page. Every value is a CSS colour string, always
/// normalised to `#rrggbb` or `#rrggbbaa` (see `ColorHex`).
struct Palette: Codable, Equatable {
    var background: String
    var text: String
    var secondaryText: String
    var accent: String
    var heading: String
    var codeBackground: String
    var codeText: String
    var quoteRule: String
    var tableHeaderBackground: String
    var selection: String

    /// Field order and labels for the settings UI and the theme JSON.
    static let fields: [(key: WritableKeyPath<Palette, String>, name: String, label: String)] = [
        (\.background, "background", "Background"),
        (\.text, "text", "Text"),
        (\.secondaryText, "secondaryText", "Secondary text"),
        (\.accent, "accent", "Accent (links)"),
        (\.heading, "heading", "Headings"),
        (\.codeBackground, "codeBackground", "Code background"),
        (\.codeText, "codeText", "Code text"),
        (\.quoteRule, "quoteRule", "Quote rule"),
        (\.tableHeaderBackground, "tableHeaderBackground", "Table header"),
        (\.selection, "selection", "Selection"),
    ]

    var dictionary: [String: String] {
        var out: [String: String] = [:]
        for field in Self.fields { out[field.name] = self[keyPath: field.key] }
        return out
    }

    /// Strict parse: every field present and a valid hex colour; values are
    /// re-emitted normalised (never passed through as written).
    static func parse(_ object: Any?) -> Palette? {
        guard let dict = object as? [String: Any] else { return nil }
        var palette = Theme.defaultLight
        for field in fields {
            guard let raw = dict[field.name] as? String, let hex = ColorHex.normalize(raw) else { return nil }
            palette[keyPath: field.key] = hex
        }
        return palette
    }

    /// Text/background pairs whose contrast must reach 4.5:1.
    var contrastPairs: [(label: String, foreground: String, background: String)] {
        [
            ("Text on background", text, background),
            ("Secondary text on background", secondaryText, background),
            ("Links on background", accent, background),
            ("Headings on background", heading, background),
            ("Code text on code background", codeText, ColorHex.composite(codeBackground, over: background)),
            ("Text on table header", text, ColorHex.composite(tableHeaderBackground, over: background)),
            ("Headings on table header", heading, ColorHex.composite(tableHeaderBackground, over: background)),
            ("Text on selection", text, ColorHex.composite(selection, over: background)),
        ]
    }
}

/// Theme presets offered in Settings > Appearance.
enum ThemePreset: String, CaseIterable, Codable {
    case system, light, dark, sepia, night, highContrast, custom

    var title: String {
        switch self {
        case .system: return "System"
        case .light: return "Light"
        case .dark: return "Dark"
        case .sepia: return "Sepia"
        case .night: return "Night"
        case .highContrast: return "High Contrast"
        case .custom: return "Custom"
        }
    }
}

enum Theme {
    // Matches the page's own tokens (web/src/theme.css) so "System" looks
    // exactly like the app without settings.
    static let defaultLight = Palette(
        background: "#ffffff", text: "#1d1d1f", secondaryText: "#57575c", accent: "#0a5bd3",
        heading: "#18428f", codeBackground: "#f6f7f9", codeText: "#a1306b", quoteRule: "#6c95dd",
        tableHeaderBackground: "#0a5bd30f", selection: "#0066d62e")
    static let defaultDark = Palette(
        background: "#1e1e1e", text: "#e8e8ea", secondaryText: "#b4b4b9", accent: "#5ea2ff",
        heading: "#9cc3ff", codeBackground: "#262629", codeText: "#f28cc0", quoteRule: "#4f7fc9",
        tableHeaderBackground: "#5ea2ff1a", selection: "#5aa0ff4d")

    /// The page's own spelling of the translucent default tokens
    /// (web/src/theme.css). Sent instead of the equivalent hex so the page
    /// recognises an unchanged default and keeps its derived tokens as they are.
    static let pageSpelling: [String: String] = [
        "#0a5bd30f": "rgba(10, 91, 211, 0.06)",
        "#0066d62e": "rgba(0, 102, 214, 0.18)",
        "#5ea2ff1a": "rgba(94, 162, 255, 0.1)",
        "#5aa0ff4d": "rgba(90, 160, 255, 0.3)",
    ]

    /// Palette as sent to the page: defaults in the page's own spelling.
    static func pageDictionary(_ palette: Palette, mode: String) -> [String: String] {
        let base = mode == "dark" ? defaultDark : defaultLight
        var out = palette.dictionary
        for field in Palette.fields {
            let value = palette[keyPath: field.key]
            if value == base[keyPath: field.key], let spelled = pageSpelling[value] { out[field.name] = spelled }
        }
        return out
    }
    static let sepia = Palette(
        background: "#f4ecd8", text: "#3b2f22", secondaryText: "#5e4d3a", accent: "#8a4510",
        heading: "#6b3a10", codeBackground: "#ebe1c8", codeText: "#7a2e2e", quoteRule: "#b08850",
        tableHeaderBackground: "#eadfc4", selection: "#c8a06a59")
    static let night = Palette(
        background: "#0f1724", text: "#dce3ee", secondaryText: "#a3b0c2", accent: "#7cb3ff",
        heading: "#a9c8ff", codeBackground: "#1a2436", codeText: "#f5a3c7", quoteRule: "#4a6fa8",
        tableHeaderBackground: "#1b2a40", selection: "#3d6db466")
    static let highContrastLight = Palette(
        background: "#ffffff", text: "#000000", secondaryText: "#2e2e2e", accent: "#0038a8",
        heading: "#00266e", codeBackground: "#f0f0f0", codeText: "#7d003e", quoteRule: "#000000",
        tableHeaderBackground: "#e4e4e4", selection: "#0038a840")
    static let highContrastDark = Palette(
        background: "#000000", text: "#ffffff", secondaryText: "#dcdcdc", accent: "#8cc4ff",
        heading: "#bfe0ff", codeBackground: "#1a1a1a", codeText: "#ffa3d1", quoteRule: "#ffffff",
        tableHeaderBackground: "#1f1f1f", selection: "#8cc4ff59")

    /// (light palette, dark palette, appearance) of a built-in preset.
    static func builtIn(_ preset: ThemePreset) -> (light: Palette, dark: Palette, appearance: String) {
        switch preset {
        case .system, .custom: return (defaultLight, defaultDark, "system")
        case .light: return (defaultLight, defaultLight, "light")
        case .dark: return (defaultDark, defaultDark, "dark")
        case .sepia: return (sepia, sepia, "light")
        case .night: return (night, night, "dark")
        case .highContrast: return (highContrastLight, highContrastDark, "system")
        }
    }
}

/// Every user setting. Stored as one JSON object under `MDVSettings`; keys
/// missing from the stored object take their default (so new settings never
/// break an older store).
struct AppSettings: Codable, Equatable {
    // Appearance
    var themePreset: ThemePreset = .system
    var customLight: Palette = Theme.defaultLight
    var customDark: Palette = Theme.defaultDark
    /// Custom theme only: "system" | "light" | "dark".
    var customAppearance: String = "system"

    // Typography ("" = the system font)
    var bodyFont: String = ""
    var headingFont: String = ""
    var monoFont: String = ""
    var sizePt: Double = 16
    var lineHeight: Double = 1.65
    /// Space after a paragraph, in em (the page's default is 0.55).
    var paragraphSpacing: Double = 0.55
    /// Reading width in px; nil = full width.
    var measurePx: Double? = 760
    /// "compact" | "normal" | "large"
    var headingScale: String = "normal"

    // Editor
    var openInReadMode: Bool = false
    var spellcheck: Bool = true
    /// Smart quotes and dashes while typing. Off by default: with it off,
    /// typed characters are saved exactly as typed. Native only (it is
    /// WebKit's text substitution, not part of mdv.applySettings).
    var smartQuotes: Bool = false
    /// true: autosave in place; false: ask on close.
    var autosave: Bool = true
    var showSidebar: Bool = true
    var showStatusBar: Bool = true
    var showToolbar: Bool = true
    var typewriter: Bool = false
    var focusMode: Bool = false

    // Files
    /// Path of the "Open in Editor" app; nil = VS Code.
    var externalEditorPath: String?
    /// When the file changes on disk and the buffer is clean: false = reload
    /// silently, true = ask first.
    var askBeforeReload: Bool = false
    /// Default export folder; nil = the document's folder.
    var exportFolderPath: String?

    static let defaults = AppSettings()

    static let sizeRange: ClosedRange<Double> = 12...24
    static let lineHeightRange: ClosedRange<Double> = 1.3...2.0
    static let paragraphSpacingRange: ClosedRange<Double> = 0...2.0
    static let measureRange: ClosedRange<Double> = 560...1100
    static let headingScales = ["compact", "normal", "large"]

    /// Clamp every value into its documented range.
    mutating func sanitize() {
        sizePt = min(max(sizePt.isFinite ? sizePt : 16, Self.sizeRange.lowerBound), Self.sizeRange.upperBound)
        lineHeight = min(max(lineHeight.isFinite ? lineHeight : 1.65, Self.lineHeightRange.lowerBound),
                         Self.lineHeightRange.upperBound)
        paragraphSpacing = min(max(paragraphSpacing.isFinite ? paragraphSpacing : 0.55, Self.paragraphSpacingRange.lowerBound),
                               Self.paragraphSpacingRange.upperBound)
        if let measure = measurePx {
            measurePx = measure.isFinite
                ? min(max(measure, Self.measureRange.lowerBound), Self.measureRange.upperBound) : 760
        }
        if !Self.headingScales.contains(headingScale) { headingScale = "normal" }
        if !["system", "light", "dark"].contains(customAppearance) { customAppearance = "system" }
        for field in Palette.fields {
            customLight[keyPath: field.key] = ColorHex.normalize(customLight[keyPath: field.key])
                ?? Theme.defaultLight[keyPath: field.key]
            customDark[keyPath: field.key] = ColorHex.normalize(customDark[keyPath: field.key])
                ?? Theme.defaultDark[keyPath: field.key]
        }
    }

    /// Palettes and appearance in effect.
    var resolvedTheme: (light: Palette, dark: Palette, appearance: String) {
        if themePreset == .custom { return (customLight, customDark, customAppearance) }
        return Theme.builtIn(themePreset)
    }

    /// One font family name for the page ("" = the system font keyword).
    /// The page quotes it and appends its own fallback stack.
    static func pageFamily(_ name: String, fallback: String) -> String {
        // Drop CSS-significant punctuation and every control character
        // (a form feed or other C0/C1 control is a CSS newline or worse).
        let scalars = name.unicodeScalars.filter { u in
            u.value >= 0x20 && !(0x7F...0x9F).contains(u.value) && !";{}<>\"'\\".unicodeScalars.contains(u)
        }
        let clean = String(String.UnicodeScalarView(scalars)).trimmingCharacters(in: .whitespaces)
        return clean.isEmpty ? fallback : clean
    }

    /// The object passed to `mdv.applySettings` (CONTRACT.md, phase 3).
    var pageObject: [String: Any] {
        let theme = resolvedTheme
        return [
            "theme": ["light": Theme.pageDictionary(theme.light, mode: "light"),
                      "dark": Theme.pageDictionary(theme.dark, mode: "dark")],
            "appearance": theme.appearance,
            "typography": [
                "bodyFont": Self.pageFamily(bodyFont, fallback: "-apple-system"),
                "headingFont": Self.pageFamily(headingFont.isEmpty ? bodyFont : headingFont, fallback: "-apple-system"),
                "monoFont": Self.pageFamily(monoFont, fallback: "ui-monospace"),
                "sizePt": sizePt,
                "lineHeight": lineHeight,
                "paragraphSpacing": paragraphSpacing,
                "measurePx": measurePx.map { $0 as Any } ?? NSNull(),
                "headingScale": headingScale,
            ] as [String: Any],
            "editor": ["spellcheck": spellcheck, "typewriter": typewriter, "focusMode": focusMode],
        ]
    }
}

/// WebKit's smart quote / dash substitution, driven only by
/// `AppSettings.smartQuotes`. WebKit keeps one process-wide state and writes
/// it to the app's own defaults domain whenever it is changed; the stored
/// key is dropped at every launch so the setting alone decides.
enum TextSubstitution {
    static let defaultsKeys = ["WebAutomaticQuoteSubstitutionEnabled", "WebAutomaticDashSubstitutionEnabled"]
    /// KVC names of the matching WKWebView properties.
    static let viewKeys = ["automaticQuoteSubstitutionEnabled", "automaticDashSubstitutionEnabled"]

    /// Before the first web view exists (main.swift).
    static func prepareAtLaunch() {
        dropStoredState()
        let on = SettingsStore.shared.settings.smartQuotes
        UserDefaults.standard.register(defaults: Dictionary(uniqueKeysWithValues: defaultsKeys.map { ($0, on) }))
    }

    /// Remove what WebKit persisted into the app's own domain.
    static func dropStoredState() {
        for key in defaultsKeys { UserDefaults.standard.removeObject(forKey: key) }
    }
}

/// Loads, saves and broadcasts AppSettings. One instance per process.
final class SettingsStore {
    static let shared = SettingsStore()
    static let didChange = Notification.Name("MDVSettingsDidChange")
    private static let key = "MDVSettings"

    /// Test isolation: with a debug log configured, `-MDVSettingsSuite NAME`
    /// keeps settings and column widths in the NAME suite instead of the app's
    /// own domain, and turns off window/toolbar/split autosaving.
    static let testSuiteName: String? = {
        guard DebugLog.testHooksEnabled, let name = UserDefaults.standard.string(forKey: "MDVSettingsSuite"),
              !name.isEmpty else { return nil }
        return name
    }()

    let defaults: UserDefaults
    private(set) var settings: AppSettings

    private init() {
        if let suite = Self.testSuiteName, let custom = UserDefaults(suiteName: suite) {
            defaults = custom
        } else {
            defaults = .standard
        }
        settings = Self.load(from: defaults)
    }

    private static func load(from defaults: UserDefaults) -> AppSettings {
        guard let data = defaults.data(forKey: key) else { return AppSettings() }
        var settings = decode(data) ?? AppSettings()
        settings.sanitize()
        return settings
    }

    /// JSON with explicit nulls for nil optionals (JSONEncoder omits them, and
    /// an omitted key would decode as its default: "Full width" would come
    /// back as 760 px after a relaunch).
    static func encode(_ settings: AppSettings) -> Data? {
        guard let data = try? JSONEncoder().encode(settings),
              var object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
        if settings.measurePx == nil { object["measurePx"] = NSNull() }
        if settings.externalEditorPath == nil { object["externalEditorPath"] = NSNull() }
        if settings.exportFolderPath == nil { object["exportFolderPath"] = NSNull() }
        return try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys])
    }

    /// Decodes stored JSON over the defaults, so missing keys keep defaults.
    static func decode(_ data: Data) -> AppSettings? {
        guard let stored = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let baseData = try? JSONEncoder().encode(AppSettings()),
              var merged = try? JSONSerialization.jsonObject(with: baseData) as? [String: Any] else { return nil }
        for (key, value) in stored where !(value is NSNull) { merged[key] = value }
        // An explicit null is meaningful for the optional fields.
        for key in ["measurePx", "externalEditorPath", "exportFolderPath"] where stored[key] is NSNull {
            merged.removeValue(forKey: key)
        }
        guard let mergedData = try? JSONSerialization.data(withJSONObject: merged) else { return nil }
        return try? JSONDecoder().decode(AppSettings.self, from: mergedData)
    }

    /// Applies `change`, persists and notifies when something changed.
    func update(_ change: (inout AppSettings) -> Void) {
        var next = settings
        change(&next)
        next.sanitize()
        guard next != settings else { return }
        settings = next
        if let data = Self.encode(next) { defaults.set(data, forKey: Self.key) }
        NotificationCenter.default.post(name: Self.didChange, object: self)
    }

    /// Replace everything (test hook, import).
    func replace(with value: AppSettings) { update { $0 = value } }

    // MARK: Derived values for the shell

    /// The app chosen for "Open in Editor" (nil when VS Code is not installed
    /// and nothing else was chosen).
    var externalEditorURL: URL? {
        if let path = settings.externalEditorPath, FileManager.default.fileExists(atPath: path) {
            return URL(fileURLWithPath: path)
        }
        return NSWorkspace.shared.urlForApplication(withBundleIdentifier: "com.microsoft.VSCode")
    }

    var externalEditorName: String {
        guard let path = settings.externalEditorPath, FileManager.default.fileExists(atPath: path) else {
            return "VS Code"
        }
        return FileManager.default.displayName(atPath: path).replacingOccurrences(of: ".app", with: "")
    }

    /// NSAppearance for editor windows (nil = follow the system), unless the
    /// `-MDVAppearance` test argument forces one app-wide.
    var windowAppearance: NSAppearance? {
        switch settings.resolvedTheme.appearance {
        case "light": return NSAppearance(named: .aqua)
        case "dark": return NSAppearance(named: .darkAqua)
        default: return nil
        }
    }
}

/// Hex colour helpers: parsing, formatting, compositing and WCAG contrast.
enum ColorHex {
    /// `#rgb`, `#rrggbb`, `#rrggbbaa` (with or without `#`, any case) ->
    /// lowercase `#rrggbb` (alpha ff dropped) or `#rrggbbaa`. Anything else: nil.
    static func normalize(_ raw: String) -> String? {
        var hex = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if hex.hasPrefix("#") { hex.removeFirst() }
        guard hex.allSatisfy({ $0.isHexDigit && $0.isASCII }) else { return nil }
        if hex.count == 3 { hex = hex.map { "\($0)\($0)" }.joined() }
        guard hex.count == 6 || hex.count == 8 else { return nil }
        if hex.count == 8 && hex.hasSuffix("ff") { hex.removeLast(2) }
        return "#" + hex
    }

    /// (r, g, b, a) in 0...1.
    static func components(_ hex: String) -> (Double, Double, Double, Double)? {
        guard let norm = normalize(hex) else { return nil }
        let digits = Array(norm.dropFirst())
        func byte(_ i: Int) -> Double { Double(Int(String(digits[i...i + 1]), radix: 16) ?? 0) / 255 }
        return (byte(0), byte(2), byte(4), digits.count == 8 ? byte(6) : 1)
    }

    static func color(_ hex: String) -> NSColor? {
        guard let (r, g, b, a) = components(hex) else { return nil }
        return NSColor(srgbRed: r, green: g, blue: b, alpha: a)
    }

    static func hex(_ color: NSColor) -> String {
        let c = color.usingColorSpace(.sRGB) ?? color
        func byte(_ v: CGFloat) -> String { String(format: "%02x", Int((min(max(v, 0), 1) * 255).rounded())) }
        let alpha = c.alphaComponent
        return "#" + byte(c.redComponent) + byte(c.greenComponent) + byte(c.blueComponent)
            + (alpha < 0.999 ? byte(alpha) : "")
    }

    /// `top` (possibly translucent) drawn over the opaque `bottom`.
    static func composite(_ top: String, over bottom: String) -> String {
        guard let (r, g, b, a) = components(top), let (br, bg, bb, _) = components(bottom) else { return bottom }
        func mix(_ x: Double, _ y: Double) -> String {
            String(format: "%02x", Int(((x * a + y * (1 - a)) * 255).rounded()))
        }
        return "#" + mix(r, br) + mix(g, bg) + mix(b, bb)
    }

    private static func luminance(_ hex: String) -> Double {
        guard let (r, g, b, _) = components(hex) else { return 0 }
        func channel(_ c: Double) -> Double { c <= 0.03928 ? c / 12.92 : pow((c + 0.055) / 1.055, 2.4) }
        return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b)
    }

    /// WCAG 2 contrast ratio (1...21); a translucent foreground is composited first.
    static func contrast(_ foreground: String, _ background: String) -> Double {
        let fg = composite(foreground, over: background)
        let l1 = luminance(fg), l2 = luminance(background)
        return (max(l1, l2) + 0.05) / (min(l1, l2) + 0.05)
    }
}

/// Theme import/export: a small JSON file.
/// `{ "format": "mdviewer-theme", "version": 1, "name": ..., "appearance": ..., "light": Palette, "dark": Palette }`
enum ThemeFile {
    static func export(_ settings: AppSettings) -> Data? {
        let theme = settings.resolvedTheme
        let object: [String: Any] = [
            "format": "mdviewer-theme",
            "version": 1,
            "name": settings.themePreset.title,
            "appearance": theme.appearance,
            "light": theme.light.dictionary,
            "dark": theme.dark.dictionary,
        ]
        return try? JSONSerialization.data(withJSONObject: object, options: [.prettyPrinted, .sortedKeys])
    }

    /// Strict import; nil when the file is not a valid theme.
    static func parse(_ data: Data) -> (light: Palette, dark: Palette, appearance: String)? {
        guard data.count < 64 * 1024,
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              (object["format"] as? String) == "mdviewer-theme",
              let light = Palette.parse(object["light"]),
              let dark = Palette.parse(object["dark"]) else { return nil }
        let appearance = object["appearance"] as? String ?? "system"
        return (light, dark, ["system", "light", "dark"].contains(appearance) ? appearance : "system")
    }
}
