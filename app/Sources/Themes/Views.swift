import AppKit
import SwiftUI
import ThemesKit

/// True while Snapshot renders a screen: native controls draw as placeholders there, so plain stand-ins draw instead.
struct SnapshotKey: EnvironmentKey { static let defaultValue = false }
extension EnvironmentValues {
    var isSnapshot: Bool {
        get { self[SnapshotKey.self] }
        set { self[SnapshotKey.self] = newValue }
    }
}

struct BrowseActions {
    var perform: (MenuAction) -> Void = { _ in }
    /// A click on a card: its scene shows at once.
    var select: (String) -> Void = { _ in }
    /// A card's id, and whether the pointer is now over it.
    var hover: (String, Bool) -> Void = { _, _ in }
    /// A row of the scene's own columns, by the column's key: Enter on it, as in the menus.
    var click: (String, MenuRow) -> Void = { _, _ in }
    /// A row of the place, of Show's acts or beside the grid: Enter on it, as in the menus.
    var run: (MenuRow) -> Void = { _ in }
    /// A chip above the grid, by its column's key.
    var filter: (String, MenuRow) -> Void = { _, _ in }
    /// A row of one of Show's settings columns: the Show row's key, the column's key, the row.
    var setting: (String, String, MenuRow) -> Void = { _, _, _ in }
    /// Words typed into a column's field, by the column's key.
    var typeIn: (String, String) -> Void = { _, _ in }
    /// Enter in a column's field.
    var submit: (String) -> Void = { _ in }
    var setHolidays: (Bool) -> Void = { _ in }
    var useCurrentLocation: () -> Void = {}
    /// The grid moved.
    var scrolled: () -> Void = {}
}

/// Where a card's picture comes from: the decoded picture if it is in memory now, and a way to wait for it.
struct StillSource {
    var now: (ThemeScene, String, Edges?) -> CGImage? = { _, _, _ in nil }
    var load: (ThemeScene, String, Edges?) async -> CGImage? = { _, _, _ in nil }
}

/// Where the moving preview plays. Asked only by the small views that show it, so a hover redraws those and not the
/// grid.
struct PreviewPlace {
    var onCard: (String) -> Bool = { _ in false }
    var inDetail: () -> Bool = { true }
}

// MARK: the window

struct BrowseRoot: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        let _ = Probe.count("root-body")
        Group {
            if let state = model.state {
                // hovered and the pictures are read inside the cards' own small views, never here, so neither redraws
                // the window
                BrowseView(state: state, query: $model.query,
                           stills: StillSource(now: { model.stills.now($0, scheme: $1, strip: $2) }, load: { await model.stills.load($0, scheme: $1, strip: $2) }),
                           place: PreviewPlace(onCard: { id in model.hovered == id && model.state?.selected != id },
                                               inDetail: { model.hovered == nil || model.hovered == model.state?.selected }),
                           scheme: model.scheme(for:), folders: model.folders,
                           act: BrowseActions(perform: model.perform, select: model.select, hover: model.hover, click: model.click, run: model.runRow,
                                              filter: model.chooseFilter, setting: model.clickSetting, typeIn: model.typeIn, submit: model.submit,
                                              setHolidays: model.setHolidays, useCurrentLocation: model.useCurrentLocation, scrolled: model.scrolled))
            } else if model.folders.source == .missing {
                MissingMod()
            } else {
                Text(model.loadError ?? "")
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            }
        }
        .frame(minWidth: 980, minHeight: 600)
    }
}

/// No mod found: one line, and the command that installs it, to select or copy.
struct MissingMod: View {
    @State private var copied = false

