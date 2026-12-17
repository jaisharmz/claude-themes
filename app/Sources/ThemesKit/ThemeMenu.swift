import Foundation

// The theme menu's columns, the same as the mod's /themes picker and pick's Themes shelf (the mod's
// src/MENU-DESIGN.md): Show | Type | the type's own columns | Style | Busy | Scene. This is a port of the mod's
// hooks/picker.tsx `columnsOf`, so the three menus pass the same parity cases (the mod's
// tests/fixtures/menu-parity.ts). The app draws Show and Type as its sidebar, the columns that narrow a type's scenes
// (Style, Players, Sport, Busy) above the grid, and the columns after a scene's place as the detail's controls.
//
// Moving never changes the show: only Show, Type and Busy write on landing, since they only filter the lists; every
// other row waits for Enter, and Enter on a type's option writes it and shows that type's scene (chosen Dec 12, 2026).
// In the app a click is Enter (click), so a click on a row applies it at once.
// What the scene on show displays that a person may pick (.themes-now.json) ends the column that chooses such a thing,
// keyed now:<id>, ● the one on show.

public enum RowKind: String, Sendable {
    /// Landing on it writes it (Show, Type, Busy), or it is one of a setting's values.
    case value
    /// It opens the next column.
    case branch
    /// It applies a scene, or writes what it names and shows its scene.
    case apply
    /// A one-off pick among the column's choices.
    case random
    /// Enter types into the column's field (Callsign…, Code…).
    case find
    case note
}

/// What landing on a row writes: only the filters.
public enum MenuAction: Equatable, Sendable {
    case show(String)
    case type(String, dim: Bool)
    case look(String)
    case lookAll
    case busy(Int)
    case live(sport: String, team: String?)
    case length(String)
    case callouts(Bool)
    case strip(left: Double, right: Double)
    case turn(KalshiTurn)
    case format(String)
    case shuffleEvery(Int)
    case shuffleWithin(String)
    case write([SettingWrite])
    case nothing
}

/// What the scene shows after a row's settings are written.
public enum MenuShow: Equatable, Sendable {
    case none
    case scene(String)
    /// The sport's scene, unless one of its scenes is on show already (its replay stays the replay).
    case sport(String)
    /// The scene, unless it is on show already.
    case unlessOn(String)
}

/// What Enter on a row does.
public enum MenuEnter: Equatable, Sendable {
    case apply(String)
    /// A scene, picked at random: a scene with options shows one of its drawings that show at the look, picked at
    /// random (its own id for its own drawing, else the form's), so Random reaches every form; any other, itself.
    case drawing(String)
    /// The sport's own simulated game: no followed team, then the scene.
    case simulate(sport: String)
    /// A saved team's real game: follow it, then the scene.
    case follow(sport: String, team: String)
    /// "All, in turn": shuffle through these scenes.
    case turnShuffle(theme: String, busy: Int)
    /// A sport's scene in the variant on show.
    case sport(String)
    /// Settings written, then what shows.
    case write([SettingWrite], show: MenuShow)
    /// .themes-location written.
    case place(PlaceFile)
    /// The column's field takes the keys (Callsign…, Code…, Airport, city or country…).
    case field(String)
}

/// Kalshi's markets in turn, as the settings file's `kalshi.turn` holds them.
public enum KalshiTurn: Equatable, Sendable, Hashable {
    /// `found`: the markets words typed in the Market column found, today's games among them ({ query, games: true }).
    case all, games, category(String), query(String), found(String)

    public var json: [String: Any] { value.any as? [String: Any] ?? [:] }

    var value: JSONValue {
        switch self {
        case .all: return .object([:])
        case .games: return .object(["games": .bool(true)])
        case .category(let c): return .object(["category": .string(c)])
        case .query(let q): return .object(["query": .string(q)])
        case .found(let q): return .object(["query": .string(q), "games": .bool(true)])
        }
    }

    /// The turn a settings object holds, as the mod reads one; nil when it holds none.
    static func of(_ object: Any?) -> KalshiTurn? {
        guard let turn = object as? [String: Any] else { return nil }
        let games = (turn["games"] as? NSNumber).map { CFGetTypeID($0) == CFBooleanGetTypeID() && $0.boolValue } ?? false
        if let q = turn["query"] as? String { return games ? .found(q) : .query(q) }
        if let c = turn["category"] as? String { return .category(c) }
        return games ? .games : .all
    }

    /// Names the turn in a column's key.
    var key: String {
        switch self {
        case .all: return "all"
        case .games: return "games"
        case .category(let c): return "cat:\(c)"
        case .query(let q): return "query:\(q)"
        case .found(let q): return "found:\(q)"
        }
    }
}

public struct MenuRow: Identifiable, Equatable, Sendable {
    public var key: String
    public var label: String
    public var kind: RowKind
    public var count: Int?
    /// The setting or scene in force (● in the menus).
    public var cur = false
    /// Nothing of it shows at the look.
    public var dim = false
    public var note = ""
    /// On the place of the scene the menu opens on.
    public var holds = false
    /// A Show row's kind ("" for every kind).
    public var show: String?
    public var set: MenuAction = .nothing
    public var enter: MenuEnter?
    /// A Random row's choices.
    public var pool: [MenuEnter] = []

    public var id: String { key }
    /// One of what the scene on show displays (.themes-now.json).
    public var isNow: Bool { key.hasPrefix("now:") }
    /// One of a sport's games in its Game column: the simulated one, a saved team's real one, the replay.
    public var isGame: Bool { key == "sim" || key.hasPrefix("follow:") || ThemeMenu.isReplayID(key) }
    /// The label and, after a space, the count of scenes it leaves when it has one, as the parity cases write rows.
    public var text: String { count.map { "\(label) \($0)" } ?? label }
}

public struct MenuColumn: Identifiable, Equatable, Sendable {
    public var key: String
    public var title: String
    public var rows: [MenuRow]
    /// What its field takes, when it has one: "callsign", "code", "words", "area" or "city".
    public var text: String?
    /// Why it lists nothing, or what it could not list.
    public var message: String?
    /// Its rows are settings of their own though a column follows it (Air traffic's Airport and Area, before Plane):
    /// Enter there applies the row chosen there, not the last column's.
    public var isSetting = false
    public var id: String { key }
    public var current: MenuRow? { rows.first { $0.cur } }

    public init(key: String, title: String, rows: [MenuRow], text: String? = nil, message: String? = nil, isSetting: Bool = false) {
        self.key = key
        self.title = title
        self.rows = rows
        self.text = text
        self.message = message
        self.isSetting = isSetting
    }
}

/// The look, kind, type and busy level the settings file holds; a value the mod would not know reads as its default.
public struct MenuView: Equatable, Sendable {
    public var look = "system"
    public var show = ""
    public var type = ""
    public var busy = 0

    public init(look: String = "system", show: String = "", type: String = "", busy: Int = 0) {
        self.look = look
        self.show = show
        self.type = type
        self.busy = busy
    }

    public init(settings: [String: Any], types: [String]) {
        let look = settings["look"] as? String ?? ""
        let show = settings["show"] as? String ?? ""
        let type = ThemeMenu.typeNamed(settings["type"] as? String ?? "")
        let busy = number(settings["busy"]).flatMap { $0 == $0.rounded() ? Int($0) : nil } ?? 0
        self.look = ThemeMenu.looks.contains(look) ? look : "system"
        self.show = ThemeMenu.shows.contains(show) ? show : ""
        self.type = types.contains(type) ? type : ""
        self.busy = (0...5).contains(busy) ? busy : 0
    }
}

public final class ThemeMenu {
    public static let looks = ["all", "system", "light", "dark"]
    public static let lookNames = ["all": "All", "system": "System", "light": "Light", "dark": "Dark"]
    public static let shows = ["", "event", "live", "replay", "playable"]
    public static let showNames = ["": "All", "event": "Events", "live": "Live", "replay": "Replays", "playable": "Playable"]
    public static let sports = ["football", "basketball", "baseball", "soccer"]
    public static let sportNames = ["football": "Football", "basketball": "Basketball", "baseball": "Baseball", "soccer": "Soccer"]
    public static let kalshiFormats = ["chart", "board", "ticker", "field"]
    public static let kalshiCategories = ["Politics", "Elections", "Economics", "Financials", "Crypto", "Companies", "Business", "Commodities",
                                          "Science and Technology", "Climate and Weather", "Health", "Entertainment", "Social", "Mentions", "Sports"]
    public static let shuffleEvery = [0, 5, 15, 30, 60, 180]
    public static let shuffleWithin = [("type", "This type"), ("look", "Anything in this look"), ("all", "Anything at all")]
    /// The sports strip's presets, narrowest first; Narrow is the mod's default.
    public static let strips: [(key: String, name: String, left: Double, right: Double)] =
        [("narrow", "Narrow", 79, 92), ("wide", "Wide", 72, 94), ("wider", "Wider", 64, 95), ("widest", "Widest", 56, 96)]
    public static let lengths = [("full", "Full game"), ("highlights", "Highlights")]
    static let styleNotes = ["noir": "rain on blinds", "painted": "rain on glass", "explainer": "flat and starry", "cabin": "snow and a mug"]
    static let lichessChannels = [("best", "All channels"), ("bullet", "Bullet"), ("blitz", "Blitz"), ("rapid", "Rapid"), ("classical", "Classical"),
                                  ("ultraBullet", "UltraBullet"), ("bot", "Bot"), ("computer", "Computer")]
    /// Wikipedia's twelve languages the Live Earth scene follows (the mod's hooks/earth-wiki.ts WIKIS).
    public static let wikis = [("en", "English"), ("de", "German"), ("fr", "French"), ("es", "Spanish"), ("it", "Italian"), ("ja", "Japanese"),
                               ("ru", "Russian"), ("pt", "Portuguese"), ("zh", "Chinese"), ("pl", "Polish"), ("nl", "Dutch"), ("sv", "Swedish")]
    /// The types the holidays were filed under before Christmas gathered them (the mod's hooks/settings.ts typeNamed).
    static let renamedTypes = ["Snow pines": "Christmas", "Pixel pines": "Christmas", "ASCII pines": "Christmas", "Weather": "Christmas"]
    public static func typeNamed(_ type: String) -> String { renamedTypes[type] ?? type }

    public let catalog: Catalog
    public private(set) var saved: [String: Any]
    /// The choice on show: a scene, or a form of a scene with options saved before the merge (.themes-choice).
    public var theme: String
    /// When the choice was written, which a scene's All, in turn counts its slots from.
    public var chosenAt: Date?
    /// The time now, which tests may set.
    public var clock: () -> Date = Date.init
    /// The scene on show: the choice's own scene when it is a form.
    public var onShowScene: String { catalog.sceneOf(theme) }
    public var view: MenuView
    /// Each column's highlighted row, by column key. Until a column is moved in, its highlight is its current row.
    public var sel: [String: String] = [:]
    /// What has been typed in each column's field, by column key.
    public var typed: [String: String] = [:]
    /// What the scene on show displays (.themes-now.json), when the file is for it.
    public var now: NowFile?
    /// .themes-location as read; nil when there is none.
    public var place: PlaceFile?
    /// The mod's airports and offline places, for the tower and the Place and Area columns.
    public var air: AirWorld?
    public var places: Places?
    /// The teams the mod's runtime has cached (.themes-teams.json), for the sports' team columns.
    public var teams: TeamsCache?
    /// What each search typed in Kalshi's Market column found, by the words typed.
    public var kalshiFound: [String: KalshiFound] = [:]
    /// Asked for a search the columns need and nothing has found yet: the app looks it up and fills kalshiFound.
    public var lookUp: ((String) -> Void)?
    /// Writes one key of the settings file and returns the file as written; nil keeps the change in memory only.
    public var write: (([String], Any?) throws -> [String: Any])?
    /// Writes the choice file.
    public var choose: ((String) throws -> Void)?
    /// Writes .themes-location.
    public var writePlace: ((PlaceFile) throws -> Void)?
    /// The last write that failed, if any.
    public private(set) var failure: String?
    /// What the last Enter in a field said (a callsign it does not take, how many rows the words leave).
    public private(set) var notice: String?
    /// The scene the highlights are put on while placeOn runs.
    private var target: String?

    public init(catalog: Catalog, settings: [String: Any], theme: String) {
        self.catalog = catalog
        self.saved = settings
        self.theme = theme
        self.view = MenuView(settings: settings, types: catalog.types)
    }

    // MARK: reading the settings

    public func value(_ keys: String...) -> Any? { valueAt(keys) }

    func valueAt(_ keys: [String]) -> Any? {
        var at: Any? = saved
        for key in keys {
            guard let object = at as? [String: Any] else { return nil }
            at = object[key]
        }
        return at
    }

