import Foundation
import Testing
@testable import ThemesKit

// Where the app finds the mod (Folders.fromEnvironment): $CLAUDE_MODS_DIR/themes, else a folder named in
// CLAUDE_CODE_PLUGIN_DIRS (this process's environment, then settings.json's env) whose plugin.json says "themes", else
// the themes plugin Claude Code installed, from installed_plugins.json, in $CLAUDE_CONFIG_DIR or ~/.claude. No other
// folder is looked at. Fixtures/plugins holds installed_plugins.json in the shape a marketplace install writes ($CONFIG
// stands for the config folder) and Fixtures/settings some settings.json files ($ROOT stands for the scratch home);
// every case runs in a scratch home.

struct Home {
    let root: URL
    var env: [String: String]

    init() throws {
        root = FileManager.default.temporaryDirectory.appendingPathComponent("themes-folders-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        env = ["HOME": root.path, "CLAUDE_THEMES_DIR": root.appendingPathComponent("settings").path,
               "THEMES_ROOT": root.appendingPathComponent("cache").path]
    }

    @discardableResult
    func folder(_ path: String) throws -> URL {
        let url = root.appendingPathComponent(path)
        try FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
        return url
    }

    func fixture(_ path: String) throws -> String {
        try String(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/\(path)"), encoding: .utf8)
    }

    /// A fixture's installed_plugins.json in `config`, with these of its installs on disk.
    @discardableResult
    func install(_ fixture: String, in config: String, present: [String]) throws -> URL {
        let configURL = try folder(config)
        let text = try self.fixture("plugins/\(fixture)").replacingOccurrences(of: "$CONFIG", with: configURL.path)
        try FileManager.default.createDirectory(at: configURL.appendingPathComponent("plugins"), withIntermediateDirectories: true)
        try Data(text.utf8).write(to: configURL.appendingPathComponent("plugins/installed_plugins.json"))
        for path in present { try folder("\(config)/plugins/cache/\(path)") }
        return configURL
    }

    /// A fixture's settings.json in `config`.
    func settings(_ fixture: String, in config: String = ".claude") throws {
        let text = try self.fixture("settings/\(fixture)").replacingOccurrences(of: "$ROOT", with: root.path)
        try Data(text.utf8).write(to: try folder(config).appendingPathComponent("settings.json"))
    }

    /// A folder holding a plugin by this name, as Claude Code loads one from CLAUDE_CODE_PLUGIN_DIRS.
    @discardableResult
    func plugin(_ path: String, named name: String) throws -> URL {
        let url = try folder(path)
        try folder("\(path)/.claude-plugin")
        try Data(#"{ "name": "\#(name)", "version": "0.4.0" }"#.utf8).write(to: url.appendingPathComponent(".claude-plugin/plugin.json"))
        return url
    }
}

@Test func theModsFolderVariableComesFirst() throws {
    var home = try Home()
    try home.plugin("code/claude-mods/themes", named: "themes")
    try home.settings("one-folder.json")
    try home.install("installed_plugins.json", in: ".claude", present: ["claude-themes/themes/0.5.0"])
    home.env["CLAUDE_MODS_DIR"] = home.root.appendingPathComponent("elsewhere").path
    let folders = Folders.fromEnvironment(home.env)
    #expect(folders.source == .environment)
    #expect(folders.mod.path == home.root.appendingPathComponent("elsewhere/themes").path)
    #expect(folders.mods.path == home.root.appendingPathComponent("elsewhere").path)
}

@Test func aFolderInTheSettingsPluginDirsComesBeforeAnInstalledOne() throws {
    let home = try Home()
    let copy = try home.plugin("code/claude-mods/themes", named: "themes")
    try home.settings("one-folder.json")
    try home.install("installed_plugins.json", in: ".claude", present: ["claude-themes/themes/0.5.0"])
    let folders = Folders.fromEnvironment(home.env)
    #expect(folders.source == .developer)
    #expect(folders.mod.path == copy.path)
    // the old settings place is the folder that holds the copy
    #expect(folders.mods.path == copy.deletingLastPathComponent().path)
    #expect(folders.sourceName == "CLAUDE_CODE_PLUGIN_DIRS")
}

@Test func ofSeveralFoldersTheFirstThatIsTheThemesModIsUsed() throws {
    let home = try Home()
    // "missing" is not there, "sounds" is another plugin, and a second themes folder comes after the first
    try home.plugin("code/sounds", named: "sounds")
    let first = try home.plugin("code/claude-mods/themes", named: "themes")
    try home.plugin("code/later/themes", named: "themes")
    try home.settings("several-folders.json")
    let folders = Folders.fromEnvironment(home.env)
    #expect(folders.source == .developer)
    #expect(folders.mod.path == first.path)
}

@Test func theProcessEnvironmentComesBeforeTheSettings() throws {
    var home = try Home()
    try home.plugin("code/claude-mods/themes", named: "themes")
    try home.settings("one-folder.json")
    let other = try home.plugin("work/themes", named: "themes")
    home.env["CLAUDE_CODE_PLUGIN_DIRS"] = "\(home.root.path)/nowhere:\(other.path)"
    #expect(Folders.fromEnvironment(home.env).mod.path == other.path)
}

@Test func aFolderThatIsNotTheThemesModIsPassedOver() throws {
    let home = try Home()
    try home.plugin("code/sounds", named: "sounds")
    try home.settings("not-themes.json")
    let config = try home.install("installed_plugins.json", in: ".claude", present: ["claude-themes/themes/0.5.0"])
    let folders = Folders.fromEnvironment(home.env)
    #expect(folders.source == .installed("claude-themes"))
    #expect(folders.mod.path == config.appendingPathComponent("plugins/cache/claude-themes/themes/0.5.0").path)
}

@Test func aMissingOrBrokenSettingsFileIsPassedOver() throws {
    var home = try Home()
    let copy = try home.plugin("code/claude-mods/themes", named: "themes")
    // no settings.json at all
    #expect(Folders.fromEnvironment(home.env).source == .missing)
    // a settings.json that is not JSON
    try home.settings("malformed.json")
    #expect(Folders.pluginDirsMod(env: [:], config: home.root.appendingPathComponent(".claude"), home: home.root) == nil)
    #expect(Folders.fromEnvironment(home.env).source == .missing)
    // the environment still counts
    home.env["CLAUDE_CODE_PLUGIN_DIRS"] = copy.path
    #expect(Folders.fromEnvironment(home.env).mod.path == copy.path)
}

@Test func aCopyInDocumentsIsUsedOnlyWhenSomethingNamesIt() throws {
    var home = try Home()
    try home.plugin("Documents/mods/themes", named: "themes")
    let config = try home.install("installed_plugins.json", in: ".claude", present: ["claude-themes/themes/0.5.0"])
    let folders = Folders.fromEnvironment(home.env)
    #expect(folders.source == .installed("claude-themes"))
    #expect(folders.mod.path == config.appendingPathComponent("plugins/cache/claude-themes/themes/0.5.0").path)
    // installed or missing, the old settings place is the settings folder itself, so nothing else is read
    #expect(folders.mods == folders.settingsHome)
    // named, it is used
    let named = home.root.appendingPathComponent("Documents/mods/themes").path
    home.env["CLAUDE_CODE_PLUGIN_DIRS"] = named
    #expect(Folders.fromEnvironment(home.env).mod.path == named)
    // a leading ~ in the name is the home folder
    try home.plugin("mods/themes", named: "themes")
    home.env["CLAUDE_CODE_PLUGIN_DIRS"] = "~/mods/themes"
    #expect(Folders.fromEnvironment(home.env).mod.path == home.root.appendingPathComponent("mods/themes").path)
}

@Test func theNewestInstallWhoseFolderIsThereIsUsed() throws {
    let home = try Home()
    // the removed marketplace's install is the newest but its folder is gone; themes-extra and sounds are other plugins
    let config = try home.install("installed_plugins.json", in: ".claude",
                                  present: ["claude-themes/themes/0.4.0", "claude-themes/themes/0.5.0", "claude-themes/themes-extra/1.0.0", "claude-themes/sounds/1.0.0"])
    let folders = Folders.fromEnvironment(home.env)
    #expect(folders.source == .installed("claude-themes"))
    #expect(folders.mod.path == config.appendingPathComponent("plugins/cache/claude-themes/themes/0.5.0").path)
    #expect(folders.settingsHome.path == home.root.appendingPathComponent("settings").path)
    #expect(folders.sourceName == "themes@claude-themes")
}

@Test func anOlderInstallIsUsedWhenTheNewerOnesFolderIsGone() throws {
    let home = try Home()
    let config = try home.install("installed_plugins.json", in: ".claude", present: ["claude-themes/themes/0.4.0"])
    #expect(Folders.fromEnvironment(home.env).mod.path == config.appendingPathComponent("plugins/cache/claude-themes/themes/0.4.0").path)
}

@Test func theConfigFolderVariableIsHonoured() throws {
    var home = try Home()
    // in ~/.claude, which is not the config folder in use: an install and a settings file naming a copy
    try home.install("installed_plugins.json", in: ".claude", present: ["claude-themes/themes/0.5.0"])
    try home.plugin("code/claude-mods/themes", named: "themes")
    try home.settings("one-folder.json", in: ".claude")
    let other = try home.install("installed_plugins_v1.json", in: "other-config", present: ["claude-themes/themes/0.3.0"])
    home.env["CLAUDE_CONFIG_DIR"] = other.path
    let folders = Folders.fromEnvironment(home.env)
    #expect(folders.source == .installed("claude-themes"))
    #expect(folders.mod.path == other.appendingPathComponent("plugins/cache/claude-themes/themes/0.3.0").path)
}

@Test func aFileFromBeforeTheListStillReads() throws {
    let home = try Home()
    let config = try home.install("installed_plugins_v1.json", in: ".claude", present: ["claude-themes/themes/0.3.0"])
    let found = try #require(Folders.installedMod(config: config))
    #expect(found.marketplace == "claude-themes")
    #expect(found.folder.path == config.appendingPathComponent("plugins/cache/claude-themes/themes/0.3.0").path)
}

@Test func noModAnywhereIsMissing() throws {
    var home = try Home()
    // empty variables count as unset, and an install whose folder is gone counts as none
    home.env["CLAUDE_MODS_DIR"] = ""
    home.env["CLAUDE_CONFIG_DIR"] = ""
    home.env["CLAUDE_CODE_PLUGIN_DIRS"] = ""
    try home.install("installed_plugins.json", in: ".claude", present: [])
    let folders = Folders.fromEnvironment(home.env)
    #expect(folders.source == .missing)
    #expect(folders.sourceName == "not installed")
    #expect(!folders.mod.path.hasPrefix(home.root.path) && folders.mods == folders.settingsHome)
    #expect(Folders.installedMod(config: home.root.appendingPathComponent("nowhere")) == nil)
}

@Test func theMenuWithNoModGivesTheInstallCommand() {
    #expect(BarItem.missing.map(\.title) == [ModInstall.missing, ModInstall.command])
    #expect(BarItem.missing.last?.command == .copy("claude plugin install themes --marketplace jaisharmz/claude-themes"))
}
