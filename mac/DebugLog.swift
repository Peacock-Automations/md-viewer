import Foundation

/// Logging for the native shell.
///
/// Everything goes to NSLog (visible in Console.app / `log stream`). When the
/// app is launched with `--args -MDVDebugLog /path/to/file` (launch arguments
/// only), every line is also appended to that file. Tests use the file because `open -a`
/// detaches the process from the terminal.
enum DebugLog {
    private static let queue = DispatchQueue(label: "com.peacockautomations.mdviewer.debuglog")

    /// Only from this launch's arguments (`--args -MDVDebugLog <file>`), never from a saved default or the environment,
    /// so nothing persisted can switch diagnostics on.
    private static let filePath: String? = {
        let args = UserDefaults.standard.volatileDomain(forName: UserDefaults.argumentDomain)
        if let path = args["MDVDebugLog"] as? String, !path.isEmpty { return path }
        return nil
    }()

    /// True when a debug file is configured for this launch: extra log lines only.
    static var isEnabled: Bool { filePath != nil }

    /// Test hooks (the -MDVSelfTest* actions, settings suites) and web inspection. Compiled in only by
    /// `./build.sh --selftest` (MDV_SELFTEST); the normal (release) build never has them.
    static var testHooksEnabled: Bool {
        #if MDV_SELFTEST
        return isEnabled
        #else
        return false
        #endif
    }

    static func info(_ message: String) { write("INFO", message) }
    static func error(_ message: String) { write("ERROR", message) }

    private static func write(_ level: String, _ message: String) {
        NSLog("[MD Viewer] %@ %@", level, message)
        guard let path = filePath else { return }
        let line = "\(ISO8601DateFormatter().string(from: Date())) \(level) \(message)\n"
        queue.async {
            guard let data = line.data(using: .utf8) else { return }
            if let handle = FileHandle(forWritingAtPath: path) {
                handle.seekToEndOfFile()
                handle.write(data)
                try? handle.close()
            } else {
                FileManager.default.createFile(
                    atPath: path, contents: data,
                    attributes: [.posixPermissions: 0o644])
            }
        }
    }
}
