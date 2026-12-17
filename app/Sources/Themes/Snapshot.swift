import AppKit
import SwiftUI
import ThemesKit

/// `Themes --snapshot <folder>` renders each screen off-screen to PNG, so the layout can be checked without opening a
/// window, taking focus, or reading anyone's files. It uses the made-up catalog below; with THEMES_SNAPSHOT_REAL=1 it
/// reads the catalog from CLAUDE_MODS_DIR, the settings from CLAUDE_THEMES_DIR and the stills already cached under
/// THEMES_ROOT instead (point those at scratch copies).
@MainActor
enum Snapshot {
    static func run(into folder: URL) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let real = ProcessInfo.processInfo.environment["THEMES_SNAPSHOT_REAL"] == "1"
        let folders = real ? Folders.fromEnvironment() : Folders(mod: folder, mods: folder, settingsHome: folder, cache: folder)
        let catalog = real ? ((try? Catalog.load(from: folders)) ?? Sample.catalog) : Sample.catalog
        let stills = StillStore(folders: folders)
        stills.readOnly = true
        let teams: [String: Any] = ["football": ["home": "SF", "away": "CHI"], "soccer": ["home": "ARS", "away": "BAR"]]

        func menu(_ settings: [String: Any], on theme: String) -> ThemeMenu {
            ThemeMenu(catalog: catalog, settings: real ? SettingsFile(folders: folders).read().merging(settings) { $1 } : settings, theme: theme)
        }

        let sports = menu(["look": "dark", "type": "Sports", "teams": teams, "live": ["football": "SF"]], on: "football")
        render(BarMenuPicture(title: sports.barTitle, items: sports.barItems()).padding(20), size: CGSize(width: 340, height: 320), dark: true,
               to: folder.appendingPathComponent("menu-sports.png"))
        let kalshi = menu(["look": "dark", "kalshi": ["turn": ["category": "Politics"]]], on: "kalshi")
        render(BarMenuPicture(title: kalshi.barTitle, items: kalshi.barItems()).padding(20), size: CGSize(width: 340, height: 280), dark: false,
               to: folder.appendingPathComponent("menu-kalshi.png"))

        browse(sports, selected: "football", stills: stills, folders: folders, dark: true, to: folder.appendingPathComponent("browse-sports.png"))
        // Home opened on a made-up league: Conference, Division, then the teams
        sports.teams = Sample.teams
        browse(sports, selected: "football", picks: ["game:football": "home", "conference:football:home": "EAST"], stills: stills, folders: folders, dark: true,
               to: folder.appendingPathComponent("browse-teams.png"))
        let live = menu(["look": "dark", "show": "live", "kalshi": ["turn": ["games": true], "format": "board"]], on: "sky-stars")
        browse(live, selected: "kalshi", stills: stills, folders: folders, dark: true, to: folder.appendingPathComponent("browse-live.png"))
        let busy = menu(["look": "light", "type": "Fractals", "busy": 2], on: "pines-friends")
        browse(busy, selected: nil, stills: stills, folders: folders, dark: false, to: folder.appendingPathComponent("browse-busy.png"))
        let find = menu(["look": "all", "teams": teams], on: "pines-friends")
        browse(find, selected: nil, query: "sf", stills: stills, folders: folders, dark: false, to: folder.appendingPathComponent("browse-find.png"))
        // a type in two styles: Style above the grid; the place a city typed
        let styled = menu(["look": "dark", "type": "Christmas", "holidays": "in-season"], on: "pixel-cabin")
        styled.place = PlaceFile(lat: 45.52, lon: -122.68, label: "Portland, US")
        browse(styled, selected: "pixel-cabin", filters: ["style:Christmas": "Pixel"], stills: stills, folders: folders, dark: true, to: folder.appendingPathComponent("browse-style.png"))
        // Find My's settings and the people it shows, and the satellites the chart follows: made-up names and numbers
        let findmy = menu(["look": "dark", "type": "Find My"], on: "findmy")
        findmy.now = NowFile.parse(object: Sample.findmyNow)
        findmy.place = PlaceFile(lat: 40.75, lon: -74, label: PlaceFile.hereLabel)
        browse(findmy, selected: "findmy", stills: stills, folders: folders, dark: true, to: folder.appendingPathComponent("browse-findmy.png"))
        let sky = menu(["look": "dark", "type": "Sky", "sky": ["follow": 25544]], on: "sky-satellites")
        sky.now = NowFile.parse(object: Sample.skyNow)
        browse(sky, selected: "sky-satellites", stills: stills, folders: folders, dark: false, to: folder.appendingPathComponent("browse-satellites.png"))
        // no mod found: the menu and the window give the install command
        render(BarMenuPicture(title: "Themes", items: BarItem.missing, width: 520).padding(20), size: CGSize(width: 580, height: 170), dark: false,
               to: folder.appendingPathComponent("menu-missing.png"))
        render(MissingMod(), size: CGSize(width: 1200, height: 780), dark: true, to: folder.appendingPathComponent("browse-missing.png"))
        render(AppIconView(), size: CGSize(width: 1024, height: 1024), scale: 0.5, dark: false, to: folder.appendingPathComponent("icon.png"))
        print("snapshots in \(folder.path)")
    }

    static func browse(_ menu: ThemeMenu, selected: String?, query: String = "", filters: [String: String] = [:], picks: [String: String] = [:], stills: StillStore,
                       folders: Folders, dark: Bool, to url: URL) {
        let state = menu.browseState(query: query, selected: selected, picks: picks, filters: filters)
        let scheme = { (s: ThemeScene) in AppModel.scheme(for: s, look: state.look, computer: dark ? "dark" : "light") }
        let view = BrowseView(state: state, query: .constant(query), stills: StillSource(now: { stills.readNow($0, scheme: $1, strip: $2, form: $3) }), place: PreviewPlace(),
                              scheme: scheme, folders: folders, act: BrowseActions())
        render(view, size: CGSize(width: 1200, height: 780), dark: dark, to: url)
        // and in the other appearance, so both are looked at: <name>-light.png or <name>-dark.png
        let other = url.deletingPathExtension().lastPathComponent + (dark ? "-light" : "-dark")
        render(view, size: CGSize(width: 1200, height: 780), dark: !dark, to: url.deletingLastPathComponent().appendingPathComponent("\(other).png"))
    }

    /// Every size macOS asks for in an .iconset, for iconutil to pack into AppIcon.icns.
    static func iconset(into folder: URL) {
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        for points in [16, 32, 128, 256, 512] {
            for scale in [1, 2] {
                let renderer = ImageRenderer(content: AppIconView())
                renderer.scale = CGFloat(points * scale) / 1024
                let name = "icon_\(points)x\(points)\(scale == 2 ? "@2x" : "").png"
                if let image = renderer.cgImage {
                    try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: folder.appendingPathComponent(name))
                }
            }
        }
    }

    static func render<V: View>(_ view: V, size: CGSize, scale: CGFloat = 2, dark: Bool, to url: URL) {
        let framed = view
            .frame(width: size.width, height: size.height)
            .background(Color(nsColor: .windowBackgroundColor))
            .environment(\.isSnapshot, true)
            .environment(\.colorScheme, dark ? .dark : .light)
        NSAppearance(named: dark ? .darkAqua : .aqua)!.performAsCurrentDrawingAppearance {
            let renderer = ImageRenderer(content: framed)
            renderer.scale = scale
            guard let image = renderer.cgImage else {
                print("could not render \(url.lastPathComponent)")
                return
            }
            try? NSBitmapImageRep(cgImage: image).representation(using: .png, properties: [:])?.write(to: url)
        }
    }
}