    var body: some View {
        VStack(spacing: 12) {
            Text(ModInstall.missing)
                .foregroundStyle(.secondary)
            HStack(spacing: 8) {
                Text(ModInstall.command)
                    .font(.system(.body, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 6))
                Button(copied ? "Copied" : "Copy") {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(ModInstall.command, forType: .string)
                    copied = true
                }
                .accessibilityIdentifier("copy-install")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

/// Show, Type and Look down the side; the scenes as a grid; the chosen scene, moving, with its controls.
struct BrowseView: View {
    var state: BrowseState
    var query: Binding<String>
    var stills: StillSource
    var place: PreviewPlace
    var scheme: (ThemeScene) -> String
    var folders: Folders
    var act: BrowseActions

    var body: some View {
        HStack(spacing: 0) {
            // the sidebar keeps to its width: content that would be wider lines up on the leading edge and is clipped at
            // the trailing one, never centered past both
            Sidebar(state: state, act: act)
                .frame(width: 232, alignment: .leading)
                .clipped()
            Divider()
            SceneGrid(state: state, query: query, stills: stills, place: place, scheme: scheme, folders: folders, act: act)
                .frame(maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
            Divider()
            DetailPane(detail: state.detail, failure: state.failure, notice: state.notice, typed: state.typed, strip: state.strip, stills: stills, place: place,
                       scheme: scheme, folders: folders, act: act)
                .frame(width: 330)
        }
    }
}

// MARK: sidebar

struct Sidebar: View {
    var state: BrowseState
    var act: BrowseActions
    @Environment(\.isSnapshot) private var isSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Heading("Look")
            Flow(spacing: 4) {
                ForEach(state.lookRows) { row in
                    Chip(selected: state.look == row.key, help: row.count.map { "\($0) scenes" } ?? "", action: { act.perform(.look(row.key)) }) { Text(row.label) }
                        .accessibilityIdentifier("look-\(row.label)")
                }
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 10)
            Scroll(isSnapshot: isSnapshot) {
                VStack(alignment: .leading, spacing: 1) {
                    Heading("Show")
                    ForEach(state.list.showRows) { row in
                        SidebarRow(label: row.label, count: row.count, selected: state.show == (row.show ?? ""), dim: false, help: row.note) { act.perform(row.set) }
                            .accessibilityIdentifier("show-\(row.label)")
                    }
                    // Random and Off: a one-off scene of the kind at the look, and the app's own look
                    ForEach(state.list.showActs) { row in
                        SidebarRow(label: row.label, count: nil, selected: row.cur, dim: false, help: row.note, symbol: row.kind == .random ? "shuffle" : "power") { act.run(row) }
                            .accessibilityIdentifier("show-\(row.label)")
                    }
                    Heading("Type").padding(.top, 10)
                    ForEach(state.list.typeRows) { row in
                        SidebarRow(label: row.label, count: row.count, selected: state.type == row.key, dim: row.dim, help: row.note) { act.perform(row.set) }
                            .accessibilityIdentifier("type-\(row.label)")
                    }
                    Heading("Settings").padding(.top, 10)
                    SettingsSection(settings: state.settings, act: act)
                }
                .padding(.bottom, 12)
            }
        }
        .padding(.top, 10)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(Color.primary.opacity(0.035))
    }
}

/// Show's settings in the sidebar: the holidays in season, and the place the live scenes are drawn for, the current
/// location or a city typed.
struct SettingsSection: View {
    var settings: SettingsState
    var act: BrowseActions
    @Environment(\.isSnapshot) private var isSnapshot

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("Holidays in season").font(.system(size: 13))
                Spacer(minLength: 4)
                Switch(on: settings.holidays) { act.setHolidays($0) }
                    .accessibilityIdentifier("holidays")
            }
            VStack(alignment: .leading, spacing: 4) {
                HStack(spacing: 6) {
                    Text("Place").font(.system(size: 13))
                    Spacer(minLength: 4)
                    Text(settings.place).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(1)
                }
                Chip(selected: settings.isHere, help: "rounded to about 5 km", action: act.useCurrentLocation) {
                    Label("Current location", systemImage: "location")
                }
                .accessibilityIdentifier("place-here")
                if let location = settings.location {
                    Text(location).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1...3)
                }
                FieldText(placeholder: "City", text: settings.placeTyped, set: { act.typeIn("place-at", $0) }, submit: {})
                    .accessibilityIdentifier("place-city")
                ForEach(settings.placeRows) { row in
                    SidebarRow(label: row.label, count: nil, selected: false, dim: false, help: row.note) { act.run(row) }
                        .accessibilityIdentifier("place-\(row.label)")
                }
                if let message = settings.placeMessage {
                    Text(message).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1...2)
                }
            }
            // Shuffle: how often the scene changes by itself, then from what; each pick is written at once
            ForEach(settings.shuffle) { column in
                VStack(alignment: .leading, spacing: 4) {
                    Text(column.key == "shuffle-every" ? "Shuffle every" : "Shuffle from").font(.system(size: 13))
                    MenuChoice(selection: column.current?.key ?? column.rows.first?.key ?? "", options: column.rows.map { ($0.key, $0.label) }, width: nil) { key in
                        if let row = column.rows.first(where: { $0.key == key }) { act.setting("shuffle", column.key, row) }
                    }
                    .accessibilityIdentifier(column.key)
                }
            }
        }
        .padding(.horizontal, 14)
    }
}

/// A one-line field for words; in a snapshot, a drawn stand-in.
struct FieldText: View {
    var placeholder: String
    var text: String
    var set: (String) -> Void
    var submit: () -> Void
    @Environment(\.isSnapshot) private var isSnapshot