    func truthy(_ value: Any?) -> Bool {
        switch value {
        case nil: return false
        case let s as String: return !s.isEmpty
        case let n as NSNumber: return n.boolValue
        default: return !(value is NSNull)
        }
    }

    func object(_ key: String) -> [String: Any] { saved[key] as? [String: Any] ?? [:] }

    public var shuffleMinutes: Int { number(value("shuffle", "every")).map { Int($0) } ?? 0 }
    public func followed(_ sport: String) -> String? { truthy(value("live", sport)) ? value("live", sport) as? String : nil }
    public var calloutsOn: Bool { (value("callouts") as? NSNumber).map { !(CFGetTypeID($0) == CFBooleanGetTypeID() && !$0.boolValue) } ?? true }
    public var format: String { (value("kalshi", "format") as? String).flatMap { Self.kalshiFormats.contains($0) ? $0 : nil } ?? "chart" }
    public var holidaysOn: Bool { value("holidays") as? String == "in-season" }

    /// The strip as the mod reads it (its clampStrip): two numbers in either order, to a tenth, the left edge in
    /// [30, 88] and the right in [left + 10, 98]. Anything else is the default, Narrow.
    public var strip: (left: Double, right: Double) {
        if let s = value("strip") as? [String: Any], let l = number(s["left"]), let r = number(s["right"]), l.isFinite, r.isFinite {
            return Self.clampStrip(l, r)
        }
        return (Self.strips[0].left, Self.strips[0].right)
    }

    public static func clampStrip(_ left: Double, _ right: Double) -> (left: Double, right: Double) {
        let tenth = { (v: Double) in (v * 10).rounded() / 10 }
        let (low, high) = left <= right ? (tenth(left), tenth(right)) : (tenth(right), tenth(left))
        let edge = min(max(low, 30), 98 - 10)
        return (edge, min(max(high, tenth(edge + 10)), 98))
    }

    public static func stripPreset(_ strip: (left: Double, right: Double)) -> (key: String, name: String, left: Double, right: Double)? {
        strips.first { $0.left == strip.left && $0.right == strip.right }
    }

    public var stripText: String {
        let now = strip
        return Self.stripPreset(now)?.name ?? "\(Self.numeral(now.left))% to \(Self.numeral(now.right))%"
    }

    /// The preset after this strip, Narrow again after Widest; a strip set by number steps to the first preset wider.
    static func nextStrip(_ strip: (left: Double, right: Double)) -> (key: String, name: String, left: Double, right: Double) {
        if let at = strips.firstIndex(where: { $0.left == strip.left && $0.right == strip.right }) { return strips[(at + 1) % strips.count] }
        return strips.first { $0.right - $0.left > strip.right - strip.left } ?? strips[0]
    }

    public func length(replay: Bool) -> String {
        if let v = value("sports", "length") as? String, Self.lengths.contains(where: { $0.0 == v }) { return v }
        return replay ? "highlights" : "full"
    }

    public static func lengthName(_ v: String) -> String { lengths.first { $0.0 == v }?.1 ?? v }

    /// What the Kalshi scene shows, as the mod reads the file (its hooks/feeds.ts): a turn overrides a pinned market,
    /// and is a search, else today's games, else one category, else every category; with no turn, the pinned event or
    /// market; with neither, every category in turn. `key` names the Market column's current row.
    public var kalshiNow: (key: String, label: String) {
        if let turn = value("kalshi", "turn") as? [String: Any] {
            if let q = text(turn["query"]) { return ("search", "\"\(q)\"") }
            if let g = turn["games"] as? NSNumber, CFGetTypeID(g) == CFBooleanGetTypeID(), g.boolValue { return ("games", "Today's games") }
            if let c = text(turn["category"]) { return ("cat:\(c)", c) }
            return ("all", "All markets")
        } else if let pin = text(value("kalshi", "event")) ?? text(value("kalshi", "market")) {
            return ("pinned", "Pinned: \(pin)")
        }
        return ("all", "All markets")
    }

    // MARK: listing

    public static func busyDots(_ n: Int) -> String { n > 0 ? String(repeating: "▪", count: n) + String(repeating: "▫", count: max(0, 5 - n)) : "" }

    public static func sportOf(_ id: String) -> String? { sports.first { id == $0 || id.hasPrefix("\($0)-") } }
    public static func isReplayID(_ id: String) -> Bool { sportOf(id) != nil && id.hasSuffix("-classic") }

    static func hasShow(_ t: ThemeScene, _ show: String) -> Bool { show.isEmpty || t.has(show) }

    /// A scene is listed when it fits the look, is of the kind and the type, and is at the busy level; Off always is.
    /// System lists only scenes that follow the computer themselves, and light or dark lists the scenes made for it
    /// and the two-way ones.
    public static func lists(_ t: ThemeScene, look: String, show: String, type: String, busy: Int) -> Bool {
        if t.isOff { return true }
        return fits(t, look) && hasShow(t, show) && (type.isEmpty || t.theme == type) && (busy == 0 || t.busy == busy)
    }

    static func fits(_ t: ThemeScene, _ look: String) -> Bool {
        return look == "all" ? true : look == "system" ? t.isTwoWay : t.looksOrBoth.contains(look)
    }

    public func listed(look: String, show: String = "", type: String = "", busy: Int = 0) -> [ThemeScene] {
        catalog.choices.filter { !$0.isOff && Self.lists($0, look: look, show: show, type: type, busy: busy) }
    }

    /// Why a dimmed type or sport is dimmed: the one window each of its scenes is drawn for.
    static func onlyIn(_ rows: [ThemeScene]) -> String {
        let one = Set(rows.map { $0.looksOrBoth.count == 1 ? $0.looksOrBoth[0] : "both" })
        if one.contains("light") && !one.contains("dark") { return "light only" }
        if one.contains("dark") && !one.contains("light") { return "dark only" }
        return "light or dark only"
    }

    /// The scene the highlights are put on: the one placeOn is placing, else the one on show.
    var targetID: String { target ?? catalog.sceneOf(theme) }

    // MARK: the columns

    /// The row the cursor left in the column, else the one in force, else the first: a View column's "All, in turn"
    /// is never the first's stand-in, the same in every menu.
    public func highlight(_ c: MenuColumn) -> Int {
        if let key = sel[c.key], let k = c.rows.firstIndex(where: { $0.key == key }) { return k }
        return c.rows.firstIndex { $0.cur } ?? c.rows.firstIndex { $0.key != "view-turn" } ?? 0
    }

    func row(_ key: String, _ label: String, _ kind: RowKind, count: Int? = nil, cur: Bool = false, dim: Bool = false, note: String = "",
             holds: Bool = false, show: String? = nil, set: MenuAction = .nothing, enter: MenuEnter? = nil) -> MenuRow {
        MenuRow(key: key, label: label, kind: kind, count: count, cur: cur, dim: dim, note: note, holds: holds, show: show, set: set, enter: enter)
    }

    func randomScene(_ scenes: [ThemeScene]) -> MenuRow {
        var r = row("random", "Random", .random, note: "a one-off pick")
        r.pool = scenes.map { .drawing($0.id) }
        return r
    }

    func randomOf(_ enters: [MenuEnter]) -> MenuRow {
        var r = row("random", "Random", .random, note: "a one-off pick")
        r.pool = enters
        return r
    }

    typealias Add = (MenuColumn) -> MenuRow?

    public func columns() -> [MenuColumn] {
        var cols: [MenuColumn] = []
        let add: Add = { c in
            cols.append(c)
            return c.rows.isEmpty ? nil : c.rows[self.highlight(c)]
        }
        let V = view
        let atLook = listed(look: V.look)
        let minutes = shuffleMinutes
        // the scene the highlights hold: the one on show, or the one placeOn is placing (a card chosen in the window)
        let on = catalog.scene(targetID).flatMap { $0.isOff ? nil : $0 }
        // the kind the menu opens on: the saved one when the scene on show is of it, else every kind
        let openShow = on == nil || Self.hasShow(on!, V.show) ? V.show : ""
        var shows = Self.shows.map { sh in
            row(sh.isEmpty ? "all" : sh, Self.showNames[sh]!, .value, count: atLook.filter { Self.hasShow($0, sh) }.count, cur: V.show == sh,
                holds: on != nil && sh == openShow, show: sh, set: .show(sh))
        }
        shows.append(randomScene(atLook.filter { Self.hasShow($0, V.show) }))
        shows.append(row("look", "Look: \(Self.lookNames[V.look]!)", .branch, note: "the window: light, dark, or each scene's own"))
        shows.append(row("shuffle", "Shuffle: \(minutes > 0 ? "every \(minutes) min" : "off")", .branch, note: "change the scene by itself now and then"))
        shows.append(row("holidays", "Holidays: \(holidaysOn ? "in season" : "off")", .branch, note: "the holiday near now shows in place of the choice"))
        shows.append(row("place", "Place: \(PlaceFile.words(place))", .branch, note: "where the sky, the weather and the live maps are drawn for"))
        shows.append(row("off", "Off", .apply, cur: theme == "off", note: "the app's own look", holds: theme == "off", enter: .apply("off")))
        guard let shown = add(MenuColumn(key: "show", title: "Show", rows: shows)) else { return cols }
        switch shown.key {
        case "look":
            _ = add(MenuColumn(key: "look", title: "Look", rows: Self.looks.map { l in
                row(l, Self.lookNames[l]!, .value, count: listed(look: l, show: V.show).count, cur: V.look == l,
                    enter: .write([SettingWrite(["look"], .string(l))], show: .none))
            }))
            return cols
        case "shuffle":
            shuffleColumns(add)
            return cols
        case "holidays":
            _ = add(MenuColumn(key: "holidays", title: "Holidays", rows: [
                row("off", "Off", .value, cur: !holidaysOn, note: "the scene chosen, all year", enter: .write([SettingWrite(["holidays"], .null)], show: .none)),
                row("in-season", "In season", .value, cur: holidaysOn, note: "from a week before a holiday to three days after, its scene in place of the choice",
                    enter: .write([SettingWrite(["holidays"], .string("in-season"))], show: .none)),
            ]))
            return cols
        case "place":
            placeColumn(add)
            return cols
        default:
            break
        }
        guard shown.kind == .value, let show = shown.show else { return cols }
        let ofShow = atLook.filter { Self.hasShow($0, show) }
        // every type with a scene of this kind, counted at this look; one with nothing at it is dimmed and says why,
        // and landing on it sets the look to All
        var types = [row("", "All types", .value, count: ofShow.count, cur: V.type == "", set: .type("", dim: false))]
        for ty in catalog.types where catalog.choices.contains(where: { $0.theme == ty && Self.hasShow($0, show) }) {
            let l = ofShow.filter { $0.theme == ty }, dim = l.isEmpty && V.look != "all"
            types.append(row(ty, ty, .value, count: l.count, cur: V.type == ty, dim: dim,
                             note: dim ? Self.onlyIn(catalog.choices.filter { $0.theme == ty && Self.hasShow($0, show) }) : "",
                             holds: on?.theme == ty, set: .type(ty, dim: dim)))
        }
        types.append(randomScene(ofShow))
        guard let type = add(MenuColumn(key: "type", title: "Type", rows: types)), type.kind == .value else { return cols }
        let theme = type.key, look = type.dim ? "all" : V.look
        // every scene of the type and kind at any look: inside a type the look dims what it hides and drops nothing,
        // and Enter on a dimmed scene sets the look to All (apply)
        let every = catalog.choices.filter { !$0.isOff && (theme.isEmpty || $0.theme == theme) && Self.hasShow($0, show) }
        let fits = { (t: ThemeScene) in Self.fits(t, look) }
        let entries = every.filter(fits)
        if !theme.isEmpty {
            // under Replays the sports are their replays, listed as scenes
            if show != "replay" && catalog.choices.contains(where: { $0.theme == theme && Self.sportOf($0.id) != nil }) {
                sportColumns(add, scenes: entries, theme: theme, look: look, show: show)
                return cols
            }
            if every.contains(where: { $0.liveKind == "kalshi" }) {
                kalshiColumns(add)
                return cols
            }
            if !every.isEmpty && every.allSatisfy({ Self.skyViews.contains($0.liveKind ?? "") }) {
                skyColumns(add, every, fits, theme: theme)
                return cols
            }
            if !every.isEmpty && every.allSatisfy({ Self.isAirView($0.id) }) {
                airColumns(add, every, fits, theme: theme)
                return cols
            }
            // Grandmasters, one scene with options: its options are its columns
            if every.count == 1, let gm = every.first, gm.id == "grandmasters" {
                grandmasterColumns(add, gm, show: show, look: look)
                return cols
            }
            if !every.isEmpty && every.allSatisfy({ ($0.liveKind ?? "").hasPrefix("earth-") }) {
                earthColumns(add, every, fits, theme: theme)
                return cols
            }
            if let findmy = every.first(where: { $0.liveKind == "findmy" }) {
                findmyColumns(add, findmy)
                return cols
            }
            if let net = every.first, every.allSatisfy({ $0.liveKind == "net" }) {
                netColumns(add, net)
                return cols
            }
        }
        let applied = catalog.drawing(self.theme)
        // a type whose scenes come in two or more styles: Style, then Busy and the scenes of the style chosen; under
        // All styles each scene says its style. A style with nothing at the look is dimmed with the window it is for.
        var styles: [String] = []
        if !theme.isEmpty { for s in every.compactMap(\.style) where !styles.contains(s) { styles.append(s) } }
        var style = ""
        if styles.count > 1 {
            var rows = [row("all", "All styles", .branch, note: "\(entries.count) scenes")]
            for s in styles {
                let n = entries.filter { $0.style == s }.count
                rows.append(row(s, s, .branch, cur: applied?.theme == theme && applied?.style == s, dim: n == 0,
                                note: n == 0 ? Self.onlyIn(every.filter { $0.style == s }) : "\(n) \(n == 1 ? "scene" : "scenes")",
                                holds: on?.theme == theme && on?.style == s))
            }
            rows.append(randomScene(entries))
            guard let picked = add(MenuColumn(key: "style:\(theme)", title: "Style", rows: rows)), picked.kind != .random else { return cols }
            style = picked.key == "all" ? "" : picked.key
        }
        let allStyles = styles.count > 1 && style.isEmpty
        let everyOfStyle = style.isEmpty ? every : every.filter { $0.style == style }
        let ofStyle = everyOfStyle.filter(fits)
        // Busy lists every level the type has at any look; one with nothing at the look is dimmed
        let levels = Array(Set(everyOfStyle.compactMap(\.busy))).filter { $0 != 0 }.sorted()
        // a saved level the type has no scene at is never applied to it
        let savedLevel = levels.contains(V.busy) ? V.busy : 0
        var busy = 0
        if levels.count > 1 {
            let onBusy = on?.busy == savedLevel ? savedLevel : 0
            var rows = ([0] + levels).map { n -> MenuRow in
                let count = n != 0 ? ofStyle.filter { $0.busy == n }.count : ofStyle.count
                let dim = n != 0 && count == 0
                return row(String(n), n != 0 ? Self.busyDots(n) : "Any", .value, count: count, cur: savedLevel == n, dim: dim,
                           note: dim ? Self.onlyIn(everyOfStyle.filter { $0.busy == n }) : "", holds: n == onBusy, set: .busy(n))
            }
            rows.append(randomScene(ofStyle))
            guard let b = add(MenuColumn(key: "busy:\(theme):\(style)", title: "Busy", rows: rows)), b.kind == .value else { return cols }
            busy = Int(b.key) ?? 0
        }
        let list = ofStyle.filter { busy == 0 || $0.busy == busy }
        // the scenes the look hides, dimmed after the rest, the one on show among them
        let hidden = everyOfStyle.filter { !fits($0) && (busy == 0 || $0.busy == busy) }
        let turn = shuffleMinutes > 0 && (value("shuffle", "within") as? String) == "type" && V.type == theme && Int(number(value("shuffle", "busy")) ?? 0) == busy
        let sceneRow = { (t: ThemeScene, dim: Bool) -> MenuRow in
            let label = theme.isEmpty ? t.name : allStyles && t.style != nil ? "\(t.style!): \(t.shortName)" : t.shortName
            return self.row(t.id, label, .apply, cur: self.onShowScene == t.id, dim: dim, note: dim ? "\(t.busyDots), \(Self.onlyIn([t]))" : t.busyDots,
                            holds: self.targetID == t.id, enter: .apply(t.id))
        }
        // a shuffle keeps to a type, not a style, so a style has no "All, in turn"
        var rows = list.count > 1 && (styles.count < 2 || allStyles) ? [row("turn", "All, in turn", .apply, cur: turn, note: "a new one every \(shuffleMinutes > 0 ? shuffleMinutes : 15) minutes", enter: .turnShuffle(theme: theme, busy: busy))] : []
        rows += list.map { sceneRow($0, false) } + hidden.map { sceneRow($0, true) }
        rows.append(randomScene(list.isEmpty ? hidden : list))
        let scene = add(MenuColumn(key: "scene:\(theme):\(style):\(busy)", title: "Scene", rows: rows,
                                   message: list.isEmpty && hidden.isEmpty ? "Nothing of this kind at this busy level." : nil))
        // a scene's own columns after it: Lichess TV's channel, a scene's options, a chess board's game, the
        // spacecraft the DSN marks
        if let scene, let picked = catalog.scene(scene.key) {
            if picked.liveKind == "lichess" { channelColumn(add, picked.id) }
            for option in picked.options ?? [] { optionColumn(add, picked, option, show: show, look: look) }
            if Self.chessPicks.contains(picked.id) { chessColumn(add, picked) }
            if picked.liveKind == "dsn" { dsnColumn(add, picked) }
        }
        return cols
    }

