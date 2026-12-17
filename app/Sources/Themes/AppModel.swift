import AppKit
import Observation
import QuartzCore
import ThemesKit

/// What the window shows for the scene chosen in the grid: the scene, and its own columns as the menus list them on
/// its place (ThemeMenu.controls): a sport's Game column and the team chain behind Home and Away, Kalshi's Market,
/// Markets and Format, a view's settings and what the scene shows now.
struct Detail: Equatable {
    var scene: ThemeScene
    /// What it draws now: a scene with options, the form its values name.
    var drawing: ThemeScene
    var isOnShow: Bool
    var controls: [DetailControl] = []
}

/// Show's settings, as the sidebar shows them: the holidays, the shuffle, and the place with the cities a name typed
/// begins.
struct SettingsState: Equatable {
    var holidays = false
    var place = "not set"
    var isHere = false
    var placeRows: [MenuRow] = []
    var placeMessage: String?
    var placeTyped = ""
    /// What macOS says about the location, when the place is the current location.
    var location: String?
    /// Shuffle's columns: Every, then From while it is on.
    var shuffle: [MenuColumn] = []
}

/// Everything the window draws, as plain values.
struct BrowseState: Equatable {
    var list: BrowseList
    var lookRows: [MenuRow]
    var look: String
    var show: String
    var type: String
    /// The scene on show (a form's own scene).
    var theme: String
    /// What each card of a scene with options previews, by its id.
    var drawings: [String: ThemeScene] = [:]
    var query: String
    var selected: String?
    var detail: Detail?
    var failure: String?
    /// What the last Enter in a field said.
    var notice: String?
    /// The sports strip as set, for previews.
    var strip: Edges?
    var settings = SettingsState()
    /// The words typed in each column's field, by column key.
    var typed: [String: String] = [:]
}

extension ThemeMenu {
    /// The window's state for the settings in force, the search words, the scene chosen in the grid, the chips chosen
    /// above it (`filters`) and the rows clicked in its detail (`picks`).
    func browseState(query: String, selected: String?, picks: [String: String] = [:], filters: [String: String] = [:]) -> BrowseState {
        let list = browse(query: query, filters: filters)
        let lookRows = settingsColumn("look")?.rows ?? []
        let pick = selected.flatMap { id in (list.scenes + list.hidden).first { $0.id == id } } ?? list.scenes.first { $0.id == onShowScene } ?? list.scenes.first
        let placeColumn = settingsColumn("place")
        let settings = SettingsState(holidays: holidaysOn, place: PlaceFile.words(place), isHere: place?.isHere == true,
                                     placeRows: placeColumn?.rows.filter { $0.key.hasPrefix("city:") || $0.key == "typed" } ?? [],
                                     placeMessage: (typed["place-at"] ?? "").isEmpty ? nil : placeColumn?.message, placeTyped: typed["place-at"] ?? "",
                                     shuffle: settingsColumns("shuffle"))
        // what each card with options previews: the drawing its values name now
        let drawings = Dictionary((list.scenes + list.hidden).filter(\.hasOptions).map { ($0.id, preview(of: $0)) }) { a, _ in a }
        return BrowseState(list: list, lookRows: lookRows, look: view.look, show: view.show, type: view.type, theme: onShowScene, drawings: drawings, query: query,
                           selected: pick?.id, detail: pick.map { detail(for: $0, picks: pick?.id == selected ? picks : [:]) }, failure: failure, notice: notice,
                           strip: Edges(left: strip.left, right: strip.right), settings: settings, typed: typed)
    }

    func detail(for scene: ThemeScene, picks: [String: String]) -> Detail {
        Detail(scene: scene, drawing: preview(of: scene), isOnShow: onShowScene == scene.id, controls: controls(for: scene.id, picks: picks))
    }
}

