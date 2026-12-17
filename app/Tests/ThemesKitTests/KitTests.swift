import Foundation
import Testing
@testable import ThemesKit

/// A scratch settings folder, never the real one.
func scratch() throws -> (Folders, SettingsFile) {
    let folder = FileManager.default.temporaryDirectory.appendingPathComponent("themes-test-\(UUID().uuidString)")
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let folders = Folders(mod: folder.appendingPathComponent("mod"), mods: folder.appendingPathComponent("mods"),
                          settingsHome: folder.appendingPathComponent("settings"), cache: folder.appendingPathComponent("cache"))
    return (folders, SettingsFile(folders: folders))
}

/// The catalog's own counts, by the menus' rules, so no test pins a number the catalog will move.
func atLook(_ look: String, show: String = "", type: String = "") -> [ThemeScene] {
    Parity.catalog.scenes.filter { ThemeMenu.lists($0, look: look, show: show, type: type, busy: 0) }
}

func menu(_ settings: [String: Any], on theme: String, _ file: SettingsFile? = nil) -> ThemeMenu {
    if let file {
        // the settings go on disk first: every write reads the file again, as pick's does
        try! FileManager.default.createDirectory(at: file.folders.settingsHome, withIntermediateDirectories: true)
        try! JSONSerialization.data(withJSONObject: settings).write(to: file.folders.settingsFile)
    }
    let m = ThemeMenu(catalog: Parity.catalog, settings: file?.read() ?? settings, theme: theme)
    if let file {
        m.write = { try file.write($0, $1) }
        m.choose = { try file.writeChoice($0) }
    }
    return m
}

// MARK: the settings file

