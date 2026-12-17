import Foundation
import Testing
@testable import ThemesKit

// The theme mod's menu parity cases (its tests/fixtures/menu-parity.ts), as scripts/parity-json.mjs exports them with
// the catalog they were counted from, checked against this app's menu exactly as the mod's tests/themes.test.tsx and
// pick's tools/board-test.mjs check theirs: the settings file, the scene on show, its .themes-now.json,
// .themes-location and .themes-teams.json, and Kalshi's answers to a search (no network); the menu opened on that scene; each label of the path pressed in the column at its place (and the
// words typed into a column's field); then every column's title, rows (with counts), current row, dimmed rows and the
// rows of what the scene shows now. ENTERS press a type's option and check what Enter wrote and showed; FLIPS press g.

struct ParityColumn: Sendable {
    var title: String
    var rows: [String]?
    var current: String?
    var dim: [String]
    var now: [String]?
    var nowShown: String?
}

struct ParityTyped: Sendable {
    var column: Int
    var text: String
}

struct ParityStart: Sendable {
    var settings: Data
    var applied: String
    var location: String?
    var now: Data?
    /// The runtime's teams cache, written as .themes-teams.json.
    var teams: Data?
    /// What Kalshi answers, by the start of a request's address; any other request does not answer.
    var answers: [[String]] = []
}

struct ParityCase: Sendable, CustomTestStringConvertible {
    var name: String
    var start: ParityStart
    var path: [String]
    var typed: ParityTyped?
    var columns: [ParityColumn]
    var testDescription: String { name }
}

struct ParityEnter: Sendable, CustomTestStringConvertible {
    var name: String
    var start: ParityStart
    var path: [String]
    var typed: ParityTyped?
    var applies: String
    var writes: Data
    var writesLocation: String?
    var testDescription: String { name }
}

struct ParityFlip: Sendable, CustomTestStringConvertible {
    var name: String
    var start: ParityStart
    var then: String
    var testDescription: String { name }
}

enum Parity {
    static let folder = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Parity")

    static func file(_ name: String) -> Data { try! Data(contentsOf: folder.appendingPathComponent(name)) }
    static func list(_ name: String) -> [[String: Any]] { (try? JSONSerialization.jsonObject(with: file(name))) as? [[String: Any]] ?? [] }

    static let catalog: Catalog = try! Catalog.parse(json: file("catalog.json"))
    static let air = AirWorld.parse(file("air-data.json"))
    static let places = Places.parse(file("air-places.json"))

    static func start(_ c: [String: Any]) -> ParityStart {
        ParityStart(settings: try! JSONSerialization.data(withJSONObject: c["settings"] ?? [:]), applied: c["applied"] as! String,
                    location: c["location"] as? String, now: (c["now"] as? [String: Any]).map { try! JSONSerialization.data(withJSONObject: $0) },
                    teams: (c["teams"] as? [String: Any]).map { try! JSONSerialization.data(withJSONObject: $0) }, answers: c["answers"] as? [[String]] ?? [])
    }

    static func typed(_ c: [String: Any]) -> ParityTyped? {
        (c["typed"] as? [String: Any]).map { ParityTyped(column: Int(number($0["column"]) ?? 0), text: $0["text"] as? String ?? "") }
    }

    static let cases: [ParityCase] = list("menu-parity.json").map { c in
        ParityCase(name: c["name"] as! String, start: start(c), path: c["path"] as? [String] ?? [], typed: typed(c),
                   columns: (c["columns"] as! [[String: Any]]).map { col in
                       ParityColumn(title: col["title"] as! String, rows: col["rows"] as? [String], current: col["current"] as? String, dim: col["dim"] as? [String] ?? [],
                                    now: col["now"] as? [String], nowShown: col["nowShown"] as? String)
                   })
    }

    static let enters: [ParityEnter] = list("menu-enters.json").map { e in
        ParityEnter(name: e["name"] as! String, start: start(e), path: e["path"] as? [String] ?? [], typed: typed(e), applies: e["applies"] as! String,
                    writes: try! JSONSerialization.data(withJSONObject: e["writes"] ?? [:]), writesLocation: e["writesLocation"] as? String)
    }

    static let flips: [ParityFlip] = list("menu-flips.json").map { f in ParityFlip(name: f["name"] as! String, start: start(f), then: f["then"] as! String) }