@MainActor @Observable
final class AppModel {
    /// Looked for again every few seconds, so a mod installed, updated, or removed while the app runs is followed.
    private(set) var folders: Folders
    private(set) var catalog: Catalog?
    private(set) var loadError: String?
    private(set) var state: BrowseState?
    private(set) var barTitle = "Themes"
    private(set) var barItems: [BarItem] = []
    var query = "" { didSet { refresh() } }
    private(set) var selected: String?
    private(set) var hovered: String?
    /// The rows clicked in the detail's columns, by column key, for the scene selected: which branch is open (Home ›,
    /// a conference, Search) and which row the next column follows.
    @ObservationIgnored private var picks: [String: String] = [:]
    /// The chips chosen above the grid, by column key (Style, Players, Sport); Busy is the saved level.
    @ObservationIgnored private var filters: [String: String] = [:]
    @ObservationIgnored private var menu: ThemeMenu?
    @ObservationIgnored private var stamps: [Date?] = []
    @ObservationIgnored private var catalogStamp: Date?
    @ObservationIgnored private var timer: Timer?
    @ObservationIgnored private var hoverTask: Task<Void, Never>?
    /// The card the pointer is over, as the cards last said; it plays once the pointer and the grid have rested.
    @ObservationIgnored private var pointer: String?
    @ObservationIgnored private var isScrolling = false
    @ObservationIgnored private var scrolledAt: CFTimeInterval = 0
    @ObservationIgnored let stills: StillStore
    @ObservationIgnored var openBrowse: () -> Void = {}
    /// The mod's airports and offline places, for the tower and the Place and Area columns, read with the catalog.
    @ObservationIgnored private var air: AirWorld?
    @ObservationIgnored private var places: Places?
    @ObservationIgnored private let wheel = WheelGuard()
    @ObservationIgnored private var ticks = 0
    /// The slot of the shuffle's pace the cards last previewed: All, in turn moves to the next drawing at each one.
    @ObservationIgnored private var slot = 0
    @ObservationIgnored private var looking = false