    // MARK: On screen now

    /// The rows of these sections for a column of `scene`, when it is the one on show: last in the column, each the
    /// item's label with its section and note, ● the one on show. Moving onto one writes nothing; Enter writes the
    /// item's settings and shows its scene (`as`: a Plane column's view in place of the item's own). One the column
    /// holds already (skip) is left out, and a label two sections share is listed once.
    func nowRows(_ scene: String, _ ids: [String], skip: (NowItem) -> Bool = { _ in false }, label: (NowItem) -> String = { $0.label }, as view: String? = nil) -> [MenuRow] {
        guard let now, now.scene == scene, drawn == scene, !scene.isEmpty else { return [] }
        var seen = Set<String>(), out: [MenuRow] = []
        for id in ids {
            for section in now.sections where section.id == id {
                for item in section.items where !skip(item) {
                    let text = label(item)
                    guard seen.insert(text).inserted else { continue }
                    out.append(row("now:\(item.id)", text, .apply, cur: item.isShown, note: [section.title, item.note].filter { !$0.isEmpty }.joined(separator: " · "),
                                   enter: .write(item.writes, show: .scene(view ?? item.applies))))
                }
            }
        }
        return out
    }

    func nowItem(_ key: String) -> NowItem? {
        guard key.hasPrefix("now:") else { return nil }
        return now?.sections.flatMap(\.items).first { "now:\($0.id)" == key }
    }

    /// What the On screen rows of a column of `scene` cannot show: its data not come yet, or what a section left out.
    func nowMessage(_ scene: String, _ ids: [String]) -> String? {
        guard let now, now.scene == scene, drawn == scene else { return nil }
        let said = ([now.waiting] + now.sections.filter { ids.contains($0.id) }.map(\.why)).compactMap { $0 }
        return said.isEmpty ? nil : "On screen: \(said.joined(separator: "; "))."
    }

    static func words(_ text: String) -> [String] { Find.words(text) }

    // MARK: Show's settings

    func shuffleColumns(_ add: Add) {
        let every = shuffleMinutes
        let ev = add(MenuColumn(key: "shuffle-every", title: "Every", rows: Self.shuffleEvery.map { m in
            row(String(m), Self.everyName(m), .value, cur: every == m, enter: m == 0 ? .write([SettingWrite(["shuffle", "every"], .null)], show: .none) : nil)
        }))
        guard let ev, ev.key != "0", let minutes = Int(ev.key) else { return }
        let within = value("shuffle", "within") as? String ?? "type"
        _ = add(MenuColumn(key: "shuffle-within", title: "From", rows: Self.shuffleWithin.map { k, n in
            row(k, n, .value, cur: every > 0 && within == k, note: k == "type" ? (view.type.isEmpty ? "every type" : view.type) : k == "look" ? Self.lookNames[view.look]! : "",
                enter: .write([SettingWrite(["shuffle", "every"], .number(Double(minutes))), SettingWrite(["shuffle", "within"], .string(k)), SettingWrite(["shuffle", "busy"], .null)], show: .none))
        }))
    }

    /// Place, a row of the Show column: the current location, which this app reads, or a city typed, from the offline
    /// places (a latitude and longitude typed are taken as they are). Enter writes .themes-location.
    func placeColumn(_ add: Add) {
        let held = place, isHere = held?.isHere == true
        let words = typed["place-at"] ?? ""
        let at = PlaceFile.typed(words)
        var found: [MenuRow] = []
        if !words.trimmingCharacters(in: .whitespaces).isEmpty {
            if let at {
                found = [row("typed", "\(PlaceFile.numeral(at.lat)), \(PlaceFile.numeral(at.lon))", .apply, note: "a latitude and a longitude", enter: .place(at))]
            } else if let places {
                found = places.cities(for: words).map { city in
                    row("city:\(city.name),\(city.country),\(city.lat)", "\(city.name), \(city.country)", .apply, note: places.country(code: city.country)?.name ?? city.country,
                        enter: .place(PlaceFile(lat: city.lat, lon: city.lon, label: "\(city.name), \(city.country)")))
                }
            }
        }
        var rows = [row("here", "Current location", .apply, cur: isHere, note: "from this app on this Mac, rounded to about 5 km",
                        enter: .place(PlaceFile(lat: held?.lat ?? PlaceFile.home.lat, lon: held?.lon ?? PlaceFile.home.lon, label: PlaceFile.hereLabel)))]
        if let held, !isHere { rows.append(row("saved", held.words, .apply, cur: true, note: "the place now", enter: .place(held))) }
        rows += found
        let blank = words.trimmingCharacters(in: .whitespaces).isEmpty
        let message = blank ? "type a city, or a latitude and a longitude"
            : found.isEmpty ? (places == nil && at == nil ? "No places list in this build." : "No city \"\(words.trimmingCharacters(in: .whitespaces))\" among the offline places.") : nil
        _ = add(MenuColumn(key: "place-at", title: "Place", rows: rows, text: "city", message: message))
    }

    // MARK: sports

    /// The sports: Sport, then one Game column right after it. Game switches between the simulated game, a saved
    /// team's real game and the famous replay, and holds each side's team, the length, the callouts and the strip.
    func sportColumns(_ add: Add, scenes: [ThemeScene], theme: String, look: String, show: String) {
        let every = catalog.choices.filter { $0.theme == theme && Self.hasShow($0, show) }
        var sports: [String] = []
        for s in every.compactMap({ Self.sportOf($0.id) }) where !sports.contains(s) { sports.append(s) }
        let dim = { (s: String) in look != "all" && !scenes.contains { Self.sportOf($0.id) == s } }
        var rows = [row("all", "All sports", .branch, count: scenes.count)]
        for s in sports {
            rows.append(row(s, Self.sportNames[s]!, .value, count: scenes.filter { Self.sportOf($0.id) == s }.count,
                            cur: Self.sportOf(self.theme) == s, dim: dim(s),
                            note: dim(s) ? Self.onlyIn(every.filter { Self.sportOf($0.id) == s }) : "", holds: Self.sportOf(targetID) == s, enter: .sport(s)))
        }
        rows.append(randomScene(scenes))
        guard let sport = add(MenuColumn(key: "sport", title: "Sport", rows: rows)), sport.kind != .random else { return }
        if sport.key == "all" {
            // the scenes the look hides, dimmed after the rest
            let hidden = every.filter { !scenes.contains($0) }
            let sceneRow = { (t: ThemeScene, dim: Bool) in
                self.row(t.id, t.shortName, .apply, cur: self.theme == t.id, dim: dim, note: dim ? "\(t.plainBlurb), \(Self.onlyIn([t]))" : t.plainBlurb,
                         holds: self.targetID == t.id, enter: .apply(t.id))
            }
            _ = add(MenuColumn(key: "sport:all", title: "Scene", rows: scenes.map { sceneRow($0, false) } + hidden.map { sceneRow($0, true) } + [randomScene(scenes.isEmpty ? hidden : scenes)]))
            return
        }
        gameColumns(add, sport: sport.key, look: dim(sport.key) ? "all" : look, show: show)
    }

    /// A sport's scene in the variant on show (football-classic to soccer-classic), else its plain one, else its first.
    public func sportScene(_ s: String) -> String? {
        let pool = catalog.choices.filter { Self.sportOf($0.id) == s }
        let on = Self.sportOf(theme)
        let variant = on.map { String(theme.dropFirst($0.count)) } ?? ""
        return (pool.first { $0.id == "\(s)\(variant)" } ?? pool.first { $0.id == s } ?? pool.first)?.id
    }

