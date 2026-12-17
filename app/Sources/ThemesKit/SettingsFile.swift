import Foundation

/// The mod's .themes-settings.json and .themes-choice, read and written the way pick's board does it
/// (board.mjs `readThemeSettings` and `writeThemeSetting`): a missing or broken file reads as {}; a write reads the
/// file again, sets or removes the one key it is given and keeps every other key, and goes through a temporary file
/// and a rename, so the sessions watching it never read half of one.
public struct SettingsFile: Sendable {
    public var folders: Folders

    public init(folders: Folders) { self.folders = folders }

    public func read() -> [String: Any] { Self.read(folders.settingsFile) }

    public static func read(_ url: URL) -> [String: Any] {
        guard let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data, options: [.fragmentsAllowed]) as? [String: Any] else { return [:] }
        return object
    }

    /// Sets `keys` (["teams", "football", "home"]) to `value`, or removes it when `value` is nil, and returns the
    /// whole file as written.
    @discardableResult
    public func write(_ keys: [String], _ value: Any?) throws -> [String: Any] {
        let url = folders.settingsFile
        var settings = Self.read(url)
        Self.set(&settings, keys[...], value)
        let data = try JSONSerialization.data(withJSONObject: settings, options: [.prettyPrinted, .sortedKeys, .withoutEscapingSlashes])
        try Self.replace(url, with: data + Data("\n".utf8))
        return settings
    }

    public func readChoice() -> String? {
        guard let text = try? String(contentsOf: folders.choiceFile, encoding: .utf8) else { return nil }
        let id = text.trimmingCharacters(in: .whitespacesAndNewlines)
        return id.isEmpty ? nil : id
    }

    /// One line, the id of the scene on show or "off".
    public func writeChoice(_ id: String) throws {
        try Self.replace(folders.choiceFile, with: Data("\(id)\n".utf8))
    }

    /// The modification times of the two files, so a watcher can tell when another menu wrote them.
    public func stamp() -> [Date?] {
        [folders.choiceFile, folders.settingsFile].map { (try? FileManager.default.attributesOfItem(atPath: $0.path)[.modificationDate]) as? Date }
    }

    static func set(_ object: inout [String: Any], _ keys: ArraySlice<String>, _ value: Any?) {
        guard let key = keys.first else { return }
        if keys.count == 1 {
            if let value { object[key] = value } else { object.removeValue(forKey: key) }
            return
        }
        var child = object[key] as? [String: Any] ?? [:]
        set(&child, keys.dropFirst(), value)
        object[key] = child
    }

    /// Write beside the file, then rename over it: a reader sees the old file or the new one, never a part.
    static func replace(_ url: URL, with data: Data) throws {
        try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let temporary = url.deletingLastPathComponent().appendingPathComponent("\(url.lastPathComponent).\(getpid()).tmp")
        try data.write(to: temporary)
        if rename(temporary.path, url.path) != 0 {
            let error = errno
            try? FileManager.default.removeItem(at: temporary)
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(error), userInfo: [NSLocalizedDescriptionKey: String(cString: strerror(error))])
        }
    }
}

/// Reading one value out of the settings, as board.mjs's `settingOf` does: a missing key or a non-object on the way
/// reads as nil.
public func setting(_ settings: [String: Any], _ keys: String...) -> Any? {
    var at: Any? = settings
    for key in keys {
        guard let object = at as? [String: Any] else { return nil }
        at = object[key]
    }
    return at
}

/// A JSON number that is not a boolean, as a Double.
public func number(_ value: Any?) -> Double? {
    guard let n = value as? NSNumber, CFGetTypeID(n) != CFBooleanGetTypeID() else { return nil }
    return n.doubleValue
}

/// A non-empty, trimmed string.
public func text(_ value: Any?) -> String? {
    guard let s = value as? String else { return nil }
    let t = s.trimmingCharacters(in: .whitespaces)
    return t.isEmpty ? nil : t
}