    var body: some View {
        HStack(spacing: 6) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            if isSnapshot {
                Text(text.isEmpty ? placeholder : text).foregroundStyle(text.isEmpty ? .tertiary : .primary)
                Spacer(minLength: 0)
            } else {
                TextField(placeholder, text: Binding(get: { text }, set: set))
                    .textFieldStyle(.plain)
                    .onSubmit(submit)
            }
        }
        .font(.system(size: 12))
        .padding(.horizontal, 7)
        .padding(.vertical, 4)
        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 6))
    }
}

struct Heading: View {
    var text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.secondary)
            .padding(.horizontal, 14)
            .padding(.top, 4)
            .padding(.bottom, 4)
    }
}

struct SidebarRow: View {
    var label: String
    var count: Int?
    var selected: Bool
    var dim: Bool
    var help: String
    var symbol: String? = nil
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                if let symbol { Image(systemName: symbol).font(.system(size: 11)).foregroundStyle(.secondary).frame(width: 14) }
                Text(label).lineLimit(1)
                Spacer(minLength: 4)
                if let count { Text("\(count)").monospacedDigit().foregroundStyle(selected ? .primary : .secondary) }
            }
            .font(.system(size: 13, weight: selected ? .semibold : .regular))
            .foregroundStyle(dim ? .tertiary : .primary)
            .padding(.horizontal, 10)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(selected ? Color.accentColor.opacity(0.18) : .clear, in: RoundedRectangle(cornerRadius: 6))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, 6)
        .help(help)
    }
}

struct Chip<Label: View>: View {
    var label: Label
    var selected: Bool
    var help = ""
    var action: () -> Void

    init(selected: Bool, help: String = "", action: @escaping () -> Void, @ViewBuilder label: () -> Label) {
        self.label = label()
        self.selected = selected
        self.help = help
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            label
                .font(.system(size: 12, weight: selected ? .semibold : .regular))
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 7)
                .padding(.vertical, 4)
                .background(selected ? Color.accentColor.opacity(0.22) : Color.primary.opacity(0.06), in: Capsule())
                .contentShape(Capsule())
        }
        .buttonStyle(.plain)
        .help(help)
    }
}

/// A vertical ScrollView, or in a snapshot the content clipped at the top (ImageRenderer draws scroll views blank).
struct Scroll<Content: View>: View {
    var isSnapshot: Bool
    /// Called on every frame the content moves.
    var onScroll: () -> Void = {}
    @ViewBuilder var content: Content

    var body: some View {
        if isSnapshot {
            // minHeight 0, or the stand-in grows to its content and pushes what sits above it off the picture
            VStack(spacing: 0) { content; Spacer(minLength: 0) }
                .frame(minHeight: 0, maxHeight: .infinity, alignment: .top)
                .clipped()
        } else {
            ScrollView { content }
                .onScrollGeometryChange(for: CGFloat.self, of: { $0.contentOffset.y }) { _, _ in onScroll() }
        }
    }
}

// MARK: grid

struct SceneGrid: View {
    var state: BrowseState
    var query: Binding<String>
    var stills: StillSource
    var place: PreviewPlace
    var scheme: (ThemeScene) -> String
    var folders: Folders
    var act: BrowseActions
    @Environment(\.isSnapshot) private var isSnapshot

    var body: some View {
        let _ = Probe.count("grid-body")
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 10) {
                SearchField(text: query)
                    .frame(maxWidth: 320)
                Spacer(minLength: 0)
            }
            Text(state.list.line)
                .font(.system(size: 12))
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .accessibilityIdentifier("filters")
            // the columns that narrow the type's scenes (Style, Players, Sport, Busy), each from its All; beside them the
            // scene column's "All, in turn" and Random
            if state.query.isEmpty {
                ForEach(state.list.filters) { filter in
                    ChipRow(title: filter.title) {
                        ForEach(filter.rows) { row in
                            Chip(selected: filter.chosen == row.key, help: row.note, action: { act.filter(filter.key, row) }) {
                                HStack(spacing: 6) {
                                    if filter.key.hasPrefix("busy:"), let n = Int(row.key), n > 0 { BusyDots(level: n) } else { Text(row.label) }
                                    if let count = row.count { Text("\(count)").foregroundStyle(.secondary) }
                                }
                                .opacity(row.dim ? 0.55 : 1)
                            }
                            .accessibilityIdentifier("filter-\(filter.title)-\(row.label)")
                        }
                    }
                }
                if !state.list.sceneActs.isEmpty {
                    HStack(spacing: 6) {
                        ForEach(state.list.sceneActs) { row in
                            Chip(selected: row.cur, help: row.note, action: { act.run(row) }) {
                                Label(row.label, systemImage: row.kind == .random ? "shuffle" : "repeat")
                            }
                            .accessibilityIdentifier("act-\(row.label)")
                        }
                    }
                }
            }
            Scroll(isSnapshot: isSnapshot, onScroll: act.scrolled) {
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 172, maximum: 250), spacing: 14, alignment: .top)], alignment: .leading, spacing: 16) {
                    // each card by its scene's id, made only when it scrolls into view, and redrawn only when its own
                    // values change
                    ForEach(state.list.scenes + state.list.hidden, id: \.id) { scene in
                        // a scene with options shows the drawing its values name
                        let drawing = state.drawings[scene.id] ?? scene
                        SceneCard(scene: scene, drawing: drawing, showType: state.type.isEmpty || !state.query.isEmpty, selected: state.selected == scene.id,
                                  onShow: state.theme == scene.id, dim: state.list.hidden.contains(scene), scheme: scheme(drawing),
                                  strip: Edges.of(drawing, state.strip), folders: folders, stills: stills, place: place, act: act)
                            .equatable()
                    }
                }
                .padding(.vertical, 4)
                .padding(.trailing, 4)
            }
        }
        .padding(.horizontal, 16)
        .padding(.top, 12)
    }
}