    func sideText(_ sport: String, _ side: String) -> String {
        let v = value("teams", sport, side) as? String
        if v == "random" { return "a new team each game" }
        return (v?.isEmpty == false ? v : nil) ?? "the scene's own"
    }

    /// The saved teams a sport's scene can follow: home then away, each once, never "random".
    public func savedTeams(_ sport: String) -> [String] {
        var out: [String] = []
        for side in ["home", "away"] {
            if let v = value("teams", sport, side) as? String, !v.isEmpty, v != "random", !out.contains(v) { out.append(v) }
        }
        return out
    }

    func gameColumns(_ add: Add, sport: String, look: String, show: String) {
        let sim = catalog.choices.first { $0.id == sport }
        let replay = catalog.choices.first { Self.sportOf($0.id) == sport && Self.isReplayID($0.id) }
        let live = followed(sport)
        var games: [MenuRow] = []
        // a game the look hides is listed dimmed, with the window it is drawn for
        let simDim = sim.map { !Self.fits($0, look) } ?? false
        let simNote = { (note: String) in simDim && sim != nil ? "\(note), \(Self.onlyIn([sim!]))" : note }
        // under Live only the real games: a saved team's game
        if sim != nil && show != "live" {
            games.append(row("sim", "Simulated", .value, cur: theme == sport && live == nil, dim: simDim, note: simNote("a whole game played out, again and again"), enter: .simulate(sport: sport)))
        }
        // the Follow rows come from the saved teams, and never wait on ESPN
        if sim?.has("live") == true {
            for v in savedTeams(sport) {
                games.append(row("follow:\(v)", "Follow \(v)", .value, cur: theme == sport && live == v, dim: simDim, note: simNote("its game live now, else its latest final"), enter: .follow(sport: sport, team: v)))
            }
        }
        if let replay, show != "live" {
            let dim = !Self.fits(replay, look)
            games.append(row(replay.id, "Replay: \(replay.shortName)", .apply, cur: theme == replay.id, dim: dim,
                             note: dim ? "\(replay.plainBlurb), \(Self.onlyIn([replay]))" : replay.plainBlurb, enter: .apply(replay.id)))
        }
        // then the settings: each side's team, the length, the callouts over the field and the strip's width
        var settings: [MenuRow] = []
        if sim != nil {
            for side in ["home", "away"] { settings.append(row(side, "\(side == "home" ? "Home" : "Away"): \(sideText(sport, side))", .branch, note: "the \(side) side's colors and name")) }
        }
        let isReplayOn = replay.map { theme == $0.id } ?? false
        if show != "live" && !games.isEmpty {
            let now = length(replay: isReplayOn)
            settings.append(row("length", "Length: \(Self.lengthName(now))", .apply, note: "Full game or Highlights",
                                enter: .write([SettingWrite(["sports", "length"], .string(now == "full" ? "highlights" : "full"))], show: .sport(sport))))
        }
        if !games.isEmpty || show == "live" {
            settings.append(row("callouts", "Callouts: \(calloutsOn ? "on" : "off")", .apply, note: "TOUCHDOWN!, GOAL! and the like over the field",
                                enter: .write([SettingWrite(["callouts"], .bool(!calloutsOn))], show: .sport(sport))))
            let next = Self.nextStrip(strip)
            settings.append(row("strip", "Strip width: \(stripText)", .apply, note: "next \(next.name)",
                                enter: .write([SettingWrite(["strip"], .object(["left": .number(next.left), "right": .number(next.right)]))], show: .sport(sport))))
        }
        // Random picks among the games the look shows, else among them all
        let shown = games.filter { !$0.dim }
        let rnd = games.count > 1 ? [randomOf((shown.isEmpty ? games : shown).compactMap(\.enter))] : []
        // on screen, last: the teams of the games its scoreboard and ticker show, and the day's others, those it lacks
        let ids = ["field", "board", "next", "today"]
        let onScreen = nowRows(sport, ids, skip: { item in games.contains { $0.label == item.label } })
        let message = games.isEmpty ? (show == "live" ? "No team to follow yet: choose one under Home or Away." : "Nothing of this sport shows in this look.") : nowMessage(sport, ids)
        guard let chosen = add(MenuColumn(key: "game:\(sport)", title: "Game", rows: games + settings + rnd + onScreen, message: message)) else { return }
        // Home and Away open the side's team chain to the right
        if chosen.key == "home" || chosen.key == "away" { teamColumns(add, sport: sport, side: chosen.key) }
    }

    // MARK: teams

    /// "SF   San Francisco 49ers": the abbreviation padded to four, then the name.
    static func teamLabel(_ t: Team) -> String { t.abbr + String(repeating: " ", count: max(0, 4 - t.abbr.count)) + " " + t.name }

    /// MLB's divisions without their league's name, which the conference above says.
    static func divisionName(_ name: String) -> String {
        name.replacingOccurrences(of: "^(American|National) League ", with: "", options: .regularExpression)
    }

    /// A side's team, as every menu chooses it: soccer by Country then League, the other sports by Conference then
    /// Division when the league's list came with them, then the team, from the lists the mod's runtime caches
    /// (.themes-teams.json); this app never asks ESPN, so a league not cached yet says how to load it. Landing on any
    /// of these writes nothing. Enter on a team writes the side (a soccer team with its league) and shows the sport
    /// unless one of its scenes is on show; "Scene's own" takes the side's team away, and "A new team each game" is
    /// "random".
    func teamColumns(_ add: Add, sport: String, side: String) {
        let pick = value("teams", sport) as? [String: Any]
        let saved = (pick?[side] as? String).flatMap { $0.isEmpty ? nil : $0 }
        let now = League.of(sport, teams: pick, side: side)
        let scope = "\(sport):\(side)"
        let choose = { (abbr: String?, league: League) -> MenuEnter in
            var writes = [SettingWrite(["teams", sport, side], abbr.map { .string($0) } ?? .null)]
            // a soccer side's league goes with its team, and with the scene's own, out
            if sport == "soccer" { writes.append(SettingWrite(["teams", sport, side == "home" ? "homeLeague" : "awayLeague"], abbr == nil ? .null : .string(league.id))) }
            return .write(writes, show: .sport(sport))
        }
        let randomTeam = { (list: [Team], league: League) -> MenuRow in self.randomOf(list.map { choose($0.abbr, league) }) }
        var league = now
        var list: [Team]?
        if sport == "soccer" {
            let every = League.of(sport), groups = League.groups(sport)
            // a random team of the leagues whose lists are cached: this app cannot load the others
            let cachedTeams = { (leagues: [League]) in leagues.flatMap { l in (self.teams?.entry(l)?.teams ?? []).map { choose($0.abbr, l) } } }
            var rows = [row("all", "All countries", .branch, note: "\(every.count) leagues")]
            rows += groups.map { g in row(g.name, g.name, .branch, cur: g.leagues.contains { $0.id == now.id }) }
            rows.append(randomOf(cachedTeams(every)))
            guard let country = add(MenuColumn(key: "country:\(scope)", title: "Country", rows: rows)), country.kind == .branch else { return }
            let leagues = country.key == "all" ? every : groups.first { $0.name == country.key }?.leagues ?? []
            var leagueRows = leagues.map { l in row(l.id, l.name, .branch, cur: l.id == now.id) }
            leagueRows.append(randomOf(cachedTeams(leagues)))
            guard let chosen = add(MenuColumn(key: "league:\(scope):\(country.key)", title: "League", rows: leagueRows)),
                  let picked = leagues.first(where: { $0.id == chosen.key }) else { return }
            league = picked
            list = teams?.entry(picked)?.teams
        } else if let first = League.of(sport).first {
            league = first
            let entry = teams?.entry(first)
            list = entry?.teams
            if let all = list, let groups = entry?.groups {
                let has = { (d: TeamGroup.Division) in saved.map { d.teams.contains($0) } ?? false }
                var rows = [row("all", "All of the \(first.name)", .branch, note: "\(all.count) teams")]
                rows += groups.map { g in row(g.short, g.short, .branch, cur: g.divisions.contains(where: has), note: g.name) }
                rows.append(randomTeam(all, first))
                guard let conference = add(MenuColumn(key: "conference:\(scope)", title: "Conference", rows: rows)), conference.kind == .branch else { return }
                if let group = groups.first(where: { $0.short == conference.key }) {
                    let inGroup = all.filter { t in group.divisions.contains { $0.teams.contains(t.abbr) } }
                    var divisionRows = [row("all", "All of the \(group.short)", .branch, note: "\(inGroup.count) teams")]
                    divisionRows += group.divisions.map { d in row(d.name, Self.divisionName(d.name), .branch, cur: has(d)) }
                    divisionRows.append(randomTeam(inGroup, first))
                    guard let division = add(MenuColumn(key: "division:\(scope):\(group.short)", title: "Division", rows: divisionRows)), division.kind == .branch else { return }
                    list = group.divisions.first { $0.name == division.key }.map { d in all.filter { d.teams.contains($0.abbr) } } ?? inGroup
                }
            }
        }
        let key = "team:\(scope):\(league.id)"
        guard let found = list else {
            _ = add(MenuColumn(key: key, title: "Team", rows: [], message: "The \(league.name) teams are not loaded yet: open /themes or pick to load them."))
            return
        }
        // the words typed narrow the teams; the side's other choices stay
        let words = (typed[key] ?? "").trimmingCharacters(in: .whitespaces).lowercased()
        let shown = words.isEmpty ? found : found.filter { Self.teamLabel($0).lowercased().contains(words) }
        var rows = [row("own", "Scene's own", .value, cur: saved == nil, note: "the scene's own colors and name", enter: choose(nil, league))]
        rows += shown.map { t in row("team:\(t.abbr)", Self.teamLabel(t), .value, cur: saved == t.abbr, enter: choose(t.abbr, league)) }
        rows.append(randomTeam(found, league))
        rows.append(row("each", "A new team each game", .value, cur: saved == "random", note: "another of the \(league.name) at each game", enter: choose("random", league)))
        _ = add(MenuColumn(key: key, title: "\(side == "home" ? "Home" : "Away") team", rows: rows, text: "filter",
                           message: shown.isEmpty ? "No \(league.name) team matches \"\(words)\"." : nil))
    }

    // MARK: scenes with options

    /// A pool's scenes the look shows, else all of them (a dimmed row's own pool).
    static func shownOf(_ pool: [ThemeScene], _ fits: (ThemeScene) -> Bool) -> [ThemeScene] { pool.contains(where: fits) ? pool.filter(fits) : pool }

    /// A row whose every scene the look hides: dimmed, its note the window they are drawn for.
    static func dimOf(_ pool: [ThemeScene], _ fits: (ThemeScene) -> Bool, _ note: String = "") -> (dim: Bool, note: String) {
        guard !pool.isEmpty, !pool.contains(where: fits) else { return (false, note) }
        return (true, note.isEmpty ? onlyIn(pool) : "\(note), \(onlyIn(pool))")
    }

    /// All, in turn: an option's value that moves to the next drawing at each slot of the shuffle's pace.
    public static let turn = "turn"

    /// Where an option is saved (the mod's hooks/forms.ts storeOf): Grandmasters keeps its own object, beside each
    /// pair's game (grandmasters.style); any other scene's goes under the option's plural, by scene (styles.friends).
    static func storeOf(_ scene: String, _ option: SceneOption) -> [String] {
        scene == "grandmasters" ? ["grandmasters", option.key] : ["\(option.key)s", scene]
    }

    /// A scene's options as the settings hold them: a value of the option, "turn", or its default when absent or
    /// unknown.
    func savedValues(_ scene: ThemeScene) -> [String: String] {
        var out: [String: String] = [:]
        for option in scene.options ?? [] {
            let own = valueAt(Self.storeOf(scene.id, option)) as? String
            out[option.key] = own.flatMap { saved in saved == Self.turn || option.values.contains { $0.id == saved } ? saved : nil } ?? option.default
        }
        return out
    }

    /// The values a scene with options is on now: the chosen form's, when the choice is one of its forms (saved
    /// before the merge, or a shuffle's pick), over the saved ones.
    public func valuesNow(_ scene: ThemeScene) -> [String: String] {
        var out = savedValues(scene)
        if let chosen = catalog.form(theme), chosen.of == scene.id { out.merge(chosen.values ?? [:]) { _, form in form } }
        return out
    }

    /// The drawings a scene with options can show: itself where it stands for its defaults (the pines' Painted; not
    /// when a default is All, in turn), then its forms, each with its values.
    func drawingsOf(_ scene: ThemeScene) -> [(t: ThemeScene, values: [String: String])] {
        let options = scene.options ?? []
        var out: [(t: ThemeScene, values: [String: String])] = []
        if !options.isEmpty && !options.contains(where: { $0.default == Self.turn }) {
            out.append((scene, Dictionary(uniqueKeysWithValues: options.map { ($0.key, $0.default) })))
        }
        return out + catalog.forms(of: scene.id).map { ($0, $0.values ?? [:]) }
    }