@Test func aWriteKeepsEveryOtherKey() throws {
    let (folders, file) = try scratch()
    try FileManager.default.createDirectory(at: folders.settingsHome, withIntermediateDirectories: true)
    try Data(#"{"look":"dark","teams":{"football":{"home":"SF","away":"KC"}},"strip":{"left":64,"right":95},"later":1,"flag":true}"#.utf8).write(to: folders.settingsFile)
    try file.write(["teams", "football", "home"], "CHI")
    let s = file.read()
    #expect(setting(s, "teams", "football", "home") as? String == "CHI")
    #expect(setting(s, "teams", "football", "away") as? String == "KC")
    #expect(s["look"] as? String == "dark")
    #expect(number(setting(s, "strip", "left")) == 64)
    #expect(number(s["later"]) == 1)
    #expect((s["flag"] as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } == true)
    let leftovers = try FileManager.default.contentsOfDirectory(atPath: folders.settingsHome.path).filter { $0.hasSuffix(".tmp") }
    #expect(leftovers.isEmpty)
}

@Test func nilRemovesAKeyAndAMissingFileReadsEmpty() throws {
    let (_, file) = try scratch()
    #expect(file.read().isEmpty)
    try file.write(["live", "football"], "SF")
    #expect(setting(file.read(), "live", "football") as? String == "SF")
    try file.write(["live", "football"], nil)
    #expect(setting(file.read(), "live", "football") == nil)
    #expect(setting(file.read(), "live") as? [String: Any] != nil)
}

@Test func aBrokenFileReadsEmptyAndIsReplacedWhole() throws {
    let (folders, file) = try scratch()
    try FileManager.default.createDirectory(at: folders.settingsHome, withIntermediateDirectories: true)
    try Data("{ half a file".utf8).write(to: folders.settingsFile)
    #expect(file.read().isEmpty)
    try file.write(["look"], "dark")
    let text = try String(contentsOf: folders.settingsFile, encoding: .utf8)
    #expect(text.hasSuffix("}\n"))
    #expect(file.read()["look"] as? String == "dark")
}

@Test func theChoiceIsOneLine() throws {
    let (folders, file) = try scratch()
    try file.writeChoice("football")
    #expect(try String(contentsOf: folders.choiceFile, encoding: .utf8) == "football\n")
    #expect(file.readChoice() == "football")
}

@Test func theSettingsFolderMovesWithTheEnvironment() {
    let f = Folders.fromEnvironment(["CLAUDE_THEMES_DIR": "/tmp/x-themes", "CLAUDE_MODS_DIR": "/tmp/x-mods", "THEMES_ROOT": "/tmp/x-root"])
    #expect(f.settingsHome.path == "/tmp/x-themes")
    #expect(f.mod.path == "/tmp/x-mods/themes")
    #expect(f.stills.path == "/tmp/x-root/stills")
    let d = Folders.fromEnvironment([:])
    #expect(d.settingsHome.path.hasSuffix("/.config/claude-themes"))
}

@Test func filesLeftInTheModsFolderAreUsedUntilTheyMove() throws {
    let (folders, _) = try scratch()
    try FileManager.default.createDirectory(at: folders.mods, withIntermediateDirectories: true)
    try Data("friends\n".utf8).write(to: folders.mods.appendingPathComponent(".themes-choice"))
    #expect(folders.settingsFolder == folders.mods)
    try FileManager.default.createDirectory(at: folders.settingsHome, withIntermediateDirectories: true)
    try Data("cabin\n".utf8).write(to: folders.settingsHome.appendingPathComponent(".themes-choice"))
    #expect(folders.settingsFolder == folders.settingsHome)
}

// MARK: the catalog

@Test func eachSceneFindsItsFileInCatalogTS() {
    let ts = """
    export const ENTRIES = [
      { id: "friends", theme: "Snow pines", by: "you", name: "Friends", blurb: "friends in the snow", scene: "snow-pines-friends-mavyon", file: "snow-pines-friends-mavyon.svg", busy: 2, tags: [] },
      { id: "kalshi", theme: "Kalshi", by: "you", name: "Markets", blurb: "a Kalshi market, live", scene: "kalshi", file: "", busy: 2, tags: ["live"], live: "kalshi" },
    ]
    """
    let files = Catalog.files(fromCatalogTS: ts)
    #expect(files["friends"]?.file == "snow-pines-friends-mavyon.svg")
    #expect(files["kalshi"]?.file == "")
    #expect(files["kalshi"]?.live == "kalshi")
}

@Test func typesComeOnceInCatalogOrder() {
    let types = Parity.catalog.types
    #expect(types.first == Parity.catalog.choices.first?.theme)
    #expect(Set(types).count == types.count)
    #expect(!types.contains("None"))
}

// MARK: browsing

@Test func busyNarrowsOnlyTheSceneListAndALevelTheTypeLacksIsNeverApplied() {
    let m = menu(["look": "dark", "type": "Dungeon", "busy": 2], on: "dungeon-crawl")
    let list = m.browse()
    #expect(list.busyRows == nil)
    #expect(list.busy == 0)
    #expect(list.scenes.map(\.id) == ["dungeon-crawl"])
    // Busy never hides a type
    #expect(list.typeRows.contains { $0.key == "Sports" && !$0.dim })
    let fractals = menu(["look": "dark", "type": "Fractals", "busy": 3], on: "friends").browse()
    let scenes = atLook("dark", type: "Fractals"), levels = Array(Set(scenes.compactMap(\.busy))).sorted()
    #expect(fractals.busyRows?.map(\.text) == ["Any \(scenes.count)"] + levels.map { n in "\(ThemeMenu.busyDots(n)) \(scenes.filter { $0.busy == n }.count)" })
    #expect(fractals.busy == 3)
    #expect(fractals.scenes.map(\.id) == scenes.filter { $0.busy == 3 }.map(\.id))
}

@Test func everyColumnStartsWithAll() {
    let list = menu(["look": "dark"], on: "friends").browse()
    #expect(list.showRows.first?.label == "All")
    #expect(list.typeRows.first?.label == "All types")
    let busy = menu(["look": "dark", "type": "Fractals"], on: "friends").browse().busyRows
    #expect(busy?.first?.label == "Any")
}

@Test func aTypeWithNothingAtTheLookIsDimmedAndOnlyApplyingOneOfItsScenesSetsTheLookToAll() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "system"], on: "friends", file)
    let list = m.browse()
    let dimmed = try #require(list.typeRows.first { $0.dim })
    #expect(dimmed.count == 0)
    // landing on it writes the type and busy, never the look; its scenes list as under All
    m.perform(dimmed.set)
    #expect(m.view.look == "system" && m.view.type == dimmed.key)
    #expect(file.read()["look"] as? String == "system")
    let scenes = m.browse().scenes
    #expect(scenes.count == atLook("all", type: dimmed.key).count)
    // a scene the look hides, applied, sets the look to All, where it is listed
    m.apply(scenes[0].id)
    #expect(file.read()["look"] as? String == "all" && file.readChoice() == scenes[0].id)
}

@Test func showChoosesTheKindAndStartsTypeOnAll() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark", "type": "Fractals", "busy": 2], on: "friends", file)
    m.perform(.show("live"))
    let s = file.read()
    #expect(s["show"] as? String == "live" && s["type"] as? String == "" && number(s["busy"]) == 0)
    let list = m.browse()
    let live = atLook("dark", show: "live")
    let types = Parity.catalog.types.filter { ty in Parity.catalog.scenes.contains { $0.theme == ty && $0.has("live") } }
    #expect(list.typeRows.map(\.text) == ["All types \(live.count)"] + types.map { ty in "\(ty) \(live.filter { $0.theme == ty }.count)" })
    #expect(list.scenes.count == live.count)
    m.perform(.show(""))
    #expect(file.read()["show"] == nil)
}