/// A row of chips with its title, wrapping onto more lines when it is wider than the grid.
struct ChipRow<Content: View>: View {
    var title: String
    @ViewBuilder var content: Content

    var body: some View {
        HStack(alignment: .top, spacing: 6) {
            Text(title).font(.system(size: 12)).foregroundStyle(.secondary).padding(.top, 4)
            Flow(spacing: 6) { content }
        }
    }
}

/// Views laid out left to right, a new line when the next would not fit the width offered.
struct Flow: Layout {
    var spacing: CGFloat = 6

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? .infinity
        var x: CGFloat = 0, y: CGFloat = 0, line: CGFloat = 0, widest: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > 0 && x + size.width > width {
                x = 0
                y += line + spacing
                line = 0
            }
            x += size.width + spacing
            line = max(line, size.height)
            widest = max(widest, x - spacing)
        }
        return CGSize(width: min(widest, width), height: y + line)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        var x = bounds.minX, y = bounds.minY, line: CGFloat = 0
        for view in subviews {
            let size = view.sizeThatFits(.unspecified)
            if x > bounds.minX && x + size.width > bounds.maxX {
                x = bounds.minX
                y += line + spacing
                line = 0
            }
            view.place(at: CGPoint(x: x, y: y), proposal: ProposedViewSize(size))
            x += size.width + spacing
            line = max(line, size.height)
        }
    }
}

struct SearchField: View {
    var text: Binding<String>
    @Environment(\.isSnapshot) private var isSnapshot

    var body: some View {
        if isSnapshot {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                Text(text.wrappedValue.isEmpty ? "Search" : text.wrappedValue).foregroundStyle(text.wrappedValue.isEmpty ? .tertiary : .primary)
                Spacer()
            }
            .font(.system(size: 13))
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 7))
        } else {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
                TextField("Search", text: text)
                    .textFieldStyle(.plain)
                    .accessibilityIdentifier("search")
                if !text.wrappedValue.isEmpty {
                    Button { text.wrappedValue = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("search-clear")
                }
            }
            .font(.system(size: 13))
            .padding(.horizontal, 8)
            .padding(.vertical, 5)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 7))
        }
    }
}

struct SceneCard: View, Equatable {
    var scene: ThemeScene
    /// What its picture draws: the scene, or for a scene with options the form its values name.
    var drawing: ThemeScene
    var showType: Bool
    var selected: Bool
    var onShow: Bool
    var dim: Bool
    var scheme: String
    var strip: Edges?
    var folders: Folders
    var stills: StillSource
    var place: PreviewPlace
    var act: BrowseActions

    /// The values a card draws from. The closures are the same functions every time, so they are left out.
    static func == (a: SceneCard, b: SceneCard) -> Bool {
        a.scene == b.scene && a.drawing == b.drawing && a.showType == b.showType && a.selected == b.selected && a.onShow == b.onShow && a.dim == b.dim
            && a.scheme == b.scheme && a.strip == b.strip && a.folders == b.folders
    }