    /// A Grandmasters pair's game, as its own setting asks: an engine game, or Engine, plays in its engine drawing.
    func kindFor(_ pair: String) -> String { (value("grandmasters", pair) as? String)?.hasPrefix("engine") == true ? "engine" : "real" }

    /// The drawings a scene's values leave at the look (those that show there, else all of them), a pair's of the
    /// kind its game asks for where it has one.
    func drawingsFor(_ scene: ThemeScene, _ values: [String: String], look: String) -> [ThemeScene] {
        let options = scene.options ?? []
        let matching = drawingsOf(scene).filter { d in options.allSatisfy { values[$0.key] == Self.turn || d.values[$0.key] == values[$0.key] } }
        let ofKind = matching.filter { d in
            guard let pair = d.values["players"], let kind = d.values["kind"] else { return true }
            let wanted = kindFor(pair)
            return kind == wanted || !matching.contains { $0.values["players"] == pair && $0.values["kind"] == wanted }
        }
        let shown = ofKind.filter { Self.fits($0.t, look) }
        return (shown.isEmpty ? ofKind : shown).map(\.t)
    }

    /// What a choice draws at a moment (the mod's drawnFor): a form's id draws itself; a scene with options the
    /// drawing its values leave, moving to the next at each slot of the shuffle's pace (15 minutes when it is off)
    /// counted from `since`, when it was chosen; anything else itself.
    public func drawnFor(_ choice: String, at date: Date, since anchor: Date?) -> String {
        if catalog.form(choice) != nil { return choice }
        guard let scene = catalog.scene(choice), scene.hasOptions else { return choice }
        let list = drawingsFor(scene, savedValues(scene), look: view.look)
        guard !list.isEmpty else { return choice }
        let pace = Double((shuffleMinutes > 0 ? shuffleMinutes : 15) * 60)
        let slot = Int(max(0, date.timeIntervalSince(anchor ?? Date(timeIntervalSince1970: 0))) / pace)
        return list[slot % list.count].id
    }

    /// What the choice on show draws now: what .themes-now.json says, when it is the choice or one of its forms,
    /// else worked out as the runtime does.
    public var drawn: String {
        if catalog.form(theme) != nil { return theme }
        guard catalog.scene(theme)?.hasOptions == true else { return theme }
        if let shown = now?.scene, shown == theme || catalog.form(shown)?.of == theme { return shown }
        return drawnFor(theme, at: clock(), since: chosenAt)
    }

    /// What a scene's card previews: for the scene on show what it draws, for another what its values would draw.
    public func preview(of scene: ThemeScene) -> ThemeScene {
        guard scene.hasOptions else { return scene }
        let id = catalog.sceneOf(theme) == scene.id ? drawn : drawnFor(scene.id, at: clock(), since: nil)
        return catalog.drawing(id) ?? scene
    }

    /// Enter on an option's value: it is written (its default taken out) and the scene shows.
    func writeOption(_ scene: ThemeScene, _ option: SceneOption, _ value: String) -> MenuEnter {
        .write([SettingWrite(Self.storeOf(scene.id, option), value == option.default ? .null : .string(value))], show: .scene(scene.id))
    }

    /// A column for one option of a scene with options: All, in turn first, then each value with a drawing of the
    /// kind, those the look shows before those it hides every drawing of (dimmed), then Random among those that show. Its rows are settings
    /// of their own: moving writes nothing, Enter writes the row chosen there and shows the scene.
    @discardableResult
    func optionColumn(_ add: Add, _ scene: ThemeScene, _ option: SceneOption, show: String, look: String) -> MenuRow? {
        let drawings = drawingsOf(scene).filter { show.isEmpty || $0.t.has(show) }
        let now = valuesNow(scene)[option.key]
        let of = { (value: String) in drawings.filter { $0.values[option.key] == value }.map(\.t) }
        let fits = { (t: ThemeScene) in Self.fits(t, look) }
        let values = option.values.filter { !of($0.id).isEmpty }
        let lit = values.filter { of($0.id).contains(where: fits) }
        var rows = [row(Self.turn, "All, in turn", .value, cur: now == Self.turn, note: "a new one every \(shuffleMinutes > 0 ? shuffleMinutes : 15) minutes",
                        enter: writeOption(scene, option, Self.turn))]
        rows += (lit + values.filter { v in !lit.contains { $0.id == v.id } }).map { v in
            let d = Self.dimOf(of(v.id), fits, Self.styleNotes[v.id] ?? "")
            return row(v.id, v.name, .value, cur: now == v.id, dim: d.dim, note: d.note, enter: writeOption(scene, option, v.id))
        }
        rows.append(randomOf((lit.isEmpty ? values : lit).map { writeOption(scene, option, $0.id) }))
        return add(MenuColumn(key: "\(scene.id)-\(option.key)", title: option.title, rows: rows, isSetting: true))
    }

    /// Grandmasters, one scene: Style, then Players, then for one pair its Game: all of its real games in turn,
    /// Engine (an engine's games in turn), then every game between them while that pair is on show, narrowed by the
    /// words typed. A game is the pair's own setting (grandmasters.<pair>), and Enter on one also chooses the pair.
    func grandmasterColumns(_ add: Add, _ scene: ThemeScene, show: String, look: String) {
        let options = scene.options ?? []
        guard options.count >= 2, optionColumn(add, scene, options[0], show: show, look: look) != nil else { return }
        let players = optionColumn(add, scene, options[1], show: show, look: look)
        guard let pair = options[1].values.first(where: { $0.id == players?.key })?.id else { return }
        let forms = catalog.forms(of: scene.id).filter { $0.values?["players"] == pair && (show.isEmpty || $0.has(show)) }
        let hasReal = forms.contains { $0.values?["kind"] == "real" }, hasEngine = forms.contains { $0.values?["kind"] == "engine" }
        let game = text(value("grandmasters", pair))
        let write = { (game: String?) in
            MenuEnter.write([SettingWrite(["grandmasters", pair], game.map { .string($0) } ?? .null), SettingWrite(["grandmasters", "players"], .string(pair))],
                            show: .scene(scene.id))
        }
        // on screen, last, when the pair is on show: every game between them, the engine's left out under Replays
        let shown = drawn, onShow = catalog.form(shown)
        let isPairOnShow = onShow?.of == scene.id && onShow?.values?["players"] == pair
        let key = "gm-game-\(pair)"
        let words = Self.words(typed[key] ?? "")
        let onScreen: [MenuRow] = !isPairOnShow ? [] : nowRows(shown, ["game"], skip: { item in
            item.id == "game:turn" || (show == "replay" && item.id.hasPrefix("game:engine-")) || (!words.isEmpty && !Find.matches("\(item.label) \(item.find ?? "")", words))
        }).map { r in
            var r = r
            let item = nowItem(r.key)
            let chosen = item?.writes.first { $0.keys == ["grandmasters", pair] }.flatMap { w -> String? in if case .string(let v) = w.value { return v } else { return nil } }
            r.enter = write(chosen ?? item.map { String($0.id.dropFirst($0.id.hasPrefix("game:") ? 5 : 0)) })
            return r
        }
        var rows = [row(Self.turn, "All, in turn", .value, cur: game == nil, note: hasReal ? "their real games, the famous ones first" : "an engine's games between them", enter: write(nil))]
        if hasReal && hasEngine { rows.append(row("engine", "Engine", .value, cur: game == "engine", note: "an engine's games between them, in turn", enter: write("engine"))) }
        rows.append(randomOf(onScreen.isEmpty ? (hasReal && hasEngine ? [write(nil), write("engine")] : [write(nil)]) : onScreen.compactMap(\.enter)))
        _ = add(MenuColumn(key: key, title: "Game", rows: rows + onScreen, text: isPairOnShow ? "words" : nil,
                           message: isPairOnShow ? nowMessage(shown, ["game"]) : nil, isSetting: true))
    }

    // MARK: Kalshi

    typealias KalshiAim = (event: String?, market: String?, isGame: Bool, turn: KalshiTurn?)

    /// Kalshi: the markets in turn or the one pinned, a search typed in the column's field, then those on screen
    /// (Market); what the search found (Markets); then how it shows them (Format, Field only for a game's market).
    func kalshiColumns(_ add: Add) {
        let rows = kalshiMarketRows()
        guard let how = add(MenuColumn(key: "market", title: "Market", rows: rows, text: "search", message: nowMessage("kalshi", kalshiSections))),
              how.kind != .random, how.kind != .find else { return }
        // a market on screen goes on to its Format, as a pinned one does; a team to follow is applied as it is
        let item = nowItem(how.key)
        if how.isNow && (item == nil || item?.applies != "kalshi") { return }
        let event = text(value("kalshi", "event")), market = text(value("kalshi", "market"))
        var aim: KalshiAim
        if let item {
            aim = item.kalshiEvent == nil ? (event, market, item.isGame, nil) : (item.kalshiEvent, item.kalshiMarket, item.isGame, nil)
        } else {
            switch how.key {
            case "all": aim = (nil, nil, false, .all)
            case "games": aim = (nil, nil, true, .games)
            case "query": aim = (nil, nil, false, KalshiTurn.of(value("kalshi", "turn")))
            case "pinned": aim = (event, nil, false, nil)
            case "search":
                guard let found = marketsColumn(add, words: typed["market"] ?? "") else { return }
                aim = found
            default:
                guard how.key.hasPrefix("cat:") else { return }
                aim = (nil, nil, false, .category(String(how.key.dropFirst(4))))
            }
        }
        let formats = aim.isGame ? Self.kalshiFormats : Array(Self.kalshiFormats.prefix(3))
        var formatRows = formats.map { f in row(f, f.prefix(1).uppercased() + f.dropFirst(), .value, cur: format == f, note: Self.formatNotes[f] ?? "", enter: kalshiWrite(aim, f)) }
        formatRows.append(randomOf(formats.map { kalshiWrite(aim, $0) }))
        let at = aim.event ?? aim.turn.map { "turn:\($0.key)" } ?? "top"
        _ = add(MenuColumn(key: "format:\(at)", title: "Format", rows: formatRows))
    }

    static let formatNotes = ["chart": "the price over time", "board": "every outcome and its price", "ticker": "prices running past", "field": "the game on its field"]

    /// What Enter writes for a market, a turn or a pinned one, in a format, and that the Kalshi scene shows (it is not
    /// shown again when it is on show already).
    func kalshiWrite(_ aim: KalshiAim, _ format: String) -> MenuEnter {
        let event = text(value("kalshi", "event")), market = text(value("kalshi", "market"))
        let keep = aim.turn == nil && aim.event == event ? market : nil
        return .write([SettingWrite(["kalshi", "event"], aim.event.map { .string($0) } ?? .null),
                       SettingWrite(["kalshi", "market"], (aim.market ?? keep).map { .string($0) } ?? .null),
                       SettingWrite(["kalshi", "format"], .string(format)),
                       SettingWrite(["kalshi", "turn"], aim.turn?.value ?? .null)], show: .unlessOn("kalshi"))
    }

    /// What the words typed in the Market column found, to its right: all of them in turn, each market, Random. Until
    /// the search answers it says it is looking (the app looks it up; see lookUp). Returns the market or turn chosen.
    func marketsColumn(_ add: Add, words: String) -> KalshiAim? {
        let key = "markets:\(words)"
        if kalshiFound[words] == nil {
            kalshiFound[words] = .looking
            lookUp?(words)
        }
        guard case .found(let all)? = kalshiFound[words] else {
            var message = "Looking up markets on Kalshi..."
            if case .failed(let why)? = kalshiFound[words] { message = why }
            _ = add(MenuColumn(key: key, title: "Markets", rows: [], message: message))
            return nil
        }
        let items = Array(all.prefix(40))
        let turn = KalshiTurn.found(words)
        let event = text(value("kalshi", "event"))
        var rows = items.count > 1 ? [row("all", "All of these, in turn", .value, cur: KalshiTurn.of(value("kalshi", "turn")) == turn, note: "a new one every 3 minutes")] : []
        rows += items.map { l in row("market:\(l.event)", l.title, .value, cur: event == l.event, note: l.note ?? "") }
        // a one-off pick among them, in the format on show where it can show one
        rows.append(randomOf(items.map { l in kalshiWrite((l.event, nil, l.isGame, nil), l.isGame || format != "field" ? format : "chart") }))
        guard let chosen = add(MenuColumn(key: key, title: "Markets", rows: rows, message: items.isEmpty ? "No open markets found." : nil)), chosen.kind != .random else { return nil }
        if chosen.key == "all" { return (nil, nil, false, turn) }
        return items.first { "market:\($0.event)" == chosen.key }.map { ($0.event, nil, $0.isGame, nil) }
    }

