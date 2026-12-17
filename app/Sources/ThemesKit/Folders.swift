import Foundation

/// Where everything lives. Each place can be moved by an environment variable, so tests and screenshots
/// never touch the real files.
///
/// - The theme mod (catalog.json, hooks/catalog.ts, scenes/), the first of:
///   1. `$CLAUDE_MODS_DIR/themes`;
///   2. a folder Claude Code loads the mod from, as it finds one: `CLAUDE_CODE_PLUGIN_DIRS` (folders joined by ":",
///      each absolute or starting with ~) in this process's environment, then in the `env` of `settings.json` in the
///      config folder; the first whose `.claude-plugin/plugin.json` is named "themes" (a copy being worked on);
///   3. the `themes` plugin Claude Code installed from any marketplace, as `plugins/installed_plugins.json` in the
///      config folder records it: the newest install whose folder is there.
///   The config folder is `$CLAUDE_CONFIG_DIR`, else `~/.claude`. With none, `source` is `.missing`, and the app says
///   how to install the mod. Nothing else is looked at, so no folder (~/Documents among them) is read unless a
///   variable or a setting names it, and macOS has no folder prompt to show a person who never named one.
/// - The settings folder: `$CLAUDE_THEMES_DIR`, else `~/.config/claude-themes` (.themes-choice, .themes-settings.json).
///   A mod found by 1 or 2 that has not moved its files there yet keeps them in the folder that holds it, so that is
///   used until it has, as pick's board does.
/// - The app's own cache (stills): `$THEMES_ROOT`, else `~/Library/Application Support/Themes`.
public struct Folders: Sendable, Equatable {
    /// Where the mod was found.
    public enum Source: Sendable, Equatable {
        case environment
        case developer
        /// From a marketplace, by its name.
        case installed(String)
        case missing
    }

    public var mod: URL
    public var mods: URL
    public var settingsHome: URL
    public var cache: URL
    public var source: Source

    public init(mod: URL, mods: URL, settingsHome: URL, cache: URL, source: Source = .environment) {
        self.mod = mod
        self.mods = mods
        self.settingsHome = settingsHome
        self.cache = cache
        self.source = source
    }

    public static func fromEnvironment(_ env: [String: String] = ProcessInfo.processInfo.environment) -> Folders {
        let given = { (name: String) in env[name].flatMap { $0.isEmpty ? nil : URL(fileURLWithPath: $0) } }
        let home = given("HOME") ?? URL(fileURLWithPath: NSHomeDirectory())
        let settings = given("CLAUDE_THEMES_DIR") ?? home.appendingPathComponent(".config/claude-themes")
        let cache = given("THEMES_ROOT")
            ?? FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("Themes")
        let config = given("CLAUDE_CONFIG_DIR") ?? home.appendingPathComponent(".claude")
        if let mods = given("CLAUDE_MODS_DIR") {
            let mod = mods.appendingPathComponent("themes")
            return Folders(mod: mod, mods: mods, settingsHome: settings, cache: cache, source: .environment)
        }
        if let mod = pluginDirsMod(env: env, config: config, home: home) {
            return Folders(mod: mod, mods: mod.deletingLastPathComponent(), settingsHome: settings, cache: cache, source: .developer)
        }
        // the old settings place is only ever beside a folder named above, so here it is the settings folder itself
        if let installed = installedMod(config: config) {
            return Folders(mod: installed.folder, mods: settings, settingsHome: settings, cache: cache, source: .installed(installed.marketplace))
        }
        // a place that is never there, so nothing is read while there is no mod
        return Folders(mod: URL(fileURLWithPath: "/var/empty/themes"), mods: settings, settingsHome: settings, cache: cache, source: .missing)
    }

