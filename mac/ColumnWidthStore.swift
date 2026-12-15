import Foundation

/// Display-only table column widths, remembered per file (PHASE3.md). Never
/// written into the document: they live in UserDefaults under
/// `MDVColumnWidths` as `{ path: { "t": lastUsed, "w": { tableKey: [px] } } }`,
/// pruned to the 500 most recently used files.
final class ColumnWidthStore {
    static let shared = ColumnWidthStore()
    private static let key = "MDVColumnWidths"
    static let maxFiles = 500

    private var defaults: UserDefaults { SettingsStore.shared.defaults }

    /// `table-<index>-<columnCount>` -> column count, or nil when malformed.
    static func columnCount(of tableKey: String) -> Int? {
        let parts = tableKey.split(separator: "-", omittingEmptySubsequences: false)
        guard parts.count == 3, parts[0] == "table",
              let index = Int(parts[1]), index >= 0, String(index) == parts[1],
              let count = Int(parts[2]), count > 0, count <= 1000, String(count) == parts[2] else { return nil }
        return count
    }

    /// Validated copy of `widths` for `tableKey`, or nil.
    static func validated(tableKey: String, widths: [Any]) -> [Double]? {
        guard let count = columnCount(of: tableKey), widths.count == count else { return nil }
        var out: [Double] = []
        for value in widths {
            guard let number = value as? NSNumber else { return nil }
            let width = number.doubleValue
            guard width.isFinite, width > 0, width < 20000 else { return nil }
            out.append((width * 10).rounded() / 10)
        }
        return out
    }

    private func all() -> [String: [String: Any]] {
        defaults.dictionary(forKey: Self.key) as? [String: [String: Any]] ?? [:]
    }

    /// Widths for one file (empty when none), and marks the file as used.
    func widths(for path: String) -> [String: [Double]] {
        var store = all()
        guard var entry = store[path], let raw = entry["w"] as? [String: Any] else { return [:] }
        var result: [String: [Double]] = [:]
        for (key, value) in raw {
            if let list = value as? [Any], let widths = Self.validated(tableKey: key, widths: list) {
                result[key] = widths
            }
        }
        entry["t"] = Date().timeIntervalSince1970
        store[path] = entry
        defaults.set(store, forKey: Self.key)
        return result
    }

    func set(_ widths: [Double], tableKey: String, for path: String) {
        var store = all()
        var entry = store[path] ?? [:]
        var tables = entry["w"] as? [String: Any] ?? [:]
        tables[tableKey] = widths
        entry["w"] = tables
        entry["t"] = Date().timeIntervalSince1970
        store[path] = entry
        if store.count > Self.maxFiles {
            let byAge = store.sorted { ($0.value["t"] as? Double ?? 0) < ($1.value["t"] as? Double ?? 0) }
            for (oldPath, _) in byAge.prefix(store.count - Self.maxFiles) { store.removeValue(forKey: oldPath) }
        }
        defaults.set(store, forKey: Self.key)
    }

    func clear(for path: String) {
        var store = all()
        guard store.removeValue(forKey: path) != nil else { return }
        defaults.set(store, forKey: Self.key)
    }

    var fileCount: Int { all().count }
}