    var body: some View {
        let _ = Probe.count("card-body")
        VStack(alignment: .leading, spacing: 5) {
            ScenePicture(scene: drawing, scheme: scheme, strip: strip, stills: stills, playing: { place.onCard(scene.id) }, folders: folders, compact: true)
                .aspectRatio(16 / 10, contentMode: .fit)
                .clipShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .strokeBorder(selected ? Color.accentColor : Color.primary.opacity(0.12), lineWidth: selected ? 2.5 : 1)
                }
            VStack(alignment: .leading, spacing: 1) {
                HStack(spacing: 5) {
                    if onShow { Circle().fill(Color.accentColor).frame(width: 7, height: 7) }
                    Text(scene.shortName).font(.system(size: 12.5, weight: selected ? .semibold : .medium)).lineLimit(1).truncationMode(.tail)
                }
                if showType, let theme = scene.theme {
                    Text(theme).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
                }
            }
            .padding(.horizontal, 2)
        }
        .opacity(dim ? 0.5 : 1)
        .contentShape(Rectangle())
        .onHover { act.hover(scene.id, $0) }
        // a click is Enter: the scene shows at once
        .onTapGesture { act.select(scene.id) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(scene.name)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { act.select(scene.id) }
        .accessibilityIdentifier("scene-\(scene.id)")
    }
}

/// A scene's picture: its still, the shared preview playing over it when this is where it plays, or for a scene the
/// mod draws at run time, a still placeholder with its blurb. The still comes decoded from memory when it is there,
/// else it is loaded off the main thread once the card is on screen.
struct ScenePicture: View {
    var scene: ThemeScene
    var scheme: String
    var strip: Edges?
    var stills: StillSource
    var playing: () -> Bool
    var folders: Folders
    var compact: Bool
    @State private var loaded: (key: String, image: CGImage)?
    @Environment(\.isSnapshot) private var isSnapshot

    var body: some View {
        let _ = Probe.count("picture-body")
        let key = StillStore.key(scene, scheme, strip)
        let image = loaded?.key == key ? loaded?.image : stills.now(scene, scheme, strip)
        ZStack {
            Rectangle().fill(Color(nsColor: NSColor(hex: ScenePage.background(scheme))))
            if scene.isDrawnLive {
                LivePlaceholder(scene: scene, scheme: scheme, compact: compact)
            } else if let image {
                Image(decorative: image, scale: 2).resizable().scaledToFill()
            } else if isSnapshot {
                SampleArt(seed: scene.id, scheme: scheme)
            }
            if !isSnapshot && !scene.isDrawnLive {
                PreviewOverlay(scene: scene, scheme: scheme, strip: strip, folders: folders, playing: playing)
            }
        }
        .task(id: key) {
            guard !scene.isDrawnLive, image == nil else { return }
            if let image = await stills.load(scene, scheme, strip) { loaded = (key, image) }
        }
    }
}

/// The shared preview over a picture, when this is where it plays. Only this small view asks, so a hover redraws it
/// and not its card.
struct PreviewOverlay: View {
    var scene: ThemeScene
    var scheme: String
    var strip: Edges?
    var folders: Folders
    var playing: () -> Bool

    var body: some View {
        let _ = Probe.count("overlay-body")
        if playing() {
            // the preview is only to look at: the card under it keeps the pointer and clicks, the grid its scrolls
            PreviewSlot(scene: scene, scheme: scheme, strip: strip, folders: folders, active: true)
                .allowsHitTesting(false)
        }
    }
}

/// The ten or so scenes the mod draws at run time (skies, Kalshi, the DSN, Lichess TV, the weather, air traffic)
/// have no file to preview.
struct LivePlaceholder: View {
    var scene: ThemeScene
    var scheme: String
    var compact: Bool

    var symbol: String {
        let kind = scene.liveKind ?? scene.theme?.lowercased() ?? ""
        if kind.hasPrefix("air") { return kind == "air-tower" ? "airplane.arrival" : "airplane" }
        if kind.hasPrefix("earth-") { return "globe.americas" }
        switch kind {
        case "findmy": return "location.circle"
        case "net": return "speedometer"
        case "satellites": return "dot.radiowaves.up.forward"
        case "holiday": return "sparkles"
        case "kalshi": return "chart.line.uptrend.xyaxis"
        case "dsn": return "antenna.radiowaves.left.and.right"
        case "lichess": return "checkerboard.rectangle"
        case "weather": return "cloud.sun"
        case "daylight": return "sun.horizon"
        case "planets": return "circle.circle"
        default: return "sparkles"
        }
    }

    var body: some View {
        let ink: Color = scheme == "dark" ? .white : .black
        VStack(spacing: compact ? 6 : 10) {
            Image(systemName: symbol).font(.system(size: compact ? 22 : 34, weight: .light))
            Text(scene.plainBlurb)
                .font(.system(size: compact ? 10.5 : 12))
                .multilineTextAlignment(.center)
                .lineLimit(compact ? 2 : 3)
                .padding(.horizontal, 12)
        }
        .foregroundStyle(ink.opacity(0.62))
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(LinearGradient(colors: [ink.opacity(0.03), ink.opacity(0.10)], startPoint: .top, endPoint: .bottom))
    }
}