    /// A scratch settings folder holding the start, and the menu opened on its scene.
    static func open(_ s: ParityStart) throws -> (ThemeMenu, SettingsFile, URL) {
        let folder = FileManager.default.temporaryDirectory.appendingPathComponent("themes-parity-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let folders = Folders(mod: folder.appendingPathComponent("mod"), mods: folder.appendingPathComponent("mods"), settingsHome: folder, cache: folder)
        try s.settings.write(to: folders.settingsFile)
        let file = SettingsFile(folders: folders)
        try file.writeChoice(s.applied)
        if let location = s.location { try Data("\(location)\n".utf8).write(to: folder.appendingPathComponent(PlaceFile.name)) }
        if let teams = s.teams { try teams.write(to: folder.appendingPathComponent(TeamsCache.name)) }
        let menu = ThemeMenu(catalog: catalog, settings: file.read(), theme: s.applied)
        menu.write = { try file.write($0, $1) }
        menu.choose = { try file.writeChoice($0) }
        menu.writePlace = { try PlaceFile.write($0, in: folder) }
        menu.place = PlaceFile.read(in: folder)
        menu.now = s.now.flatMap(NowFile.parse)
        menu.air = air
        menu.places = places
        menu.teams = TeamsCache.read(in: folder)
        // a search is answered at once from the case's answers, as the other menus' tests answer it
        let answers = s.answers
        menu.lookUp = { [weak menu] words in
            menu?.kalshiFound[words] = KalshiSearch.findNow(words) { url in
                answers.first { $0.count == 2 && url.absoluteString.hasPrefix($0[0]) }.map { Data($0[1].utf8) }
            }
        }
        menu.placeOn(s.applied)
        return (menu, file, folder)
    }

    /// Each label of the path pressed in the column at its place, the words typed once the path reaches their column;
    /// the labels that were not there.
    static func walk(_ menu: ThemeMenu, _ path: [String], _ typed: ParityTyped?, enterLast: Bool = false) -> [String] {
        var lost: [String] = []
        for (at, label) in path.enumerated() {
            if let typed, typed.column == at { menu.type(column: at, text: typed.text) }
            if !menu.press(column: at, label: label) { lost.append("no \(label) in column \(at)") }
            // Enter on the last label, unless its press applied it: its column is not the last once it is chosen (a
            // pair chosen opens its Game), as the other menus' tests press and then Enter
            if enterLast && at == path.count - 1 && at < menu.columns().count - 1 { menu.enter(column: at) }
        }
        if let typed, typed.column >= path.count { menu.type(column: typed.column, text: typed.text) }
        return lost
    }

    /// Every key the case names holds its value; a null there, no such key.
    static func holds(_ have: Any?, _ want: [String: Any]) -> Bool {
        want.allSatisfy { key, value in
            let own = (have as? [String: Any])?[key]
            if value is NSNull { return own == nil }
            if let inner = value as? [String: Any] { return holds(own, inner) }
            return JSONValue(own) == JSONValue(value)
        }
    }
}

func checkColumns(_ menu: ThemeMenu, _ c: ParityCase) {
    let got = menu.columns()
    #expect(got.map(\.title) == c.columns.map(\.title), "\(c.name): titles")
    for (at, want) in c.columns.enumerated() where at < got.count {
        let col = got[at]
        if let rows = want.rows {
            #expect(col.rows.map(\.text) == rows, "\(c.name): \(want.title) rows")
            #expect(col.current?.text == want.current, "\(c.name): \(want.title) current")
            #expect(col.rows.filter(\.dim).map(\.text) == want.dim, "\(c.name): \(want.title) dimmed")
        }
        if let now = want.now {
            let shown = col.rows.filter(\.isNow)
            #expect(shown.map(\.text) == now, "\(c.name): \(want.title) on screen")
            #expect(shown.first(where: \.cur)?.text == want.nowShown, "\(c.name): \(want.title) on screen ●")
        }
    }
}

@Test func theParityCasesAreThere() {
    #expect(Parity.cases.count >= 40)
    #expect(Parity.enters.count >= 20)
    #expect(Parity.flips.count >= 4)
    #expect(Parity.catalog.choices.count > 100)
    #expect(Parity.air != nil && Parity.places != nil)
}

@Test(arguments: Parity.cases)
func sameMenuAsThemesAndPick(_ c: ParityCase) throws {
    let (menu, _, folder) = try Parity.open(c.start)
    defer { try? FileManager.default.removeItem(at: folder) }
    let lost = Parity.walk(menu, c.path, c.typed)
    #expect(lost.isEmpty, "\(c.name): \(lost)")
    checkColumns(menu, c)
    #expect(menu.failure == nil)
}

@Test(arguments: Parity.enters)
func sameEnterAsThemesAndPick(_ e: ParityEnter) throws {
    let (menu, file, folder) = try Parity.open(e.start)
    defer { try? FileManager.default.removeItem(at: folder) }
    let lost = Parity.walk(menu, e.path, e.typed, enterLast: true)
    #expect(lost.isEmpty, "\(e.name): \(lost)")
    #expect(file.readChoice() == e.applies, "\(e.name): on show")
    let want = try JSONSerialization.jsonObject(with: e.writes) as? [String: Any] ?? [:]
    let have = file.read()
    let said = String(data: try JSONSerialization.data(withJSONObject: have, options: [.sortedKeys]), encoding: .utf8) ?? ""
    #expect(Parity.holds(have, want), "\(e.name): \(said)")
    if let location = e.writesLocation {
        #expect((try? String(contentsOf: folder.appendingPathComponent(PlaceFile.name), encoding: .utf8))?.trimmingCharacters(in: .whitespacesAndNewlines) == location, "\(e.name): place")
    }
    #expect(menu.failure == nil)
}

@Test(arguments: Parity.flips)
func sameGAsThemesAndPick(_ f: ParityFlip) throws {
    let c = try #require(Parity.cases.first { $0.name == f.then }, "\(f.then)")
    let (menu, file, folder) = try Parity.open(f.start)
    defer { try? FileManager.default.removeItem(at: folder) }
    #expect(menu.flip())
    #expect(file.readChoice() == c.start.applied, "\(f.name): on show")
    let want = (try JSONSerialization.jsonObject(with: c.start.settings) as? [String: Any])?["live"] as? [String: Any] ?? [:]
    #expect(JSONValue(file.read()["live"] ?? [String: Any]()) == JSONValue(want), "\(f.name): live")
    let lost = Parity.walk(menu, c.path, c.typed)
    #expect(lost.isEmpty, "\(f.name): \(lost)")
    checkColumns(menu, c)
}
