import Foundation

/// What the browse window lists for the settings in force: its sidebar is the Show and Type columns, the columns that
/// narrow a type's scenes (Style, Players, Sport, Busy) sit above the grid as chips, and the grid is the scenes those
/// columns leave.
public struct BrowseList: Equatable, Sendable {
    public var showRows: [MenuRow]
    /// Show's Random (a one-off scene of the kind at the look) and Off.
    public var showActs: [MenuRow]
    public var typeRows: [MenuRow]
    /// The columns between Type and the scenes that narrow the grid, as the menus list them at this type, each with
    /// its All row first.
    public var filters: [BrowseFilter]
    /// Beside the grid: the scene column's "All, in turn", and Random, a one-off among the scenes the grid shows (the
    /// scene column's, else the last narrowing column's).
    public var sceneActs: [MenuRow]
    /// The scenes that show at the look.
    public var scenes: [ThemeScene]
    /// The type's scenes the look hides, drawn dimmed after the rest: inside a type the look drops nothing, and a click
    /// on one shows it and sets the look to All.
    public var hidden: [ThemeScene]
    /// Every filter in force and the count it leaves.
    public var line: String

    /// All styles and each style, when the type's scenes come in two or more; nil otherwise, as in the menus.
    public var styleRows: [MenuRow]? { filters.first { $0.key.hasPrefix("style:") }?.rows.filter { $0.kind != .random } }
    /// The style that narrows the grid, "" for every style.
    public var style: String { filters.first { $0.key.hasPrefix("style:") }.map { $0.chosen == "all" ? "" : $0.chosen } ?? "" }
    /// Any and each level, when the type has scenes at two or more levels; nil otherwise, as in the menus.
    public var busyRows: [MenuRow]? { filters.first { $0.key.hasPrefix("busy:") }?.rows.filter { $0.kind == .value } }
    /// The level that narrows the grid: a saved level the type has no scene at is never applied.
    public var busy: Int { filters.first { $0.key.hasPrefix("busy:") }.flatMap { Int($0.chosen) } ?? 0 }
}

/// One column that narrows the grid, drawn as chips: its rows and the one chosen.
public struct BrowseFilter: Equatable, Sendable, Identifiable {
    public var key: String
    public var title: String
    public var rows: [MenuRow]
    public var chosen: String
    public var id: String { key }
}

/// One of a scene's own columns, as the window's detail pane shows it: a pop-up of one column's values, a button
/// that writes one setting, or a list (what the scene shows now, a long column, one that opens others, one with a
/// field). A click on a row is Enter on it (ThemeMenu.click).
public struct DetailControl: Equatable, Sendable, Identifiable {
    public enum Style: Equatable, Sendable { case choice, action, list }
    /// The menu column's key: the one whose field the words go to, and whose rows these are.
    public var key: String
    public var title: String
    public var style: Style
    public var rows: [MenuRow]
    public var selected: String?
    /// The row whose column is open below, when it is one that opens another.
    public var open: String?
    /// What its field takes, when it has one.
    public var text: String?
    public var message: String?
    public var id: String { "\(key)|\(title)" }

    public init(key: String, title: String, style: Style, rows: [MenuRow], selected: String? = nil, open: String? = nil, text: String? = nil, message: String? = nil) {
        self.key = key
        self.title = title
        self.style = style
        self.rows = rows
        self.selected = selected
        self.open = open
        self.text = text
        self.message = message
    }
}

extension ThemeMenu {
    /// The columns that narrow the scenes rather than set anything: a type's Style and Busy, the sports' Sport (a
    /// scene's options, Grandmasters' among them, set something: they are its own columns). The window draws them above the grid; landing on one writes only what landing
    /// writes in the menus (Busy, and the look for a dimmed sport).
    public static func narrows(_ key: String) -> Bool {
        key == "sport" || key.hasPrefix("style:") || key.hasPrefix("busy:")
    }

    /// Whether a scene is among those a narrowing column's row leaves.
    static func narrowed(_ t: ThemeScene, column: String, row: String) -> Bool {
        if column.hasPrefix("busy:") { return row == "0" || t.busy.map(String.init) == row }
        if row == "all" { return true }
        if column.hasPrefix("style:") { return t.style == row }
        if column == "sport" { return sportOf(t.id) == row }
        return true
    }