/// Made-up art for snapshot cards, so screenshots never need WebKit or a real scene.
struct SampleArt: View {
    var seed: String
    var scheme: String

    var body: some View {
        let h = Double(abs(seed.hashValue % 1000)) / 1000
        let hue = Double(seed.unicodeScalars.reduce(0) { ($0 * 31 + Int($1.value)) % 997 }) / 997
        let dark = scheme == "dark"
        GeometryReader { g in
            ZStack {
                LinearGradient(colors: [Color(hue: hue, saturation: 0.45, brightness: dark ? 0.22 : 0.92),
                                        Color(hue: hue, saturation: 0.55, brightness: dark ? 0.12 : 0.78)], startPoint: .top, endPoint: .bottom)
                Circle().fill(Color(hue: (hue + 0.12).truncatingRemainder(dividingBy: 1), saturation: 0.5, brightness: dark ? 0.85 : 0.55).opacity(0.85))
                    .frame(width: g.size.width * 0.16).position(x: g.size.width * 0.78, y: g.size.height * 0.28)
                Path { p in
                    p.move(to: CGPoint(x: 0, y: g.size.height))
                    for i in 0...8 {
                        let x = g.size.width * Double(i) / 8
                        p.addLine(to: CGPoint(x: x, y: g.size.height * (0.62 + 0.14 * sin(Double(i) * 1.7 + hue * 9 + h))))
                    }
                    p.addLine(to: CGPoint(x: g.size.width, y: g.size.height))
                }
                .fill(Color(hue: hue, saturation: 0.6, brightness: dark ? 0.08 : 0.45).opacity(0.9))
            }
        }
    }
}

// MARK: detail

struct DetailPane: View {
    var detail: Detail?
    var failure: String?
    var notice: String? = nil
    var typed: [String: String] = [:]
    var strip: Edges?
    var stills: StillSource
    var place: PreviewPlace
    var scheme: (ThemeScene) -> String
    var folders: Folders
    var act: BrowseActions
    @Environment(\.isSnapshot) private var isSnapshot

    var body: some View {
        let _ = Probe.count("detail-body")
        if let d = detail {
            VStack(alignment: .leading, spacing: 14) {
                ScenePicture(scene: d.drawing, scheme: scheme(d.drawing), strip: Edges.of(d.drawing, strip), stills: stills, playing: place.inDetail,
                             folders: folders, compact: false)
                    .aspectRatio(16 / 10, contentMode: .fit)
                    .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Color.primary.opacity(0.12)) }
                    .accessibilityIdentifier("preview")
                VStack(alignment: .leading, spacing: 4) {
                    Text(d.scene.name).font(.system(size: 16, weight: .semibold)).lineLimit(2)
                    Text(d.scene.plainBlurb).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(1...3)
                    HStack(spacing: 10) {
                        if let busy = d.scene.busy { HStack(spacing: 5) { Text("Busy"); BusyDots(level: busy) } }
                        Text(d.scene.oneWay == true ? "Light or dark, each drawing its own" : d.scene.isTwoWay ? "Light or dark" : "\(d.scene.looksOrBoth[0].capitalized) only")
                        if d.isOnShow { Label("On show", systemImage: "circle.fill").labelStyle(OnShowLabel()) }
                    }
                    .font(.system(size: 11))
                    .foregroundStyle(.secondary)
                }
                // the scene's own columns, as the menus list them on its place; a click on a row is Enter on it
                Scroll(isSnapshot: isSnapshot) {
                    VStack(alignment: .leading, spacing: 14) {
                        ForEach(d.controls) { control in
                            ControlView(control: control, typed: typed[control.key] ?? "", act: act)
                        }
                        if let notice { Text(notice).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1...3) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                if let failure { Text(failure).font(.system(size: 11)).foregroundStyle(.red).lineLimit(2) }
            }
            .padding(16)
            .frame(maxHeight: .infinity, alignment: .top)
        } else {
            Color.clear
        }
    }
}

/// One of a scene's own columns: a pop-up of its values, a button that writes one setting, or its rows as a list,
/// with a field when the column has one. Every pick is Enter on that row, as in the menus: a value, a team, a market,
/// a setting or Random is written and shown at once, and a row that opens another column (Home ›, a conference, a
/// search) opens it below.
struct ControlView: View {
    var control: DetailControl
    var typed: String
    var act: BrowseActions

    var placeholder: String {
        switch control.text {
        case "search": return "Search Kalshi"
        case "filter": return "Type to narrow the teams"
        case "callsign": return "A callsign, or words to narrow"
        case "code": return "An airport's code"
        case "area": return "An airport, a city or a country"
        default: return "Words to narrow"
        }
    }