@Test func findWorksAcrossTheCatalogAtTheLook() {
    let all = menu(["look": "all", "teams": ["football": ["home": "SF", "away": "CHI"]]], on: "friends")
    #expect(all.browse(query: "sf").scenes.map(\.id) == ["football"])
    let found = { (look: String, words: [String]) in atLook(look).filter { Find.matches(Find.text(of: $0), words) }.count }
    #expect(all.browse(query: "replay chess").scenes.count == found("all", ["replay", "chess"]))
    let dark = menu(["look": "dark"], on: "friends")
    #expect(dark.browse(query: "replay chess").scenes.count == found("dark", ["replay", "chess"]))
    // calm is busy 1 or 2, and at Dark every scene listed has the dark look
    #expect(dark.browse(query: "calm dark").scenes.count == atLook("dark").filter { ($0.busy ?? 0) <= 2 }.count)
}

@Test func theScenesTheLookHidesAreListedDimmedAfterTheRest() {
    let list = menu(["look": "light", "type": "Sports"], on: "football").browse()
    #expect(list.scenes.map(\.id) == atLook("light", type: "Sports").map(\.id))
    #expect(list.hidden.map(\.id) == Parity.catalog.scenes.filter { $0.theme == "Sports" && !ThemeMenu.lists($0, look: "light", show: "", type: "", busy: 0) }.map(\.id))
    #expect(!list.hidden.isEmpty && list.hidden.allSatisfy { !$0.looksOrBoth.contains("light") })
}

// MARK: the menu bar

@Test func aSportsSceneOffersSimulatedEachSavedTeamAndTheReplay() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "system", "teams": ["football": ["home": "SF", "away": "CHI"]]], on: "football", file)
    let items = m.barItems()
    #expect(items.first?.title == "Football · Simulated")
    let games = items.filter { $0.id.hasPrefix("game:") }
    #expect(games.map(\.title) == ["Simulated", "Follow SF", "Follow CHI", "Replay: Super Bowl LI"])
    #expect(games.map(\.checked) == [true, false, false, false])
    #expect(items.suffix(3).map(\.title) == ["Next scene", "Off", "Browse themes…"])
    // one click follows SF's real game
    m.run(games[1].command!)
    #expect(setting(file.read(), "live", "football") as? String == "SF")
    #expect(file.readChoice() == "football")
    #expect(m.barTitle == "Football · SF")
    #expect(m.barItems().filter { $0.id.hasPrefix("game:") }.map(\.checked) == [false, true, false, false])
    // and back to the simulated game
    m.run(.enter(.simulate(sport: "football")))
    #expect(setting(file.read(), "live", "football") == nil)
    // the replay is its own scene
    m.run(games[3].command!)
    #expect(file.readChoice() == "football-classic")
    #expect(m.barItems().first { $0.id.hasPrefix("game:") && $0.checked }?.title == "Replay: Super Bowl LI")
}

@Test func kalshiOffersTheMarketChoices() throws {
    let (_, file) = try scratch()
    let m = menu(["kalshi": ["event": "E1", "market": "M1", "format": "board"]], on: "kalshi", file)
    let items = m.barItems()
    #expect(items.first?.title == "Kalshi: Markets · Pinned: E1")
    #expect(items.map(\.title).contains("All markets, in turn"))
    let category = try #require(items.first { $0.id == "market:category" })
    #expect(category.children.count == 15)
    #expect(items.contains { $0.title == "Pinned: E1" && $0.checked })
    m.run(category.children[0].command!)
    let k = try #require(setting(file.read(), "kalshi") as? [String: Any])
    #expect(setting(k, "turn", "category") as? String == "Politics")
    #expect(k["event"] == nil && k["market"] == nil)
    #expect(k["format"] as? String == "board")
}

@Test func nextSceneStepsThroughTheListingAndOffTurnsItOff() throws {
    let (_, file) = try scratch()
    let list = atLook("dark", type: "Fractals").map(\.id)
    let m = menu(["look": "dark", "type": "Fractals"], on: list[0], file)
    m.run(.next)
    #expect(file.readChoice() == list[1])
    m.run(.off)
    #expect(file.readChoice() == "off")
    #expect(m.barTitle == "Off")
    m.run(.next)
    #expect(file.readChoice() == list[0])
}

@Test func theGameColumnFollowsTheKind() {
    let m = menu(["teams": ["football": ["home": "SF", "away": "CHI"]]], on: "friends")
    let live = m.gameColumn(sport: "football", look: "dark", show: "live")
    #expect(live?.rows.filter { $0.key == "sim" || $0.key.hasPrefix("follow:") }.map(\.label) == ["Follow SF", "Follow CHI"])
    let all = m.gameColumn(sport: "football", look: "dark", show: "")
    #expect(all?.rows.map(\.key).contains("length") == true)
    #expect(live?.rows.map(\.key).contains("length") == false)
}