    var kalshiSections: [String] { now?.sections.contains { $0.id == "queue" } == true ? ["queue", "outcome", "team"] : ["also", "outcome", "team"] }

    /// A search first (Search… until words are typed, then a search for them); then all markets in turn, the default; today's
    /// games, each category and a saved search, each in turn; a pinned market; Random; and what the scene shows now:
    /// in a turn its markets in order, else the list beside the pinned one, the chart's lines, the field's teams.
    public func kalshiMarketRows() -> [MenuRow] {
        let k = kalshiNow
        let every = "a new one every 3 minutes"
        let turnWrites = { (turn: KalshiTurn) -> [SettingWrite] in
            [SettingWrite(["kalshi", "turn"], turn.value), SettingWrite(["kalshi", "event"], .null), SettingWrite(["kalshi", "market"], .null)]
        }
        let turnRow = { (key: String, label: String, note: String, turn: KalshiTurn) in
            self.row(key, label, .value, cur: k.key == key, note: note, set: .nothing, enter: .write(turnWrites(turn), show: .scene("kalshi")))
        }
        // Search… opens the field; once words are typed, the markets they find show to the right
        let words = typed["market"] ?? ""
        var rows = [words.isEmpty ? row("search", "Search…", .find, note: "type words, then Enter: the markets that match, each to pick", enter: .field("market"))
                                  : row("search", "Search \"\(words)\"", .branch, note: "the markets that match, to the right")]
        rows += [turnRow("all", "All markets, in turn", "the most active of every category, \(every)", .all),
                 turnRow("games", "Today's games, in turn", "the day's games on Kalshi, \(every)", .games)]
        rows += Self.kalshiCategories.map { turnRow("cat:\($0)", $0, "\($0) markets, in turn", .category($0)) }
        // a saved search in turn, the one in force
        if k.key == "search", let turn = KalshiTurn.of(value("kalshi", "turn")) {
            var q = ""
            if case .query(let words) = turn { q = words } else if case .found(let words) = turn { q = words }
            rows.append(row("query", "Search \"\(q)\", in turn", .value, cur: true, note: "the markets that match, \(every)", enter: .write(turnWrites(turn), show: .scene("kalshi"))))
        }
        if k.key == "pinned" { rows.append(row("pinned", k.label, .value, cur: true, note: "one market, kept; a row above replaces it", enter: .write([], show: .scene("kalshi")))) }
        rows.append(randomOf(Self.kalshiCategories.map { .write(turnWrites(.category($0)), show: .scene("kalshi")) }))
        rows += nowRows("kalshi", kalshiSections)
        return rows
    }

    // MARK: Sky

    static let skyViews: Set<String> = ["constellations", "planets", "horizon", "daylight", "satellites"]
    static let overlaid: Set<String> = ["constellations", "planets"]
    static let satelliteModes = [("off", "Off", "none drawn over the chart"), ("notable", "Notable", "the crewed stations, Hubble and the brightest"),
                                 ("all", "All", "those, a sample of Starlink, GPS and Galileo, and the geostationary belt")]

    var skySatellites: String {
        let v = value("sky", "satellites") as? String ?? ""
        return ["off", "notable", "all"].contains(v) ? v : "off"
    }

    var skyFollow: Int? {
        if let n = number(value("sky", "follow")), n == n.rounded(), n > 0, n < 1e9 { return Int(n) }
        if let s = value("sky", "follow") as? String, let n = Int(s.trimmingCharacters(in: .whitespaces)), n > 0 { return n }
        return nil
    }

    /// The sky charts: View, then the satellites. Constellations and Planets draw them over their own picture
    /// (sky.satellites), and the Satellites chart follows one (sky.follow), from what it draws now, "Stop following"
    /// first while it follows one; the words typed narrow the satellites listed.
    /// A View column's rows (Sky, Air traffic, Live Earth): "All, in turn" while two or more views show at the look
    /// (never the column's default highlight), every view with one the look hides dimmed, then Random among those
    /// that show. `enters`: a view with no column after it is applied by Enter on its own row.
    func viewRows(_ every: [ThemeScene], _ fits: (ThemeScene) -> Bool, type: String, enters: Bool) -> [MenuRow] {
        var rows: [MenuRow] = []
        if every.filter(fits).count >= 2 {
            let isOn = shuffleMinutes > 0 && (value("shuffle", "within") as? String) == "type" && view.type == type && Int(number(value("shuffle", "busy")) ?? 0) == 0
            rows.append(row("view-turn", "All, in turn", .apply, cur: isOn, note: "a new one every \(shuffleMinutes > 0 ? shuffleMinutes : 15) minutes",
                            enter: .turnShuffle(theme: type, busy: 0)))
        }
        rows += every.map { t in
            let d = Self.dimOf([t], fits, t.plainBlurb)
            return row(t.id, t.shortName, .branch, cur: theme == t.id, dim: d.dim, note: d.note, holds: targetID == t.id, enter: enters ? .apply(t.id) : nil)
        }
        rows.append(randomScene(Self.shownOf(every, fits)))
        return rows
    }

    func skyColumns(_ add: Add, _ entries: [ThemeScene], _ fits: (ThemeScene) -> Bool, theme type: String) {
        // a chart with no column after it (South, Daylight) is applied by Enter on its own row
        let rows = viewRows(entries, fits, type: type, enters: true)
        guard let view = add(MenuColumn(key: "sky-view", title: "View", rows: rows)), let entry = entries.first(where: { $0.id == view.key }) else { return }
        let kind = entry.liveKind ?? ""
        let isFollower = kind == "satellites"
        guard isFollower || Self.overlaid.contains(kind) else { return }
        let key = isFollower ? "sky-follow" : "sky-satellites:\(entry.id)"
        let onShow = catalog.scene(theme).flatMap { Self.skyViews.contains($0.liveKind ?? "") ? $0.id : nil } ?? ""
        let words = Self.words(typed[key] ?? "")
        let isListed = isFollower || skySatellites != "off"
        let overhead = isListed ? nowRows(onShow, ["overhead"], skip: { item in item.label == "Stop following" || (!words.isEmpty && !Find.matches("\(item.label) \(item.find ?? "")", words)) }) : []
        let followed = now?.sections.first { $0.id == "overhead" }?.items.first { $0.id == "overhead:unfollow" }?.note
        let stop: [MenuRow] = skyFollow == nil || !isListed ? [] : [row("follow-stop", "Stop following", .apply, note: followed ?? "satellite \(skyFollow!)",
                                                                       enter: .write([SettingWrite(["sky", "follow"], .null)], show: .scene(entry.id)))]
        let message = nowMessage(onShow, ["overhead"])
        if isFollower {
            let first = skyFollow == nil ? [row("follow-none", "None", .apply, cur: true, note: "the card times the ISS's next pass", enter: .apply(entry.id))] : stop
            _ = add(MenuColumn(key: key, title: "Follow", rows: first + overhead, text: "words", message: message))
            return
        }
        let modes = Self.satelliteModes.map { mode in
            row(mode.0, mode.1, .value, cur: skySatellites == mode.0, note: mode.2,
                enter: .write(mode.0 == skySatellites ? [] : [SettingWrite(["sky", "satellites"], mode.0 == "off" ? .null : .string(mode.0))], show: .scene(entry.id)))
        }
        _ = add(MenuColumn(key: key, title: "Satellites", rows: modes + stop + overhead, text: "words", message: message))
    }

    // MARK: Live Earth

    static let earthColumns: [String: (title: String, key: String, auto: String, note: String, sections: [String])] = [
        "earth-github": ("Repository", "repo", "All public events", "every repository, placed where it can be", ["following", "repos"]),
        "earth-quakes": ("Quake", "quake", "The newest, by itself", "follows each new quake", ["quakes"]),
        "earth-ships": ("Ship", "ship", "The busiest ferry, by itself", "picked again when it stops", ["ship", "ships"]),
        "earth-trains": ("Train", "train", "The fastest long-distance train, by itself", "picked again when it stops", ["train", "trains"]),
        "earth-launches": ("Launch", "launch", "The next launch, by itself", "moves on after each launch", ["launch", "upcoming", "previous"]),
    ]

    /// The Live Earth scenes: View, then what the scene follows or calls out (earth.<key>), by itself by default, then
    /// what it shows now. Wikipedia's column is its twelve languages.
    func earthColumns(_ add: Add, _ entries: [ThemeScene], _ fits: (ThemeScene) -> Bool, theme type: String) {
        let rows = viewRows(entries, fits, type: type, enters: true)
        guard let view = add(MenuColumn(key: "earth-view", title: "View", rows: rows)), let entry = entries.first(where: { $0.id == view.key }) else { return }
        let earth = object("earth")
        let showWith = { (writes: [SettingWrite]) in MenuEnter.write(writes, show: .scene(entry.id)) }
        if entry.liveKind == "earth-wiki" {
            let chosen = Self.wikis.first { $0.0 == earth["wiki"] as? String }?.0 ?? "en"
            _ = add(MenuColumn(key: "earth-wiki", title: "Wiki", rows: Self.wikis.map { code, name in
                row(code, "\(name) Wikipedia", .value, cur: code == chosen, note: "\(code).wikipedia.org", enter: showWith([SettingWrite(["earth", "wiki"], code == "en" ? .null : .string(code))]))
            }))
            return
        }
        guard let own = Self.earthColumns[entry.liveKind ?? ""] else { return }
        let saved: String = (earth[own.key] as? String).map { $0.trimmingCharacters(in: .whitespaces) } ?? number(earth[own.key]).map { PlaceFile.numeral($0) } ?? ""
        // a repository is named by itself; a quake, a ship, a train or a launch only as the scene lists it
        let kept = own.key == "repo" && !saved.isEmpty ? [row("saved", saved, .apply, cur: true, note: "this repository's events", enter: showWith([]))] : []
        let onScreen = nowRows(entry.id, own.sections, skip: { item in item.label == own.auto || kept.contains { $0.label == item.label } })
        _ = add(MenuColumn(key: "earth-\(own.key)", title: own.title,
                           rows: [row("auto", own.auto, .apply, cur: saved.isEmpty, note: own.note, enter: showWith([SettingWrite(["earth", own.key], .null)]))] + kept + onScreen,
                           message: nowMessage(entry.id, own.sections)))
    }

    // MARK: Air traffic

    /// The Air traffic views: every catalog scene whose id starts "air-" (the mod's AIR_IDS in hooks/air.ts), so a view
    /// the mod adds is listed by the catalog this app reads, with no new build of the app.
    static func isAirView(_ id: String) -> Bool { id.hasPrefix("air-") }

    var airPlane: String? {
        let v = (value("air", "plane") as? String ?? "").trimmingCharacters(in: .whitespaces).uppercased().replacingOccurrences(of: " ", with: "")
        return v.range(of: "^[A-Z0-9]{2,8}$", options: .regularExpression) != nil ? v : nil
    }

    var airTower: String? {
        let v = (value("air", "tower") as? String ?? "").trimmingCharacters(in: .whitespaces).uppercased()
        return v.range(of: "^[A-Z0-9]{3,4}$", options: .regularExpression) != nil ? v : nil
    }

    var airArea: String? {
        let v = (value("air", "area") as? String ?? "").trimmingCharacters(in: .whitespaces)
        return v.isEmpty || ["auto", "off", "default", "clear", "none"].contains(v.lowercased()) ? nil : v
    }

    /// The airport air.area names by its code ("KSFO", "SFO", "airport:EGLL"), as the mod's areaAirportOf reads it; a
    /// city, a country, or the words USA and UAE, is none. The spotter's Auto when no tower is chosen.
    var areaAirport: AirWorld.Airport? {
        let v = (value("air", "area") as? String ?? "").trimmingCharacters(in: .whitespaces)
        if let prefix = v.range(of: #"^airport:\s*"#, options: [.regularExpression, .caseInsensitive]) { return air?.airport(String(v[prefix.upperBound...])) }
        guard v.range(of: "^[A-Za-z0-9]{3,4}$", options: .regularExpression) != nil, !["usa", "uae"].contains(v.lowercased()) else { return nil }
        return air?.airport(v)
    }

    var airRecent: [String] { (value("air", "recent") as? [Any] ?? []).compactMap { ($0 as? String).flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0 } }.prefix(6).map { $0 } }