    var body: some View {
        switch control.style {
        case .choice:
            Field(control.title) {
                MenuChoice(selection: control.selected ?? control.rows.first?.key ?? "", options: control.rows.map { ($0.key, $0.label) }) { key in
                    if let row = control.rows.first(where: { $0.key == key }) { act.click(control.key, row) }
                }
                .accessibilityIdentifier("control-\(control.title)")
            }
        case .action:
            if let row = control.rows.first {
                Button { act.click(control.key, row) } label: {
                    Text(row.label).font(.system(size: 12)).padding(.horizontal, 8).padding(.vertical, 4)
                        .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 6))
                }
                .buttonStyle(.plain)
                .help(row.note)
                .accessibilityIdentifier("control-\(row.label)")
            }
        case .list:
            Field(control.title) {
                VStack(alignment: .leading, spacing: 2) {
                    if control.text != nil {
                        FieldText(placeholder: placeholder, text: typed, set: { act.typeIn(control.key, $0) }, submit: { act.submit(control.key) })
                            .frame(width: 280)
                            .accessibilityIdentifier("field-\(control.title)")
                    }
                    if let message = control.message { Text(message).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1...3) }
                    ForEach(control.rows.prefix(60)) { row in
                        RowButton(row: row, isOpen: control.open == row.key) { act.click(control.key, row) }
                            .accessibilityIdentifier("row-\(row.label)")
                    }
                    if control.rows.count > 60 {
                        Text("\(control.rows.count - 60) more: type words to narrow them").font(.system(size: 11)).foregroundStyle(.secondary)
                    }
                }
            }
        }
    }
}

/// A row of a column, drawn by what a click on it does: a value or a scene with its radio (filled when in force), a
/// row that opens a column with its chevron (down while open), Random with its shuffle mark.
struct RowButton: View {
    var row: MenuRow
    var isOpen: Bool
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 8) {
                switch row.kind {
                case .branch:
                    Image(systemName: isOpen ? "chevron.down" : "chevron.right").font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(isOpen ? Color.accentColor : .secondary).frame(width: 15)
                case .random:
                    Image(systemName: "shuffle").font(.system(size: 11)).foregroundStyle(.secondary).frame(width: 15)
                default:
                    Image(systemName: row.cur ? "largecircle.fill.circle" : "circle").foregroundStyle(row.cur ? Color.accentColor : .secondary).frame(width: 15)
                }
                Text(row.label).lineLimit(1).fontDesign(row.key.hasPrefix("team:") ? .monospaced : .default)
                Spacer(minLength: 0)
                if let count = row.count { Text("\(count)").monospacedDigit().foregroundStyle(.secondary) }
            }
            .font(.system(size: 13, weight: isOpen ? .semibold : .regular))
            .foregroundStyle(row.dim ? .tertiary : .primary)
            .padding(.vertical, 3)
            .padding(.horizontal, isOpen ? 4 : 0)
            .background(isOpen ? Color.accentColor.opacity(0.14) : .clear, in: RoundedRectangle(cornerRadius: 5))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(row.note)
    }
}

/// How busy a scene is, one to five, drawn rather than typed so the squares sit evenly.
struct BusyDots: View {
    var level: Int

    var body: some View {
        HStack(spacing: 2) {
            ForEach(1...5, id: \.self) { i in
                RoundedRectangle(cornerRadius: 1.5)
                    .fill(i <= level ? Color.primary.opacity(0.75) : Color.primary.opacity(0.15))
                    .frame(width: 6, height: 6)
            }
        }
        .accessibilityElement()
        .accessibilityLabel("busy \(level) of 5")
    }
}

struct OnShowLabel: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) {
            configuration.icon.font(.system(size: 6)).foregroundStyle(Color.accentColor)
            configuration.title
        }
    }
}

struct Field<Content: View>: View {
    var title: String
    @ViewBuilder var content: Content
    init(_ title: String, @ViewBuilder content: () -> Content) {
        self.title = title
        self.content = content()
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title).font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary)
            content
        }
    }
}

/// A pop-up menu of choices; in a snapshot, a drawn stand-in.
struct MenuChoice: View {
    var selection: String
    var options: [(String, String)]
    /// A fixed width, or nil to fill the width offered.
    var width: CGFloat? = 220
    var choose: (String) -> Void
    @Environment(\.isSnapshot) private var isSnapshot

    var body: some View {
        if isSnapshot {
            HStack {
                Text(options.first { $0.0 == selection }?.1 ?? selection)
                Spacer()
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 10))
            }
            .font(.system(size: 13))
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .frame(width: width.map { $0 - 20 })
            .frame(maxWidth: width == nil ? .infinity : nil, alignment: .leading)
            .background(Color.primary.opacity(0.07), in: RoundedRectangle(cornerRadius: 6))
        } else {
            Picker("", selection: Binding(get: { selection }, set: { choose($0) })) {
                ForEach(options, id: \.0) { Text($0.1).tag($0.0) }
            }
            .labelsHidden()
            .pickerStyle(.menu)
            .frame(width: width, alignment: .leading)
            .frame(maxWidth: width == nil ? .infinity : nil, alignment: .leading)
        }
    }
}