    /// The window's lists. `filters` holds the chip the window chose in each narrowing column, by its key; one it has
    /// not chosen starts on All, and Busy on the level saved.
    public func browse(query: String = "", filters chosen: [String: String] = [:]) -> BrowseList {
        let kept = sel
        defer { sel = kept }
        sel = ["show": view.show.isEmpty ? "all" : view.show, "type": view.type]
        var cols = columns()
        let show = cols.first { $0.key == "show" }
        let showRows = show?.rows.filter { $0.kind == .value } ?? []
        let showActs = show?.rows.filter { $0.kind == .random || $0.key == "off" } ?? []
        let typeRows = cols.first { $0.key == "type" }?.rows.filter { $0.kind == .value } ?? []
        let typeRow = typeRows.first { $0.key == view.type }
        let look = typeRow?.dim == true ? "all" : view.look
        let every = catalog.choices.filter { !$0.isOff && (view.type.isEmpty || $0.theme == view.type) && Self.hasShow($0, view.show) }
        var scenes = every.filter { Self.fits($0, look) }
        var hidden = every.filter { !Self.fits($0, look) }
        var filters: [BrowseFilter] = []
        var index = 2
        while index < cols.count, Self.narrows(cols[index].key) {
            let c = cols[index]
            let busy = c.key.hasPrefix("busy:")
            if let pick = chosen[c.key] ?? (busy ? nil : "all"), c.rows.contains(where: { $0.key == pick && $0.kind != .random }) {
                sel[c.key] = pick
                cols = columns()
            }
            let row = cols[index].rows[highlight(cols[index])]
            filters.append(BrowseFilter(key: c.key, title: c.title, rows: cols[index].rows.filter { $0.kind != .find && $0.kind != .random }, chosen: row.key))
            scenes = scenes.filter { Self.narrowed($0, column: c.key, row: row.key) }
            hidden = hidden.filter { Self.narrowed($0, column: c.key, row: row.key) }
            index += 1
        }
        let sceneColumn = index < cols.count ? cols[index] : nil
        // a column's Random over scenes (not an option's values, whose ids may be a scene's too)
        let sceneRandom = { (c: MenuColumn) in
            c.rows.first { r in r.kind == .random && !r.pool.isEmpty && r.pool.allSatisfy { if case .drawing = $0 { return true } else { return false } } }
        }
        // a scene column's "All, in turn" or a View column's (an option's All, in turn is the scene's own setting)
        var sceneActs = sceneColumn?.rows.filter { ($0.key == "turn" && sceneColumn?.key.hasPrefix("scene:") == true) || $0.key == "view-turn" } ?? []
        if let random = sceneColumn.flatMap(sceneRandom) ?? (sceneColumn == nil && index > 2 ? sceneRandom(cols[index - 1]) : nil) {
            sceneActs.append(random)
        }
        let total = catalog.scenes.count
        let words = Find.words(query)
        if !words.isEmpty {
            let found = find(words)
            return BrowseList(showRows: showRows, showActs: showActs, typeRows: typeRows, filters: filters, sceneActs: [], scenes: found, hidden: [],
                              line: "Find \"\(words.joined(separator: " "))\" · Look \(Self.lookNames[view.look]!) · \(found.count) of \(total) scenes")
        }
        var parts = ["Look \(Self.lookNames[view.look]!)", "Show \(Self.showNames[view.show]!)"]
        if !view.type.isEmpty { parts.append(view.type) }
        for f in filters where f.chosen != "all" && f.chosen != "0" {
            let label = f.rows.first { $0.key == f.chosen }?.label ?? f.chosen
            parts.append(f.key.hasPrefix("busy:") ? "Busy \(label)" : label)
        }
        parts.append("\(scenes.count) of \(total) scenes")
        return BrowseList(showRows: showRows, showActs: showActs, typeRows: typeRows, filters: filters, sceneActs: sceneActs, scenes: scenes, hidden: hidden,
                          line: parts.joined(separator: " · "))
    }

    /// One of Show's settings columns ("look", "holidays", "place", "shuffle"), as the menus open it.
    public func settingsColumn(_ key: String) -> MenuColumn? { settingsColumns(key).first }

    /// Every column one of Show's settings rows opens, with the window's own choices in them (`picks`, by column key).
    public func settingsColumns(_ key: String, picks: [String: String] = [:]) -> [MenuColumn] {
        let kept = sel
        defer { sel = kept }
        sel = ["show": key].merging(picks) { a, _ in a }
        return Array(columns().dropFirst())
    }

    /// A click on a row of one of Show's settings columns: Enter on it, as in the menus (Shuffle's Every waits for
    /// its From, whose row in force, else the first, is written with it).
    public func clickSetting(_ key: String, picks: [String: String] = [:], column: String, row: String) {
        let kept = sel
        defer { sel = kept }
        sel = ["show": key].merging(picks) { a, _ in a }
        click(column: column, row: row)
    }

