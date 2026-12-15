import AppKit

// Entry point (no nib). The document class comes from Info.plist
// (NSDocumentClass = MDViewer.MarkdownDocument), so the module name passed to
// swiftc must be MDViewer.

// Keep the system from adding "Emoji & Symbols" / "Start Dictation" to Edit:
// the app's UI has no emoji.
UserDefaults.standard.register(defaults: [
    "NSDisabledCharacterPaletteMenuItem": true,
    "NSDisabledDictationMenuItem": true,
    // Typed characters are saved exactly as typed: no smart quotes, dashes,
    // text replacement or autocorrection in the web view or any text view.
    "WebAutomaticQuoteSubstitutionEnabled": false,
    "WebAutomaticDashSubstitutionEnabled": false,
    "WebAutomaticTextReplacementEnabled": false,
    "WebAutomaticSpellingCorrectionEnabled": false,
    "WebAutomaticLinkDetectionEnabled": false,
    "NSAutomaticQuoteSubstitutionEnabled": false,
    "NSAutomaticDashSubstitutionEnabled": false,
    "NSAutomaticTextReplacementEnabled": false,
    "NSAutomaticSpellingCorrectionEnabled": false,
    "NSAutomaticLinkDetectionEnabled": false,
])

// Smart quotes and dashes follow the Editor setting (off by default).
TextSubstitution.prepareAtLaunch()

// The first NSDocumentController created becomes `.shared`; make it ours.
_ = DocumentController()

let app = NSApplication.shared
let appDelegate = AppDelegate()
app.delegate = appDelegate
app.setActivationPolicy(.regular)
app.run()