    init(folders: Folders = .fromEnvironment()) {
        self.folders = folders
        self.stills = StillStore(folders: folders)
        load()
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            MainActor.assumeIsolated { self?.poll() }
        }
        // Find My, read only while the mod's Find My scene asks (FindMyReader)
        FindMyReader.shared.start(folders: folders)
        // the current location, kept while .themes-location says "here" (the person chose it in a menu)
        LocationKeeper.shared.start(folders: folders) { [weak self] in self?.reload() }
    }

    var file: SettingsFile { SettingsFile(folders: folders) }

    /// The catalog may live in ~/Documents, whose first read may wait on macOS's folder prompt, so it is read off the
    /// main thread and the menu bar stays up meanwhile.
    func load() {
        let folders = folders
        Task.detached(priority: .userInitiated) {
            let result = Result { try Catalog.load(from: folders) }
            let stamp = (try? FileManager.default.attributesOfItem(atPath: folders.catalogJSON.path)[.modificationDate]) as? Date
            let air = (try? Data(contentsOf: folders.scenes.appendingPathComponent(AirWorld.file))).flatMap(AirWorld.parse)
            let places = (try? Data(contentsOf: folders.scenes.appendingPathComponent(Places.file))).flatMap(Places.parse)
            await MainActor.run {
                self.air = air
                self.places = places
                self.loaded(result, stamp: stamp)
            }
        }
    }

    private func loaded(_ result: Result<Catalog, Error>, stamp: Date?) {
        catalogStamp = stamp
        switch result {
        case .success(let catalog):
            self.catalog = catalog
            loadError = nil
            reload()
            stills.prune(keeping: catalog)
        case .failure(let error):
            // the window says what the menu says, until the catalog is back
            catalog = nil
            menu = nil
            state = nil
            barTitle = "Themes"
            if folders.source == .missing {
                loadError = ModInstall.missing
                barItems = BarItem.missing
            } else {
                loadError = "No theme catalog at \(folders.catalogJSON.path): \(error.localizedDescription)"
                barItems = [BarItem(id: "header", title: "No theme catalog"), BarItem(id: "browse", title: "Browse themes…", command: .browse)]
            }
        }
    }

    /// Read both files again and rebuild every view of them.
    func reload() {
        guard let catalog else { return }
        let file = self.file
        // a form's id, saved before the merge, is still a choice
        let theme = file.readChoice().flatMap { id in catalog.drawing(id) != nil ? id : nil } ?? catalog.defaultID
        let menu = self.menu ?? ThemeMenu(catalog: catalog, settings: [:], theme: theme)
        if menu.catalog != catalog {
            self.menu = ThemeMenu(catalog: catalog, settings: file.read(), theme: theme)
        } else {
            menu.reload(settings: file.read(), theme: theme)
            self.menu = menu
        }
        let folder = folders.settingsFolder
        self.menu?.write = { try file.write($0, $1) }
        self.menu?.choose = { try file.writeChoice($0) }
        self.menu?.writePlace = { try PlaceFile.write($0, in: folder) }
        self.menu?.place = PlaceFile.read(in: folder)
        self.menu?.now = NowFile.read(in: folder)
        self.menu?.teams = TeamsCache.read(in: folder)
        self.menu?.chosenAt = (try? FileManager.default.attributesOfItem(atPath: folders.choiceFile.path)[.modificationDate]) as? Date
        self.menu?.lookUp = { [weak self] words in self?.lookUp(words) }
        self.menu?.air = air
        self.menu?.places = places
        stamps = Self.stamps(folders)
        refresh()
    }

    /// The times of the files another menu or the mod writes: the choice, the settings, the place, what the scene on
    /// show displays and the teams the runtime has loaded.
    nonisolated static func stamps(_ folders: Folders) -> [Date?] {
        let folder = folders.settingsFolder
        return SettingsFile(folders: folders).stamp() + [PlaceFile.name, NowFile.name, TeamsCache.name].map {
            (try? FileManager.default.attributesOfItem(atPath: folder.appendingPathComponent($0).path)[.modificationDate]) as? Date
        }
    }

    /// Only what changed is set: setting an observed value redraws everything that reads it, equal or not, so an
    /// unchanged state must not be set again.
    func refresh() {
        guard let menu else { return }
        Probe.measure("refresh") {
            let title = menu.barTitle, items = menu.barItems()
            var next = menu.browseState(query: query, selected: selected, picks: picks, filters: filters)
            if next.settings.isHere { next.settings.location = LocationKeeper.shared.status }
            if title != barTitle { barTitle = title }
            if items != barItems { barItems = items }
            if next != state { state = next }
        }
    }

    /// Another menu (or a chat's /themes) wrote the files: follow it within a second. The files' times are read off
    /// the main thread, and nothing is read again or redrawn unless one moved. Every third second the mod is looked
    /// for again (Folders.fromEnvironment), so installing it, an update that moves it, or removing it is followed.
    private func poll() {
        let folders = folders
        ticks += 1
        let lookAgain = ticks % 3 == 0 && !looking
        if lookAgain { looking = true }
        Task { [weak self] in
            let (stamps, catalogStamp, found) = await Task.detached(priority: .utility) {
                (AppModel.stamps(folders), (try? FileManager.default.attributesOfItem(atPath: folders.catalogJSON.path)[.modificationDate]) as? Date,
                 lookAgain ? Folders.fromEnvironment() : nil)
            }.value
            guard let self else { return }
            if lookAgain { self.looking = false }
            LocationKeeper.shared.tick()
            if let found, found != self.folders {
                self.folders = found
                self.stills.folders = found
                self.load()
                return
            }
            if stamps != self.stamps { self.reload() }
            if catalogStamp != self.catalogStamp { self.load() }
            // a card whose option is All, in turn previews the next drawing when the slot moves, with no file written
            if let menu = self.menu {
                let pace = Double((menu.shuffleMinutes > 0 ? menu.shuffleMinutes : 15) * 60)
                let slot = Int(max(0, Date().timeIntervalSince(menu.chosenAt ?? Date(timeIntervalSince1970: 0))) / pace)
                if slot != self.slot {
                    self.slot = slot
                    self.refresh()
                }
            }
        }
    }

    // MARK: acts

    func run(_ item: BarItem) {
        guard let command = item.command else { return }
        if command == .browse { openBrowse(); return }
        if case .copy(let text) = command {
            NSPasteboard.general.clearContents()
            NSPasteboard.general.setString(text, forType: .string)
            return
        }
        menu?.run(command)
        reload()
    }

    func perform(_ action: MenuAction) {
        menu?.perform(action)
        refresh()
    }

    /// A click on a card is Enter on its scene, as in the other menus: it shows at once, in every open chat. A sport's
    /// card shows its game as the settings hold it (the team followed, else the simulated one), and its replay's card
    /// the replay. One on show already is left as it is, so a game is not started over.
    func select(_ id: String) {
        guard let menu else { return }
        if id != selected {
            selected = id
            picks = [:]
        }
        if menu.onShowScene != id { menu.apply(id) }
        reload()
    }

    /// A row of the scene's own columns (its game, its team, its market, a setting, what it shows now): Enter on it,
    /// as in the menus. A row that opens a column opens it below; a row no column holds now runs as it is.
    func click(_ key: String, _ row: MenuRow) {
        guard let menu else { return }
        placeDetail()
        if menu.click(column: key, row: row.key) { keepPicks() } else { menu.run(row) }
        reload()
    }

    /// The menu on the detail's place: the scene it shows, with the rows clicked there. The scene is pinned, so the
    /// picks stay with it when the grid's first card changes.
    private func placeDetail() {
        guard let menu, let id = state?.selected else { return }
        if selected != id {
            selected = id
            picks = [:]
        }
        menu.place(id, picks: picks)
    }

    /// The rows the detail's columns hold now, past Type and the chips: Show, Type and the narrowing columns follow
    /// the sidebar and the chips, never an old click.
    private func keepPicks() {
        guard let menu else { return }
        picks = menu.sel.filter { $0.key != "show" && $0.key != "type" && !ThemeMenu.narrows($0.key) }
    }

    /// A row of the sidebar (the place's cities, Show's Random and Off) or beside the grid ("All, in turn", Random):
    /// what Enter on it does in the menus.
    func runRow(_ row: MenuRow) {
        guard let menu else { return }
        menu.run(row)
        if case .place(let p) = row.enter, p.isHere { LocationKeeper.shared.now() }
        reload()
    }

    /// A chip above the grid: it narrows the grid, writing only what landing on it writes in the menus (Busy's level,
    /// the look for a dimmed sport); its Random is a one-off pick among the scenes it leaves.
    func chooseFilter(_ key: String, _ row: MenuRow) {
        guard let menu else { return }
        if row.kind == .random {
            runRow(row)
            return
        }
        menu.perform(row.set)
        filters[key] = key.hasPrefix("busy:") || row.key == "all" ? nil : row.key
        reload()
    }

    /// A row of one of Show's settings columns (Shuffle's Every and From): Enter on it, as in the menus.
    func clickSetting(_ show: String, _ column: String, _ row: MenuRow) {
        menu?.clickSetting(show, column: column, row: row.key)
        reload()
    }

    /// Words typed into a column's field: they narrow its rows at once, and a search's words look markets up.
    func typeIn(_ key: String, _ text: String) {
        guard let menu, menu.typed[key] ?? "" != text else { return }
        if key != "place-at", state?.selected != nil {
            placeDetail()
            menu.type(column: key, text: text)
            keepPicks()
        } else {
            menu.typed[key] = text.isEmpty ? nil : text
        }
        refresh()
    }

    /// Enter in a column's field: a callsign, a code or an area typed is written and shown; a search looks its words
    /// up; one team left is chosen; words choose the first row they leave.
    func submit(_ key: String) {
        guard let menu else { return }
        placeDetail()
        menu.submit(column: key)
        keepPicks()
        reload()
    }

    /// Kalshi is asked once the words typed have rested a moment, as in the other menus; words typed over meanwhile
    /// are dropped. The search and its parsing run off the main thread.
    private func lookUp(_ words: String) {
        Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(400))
            guard let self, let menu = self.menu else { return }
            guard menu.typed["market"] == words else {
                menu.kalshiFound[words] = nil
                return
            }
            let found = await KalshiSearch.find(words) { try await KalshiSearch.fetch($0) }
            self.menu?.kalshiFound[words] = found
            self.refresh()
        }
    }

    func setHolidays(_ on: Bool) {
        menu?.enter(.write([SettingWrite(["holidays"], on ? .string("in-season") : .null)], show: .none))
        reload()
    }

    /// Current location: the place is marked as the one this app keeps, and macOS is asked for it.
    func useCurrentLocation() {
        guard let menu else { return }
        let held = menu.place ?? PlaceFile.home
        menu.enter(.place(PlaceFile(lat: held.lat, lon: held.lon, label: PlaceFile.hereLabel)))
        LocationKeeper.shared.now()
        reload()
    }

    /// The pointer came onto a card (inside) or left it.
    func hover(_ id: String, _ inside: Bool) {
        Probe.count("hover-call")
        if inside { pointer = id } else if pointer == id { pointer = nil }
        // cards pass under a resting pointer while the grid scrolls; none of them plays until the grid rests
        guard !isScrolling else { return }
        settle(on: pointer)
    }

    /// The pointer rests on a card for a moment before it plays there, so sweeping across the grid loads nothing; and
    /// leaving waits a moment too, so crossing the gap between two cards does not send the preview to the detail
    /// pane and back.
    private func settle(on id: String?) {
        hoverTask?.cancel()
        guard id != hovered else { return }
        hoverTask = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(id == nil ? 120 : 180))
            guard !Task.isCancelled, let self, self.hovered != id else { return }
            Probe.count("hover-set")
            self.hovered = id
        }
    }

    /// While the grid scrolls, read by each card's lift: a card that slides under a resting pointer does not rise.
    /// Not observed, so setting it redraws nothing.
    @ObservationIgnored static var gridScrolling = false

    /// The grid moved, which it does on every frame of a scroll. A card's preview stops at once (the web view would
    /// ride along with the grid, and each card passing a resting pointer would load its page); the detail pane plays
    /// meanwhile, and the card under the pointer plays once the grid has rested for a quarter of a second.
    func scrolled() {
        scrolledAt = CACurrentMediaTime()
        guard !isScrolling else { return }
        Probe.count("scroll-start")
        isScrolling = true
        Self.gridScrolling = true
        stills.paused = true
        pointer = nil
        hoverTask?.cancel()
        if hovered != nil { hovered = nil }
        Task { @MainActor [weak self] in
            while let self, CACurrentMediaTime() - self.scrolledAt < 0.25 { try? await Task.sleep(for: .milliseconds(60)) }
            guard let self else { return }
            Probe.count("scroll-rest")
            self.isScrolling = false
            Self.gridScrolling = false
            self.stills.paused = false
            self.settle(on: self.pointer)
        }
    }

    /// The test hook: with THEMES_TEST set, a distributed notification names a menu-bar item to run, so a test can
    /// press it without opening the menu on the screen.
    func listenForTests() {
        guard ProcessInfo.processInfo.environment["THEMES_TEST"] != nil else { return }
        // Every time the app becomes active, the test act just before it, in activated.txt: nothing but the person's
        // own "Browse themes…" or a second double-click may bring the app forward, since that steals their typing.
        // scripts/try.sh fails on any line here, whoever else has the front meanwhile.
        let activated = folders.cache.appendingPathComponent("activated.txt")
        NotificationCenter.default.addObserver(forName: NSApplication.didBecomeActiveNotification, object: nil, queue: .main) { _ in
            let line = "after \(AppModel.lastTestCommand.isEmpty ? "launch" : AppModel.lastTestCommand)\n"
            if let handle = try? FileHandle(forWritingTo: activated) {
                handle.seekToEndOfFile()
                handle.write(Data(line.utf8))
                try? handle.close()
            } else {
                try? line.write(to: activated, atomically: true, encoding: .utf8)
            }
        }
        DistributedNotificationCenter.default().addObserver(forName: Notification.Name("local.themes.mac.press"), object: nil, queue: .main) { [weak self] note in
            let id = note.object as? String
            AppModel.lastTestCommand = "press \(id ?? "")"
            MainActor.assumeIsolated {
                guard let self, let id else { return }
                let all = self.barItems.flatMap { [$0] + $0.children }
                if let item = all.first(where: { $0.id == id }) { self.run(item) }
            }
        }
        // the window's own acts, through the same rows its buttons use, and a dump of what it shows
        DistributedNotificationCenter.default().addObserver(forName: Notification.Name("local.themes.mac.ui"), object: nil, queue: .main) { [weak self] note in
            let command = note.object as? String ?? ""
            MainActor.assumeIsolated { self?.test(command) }
        }
        // "read" reads Find My now; "dump" writes findmy-probe.json (what the reader sees) to the cache
        let cache = folders.cache
        DistributedNotificationCenter.default().addObserver(forName: Notification.Name("local.themes.mac.findmy"), object: nil, queue: .main) { note in
            FindMyReader.shared.test(note.object as? String ?? "", cache: cache)
        }
    }

    /// The test act last received, for activated.txt.
    static var lastTestCommand = ""

    private func test(_ command: String) {
        AppModel.lastTestCommand = command
        let (verb, arg) = command.firstIndex(of: ":").map { (String(command[..<$0]), String(command[command.index(after: $0)...])) } ?? (command, "")
        guard let state else {
            // no catalog: where the mod was looked for, and what the menu says
            if verb == "dump", let data = try? JSONSerialization.data(withJSONObject: [
                "mod": folders.sourceName, "modPath": folders.mod.path, "bar": barTitle, "barItems": barItems.map(\.title), "error": loadError ?? "",
            ], options: [.prettyPrinted, .sortedKeys]) {
                try? data.write(to: folders.cache.appendingPathComponent("state.json"))
            }
            return
        }
        // "<column key>|<row key>"
        let pair = arg.split(separator: "|", maxSplits: 1).map(String.init)
        switch verb {
        case "look": perform(.look(arg))
        case "show": if let r = state.list.showRows.first(where: { $0.label == arg }) { perform(r.set) }
        case "type": if let r = state.list.typeRows.first(where: { $0.label == arg }) { perform(r.set) }
        case "busy":
            if let f = state.list.filters.first(where: { $0.key.hasPrefix("busy:") }), let r = f.rows.first(where: { $0.key == arg }) { chooseFilter(f.key, r) }
        case "filter":
            // "filter:<column key>|<row key>": a chip above the grid
            if pair.count == 2, let f = state.list.filters.first(where: { $0.key == pair[0] }), let r = f.rows.first(where: { $0.key == pair[1] }) { chooseFilter(f.key, r) }
        case "select": select(arg)
        case "hover": if arg.isEmpty { pointer.map { hover($0, false) } } else { hover(arg, true) }
        case "click":
            // "click:<column key>|<row key>": a row of the detail's columns, as a click runs it
            if pair.count == 2, let c = state.detail?.controls.first(where: { $0.key == pair[0] }), let r = c.rows.first(where: { $0.key == pair[1] }) { click(c.key, r) }
        case "control":
            // "control:<title>:<row label>": a row of the detail's controls, as a click runs it
            let parts = arg.split(separator: ":", maxSplits: 1).map(String.init)
            if parts.count == 2, let c = state.detail?.controls.first(where: { $0.title == parts[0] }), let r = c.rows.first(where: { $0.label == parts[1] }) { click(c.key, r) }
        case "act":
            // a row of Show's acts or beside the grid, by its label: Random, Off, "All, in turn"
            if let r = (state.list.showActs + state.list.sceneActs).first(where: { $0.label == arg }) { runRow(r) }
        case "shuffle":
            // "shuffle:<column key>|<row key>"
            if pair.count == 2, let c = state.settings.shuffle.first(where: { $0.key == pair[0] }), let r = c.rows.first(where: { $0.key == pair[1] }) { clickSetting("shuffle", c.key, r) }
        case "holidays": setHolidays(arg == "on")
        case "place": typeIn("place-at", arg)
        case "type-in": if pair.count == 2 { typeIn(pair[0], pair[1]) }
        case "submit": submit(arg)
        case "query": query = arg
        case "scroll": scrollRun(arg)
        case "wheel":
            // scroll-wheel events through the window over a hovered card; wheel.json says whether the grid moved
            guard let window = NSApp.windows.first(where: { $0.isVisible && $0.title == "Themes" }), let scroll = ScrollDriver.gridScrollView(in: window) else { return }
            let out = folders.cache.appendingPathComponent("wheel.json")
            ScrollDriver.wheelTest(window: window, scroll: scroll, hovered: { [weak self] in self?.hovered }, hover: { [weak self] in self?.hover($0, true) }) { report in
                if let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) { try? data.write(to: out) }
            }
        case "dump":
            let d = state.detail
            let dump: [String: Any] = [
                "line": state.list.line, "scenes": state.list.scenes.map(\.id), "selected": state.selected ?? "", "theme": state.theme,
                "types": state.list.typeRows.map(\.text), "shows": state.list.showRows.map(\.text), "busy": state.list.busyRows?.map(\.text) ?? [],
                "showActs": state.list.showActs.map(\.label), "sceneActs": state.list.sceneActs.map(\.label),
                "filters": state.list.filters.map { "\($0.title): \($0.rows.map(\.text).joined(separator: ", "))" }, "onShow": d?.isOnShow ?? false,
                "controls": d?.controls.map { "\($0.title): \($0.rows.map(\.label).joined(separator: ", "))" } ?? [],
                "messages": d?.controls.compactMap(\.message) ?? [],
                "shuffle": state.settings.shuffle.map { "\($0.title): \($0.rows.map(\.label).joined(separator: ", "))" },
                "styles": state.list.styleRows?.map(\.text) ?? [], "place": state.settings.place, "holidays": state.settings.holidays,
                "places": state.settings.placeRows.map(\.label),
                "bar": barTitle, "barItems": barItems.map { "\($0.checked ? "✓ " : "")\($0.title)" }, "hovered": hovered ?? "",
                "mod": folders.sourceName, "modPath": folders.mod.path,
                "stills": stills.counts, "firstScreenMs": stills.firstScreenMs, "firstScreenFromAskMs": stills.firstScreenFromAskMs,
            ]
            let out = folders.cache.appendingPathComponent("state.json")
            SharedPreview.shared.describe { preview in
                var dump = dump
                dump["preview"] = preview
                if let data = try? JSONSerialization.data(withJSONObject: dump, options: [.prettyPrinted, .sortedKeys]) { try? data.write(to: out) }
            }
        default: break
        }
    }

    /// "scroll:<seconds>:<points a second>:<pointer|none>" scrolls the grid frame by frame and writes perf.json.
    private func scrollRun(_ arg: String) {
        let parts = arg.split(separator: ":").map(String.init)
        let seconds = Double(parts.first ?? "") ?? 6, speed = Double(parts.dropFirst().first ?? "") ?? 600
        let withPointer = parts.dropFirst(2).first != "none"
        guard ScrollDriver.running == nil, let window = NSApp.windows.first(where: { $0.isVisible && $0.title == "Themes" }),
              let scroll = ScrollDriver.gridScrollView(in: window) else { return }
        ScrollDriver.place(window)
        let pointer = withPointer ? scroll.convert(NSPoint(x: scroll.bounds.width * 0.35, y: scroll.bounds.height * 0.45), to: nil) : nil
        let out = folders.cache.appendingPathComponent("perf.json")
        let driver = ScrollDriver(window: window, scroll: scroll, speed: speed, duration: seconds, pointer: pointer, hovered: { [weak self] in self?.hovered }) { report in
            var report = report
            report["scrollView"] = "\(type(of: scroll)) \(Int(scroll.frame.width))x\(Int(scroll.frame.height)), document \(Int(scroll.documentView?.frame.height ?? 0))"
            report["screen"] = "\(window.screen?.localizedName ?? "none") \(window.screen?.maximumFramesPerSecond ?? 0) Hz, \(window.occlusionState.contains(.visible) ? "visible" : "covered")"
            if let data = try? JSONSerialization.data(withJSONObject: report, options: [.prettyPrinted, .sortedKeys]) { try? data.write(to: out) }
        }
        driver.run()
    }

    func windowOpened() {
        stills.windowOpened()
        wheel.start { [weak self] in self?.scrolled() }
    }

    func windowClosed() {
        wheel.stop()
        hovered = nil
        pointer = nil
        isScrolling = false
        stills.paused = false
        query = ""
        // markets found go stale; the next window asks again
        menu?.kalshiFound = [:]
        SharedPreview.shared.release()
        stills.trim()
    }

    /// The window a scene is drawn for: its own, or for a two-way scene the look, else the Mac's own.
    func scheme(for scene: ThemeScene) -> String {
        Self.scheme(for: scene, look: state?.look ?? "system")
    }

    static func scheme(for scene: ThemeScene, look: String, computer: String? = nil) -> String {
        let looks = scene.looksOrBoth
        if looks.count == 1 { return looks[0] }
        if look == "light" || look == "dark" { return look }
        if let computer { return computer }
        return NSApp.effectiveAppearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? "dark" : "light"
    }
}