    /// The first folder in `CLAUDE_CODE_PLUGIN_DIRS` that holds the themes mod, from this process's environment, then
    /// from the `env` of `<config>/settings.json`. Only the folders named there are read.
    public static func pluginDirsMod(env: [String: String], config: URL, home: URL) -> URL? {
        let settings = (try? Data(contentsOf: config.appendingPathComponent("settings.json")))
            .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String: Any] }
        let lists = [env["CLAUDE_CODE_PLUGIN_DIRS"], (settings?["env"] as? [String: Any])?["CLAUDE_CODE_PLUGIN_DIRS"] as? String]
        for list in lists.compactMap({ $0 }) {
            for entry in list.split(separator: ":").map({ $0.trimmingCharacters(in: .whitespaces) }) {
                let path = entry == "~" ? home.path : entry.hasPrefix("~/") ? home.path + entry.dropFirst() : entry
                guard path.hasPrefix("/") else { continue }
                let folder = URL(fileURLWithPath: path).standardizedFileURL
                if isThemesMod(folder) { return folder }
            }
        }
        return nil
    }

    /// Whether `.claude-plugin/plugin.json` in the folder names the plugin "themes".
    static func isThemesMod(_ folder: URL) -> Bool {
        guard let data = try? Data(contentsOf: folder.appendingPathComponent(".claude-plugin/plugin.json")),
              let manifest = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return false }
        return manifest["name"] as? String == "themes"
    }

    /// The `themes` plugin as Claude Code records it in `<config>/plugins/installed_plugins.json`: under the key
    /// `themes@<marketplace>`, a list of installs (one per scope), each with its `installPath` and `lastUpdated`. The
    /// newest install whose folder is there wins. A file from before the list kept one install per key.
    public static func installedMod(config: URL) -> (folder: URL, marketplace: String)? {
        let file = config.appendingPathComponent("plugins/installed_plugins.json")
        guard let data = try? Data(contentsOf: file),
              let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let plugins = root["plugins"] as? [String: Any] else { return nil }
        var installs: [(folder: URL, marketplace: String, at: Date)] = []
        for (id, value) in plugins {
            let parts = id.split(separator: "@", maxSplits: 1).map(String.init)
            guard parts.count == 2, parts[0] == "themes", !parts[1].isEmpty else { continue }
            let entries = (value as? [[String: Any]]) ?? ((value as? [String: Any]).map { [$0] } ?? [])
            for entry in entries {
                guard let path = entry["installPath"] as? String, path.hasPrefix("/") else { continue }
                let at = [entry["lastUpdated"], entry["installedAt"]].lazy.compactMap { ($0 as? String).flatMap(parseDate) }.first
                installs.append((URL(fileURLWithPath: path), parts[1], at ?? .distantPast))
            }
        }
        // newest first; the path breaks a tie, so the answer never depends on the dictionary's order
        let newest = installs.sorted { $0.at != $1.at ? $0.at > $1.at : $0.folder.path > $1.folder.path }
        return newest.first { isFolder($0.folder) }.map { ($0.folder, $0.marketplace) }
    }

    static func isFolder(_ url: URL) -> Bool {
        var folder: ObjCBool = false
        return FileManager.default.fileExists(atPath: url.path, isDirectory: &folder) && folder.boolValue
    }

    static func parseDate(_ text: String) -> Date? {
        let withFraction = ISO8601DateFormatter()
        withFraction.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return withFraction.date(from: text) ?? ISO8601DateFormatter().date(from: text)
    }

    /// Where the mod was found, in a few words: `Themes --where` prints it.
    public var sourceName: String {
        switch source {
        case .environment: "CLAUDE_MODS_DIR"
        case .developer: "CLAUDE_CODE_PLUGIN_DIRS"
        case .installed(let marketplace): "themes@\(marketplace)"
        case .missing: "not installed"
        }
    }

    public var catalogJSON: URL { mod.appendingPathComponent("catalog.json") }
    public var catalogTS: URL { mod.appendingPathComponent("hooks/catalog.ts") }
    public var scenes: URL { mod.appendingPathComponent("scenes") }
    public var stills: URL { cache.appendingPathComponent("stills") }
    /// The mod's own pictures of its scenes at card size, drawn by its src/thumbs.mjs: the whole window in thumbs/, and
    /// in posters/ its two side gutters, where the scene draws its subject (Poster), each <file stem>[-dark].jpg.
    public var thumbs: URL { scenes.appendingPathComponent("thumbs") }
    public var posters: URL { scenes.appendingPathComponent("posters") }

    /// The folder the choice and the settings are read from and written to, looked up again on every call.
    public var settingsFolder: URL {
        let holds = { (dir: URL) in
            [".themes-choice", ".themes-settings.json"].contains { FileManager.default.fileExists(atPath: dir.appendingPathComponent($0).path) }
        }
        return !holds(settingsHome) && holds(mods) ? mods : settingsHome
    }

    public var choiceFile: URL { settingsFolder.appendingPathComponent(".themes-choice") }
    public var settingsFile: URL { settingsFolder.appendingPathComponent(".themes-settings.json") }
}

/// What the app shows when it finds no mod: one line, and the command that installs it.
public enum ModInstall {
    public static let missing = "Theme mod not installed"
    public static let command = "claude plugin install themes --marketplace jaisharmz/claude-themes"
}