    /// A scene's own columns, as the menus list them on its place and the window's clicks have moved them (`picks`):
    /// the rows of the column that holds it that set something (a toggle, or a row that opens values), what it shows
    /// now, and every column after it, the narrowing ones aside (the window has them above the grid). A sport's scene
    /// is held by its Sport row; a scene no column holds (Kalshi's markets) owns every column after Type.
    public func controls(for id: String, picks: [String: String] = [:]) -> [DetailControl] {
        guard catalog.scene(id) != nil else { return [] }
        let kept = sel
        defer { sel = kept }
        place(id, picks: picks)
        let cols = columns()
        let holder = Self.sportOf(id) ?? id
        let anchor = cols.indices.dropFirst(2).last { cols[$0].rows.contains { $0.key == holder } } ?? 1
        var out: [DetailControl] = []
        if anchor >= 2 && !Self.narrows(cols[anchor].key) {
            let a = cols[anchor]
            let held = a.rows[highlight(a)].key
            let isScene = { (r: MenuRow) in self.catalog.scene(r.key) != nil }
            for r in a.rows where r.key != id && r.kind != .random && r.kind != .find && !r.isNow && !isScene(r) {
                if r.kind == .branch {
                    sel[a.key] = r.key
                    if let opened = columns().first(where: { c in !cols.prefix(anchor + 1).contains { $0.key == c.key } }) {
                        let title = r.label.components(separatedBy: ": ").first ?? opened.title
                        out.append(DetailControl(key: opened.key, title: title, style: .choice, rows: opened.rows.filter { $0.enter != nil }, selected: opened.current?.key, message: opened.message))
                    }
                    sel[a.key] = held
                } else if let e = r.enter {
                    if case .turnShuffle = e { continue }
                    out.append(DetailControl(key: a.key, title: r.label, style: .action, rows: [r]))
                }
            }
            let shown = a.rows.filter(\.isNow)
            if !shown.isEmpty || a.text != nil {
                out.append(DetailControl(key: a.key, title: "On screen now", style: .list, rows: shown, selected: shown.first { $0.cur }?.key, text: a.text, message: a.message))
            }
        }
        for c in cols.dropFirst(anchor + 1) where !Self.narrows(c.key) {
            let rows = c.rows.filter { $0.kind != .find }
            let lit = rows.isEmpty ? nil : c.rows[highlight(c)]
            let isList = c.text != nil || rows.count > 14 || rows.isEmpty || rows.contains { $0.isNow || $0.kind == .branch }
            out.append(DetailControl(key: c.key, title: c.title, style: isList ? .list : .choice, rows: rows, selected: c.current?.key,
                                     open: lit?.kind == .branch ? lit?.key : nil, text: c.text, message: c.message))
        }
        return out
    }

    /// Find, as both menus do it: every scene at the look whose words begin with each word typed (its type, name,
    /// blurb, kinds and game, its busy band and its looks), and a sport whose saved team matches.
    public func find(_ words: [String]) -> [ThemeScene] {
        var out: [ThemeScene] = []
        let teamLook = view.look == "system" ? "all" : view.look
        for sport in ["football", "soccer", "basketball", "baseball"] {
            guard let sim = catalog.scene(sport), Self.lists(sim, look: teamLook, show: "", type: "", busy: 0) else { continue }
            for team in savedTeams(sport) where Find.matches("\(team) follow live home away team \(Self.sportNames[sport]!)", words) && !out.contains(sim) {
                out.append(sim)
            }
        }
        for t in listed(look: view.look) where Find.matches(Find.text(of: t), words) && !out.contains(t) { out.append(t) }
        return out
    }

    /// A sport's Game column: Simulated, Follow each saved team, Replay, then its settings (Home, Away, Length,
    /// Callouts, Strip width), for the look and kind given.
    public func gameColumn(sport: String, look: String, show: String) -> MenuColumn? {
        var cols: [MenuColumn] = []
        gameColumns({ cols.append($0); return nil }, sport: sport, look: look, show: show)
        return cols.first
    }

    /// Next scene: the one after the scene on show among those the menus list at the look, kind and type saved,
    /// round again at the end.
    public func nextScene() -> String {
        let list = listed(look: view.look, show: view.show, type: view.type)
        if let i = list.firstIndex(where: { $0.id == onShowScene }) {
            if list.count > 1 { return list[(i + 1) % list.count].id }
        } else if let first = list.first {
            return first.id
        }
        // the list holds only the scene on show: step through everything at the look
        let pool = listed(look: view.look)
        guard !pool.isEmpty else { return catalog.defaultID }
        if let i = pool.firstIndex(where: { $0.id == onShowScene }) { return pool[(i + 1) % pool.count].id }
        return pool[0].id
    }
}