    static func areaLabel(_ id: String) -> String {
        id.replacingOccurrences(of: #"^(airport|city|country):\s*"#, with: "", options: [.regularExpression, .caseInsensitive])
    }

    /// Air traffic: View, then the airport (Airport, or the area view's Area), then the plane (Plane), in every view,
    /// both written to the settings every view shares (air.tower, air.plane), so a choice carries from one view to the
    /// next. Airport: Auto, which takes air.tower out (the spotter's Auto is the area view's airport when that is one),
    /// the large airports near the place, the one saved, and a code typed. Plane: Auto, the flight chosen, a callsign
    /// typed, then, while a view is on show, the flights at or near the airport and every other plane heard nearby (the
    /// mod's hooks/now.ts), or the planes on the area view's map. Each is written with the view when applied.
    func airColumns(_ add: Add, _ entries: [ThemeScene], _ fits: (ThemeScene) -> Bool, theme type: String) {
        let rows = viewRows(entries, fits, type: type, enters: false) + nowRows("air-path", ["airport"])
        guard let view = add(MenuColumn(key: "air-view", title: "View", rows: rows)), let entry = entries.first(where: { $0.id == view.key }) else { return }
        let showWith = { (key: String, value: JSONValue) in MenuEnter.write([SettingWrite(["air", key], value)], show: .scene(entry.id)) }
        if entry.id == "air-area" {
            let saved = airArea
            var areaRows = [row("auto", "Auto", .apply, cur: saved == nil, note: "the busiest airport near here, the one the tower picks", enter: showWith("area", .null))]
            if let saved { areaRows.append(row("area:\(saved)", Self.areaLabel(saved), .apply, cur: true, note: "the place mapped now", enter: showWith("area", .string(saved)))) }
            areaRows += airRecent.filter { $0 != saved }.map { row("area:\($0)", Self.areaLabel($0), .apply, note: "chosen lately", enter: showWith("area", .string($0))) }
            areaRows.append(row("typed", "Airport, city or country…", .find, note: "type one (KSFO, SFO, San Francisco, Japan, FR), then Enter", enter: .field("air-area")))
            areaRows += nowRows("air-area", ["airport"])
            _ = add(MenuColumn(key: "air-area", title: "Area", rows: areaRows, text: "area", message: nowMessage("air-area", ["airport"]), isSetting: true))
        } else {
            let isSpotter = entry.id == "air-spotter"
            let here = place ?? PlaceFile.home
            let byArea = isSpotter ? areaAirport : nil
            let auto = byArea ?? air?.defaultTower(lat: here.lat, lon: here.lon)
            let saved = air?.airport(airTower)
            let near = air?.near(lat: here.lat, lon: here.lon) ?? []
            let airportRow = { (a: AirWorld.Airport, note: String) in
                self.row("tower:\(a.code)", a.label, .apply, cur: saved?.code == a.code, note: note, enter: showWith("tower", .string(a.code)))
            }
            var towerRows = [row("auto", auto.map { "Auto: \($0.iata.isEmpty ? $0.code : $0.iata)" } ?? "Auto", .apply, cur: airTower == nil,
                                 note: "\(byArea == nil ? "the busiest field near here" : "the area view's airport")\(auto.map { ", now \($0.name)" } ?? "")", enter: showWith("tower", .null))]
            towerRows += near.map { airportRow($0.airport, "\(Int($0.km.rounded())) km, \($0.airport.city)") }
            if let code = airTower, !near.contains(where: { $0.airport.code == saved?.code }) {
                if let saved { towerRows.append(airportRow(saved, saved.city)) } else {
                    towerRows.append(row("tower:\(code)", code, .apply, cur: true, note: air == nil ? "the airport chosen" : "not among the large and medium airports, so the views look over Auto's", enter: showWith("tower", .string(code))))
                }
            }
            towerRows.append(row("code", "Code…", .find, note: "type an airport's ICAO or IATA code (KJFK, LHR), then Enter", enter: .field("air-tower")))
            _ = add(MenuColumn(key: "air-tower", title: "Airport", rows: towerRows, text: "code", message: air == nil ? "No airport list in this build." : nil, isSetting: true))
        }
        // the flights, narrowed by the words typed (a callsign, an airline, an airport's code); Enter shows this view
        // with the one chosen
        let saved = airPlane
        let words = Self.words(typed["air-plane"] ?? "")
        let onShow = Self.isAirView(theme) ? theme : ""
        let sections = onShow == "air-area" ? ["screen"] : ["plane", "field", "near"]
        let isFollowing = ["air-path", "air-map", "air-cockpit"].contains(entry.id)
        let flights = nowRows(onShow, sections, skip: { item in item.label == saved || (!words.isEmpty && !Find.matches("\(item.label) \(item.find ?? "")", words)) }, as: entry.id)
        var planeRows = [row("auto", "Auto", .apply, cur: saved == nil, note: isFollowing ? "the most interesting flight near here, picked again when it lands or flies away" : "the most interesting plane round the field", enter: showWith("plane", .null))]
        if let saved { planeRows.append(row("plane:\(saved)", saved, .apply, cur: true, note: "the flight chosen now", enter: showWith("plane", .string(saved)))) }
        planeRows.append(row("callsign", "Callsign…", .find, note: "type one as the flight sends it (BAW117, UAL1, N123AB), or words to narrow the flights below", enter: .field("air-plane")))
        _ = add(MenuColumn(key: "air-plane", title: "Plane", rows: planeRows + flights, text: "callsign", message: nowMessage(onShow, sections)))
    }

    // MARK: Find My and Network

    /// Find My: its scene, Around you, and its settings in findmy (People shown or hidden, hidden or shown while the
    /// screen is shared, the person's own devices and AirTags, the View), then the people it shows now, each centring
    /// the map. Enter on a setting writes it and shows the scene.
    func findmyColumns(_ add: Add, _ entry: ThemeScene) {
        let own = object("findmy")
        let people = !((own["people"] as? String) == "off" || (own["people"] as? Bool) == false)
        let things = (own["things"] as? String) == "on" || (own["things"] as? Bool) == true
        let hide = (own["sharing"] as? String) != "show"
        let write = { (key: String, value: JSONValue) in MenuEnter.write([SettingWrite(["findmy", key], value)], show: .unlessOn(entry.id)) }
        let listed = now?.scene == entry.id && theme == entry.id ? now?.sections.first { $0.id == "view" }?.items : nil
        let views: [(id: String, label: String, note: String)] = (listed?.isEmpty == false)
            ? listed!.map { (String($0.id.dropFirst($0.id.hasPrefix("view:") ? 5 : 0)), $0.label, $0.note) }
            : [("nearby", "Nearby", ""), ("around", "Around you", ""), ("everyone", "Everyone", "")]
        let viewID = text(own["view"]) ?? "nearby"
        let sections = ["around", "people", "devices", "items"]
        let rows = [
            row(entry.id, entry.shortName, .apply, cur: theme == entry.id, note: entry.plainBlurb, holds: targetID == entry.id, enter: .apply(entry.id)),
            row("people", "People: \(people ? "Shown" : "Hidden")", .apply, note: "the people who share their location with you", enter: write("people", people ? .string("off") : .null)),
            row("sharing", "While sharing: \(hide ? "Hide" : "Show")", .apply, note: "while the screen is shared or recorded", enter: write("sharing", hide ? .string("show") : .null)),
            row("things", "Things: \(things ? "On" : "Off")", .apply, note: "your own devices and AirTags", enter: write("things", things ? .null : .string("on"))),
            row("view", "View: \(views.first { $0.id == viewID }?.label ?? viewID)", .branch, note: "where the map looks"),
            // the All of who the map shows: everyone, centred on no one
            row("everyone", "Everyone", .apply, cur: viewID == "everyone" && text(own["focus"]) == nil, note: "every person and thing on one map",
                enter: .write([SettingWrite(["findmy", "view"], .string("everyone")), SettingWrite(["findmy", "focus"], .null)], show: .unlessOn(entry.id))),
        ] + nowRows(entry.id, sections)
        guard let chosen = add(MenuColumn(key: "findmy", title: "Scene", rows: rows, message: nowMessage(entry.id, sections))), chosen.key == "view" else { return }
        var viewRows = views.map { v in
            row("view:\(v.id)", v.label, .value, cur: v.id == viewID, note: v.note,
                enter: .write(v.id == viewID ? [] : [SettingWrite(["findmy", "view"], v.id == "nearby" ? .null : .string(v.id))], show: .scene(entry.id)))
        }
        if !views.contains(where: { $0.id == viewID }) { viewRows.append(row("view:\(viewID)", viewID, .value, cur: true, note: "the view chosen", enter: .apply(entry.id))) }
        _ = add(MenuColumn(key: "findmy-views", title: "View", rows: viewRows))
    }

    static let netModes = [("off", "Off", "no request of its own: only the timings of the fetches the mod makes anyway"),
                           ("light", "Light", "a small download test at most every 10 minutes, only while the scene is on show"),
                           ("full", "Full", "as light, with an upload test too")]

    /// The Network scene and how it tests the line, net.test.
    func netColumns(_ add: Add, _ entry: ThemeScene) {
        let saved = value("net", "test") as? String ?? ""
        let mode = Self.netModes.contains { $0.0 == saved } ? saved : "light"
        let rows = [row(entry.id, entry.shortName, .apply, cur: theme == entry.id, note: entry.plainBlurb, holds: targetID == entry.id, enter: .apply(entry.id)),
                    row("tests", "Network tests: \(mode)", .branch, note: "how the scene measures your line")]
        guard let chosen = add(MenuColumn(key: "net", title: "Scene", rows: rows)), chosen.key == "tests" else { return }
        _ = add(MenuColumn(key: "net-tests", title: "Network tests", rows: Self.netModes.map { m in
            row(m.0, m.1, .value, cur: mode == m.0, note: m.2, enter: .write(m.0 == mode ? [] : [SettingWrite(["net", "test"], .string(m.0))], show: .scene(entry.id)))
        }))
    }

    /// The chess board scenes that play several games in one loop (the mod's hooks/boards.ts CHESS_PICKS).
    static let chessPicks: Set<String> = ["board-chess-classics", "board-chess-engines"]

    /// The game a chess board scene starts on, chess.<id>, a number from 1; nil for every game in turn.
    func chessChoice(_ id: String) -> Int? {
        let saved = value("chess", id)
        let n = number(saved) ?? (saved as? String).flatMap { Double($0.trimmingCharacters(in: .whitespaces)) }
        guard let n, n == n.rounded(), n >= 1, n <= 99 else { return nil }
        return Int(n)
    }

    /// A chess board scene's games, after its scene: every game in turn, from the first, or the game to start on,
    /// listed once the scene has been drawn (what it shows now); Enter writes chess.<id> and shows it.
    func chessColumn(_ add: Add, _ entry: ThemeScene) {
        let isTurn = chessChoice(entry.id) == nil
        let turn = row("chess-turn", "Every game in turn", .apply, cur: isTurn, note: "from the first, each once, then again",
                       enter: .write(isTurn ? [] : [SettingWrite(["chess", entry.id], .null)], show: .scene(entry.id)))
        _ = add(MenuColumn(key: "chess-\(entry.id)", title: "Game", rows: [turn] + nowRows(entry.id, ["game"]), message: nowMessage(entry.id, ["game"])))
    }

    /// The Deep Space Network's spacecraft, after its scene: every one in contact, or the one the drawing marks
    /// (dsn.follow), from what it shows now.
    func dsnColumn(_ add: Add, _ entry: ThemeScene) {
        let isAll = text(value("dsn", "follow")) == nil
        let all = row("craft-all", "All in contact", .apply, cur: isAll, note: "every spacecraft a dish talks to now",
                      enter: .write(isAll ? [] : [SettingWrite(["dsn", "follow"], .null)], show: .scene(entry.id)))
        _ = add(MenuColumn(key: "dsn-craft", title: "Spacecraft", rows: [all] + nowRows(entry.id, ["craft"]), message: nowMessage(entry.id, ["craft"])))
    }

    /// Lichess TV's channel (lichess.channel), the top-rated game by default; each row says whose game it features now
    /// while the scene is on show.
    func channelColumn(_ add: Add, _ id: String) {
        let saved = value("lichess", "channel") as? String
        let chosen = Self.lichessChannels.contains { $0.0 == saved } ? saved! : "best"
        let featured = now?.scene == id ? now?.sections.first { $0.id == "channel" }?.items ?? [] : []
        _ = add(MenuColumn(key: "channel", title: "Channel", rows: Self.lichessChannels.map { k, name in
            row(k, name, .value, cur: chosen == k, note: featured.first { $0.id == "channel:\(k)" }?.note ?? (k == "best" ? "the top-rated game on Lichess now, of any channel" : "Lichess TV's \(name.lowercased()) game"),
                enter: .write(chosen == k ? [] : [SettingWrite(["lichess", "channel"], k == "best" ? .null : .string(k))], show: .scene(id)))
        }))
    }

    // MARK: moving

    /// Every column's highlight on a scene's place, and nothing written: how every menu opens.
    public func placeOn(_ id: String) {
        sel = [:]
        target = catalog.sceneOf(id)
        defer { target = nil }
        var cols = columns(), index = 0
        while index < cols.count {
            let c = cols[index]
            guard let r = c.rows.first(where: \.holds) ?? c.rows.first(where: \.cur) else { break }
            sel[c.key] = r.key
            cols = columns()
            index += 1
        }
    }

    /// Choose the row labelled `label` in the column at `index`, as an arrow key landing on it does: the highlight
    /// moves there, and a filter row (Show, Type, Busy) is written. False when the column or the row is not there.
    @discardableResult
    public func land(column index: Int, label: String) -> Bool {
        let cols = columns()
        guard index < cols.count, let r = cols[index].rows.first(where: { $0.label == label }) else { return false }
        land(cols[index], r)
        return true
    }

    func land(_ c: MenuColumn, _ r: MenuRow) {
        if sel[c.key] != r.key {
            sel[c.key] = r.key
            perform(r.set)
        }
    }

    /// A press or a click: the row is chosen there, and in the last column applied.
    @discardableResult
    public func press(column index: Int, label: String) -> Bool {
        let cols = columns()
        guard index < cols.count, let r = cols[index].rows.first(where: { $0.label == label }) else { return false }
        land(cols[index], r)
        let after = columns()
        if after.last?.key == cols[index].key, let row = after.last?.rows.first(where: { $0.key == r.key }) { run(row) }
        return true
    }

    /// Enter: the last column's chosen row.
    public func enterLast() {
        guard let last = columns().last, !last.rows.isEmpty else { return }
        run(last.rows[highlight(last)])
    }

    /// Enter with the column at `index` focused: its chosen row when it is a setting column, else the last column's.
    public func enter(column index: Int) {
        let cols = columns()
        if index < cols.count, cols[index].isSetting, !cols[index].rows.isEmpty { run(cols[index].rows[highlight(cols[index])]) } else { enterLast() }
    }

    /// What Enter on a row does: its own act, or for Random one of its choices.
    public func run(_ row: MenuRow) {
        if let e = row.enter { enter(e) } else if row.kind == .random, let e = row.pool.randomElement() { enter(e) }
    }

    /// Words typed into the field of the column at `index`.
    public func type(column index: Int, text: String) {
        let cols = columns()
        guard index < cols.count else { return }
        type(cols[index], text)
    }

    /// Words typed into the field of the column keyed `key`, when it is on screen.
    public func type(column key: String, text: String) {
        if let c = columns().first(where: { $0.key == key }) { type(c, text) } else { typed[key] = text.isEmpty ? nil : text }
    }

    /// The words are kept; a search's words put the highlight on its Search row, as they do in the other menus, and a
    /// filter's start its list over.
    func type(_ c: MenuColumn, _ text: String) {
        typed[c.key] = text.isEmpty ? nil : text
        if c.text == "search" {
            if !text.isEmpty { sel[c.key] = "search" } else if sel[c.key] == "search" { sel.removeValue(forKey: c.key) }
        }
        if c.text == "filter" { sel.removeValue(forKey: c.key) }
    }

    /// Every column's highlight on a scene's place, then on the rows the window's clicks chose there (`picks`, by
    /// column key), in column order; nothing is written. The window's detail is this place.
    public func place(_ id: String, picks: [String: String]) {
        placeOn(id)
        guard !picks.isEmpty else { return }
        var cols = columns(), index = 0
        while index < cols.count {
            let c = cols[index]
            if let key = picks[c.key], sel[c.key] != key, c.rows.contains(where: { $0.key == key }) {
                sel[c.key] = key
                cols = columns()
            }
            index += 1
        }
    }

    /// A click on a row in the window is Enter on it: the row is chosen there, then Enter does what it does in the
    /// other menus (the last column's row, or a setting column's own). A row that opens a column or a field only
    /// opens it, and Random is a one-off pick that leaves the column as it was. False when the column or the row is
    /// not on screen.
    @discardableResult
    public func click(column key: String, row rowKey: String) -> Bool {
        let cols = columns()
        guard let index = cols.firstIndex(where: { $0.key == key }), let r = cols[index].rows.first(where: { $0.key == rowKey }) else { return false }
        if r.kind == .random {
            run(r)
            return true
        }
        land(cols[index], r)
        if r.kind == .branch || r.kind == .find { return true }
        enter(column: index)
        return true
    }

    /// Enter in a column's field: words that leave rows choose the first of them (Enter again applies it); a callsign,
    /// an airport's code or a place typed is written and its view shown.
    public func submit(column key: String) {
        notice = nil
        let words = (typed[key] ?? "").trimmingCharacters(in: .whitespaces)
        guard !words.isEmpty, let c = columns().first(where: { $0.key == key }) else { return }
        let narrowed = c.rows.filter { $0.isNow || ($0.enter.map { if case .place = $0 { return true } else { return false } } ?? false) && $0.key != "here" && $0.key != "saved" }
        switch c.text {
        case "search":
            // the Markets column looks the words up
            sel[key] = "search"
        case "filter":
            // one team left: it is chosen, as a click on it would
            let teams = c.rows.filter { $0.key.hasPrefix("team:") }
            if teams.count == 1 {
                typed[key] = nil
                _ = click(column: key, row: teams[0].key)
            } else {
                notice = teams.isEmpty ? "No team matches \"\(words)\"." : "\(teams.count) teams match \"\(words)\"; choose one."
            }
        case "callsign":
            let callsign = words.uppercased().replacingOccurrences(of: " ", with: "")
            if let first = narrowed.first, !narrowed.contains(where: { $0.label == callsign }) {
                sel[key] = first.key
                notice = "\(narrowed.count) flight\(narrowed.count == 1 ? "" : "s") match \"\(words)\"; Enter follows the one chosen."
                return
            }
            guard callsign.range(of: "^[A-Z0-9]{2,8}$", options: .regularExpression) != nil else {
                notice = "\"\(words)\" is not a callsign: two to eight letters and digits, as the flight sends it (BAW117, UAL1, N123AB)."
                return
            }
            typed[key] = nil
            enter(.write([SettingWrite(["air", "plane"], .string(callsign))], show: .scene(sel["air-view"] ?? theme)))
        case "code":
            guard let airport = air?.airport(words) else {
                notice = "No airport \"\(words.uppercased())\" among the large and medium airports. Use its ICAO code (KJFK, EGLL) or IATA code (JFK, LHR)."
                return
            }
            typed[key] = nil
            enter(.write([SettingWrite(["air", "tower"], .string(airport.code))], show: .scene(sel["air-view"] == "air-spotter" ? "air-spotter" : "air-tower")))
        case "area":
            // what was typed is written as it is: the area view finds it as /themes area does
            typed[key] = nil
            let recent = [words] + airRecent.filter { $0 != words }
            enter(.write([SettingWrite(["air", "area"], .string(words)), SettingWrite(["air", "recent"], .array(recent.prefix(6).map { .string($0) }))], show: .scene("air-area")))
        default:
            guard let first = narrowed.first else {
                notice = "Nothing listed matches \"\(words)\"."
                return
            }
            sel[key] = first.key
            notice = "\(narrowed.count) match \"\(words)\"; Enter chooses the one highlighted."
        }
    }

    // MARK: writing

    func save(_ keys: [String], _ value: Any?) {
        do {
            if let write { saved = try write(keys, value) } else { SettingsFile.set(&saved, keys[...], value) }
        } catch {
            SettingsFile.set(&saved, keys[...], value)
            failure = "Not saved: \(error.localizedDescription)"
        }
        view = MenuView(settings: saved, types: catalog.types)
    }

    /// Replace the settings as read from the file again (another menu wrote it).
    public func reload(settings: [String: Any], theme: String) {
        saved = settings
        self.theme = theme
        view = MenuView(settings: settings, types: catalog.types)
    }

    /// The choices, each written as it is made.
    public func perform(_ action: MenuAction) {
        switch action {
        case .show(let sh):
            for k in ["type"] { sel.removeValue(forKey: k) }
            save(["show"], sh.isEmpty ? nil : sh)
            save(["type"], "")
            save(["busy"], 0)
        case .type(let ty, _):
            // a dimmed type lists its scenes as under All; the look is written only when one of them is applied
            save(["type"], ty)
            save(["busy"], 0)
        case .look(let l):
            save(["look"], l)
        case .lookAll:
            save(["look"], "all")
        case .busy(let b):
            save(["busy"], b)
        case .live(let sport, let team):
            save(["live", sport], team)
        case .length(let v):
            save(["sports", "length"], v)
        case .callouts(let on):
            save(["callouts"], on)
        case .strip(let l, let r):
            save(["strip"], ["left": l, "right": r])
        case .turn(let turn):
            save(["kalshi", "turn"], turn.json)
            for k in ["event", "market"] where value("kalshi", k) != nil { save(["kalshi", k], nil) }
        case .format(let f):
            save(["kalshi", "format"], f)
        case .shuffleEvery(let m):
            save(["shuffle", "every"], m)
            if value("shuffle", "busy") != nil { save(["shuffle", "busy"], nil) }
        case .shuffleWithin(let w):
            save(["shuffle", "within"], w)
            if value("shuffle", "busy") != nil { save(["shuffle", "busy"], nil) }
        case .write(let writes):
            for w in writes { save(w.keys, w.value.any) }
        case .nothing:
            break
        }
    }

    public func enter(_ e: MenuEnter) {
        switch e {
        case .apply(let id):
            apply(id)
        case .drawing(let id):
            let drawings = catalog.scene(id).flatMap { $0.hasOptions ? drawingsOf($0).map(\.t).filter { Self.fits($0, view.look) } : nil } ?? []
            apply(drawings.randomElement()?.id ?? id)
        case .simulate(let sport):
            if followed(sport) != nil { save(["live", sport], nil) }
            apply(sport)
        case .follow(let sport, let team):
            if followed(sport) != team { save(["live", sport], team) }
            apply(sport)
        case .turnShuffle(let theme, let busy):
            let every = shuffleMinutes > 0 ? shuffleMinutes : 15
            save(["type"], theme)
            save(["shuffle", "every"], every)
            save(["shuffle", "within"], "type")
            save(["shuffle", "busy"], busy != 0 ? busy : nil)
        case .sport(let s):
            if let id = sportScene(s) { apply(id) }
        case .write(let writes, let show):
            for w in writes { save(w.keys, w.value.any) }
            switch show {
            case .none: break
            case .scene(let id): apply(id)
            case .sport(let s): if Self.sportOf(theme) != s, let id = sportScene(s) { apply(id) }
            case .unlessOn(let id): if theme != id { apply(id) }
            }
        case .place(let p):
            do {
                try writePlace?(p)
                place = p
                typed["place-at"] = nil
            } catch {
                failure = "Not saved: \(error.localizedDescription)"
            }
        case .field:
            break
        }
    }

    /// Switch every open chat to a scene, or "off".
    /// A scene the look hides (a dimmed row) sets the look to All, where it is listed, as the menus' Enter does; every
    /// scene applied or shown comes through here.
    public func apply(_ id: String) {
        if let t = catalog.drawing(id), !t.isOff, !Self.fits(t, view.look) { save(["look"], "all") }
        do {
            try choose?(id)
            theme = id
        } catch {
            failure = "Not applied: \(error.localizedDescription)"
        }
    }

    /// g: the sport on show between its simulated game and the real one, as the mod's /themes game does alone: the
    /// simulated game goes to its home team's real game if that is a real team, else its away team's; a followed game
    /// or the replay goes back to the simulated game. False when there is nothing to flip.
    @discardableResult
    public func flip() -> Bool {
        guard let sport = Self.sportOf(theme), catalog.scene(theme) != nil else { return false }
        let isReplay = Self.isReplayID(theme)
        for k in sel.keys where k.hasPrefix("game:") { sel.removeValue(forKey: k) }
        if isReplay || followed(sport) != nil {
            enter(.simulate(sport: sport))
            return true
        }
        guard let team = savedTeams(sport).first else { return false }
        enter(.follow(sport: sport, team: team))
        return true
    }

    // MARK: words

    static func numeral(_ v: Double) -> String { v == v.rounded() ? String(Int(v)) : String(v) }

    static func everyName(_ m: Int) -> String {
        if m == 0 { return "Off" }
        if m < 60 { return "\(m) minutes" }
        return "\(m / 60) \(m == 60 ? "hour" : "hours")"
    }
}