/// A switch; in a snapshot, a drawn stand-in.
struct Switch: View {
    var on: Bool
    var set: (Bool) -> Void
    @Environment(\.isSnapshot) private var isSnapshot

    var body: some View {
        if isSnapshot {
            Capsule().fill(on ? Color.accentColor : Color.primary.opacity(0.2))
                .frame(width: 32, height: 18)
                .overlay(alignment: on ? .trailing : .leading) { Circle().fill(.white).padding(2) }
        } else {
            Toggle("", isOn: Binding(get: { on }, set: { set($0) }))
                .labelsHidden()
                .toggleStyle(.switch)
                .controlSize(.small)
        }
    }
}

// MARK: the menu bar

struct BarLabel: View {
    var title: String
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        HStack(spacing: 4) {
            Image(systemName: "circle.lefthalf.filled")
            Text(title)
        }
        // The label is always drawn, so it hands the app delegate a way to open the browse window: opening the app
        // again from Finder, Spotlight or the Dock shows the window, instead of only the menu-bar icon.
        .onAppear { AppDelegate.openBrowse = { openWindow(id: "browse") } }
    }
}

/// The menu-bar extra's menu, from the same items the tests check.
struct BarMenu: View {
    var items: [BarItem]
    var run: (BarItem) -> Void
    @Environment(\.openWindow) private var openWindow

    var body: some View {
        ForEach(items) { item in
            if item.isSeparator {
                Divider()
            } else if !item.children.isEmpty {
                Menu(item.title) {
                    ForEach(item.children) { entry($0) }
                }
            } else {
                entry(item)
            }
        }
        Divider()
        Button("Quit Themes") { NSApp.terminate(nil) }
            .keyboardShortcut("q")
    }

    @ViewBuilder
    func entry(_ item: BarItem) -> some View {
        if item.command == nil {
            Text(item.title)
        } else if item.command == .browse {
            Button(item.title) {
                // the person asked for the window, so it comes forward
                openWindow(id: "browse")
                NSApp.activate()
            }
        } else if item.id.hasPrefix("game:") || item.id.hasPrefix("market:") || item.id == "off" {
            Toggle(item.title, isOn: Binding(get: { item.checked }, set: { _ in run(item) }))
        } else {
            Button(item.title) { run(item) }
        }
    }
}

/// The menu as a picture, for snapshots: an NSMenu cannot be rendered off screen.
struct BarMenuPicture: View {
    var title: String
    var items: [BarItem]
    var width: CGFloat = 280

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Spacer()
                BarLabel(title: title)
                    .font(.system(size: 13))
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(Color.primary.opacity(0.1), in: RoundedRectangle(cornerRadius: 5))
            }
            VStack(alignment: .leading, spacing: 0) {
                ForEach(items + [BarItem(id: "---q", title: ""), BarItem(id: "quit", title: "Quit Themes", command: .off)]) { item in
                    if item.isSeparator {
                        Divider().padding(.vertical, 5).padding(.horizontal, 10)
                    } else {
                        HStack(spacing: 6) {
                            Image(systemName: "checkmark").font(.system(size: 11, weight: .semibold)).opacity(item.checked ? 1 : 0)
                            Text(item.title).foregroundStyle(item.command == nil && item.children.isEmpty ? .secondary : .primary)
                            Spacer(minLength: 20)
                            if !item.children.isEmpty { Image(systemName: "chevron.right").font(.system(size: 10)) }
                            if item.id == "quit" { Text("⌘Q").foregroundStyle(.secondary) }
                        }
                        .font(.system(size: 13))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 3)
                    }
                }
            }
            .padding(.vertical, 6)
            .frame(width: width)
            .background(Color(nsColor: .windowBackgroundColor), in: RoundedRectangle(cornerRadius: 8))
            .overlay { RoundedRectangle(cornerRadius: 8).strokeBorder(Color.primary.opacity(0.15)) }
        }
        .frame(width: width + 20)
    }
}

extension NSColor {
    convenience init(hex: String) {
        let v = UInt32(hex.dropFirst(), radix: 16) ?? 0
        self.init(srgbRed: CGFloat((v >> 16) & 0xff) / 255, green: CGFloat((v >> 8) & 0xff) / 255, blue: CGFloat(v & 0xff) / 255, alpha: 1)
    }
}