public enum Find {
    public static func words(_ text: String) -> [String] {
        text.lowercased().components(separatedBy: CharacterSet.alphanumerics.inverted).filter { !$0.isEmpty }
    }

    public static func band(_ busy: Int) -> String { busy <= 2 ? "calm" : busy == 3 ? "lively" : "busy" }

    public static func text(of t: ThemeScene) -> String {
        "\(t.find ?? t.name.lowercased()) \(band(t.busy ?? 0)) \(t.looksOrBoth.joined(separator: " "))"
    }

    public static func matches(_ text: String, _ words: [String]) -> Bool {
        let own = Self.words(text)
        return words.allSatisfy { w in own.contains { $0.hasPrefix(w) } }
    }
}

/// One item of the menu-bar extra's menu.
public struct BarItem: Identifiable, Equatable, Sendable {
    public enum Command: Equatable, Sendable {
        case enter(MenuEnter)
        case set(MenuAction)
        case next
        case off
        case browse
        /// Put the text on the clipboard (the install command, when there is no mod).
        case copy(String)
    }

    public var id: String
    public var title: String
    public var checked = false
    public var command: Command?
    public var children: [BarItem] = []
    public var isSeparator: Bool { id.hasPrefix("---") }

    public init(id: String, title: String, checked: Bool = false, command: Command? = nil, children: [BarItem] = []) {
        self.id = id
        self.title = title
        self.checked = checked
        self.command = command
        self.children = children
    }

    static func separator(_ n: Int) -> BarItem { BarItem(id: "---\(n)", title: "") }

    /// The menu with no mod: one line, and the install command, which a click copies.
    public static let missing = [
        BarItem(id: "header", title: ModInstall.missing),
        BarItem(id: "install", title: ModInstall.command, command: .copy(ModInstall.command)),
    ]
}

extension ThemeMenu {
    /// The menu bar's own title: the scene on show, and the team it follows.
    public var barTitle: String {
        guard let t = catalog.drawing(theme), !t.isOff else { return "Off" }
        if let sport = Self.sportOf(theme), sport == theme, let team = followed(sport) { return "\(t.shortName) · \(team)" }
        return t.shortName
    }

    /// The first line of the menu: the scene on show and what it is doing.
    public var barHeader: String {
        guard let t = catalog.drawing(theme), !t.isOff else { return "Themes off" }
        if let sport = Self.sportOf(theme), sport == theme {
            return "\(t.shortName) · \(followed(sport).map { "Following \($0)" } ?? "Simulated")"
        }
        if theme == "kalshi" { return "\(t.name) · \(kalshiNow.label)" }
        return t.name
    }

    /// The menu-bar extra: the scene on show; a sports scene's games or Kalshi's markets; then Next scene, Off and
    /// Browse themes….
    public func barItems() -> [BarItem] {
        var items = [BarItem(id: "header", title: barHeader)]
        if let sport = Self.sportOf(theme), let game = gameColumn(sport: sport, look: "all", show: "") {
            items.append(.separator(1))
            for r in game.rows where r.isGame {
                if let enter = r.enter { items.append(BarItem(id: "game:\(r.key)", title: r.label, checked: r.cur, command: .enter(enter))) }
            }
        } else if theme == "kalshi" {
            items.append(.separator(1))
            let rows = kalshiMarketRows()
            for r in rows where r.key == "all" || r.key == "games" {
                if let e = r.enter { items.append(BarItem(id: "market:\(r.key)", title: r.label, checked: r.cur, command: .enter(e))) }
            }
            let categories = rows.filter { $0.key.hasPrefix("cat:") }
            let category = categories.first { $0.cur }
            items.append(BarItem(id: "market:category", title: category.map { "Category: \($0.label)" } ?? "Category", checked: category != nil,
                                 children: categories.compactMap { r in r.enter.map { BarItem(id: "market:\(r.key)", title: r.label, checked: r.cur, command: .enter($0)) } }))
            for r in rows where (r.key == "query" || r.key == "pinned") && r.cur {
                items.append(BarItem(id: "market:\(r.key)", title: r.label, checked: true))
            }
        }
        items.append(.separator(2))
        items.append(BarItem(id: "next", title: "Next scene", command: .next))
        items.append(BarItem(id: "off", title: "Off", checked: theme == "off", command: .off))
        items.append(BarItem(id: "browse", title: "Browse themes…", command: .browse))
        return items
    }

    /// Carry out a menu-bar command (not Browse or Copy, which the app does).
    public func run(_ command: BarItem.Command) {
        switch command {
        case .enter(let e): enter(e)
        case .set(let a): perform(a)
        case .next: apply(nextScene())
        case .off: apply("off")
        case .browse, .copy: break
        }
    }
}