/// Made-up scenes for screenshots, shaped like the mod's catalog.
enum Sample {
    static let catalog: Catalog = {
        func s(_ id: String, _ theme: String, _ name: String, _ busy: Int, _ looks: [String], _ tags: [String] = [], blurb: String, live: String? = nil, style: String? = nil) -> ThemeScene {
            ThemeScene(id: id, name: "\(theme): \(name)", theme: theme, busy: busy, looks: looks, tags: tags,
                       find: "\(theme) \(name) \(blurb) \(tags.joined(separator: " "))".lowercased(), blurb: "yours · \(blurb)",
                       file: live == nil ? "\(id).svg" : nil, live: live, style: style)
        }
        let both = ["light", "dark"], dark = ["dark"], light = ["light"]
        let liveSport = ["playable", "live", "event"], replay = ["playable", "replay", "event"]
        return Catalog(defaultID: "pines-friends", choices: [
            s("pines-friends", "Christmas", "Friends", 2, both, blurb: "friends in the snow", style: "Painted"),
            s("pines-cabin", "Christmas", "Cabin", 2, both, blurb: "by the fire", style: "Painted"),
            s("pines-bus", "Christmas", "Night bus", 3, both, blurb: "sleepers on the last bus", style: "Painted"),
            s("pixel-friends", "Christmas", "Friends", 2, both, blurb: "friends in the snow, in pixels", style: "Pixel"),
            s("pixel-cabin", "Christmas", "Cabin", 2, both, blurb: "by the fire, in pixels", style: "Pixel"),
            s("pixel-eve", "Christmas", "Christmas eve", 3, dark, blurb: "a snowy night", style: "Pixel"),
            s("fractals-mandel", "Fractals", "Mandelbrot", 2, dark, blurb: "a slow zoom"),
            s("fractals-dragon", "Fractals", "Dragon", 3, both, blurb: "folding paper"),
            s("fractals-tree", "Fractals", "Tree", 2, both, blurb: "branches in the wind"),
            s("fractals-curve", "Fractals", "Hilbert", 1, both, blurb: "one line fills the square"),
            s("snake", "Arcade", "Snake", 3, both, ["playable"], blurb: "it plays itself"),
            s("bricks", "Arcade", "Bricks", 3, both, ["playable"], blurb: "a wall, a ball"),
            s("football", "Sports", "Football", 4, dark, liveSport, blurb: "a whole game, eleven a side"),
            s("football-classic", "Sports", "Championship replay", 4, dark, replay, blurb: "a comeback, replayed"),
            s("soccer", "Sports", "Soccer", 5, dark, liveSport, blurb: "ninety minutes"),
            s("soccer-classic", "Sports", "Cup final", 4, dark, replay, blurb: "the final, replayed"),
            s("basketball", "Sports", "Basketball", 4, light, liveSport, blurb: "four quarters"),
            s("sky-stars", "Sky", "Constellations", 1, both, ["live"], blurb: "tonight's stars", live: "constellations"),
            s("sky-day", "Sky", "Daylight", 1, both, ["live"], blurb: "lit like your sky right now", live: "daylight"),
            s("sky-satellites", "Sky", "Satellites", 1, both, ["live"], blurb: "what is overhead now", live: "satellites"),
            s("findmy", "Find My", "Around you", 1, both, ["live"], blurb: "who shares their location with you, around you", live: "findmy"),
            s("network", "Network", "Internet speed", 2, both, ["live"], blurb: "your line, measured", live: "net"),
            s("kalshi", "Kalshi", "Markets", 2, both, ["live"], blurb: "a market, live", live: "kalshi"),
            s("weather-pines", "Weather", "Classic", 2, both, ["live"], blurb: "the weather outside, now", live: "weather"),
            s("red-light", "Space", "Red light", 1, dark, blurb: "a slow red star"),
            s("dsn", "Space", "Deep Space Network", 1, both, ["live"], blurb: "the dishes talking to space, now", live: "dsn"),
            s("lichess-tv", "Board games", "Lichess TV", 2, both, ["playable", "live", "event"], blurb: "the top game on now", live: "lichess"),
            s("board-chess", "Board games", "Chess classics", 3, both, ["playable", "replay", "event"], blurb: "famous games"),
            s("neon", "Looks", "Neon", 3, dark, blurb: "a rainy street"),
            s("sakura", "Looks", "Sakura", 3, light, blurb: "petals"),
            ThemeScene(id: "off", name: "Off", theme: nil, by: nil, blurb: "the app's own look"),
        ])
    }()