@Test func theStripIsClampedAsTheModReadsIt() {
    #expect(ThemeMenu.clampStrip(95, 64) == (64, 95))
    #expect(ThemeMenu.clampStrip(10, 20) == (30, 40))
    #expect(ThemeMenu.clampStrip(97, 99) == (88, 98))
    let m = menu(["strip": ["left": 64, "right": 95]], on: "football")
    #expect(m.stripText == "Wider")
}

@Test func theStripMovesOnlyTheTagsTheModMoves() {
    let svg = #"<svg x="79%" y="0" width="13%" height="100%"><rect x="79%" width="13%"/><rect x="79%" width="20%"/><circle x="79%" width="13%"/></svg>"#
    let moved = Strip.moved(svg, left: 64, right: 95)
    #expect(moved == #"<svg x="64%" y="0" width="31%" height="100%"><rect x="64%" width="31%"/><rect x="79%" width="20%"/><circle x="79%" width="13%"/></svg>"#)
    #expect(Strip.moved(svg, left: 72.5, right: 94).contains(#"x="72.5%" y="0" width="21.5%""#))
}

// MARK: the place, On screen now and a scene's own controls

@Test func thePlaceFileKeepsItsNumbersAndSaysWhatItIs() throws {
    #expect(PlaceFile.parse("40.71 -74.01\n") == PlaceFile(lat: 40.71, lon: -74.01))
    let here = try #require(PlaceFile.parse("40.75 -74 here"))
    #expect(here.isHere && here.words == "current location" && here.text == "40.75 -74 here")
    let city = try #require(PlaceFile.parse("-38.34 141.59 Portland, AU"))
    #expect(city.label == "Portland, AU" && city.words == "Portland, AU")
    #expect(PlaceFile.parse("north of here") == nil && PlaceFile.parse("91 0") == nil)
    #expect(PlaceFile.words(nil) == "not set")
    #expect(PlaceFile(lat: 40, lon: -74).text == "40 -74")
    // about 5 km: a twentieth of a degree
    #expect(PlaceFile.rounded(40.7489) == 40.75 && PlaceFile.rounded(-73.9857) == -74)
}

@Test func aCityTypedListsTheCitiesItsNameBegins() throws {
    let places = try #require(Parity.places)
    #expect(places.cities(for: "portland").map { "\($0.name), \($0.country)" } == ["Portland, US", "Portland, AU"])
    #expect(places.cities(for: "portland, au").map(\.country) == ["AU"])
    #expect(places.cities(for: "portland, nowhere").isEmpty)
    #expect(places.cities(for: "sao").first?.name == "São Paulo")
}

@Test func anItemOnScreenWritesItsKeysOneLevelDown() throws {
    let object: [String: Any] = ["scene": "kalshi", "sections": [["id": "queue", "title": "In turn", "items": [
        ["id": "queue:E1", "label": "A market", "note": "", "applies": "kalshi", "writes": ["kalshi": ["event": "E1", "market": NSNull(), "turn": NSNull()]]],
    ]]]]
    let now = try #require(NowFile.parse(object: object))
    let item = try #require(now.sections.first?.items.first)
    #expect(item.writes == [SettingWrite(["kalshi", "event"], .string("E1")), SettingWrite(["kalshi", "market"], .null), SettingWrite(["kalshi", "turn"], .null)])
    #expect(item.kalshiEvent == "E1" && item.kalshiMarket == nil)
}

@Test func aScenesOwnColumnsBecomeTheDetailsControls() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark", "net": ["test": "full"]], on: "network", file)
    let net = m.controls(for: "network")
    #expect(net.map(\.title) == ["Network tests"])
    #expect(net.first?.rows.map(\.label) == ["Off", "Light", "Full"] && net.first?.selected == "full")
    let findmy = m.controls(for: "findmy")
    #expect(findmy.map(\.title) == ["People: Shown", "While sharing: Hide", "Things: Off", "View", "Everyone"])
    m.run(try #require(findmy.first?.rows.first))
    #expect(setting(file.read(), "findmy", "people") as? String == "off")
    #expect(file.readChoice() == "findmy")
    // the Satellites chart's Follow, with a field for words
    let sky = m.controls(for: "sky-satellites")
    #expect(sky.map(\.title) == ["Follow"] && sky.first?.text == "words")
    // a scene with nothing of its own to set has no controls
    #expect(m.controls(for: atLook("dark", type: "Fractals")[0].id).isEmpty)
}