    /// A made-up league for the team chain: two conferences of two divisions.
    static let teams: TeamsCache = {
        let names = [("AAA", "Example Anchors"), ("BBB", "Sample Bears"), ("CCC", "Model Comets"), ("DDD", "Test Dolphins"),
                     ("EEE", "Example Eagles"), ("FFF", "Sample Falcons"), ("GGG", "Model Giants"), ("HHH", "Test Herons")]
        let list = names.map { Team(abbr: $0.0, name: $0.1, color: "#336699", alt: "#ffffff") }
        let groups = [TeamGroup(name: "Eastern Conference", short: "EAST", divisions: [.init(name: "East North", teams: ["AAA", "BBB"]), .init(name: "East South", teams: ["CCC", "DDD"])]),
                      TeamGroup(name: "Western Conference", short: "WEST", divisions: [.init(name: "West North", teams: ["EEE", "FFF"]), .init(name: "West South", teams: ["GGG", "HHH"])])]
        return TeamsCache(leagues: ["football/nfl": .init(teams: list, groups: groups)])
    }()

    /// What Find My shows, made up: its views and two people who are not anyone.
    static let findmyNow: [String: Any] = ["scene": "findmy", "sections": [
        ["id": "view", "title": "View", "items": [
            ["id": "view:nearby", "label": "Nearby", "note": "everyone within 50 mi", "isShown": true, "applies": "findmy", "writes": [:]],
            ["id": "view:around", "label": "Around you", "note": "rings round you", "applies": "findmy", "writes": ["findmy": ["view": "around"]]],
            ["id": "view:everyone", "label": "Everyone", "note": "fits every person", "applies": "findmy", "writes": ["findmy": ["view": "everyone"]]],
        ]],
        ["id": "around", "title": "Centred on", "items": [["id": "around:you", "label": "You", "note": "Springfield", "isShown": true, "applies": "findmy", "writes": [:]]]],
        ["id": "people", "title": "People", "items": [
            ["id": "people:Avery Example", "label": "Avery Example", "note": "2 mi NE · 5 min ago", "applies": "findmy", "writes": ["findmy": ["focus": "Avery Example"]]],
            ["id": "people:Blake Example", "label": "Blake Example", "note": "with you", "applies": "findmy", "writes": ["findmy": ["focus": "Blake Example"]]],
        ]],
    ]]

    /// What the Satellites chart draws, made up.
    static let skyNow: [String: Any] = ["scene": "sky-satellites", "sections": [
        ["id": "overhead", "title": "Overhead now", "items": [
            ["id": "overhead:unfollow", "label": "Stop following", "note": "ISS (ZARYA)", "applies": "sky-satellites", "writes": ["sky": ["follow": NSNull()]]],
            ["id": "overhead:25544", "label": "ISS (ZARYA)", "note": "SW 58° · 418 km · sunlit", "isShown": true, "applies": "sky-satellites", "writes": [:], "find": "iss zarya station 25544"],
            ["id": "overhead:20580", "label": "HST", "note": "E 31° · 535 km · sunlit", "applies": "sky-satellites", "writes": ["sky": ["follow": 20580]], "find": "hst telescope 20580"],
        ]],
    ]]
}
