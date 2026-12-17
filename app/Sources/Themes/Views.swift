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

/// Where a picture comes from: the decoded picture if it is in memory now, and a way to wait for it.
struct StillSource {
    var now: (ThemeScene, String, Edges?, PictureForm) -> CGImage? = { _, _, _, _ in nil }
    var load: (ThemeScene, String, Edges?, PictureForm) async -> CGImage? = { _, _, _, _ in nil }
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
                           stills: StillSource(now: { model.stills.now($0, scheme: $1, strip: $2, form: $3) },
                                               load: { await model.stills.load($0, scheme: $1, strip: $2, form: $3) }),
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
        .frame(minWidth: 1000, minHeight: 620)
        .background(Theme.canvas)
        .tint(Theme.accent)
    }
}

/// No mod found: one line, and the command that installs it, to select or copy.
struct MissingMod: View {
    @State private var copied = false

    var body: some View {
        VStack(spacing: Theme.Space.l) {
            AppMark(size: 72)
                .shadow(color: .black.opacity(0.18), radius: 8, y: 4)
            Text(ModInstall.missing)
                .font(.system(size: 15, weight: .semibold))
            HStack(spacing: Theme.Space.s) {
                Text(ModInstall.command)
                    .font(.system(size: 12, design: .monospaced))
                    .textSelection(.enabled)
                    .padding(.horizontal, Theme.Space.m)
                    .padding(.vertical, Theme.Space.s)
                    .background(Theme.well, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                    .overlay { RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Theme.hairline) }
                Button {
                    NSPasteboard.general.clearContents()
                    NSPasteboard.general.setString(ModInstall.command, forType: .string)
                    copied = true
                } label: {
                    Label(copied ? "Copied" : "Copy", systemImage: copied ? "checkmark" : "doc.on.doc")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Theme.onAccent)
                        .padding(.horizontal, Theme.Space.m)
                        .padding(.vertical, 7)
                        .background(Theme.accentFill, in: Capsule())
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("copy-install")
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Theme.canvas)
    }
}

/// Show, Type and Look down the side; the scenes as a grid of posters; the chosen scene, moving, with its controls.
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
                .frame(width: 240, alignment: .leading)
                .clipped()
                .background(Theme.panel)
            // the dividers run up under the window's buttons with the panels
            Rectangle().fill(Theme.hairline).frame(width: 1).ignoresSafeArea(.container, edges: .top)
            SceneGrid(state: state, query: query, stills: stills, place: place, scheme: scheme, folders: folders, act: act)
                .frame(maxWidth: .infinity, minHeight: 0, maxHeight: .infinity)
                .background(Theme.canvas)
            Rectangle().fill(Theme.hairline).frame(width: 1).ignoresSafeArea(.container, edges: .top)
            DetailPane(detail: state.detail, failure: state.failure, notice: state.notice, typed: state.typed, strip: state.strip, stills: stills, place: place,
                       scheme: scheme, folders: folders, act: act)
                .frame(width: 340)
                .background(Theme.panel)
        }
    }
}

// MARK: sidebar

struct Sidebar: View {
    var state: BrowseState
    var act: BrowseActions
    @Environment(\.isSnapshot) private var isSnapshot

    /// Show's kinds, each with its mark.
    static func symbol(show: String) -> String {
        switch show {
        case "event": return "star"
        case "live": return "dot.radiowaves.left.and.right"
        case "replay": return "gobackward"
        case "playable": return "gamecontroller"
        default: return "square.grid.2x2"
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            Heading("Look")
            // the look as one segmented row: a chip for each, the chosen one raised
            HStack(spacing: 2) {
                ForEach(state.lookRows) { row in
                    Segment(label: row.label, selected: state.look == row.key, help: row.count.map { "\($0) scenes" } ?? "") { act.perform(.look(row.key)) }
                        .accessibilityIdentifier("look-\(row.label)")
                }
            }
            .padding(2)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .padding(.horizontal, Theme.Space.m)
            .padding(.bottom, Theme.Space.m)
            Scroll(isSnapshot: isSnapshot) {
                VStack(alignment: .leading, spacing: 1) {
                    Heading("Show")
                    ForEach(state.list.showRows) { row in
                        SidebarRow(label: row.label, count: row.count, selected: state.show == (row.show ?? ""), dim: false, help: row.note,
                                   icon: .glyph(Self.symbol(show: row.show ?? ""))) { act.perform(row.set) }
                            .accessibilityIdentifier("show-\(row.label)")
                    }
                    // Random and Off: a one-off scene of the kind at the look, and the app's own look
                    ForEach(state.list.showActs) { row in
                        SidebarRow(label: row.label, count: nil, selected: row.cur, dim: false, help: row.note,
                                   icon: .glyph(row.kind == .random ? "shuffle" : "power")) { act.run(row) }
                            .accessibilityIdentifier("show-\(row.label)")
                    }
                    Heading("Type").padding(.top, Theme.Space.m)
                    ForEach(state.list.typeRows) { row in
                        SidebarRow(label: row.label, count: row.count, selected: state.type == row.key, dim: row.dim, help: row.note,
                                   icon: .tile(row.key.isEmpty ? nil : row.label)) { act.perform(row.set) }
                            .accessibilityIdentifier("type-\(row.label)")
                    }
                    Heading("Settings").padding(.top, Theme.Space.m)
                    SettingsSection(settings: state.settings, act: act)
                }
                .padding(.bottom, Theme.Space.l)
            }
        }
        .padding(.top, Theme.Space.s)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }
}

/// One of the look's choices, in its segmented row.
struct Segment: View {
    var label: String
    var selected: Bool
    var help: String
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            Text(label)
                .font(.system(size: 12, weight: selected ? .semibold : .regular))
                .lineLimit(1)
                .foregroundStyle(selected ? Theme.onAccent : Color.primary)
                .frame(maxWidth: .infinity)
                .padding(.vertical, 4)
                .background {
                    if selected {
                        RoundedRectangle(cornerRadius: 6, style: .continuous).fill(Theme.accentFill)
                            .shadow(color: .black.opacity(0.12), radius: 1, y: 0.5)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .help(help)
    }
}

/// Show's settings in the sidebar, one grouped box: the holidays in season, the place the live scenes are drawn for
/// (the current location or a city typed), and the shuffle.
struct SettingsSection: View {
    var settings: SettingsState
    var act: BrowseActions

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack {
                Text("Holidays in season").font(.system(size: 13))
                Spacer(minLength: Theme.Space.xs)
                Switch(on: settings.holidays) { act.setHolidays($0) }
                    .accessibilityIdentifier("holidays")
            }
            .padding(.vertical, Theme.Space.s)
            Divider()
            VStack(alignment: .leading, spacing: Theme.Space.s) {
                HStack(spacing: 6) {
                    Text("Place").font(.system(size: 13))
                    Spacer(minLength: Theme.Space.xs)
                    Text(settings.place).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(1)
                }
                Chip(selected: settings.isHere, help: "rounded to about 5 km", action: act.useCurrentLocation) {
                    Label("Current location", systemImage: "location.fill")
                }
                .accessibilityIdentifier("place-here")
                if let location = settings.location {
                    Text(location).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1...3)
                }
                FieldText(placeholder: "City", text: settings.placeTyped, set: { act.typeIn("place-at", $0) }, submit: {})
                    .accessibilityIdentifier("place-city")
                ForEach(settings.placeRows) { row in
                    SidebarRow(label: row.label, count: nil, selected: false, dim: false, help: row.note, icon: .glyph("mappin"), inset: 0) { act.run(row) }
                        .accessibilityIdentifier("place-\(row.label)")
                }
                if let message = settings.placeMessage {
                    Text(message).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1...2)
                }
            }
            .padding(.vertical, Theme.Space.s)
            // Shuffle: how often the scene changes by itself, then from what; each pick is written at once
            ForEach(settings.shuffle) { column in
                Divider()
                VStack(alignment: .leading, spacing: 6) {
                    Text(column.key == "shuffle-every" ? "Shuffle every" : "Shuffle from").font(.system(size: 13))
                    MenuChoice(selection: column.current?.key ?? column.rows.first?.key ?? "", options: column.rows.map { ($0.key, $0.label) }, width: nil) { key in
                        if let row = column.rows.first(where: { $0.key == key }) { act.setting("shuffle", column.key, row) }
                    }
                    .accessibilityIdentifier(column.key)
                }
                .padding(.vertical, Theme.Space.s)
            }
        }
        .padding(.horizontal, Theme.Space.m)
        .padding(.vertical, Theme.Space.xs)
        .background(Theme.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.hairline) }
        .padding(.horizontal, Theme.Space.m)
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
        .padding(.horizontal, Theme.Space.s)
        .padding(.vertical, 5)
        .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 7, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 7, style: .continuous).strokeBorder(Theme.hairline) }
    }
}

/// A section's heading: small and quiet, above its rows.
struct Heading: View {
    var text: String
    init(_ text: String) { self.text = text }

    var body: some View {
        Text(text)
            .font(.system(size: 11, weight: .semibold))
            .foregroundStyle(.tertiary)
            .padding(.horizontal, Theme.Space.l)
            .padding(.top, Theme.Space.xs)
            .padding(.bottom, Theme.Space.xs)
    }
}

/// What leads a sidebar row: a type's coloured tile, or a plain mark the same width.
enum RowIcon {
    case tile(String?)
    case glyph(String)
}

struct SidebarRow: View {
    var label: String
    var count: Int?
    var selected: Bool
    var dim: Bool
    var help: String
    var icon: RowIcon? = nil
    var inset: CGFloat = Theme.Space.s
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.Space.s) {
                switch icon {
                case .tile(let type): TypeTile(type: type, size: 20).opacity(dim ? 0.45 : 1)
                case .glyph(let symbol):
                    Image(systemName: symbol).font(.system(size: 12, weight: .medium)).foregroundStyle(selected ? Theme.accent : .secondary).frame(width: 20)
                case nil: EmptyView()
                }
                Text(label).lineLimit(1)
                Spacer(minLength: Theme.Space.xs)
                if let count { Badge(count: count, strong: selected) }
            }
            .font(.system(size: 13, weight: selected ? .semibold : .regular))
            .foregroundStyle(dim ? .tertiary : .primary)
            .padding(.horizontal, Theme.Space.s)
            .padding(.vertical, 4)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(selected ? Theme.selection : .clear, in: RoundedRectangle(cornerRadius: 7, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .padding(.horizontal, inset)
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
                .foregroundStyle(selected ? Theme.onAccent : Color.primary)
                .lineLimit(1)
                .fixedSize()
                .padding(.horizontal, 10)
                .padding(.vertical, 4)
                .background(selected ? Theme.accentFill : Theme.well, in: Capsule())
                .overlay { Capsule().strokeBorder(selected ? Color.clear : Theme.hairline) }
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
        VStack(alignment: .leading, spacing: Theme.Space.m) {
            HStack(spacing: Theme.Space.m) {
                SearchField(text: query)
                    .frame(maxWidth: 340)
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
                                    if let count = row.count { Text("\(count)").monospacedDigit().opacity(0.6) }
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
                LazyVGrid(columns: [GridItem(.adaptive(minimum: 118, maximum: 172), spacing: 18, alignment: .top)], alignment: .leading, spacing: 22) {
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
                // room for a chosen card's ring and its shadow
                .padding(.vertical, 6)
                .padding(.horizontal, 6)
            }
            .padding(.horizontal, -6)
        }
        .padding(.horizontal, Theme.Space.l + Theme.Space.xs)
        .padding(.top, Theme.Space.l)
    }
}

/// A row of chips with its title, wrapping onto more lines when it is wider than the grid.
struct ChipRow<Content: View>: View {
    var title: String
    @ViewBuilder var content: Content

    var body: some View {
        HStack(alignment: .top, spacing: Theme.Space.s) {
            Text(title).font(.system(size: 12, weight: .medium)).foregroundStyle(.secondary).padding(.top, 5)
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
        HStack(spacing: Theme.Space.s) {
            Image(systemName: "magnifyingglass").foregroundStyle(.secondary)
            if isSnapshot {
                Text(text.wrappedValue.isEmpty ? "Search" : text.wrappedValue).foregroundStyle(text.wrappedValue.isEmpty ? .tertiary : .primary)
                Spacer()
            } else {
                TextField("Search", text: text)
                    .textFieldStyle(.plain)
                    .accessibilityIdentifier("search")
                if !text.wrappedValue.isEmpty {
                    Button { text.wrappedValue = "" } label: { Image(systemName: "xmark.circle.fill").foregroundStyle(.tertiary) }
                        .buttonStyle(.plain)
                        .accessibilityIdentifier("search-clear")
                }
            }
        }
        .font(.system(size: 13))
        .padding(.horizontal, 10)
        .padding(.vertical, 6)
        .background(Theme.well, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(Theme.hairline) }
        .shadow(color: .black.opacity(0.04), radius: 1, y: 1)
    }
}

/// A card: the scene's poster, its two side gutters where it draws its subject, then its name, and its type when the
/// grid holds more than one.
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

    static let corner: CGFloat = 10

    var body: some View {
        let _ = Probe.count("card-body")
        let shape = RoundedRectangle(cornerRadius: Self.corner, style: .continuous)
        VStack(alignment: .leading, spacing: Theme.Space.s) {
            ScenePicture(scene: drawing, scheme: scheme, strip: strip, form: .poster, stills: stills, playing: { place.onCard(scene.id) }, folders: folders, compact: true)
                .aspectRatio(Poster.standard.aspect, contentMode: .fit)
                .clipShape(shape)
                .overlay { shape.strokeBorder(Color.primary.opacity(0.10), lineWidth: 0.5) }
                // the shadow is cast by a plain shape behind the picture, which costs far less to draw than the picture's own
                .background { shape.fill(Color(nsColor: NSColor(hex: ScenePage.background(scheme)))).shadow(color: .black.opacity(0.16), radius: 5, y: 3) }
                // a scene the look hides is washed with the canvas: an opacity on the card would apply to each layer
                // of the picture apart, and the opaque ones under it would add back up to nearly full strength
                .overlay { if dim { shape.fill(Theme.canvas.opacity(0.6)) } }
                .overlay {
                    if selected {
                        RoundedRectangle(cornerRadius: Self.corner + 4, style: .continuous).strokeBorder(Theme.accent, lineWidth: 2.5).padding(-4)
                    }
                }
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 5) {
                    if onShow { Circle().fill(Theme.accent).frame(width: 7, height: 7) }
                    Text(scene.shortName).font(.system(size: 12.5, weight: selected ? .semibold : .medium)).lineLimit(1).truncationMode(.tail)
                }
                if showType, let theme = scene.theme {
                    HStack(spacing: 5) {
                        TypeTile(type: theme, size: 13)
                        Text(theme).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1)
                    }
                }
            }
            .padding(.horizontal, 2)
            .opacity(dim ? 0.5 : 1)
        }
        .contentShape(Rectangle())
        // one hover handler for the lift and the preview: a second onHover on the same view never hears the pointer
        .modifier(Lift(enabled: !dim) { act.hover(scene.id, $0) })
        // a click is Enter: the scene shows at once
        .onTapGesture { act.select(scene.id) }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(scene.name)
        .accessibilityAddTraits(selected ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { act.select(scene.id) }
        .accessibilityIdentifier("scene-\(scene.id)")
    }
}

/// A scene's picture, as a poster (cards) or the whole window (the detail): its still, the shared preview playing over
/// it when this is where it plays, or for a scene the mod draws at run time, a placeholder. The still comes decoded
/// from memory when it is there, else it is loaded off the main thread once the picture is on screen.
struct ScenePicture: View {
    var scene: ThemeScene
    var scheme: String
    var strip: Edges?
    var form: PictureForm = .window
    var stills: StillSource
    var playing: () -> Bool
    var folders: Folders
    var compact: Bool
    @State private var loaded: (key: String, image: CGImage)?
    @Environment(\.isSnapshot) private var isSnapshot

    var body: some View {
        let _ = Probe.count("picture-body")
        let key = StillStore.key(scene, scheme, strip, form)
        let image = loaded?.key == key ? loaded?.image : stills.now(scene, scheme, strip, form)
        ZStack {
            Rectangle().fill(Color(nsColor: NSColor(hex: ScenePage.background(scheme))))
            if scene.isDrawnLive {
                LivePlaceholder(scene: scene, scheme: scheme, compact: compact)
            } else if let image {
                // a poster of the strip moved is wider than the card's: it fits, on the window's colour
                Image(decorative: image, scale: 2).resizable().aspectRatio(contentMode: form == .poster ? .fit : .fill)
            } else if isSnapshot {
                SampleArt(seed: scene.id, scheme: scheme, form: form)
            }
            if !isSnapshot && !scene.isDrawnLive {
                PreviewOverlay(scene: scene, scheme: scheme, strip: strip, form: form, folders: folders, playing: playing)
            }
        }
        .task(id: key) {
            guard !scene.isDrawnLive, image == nil else { return }
            if let image = await stills.load(scene, scheme, strip, form) { loaded = (key, image) }
        }
    }
}

/// The shared preview over a picture, when this is where it plays. Only this small view asks, so a hover redraws it
/// and not its card.
struct PreviewOverlay: View {
    var scene: ThemeScene
    var scheme: String
    var strip: Edges?
    var form: PictureForm
    var folders: Folders
    var playing: () -> Bool

    var body: some View {
        let _ = Probe.count("overlay-body")
        if playing() {
            // the preview is only to look at: the card under it keeps the pointer and clicks, the grid its scrolls
            PreviewSlot(scene: scene, scheme: scheme, strip: strip, form: form, folders: folders, active: true)
                .allowsHitTesting(false)
        }
    }
}

/// The scenes the mod draws at run time (skies, Kalshi, the DSN, Lichess TV, the weather, air traffic, Find My) have
/// no file to preview: their mark on a wash of their type's colour.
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
        default: return TypeStyle.of(scene.theme).symbol
        }
    }

    var body: some View {
        let tint = TypeStyle.of(scene.theme).color
        if compact {
            mark(tint)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .background(LinearGradient(colors: [tint.opacity(scheme == "dark" ? 0.30 : 0.22), tint.opacity(0.04)], startPoint: .top, endPoint: .bottom))
        } else {
            // the window's shape: the mark in the right gutter, where the scene draws, clear of the chat
            GeometryReader { g in
                mark(tint).position(x: g.size.width * 0.855, y: g.size.height * 0.45)
            }
            .background(LinearGradient(colors: [tint.opacity(scheme == "dark" ? 0.30 : 0.22), tint.opacity(0.04)], startPoint: .top, endPoint: .bottom))
        }
    }

    func mark(_ tint: Color) -> some View {
        VStack(spacing: compact ? Theme.Space.m : Theme.Space.s) {
            Image(systemName: symbol)
                .font(.system(size: compact ? 30 : 26, weight: .light))
                .foregroundStyle(tint)
                // every mark the same height, so the Live pills line up across the grid
                .frame(height: compact ? 40 : 34)
            HStack(spacing: 4) {
                Circle().fill(Color(nsColor: .systemRed)).frame(width: 5, height: 5)
                Text("Live")
            }
            .font(.system(size: compact ? 10 : 11, weight: .semibold))
            .foregroundStyle(scheme == "dark" ? Color.white.opacity(0.75) : Color.black.opacity(0.6))
            .padding(.horizontal, 7)
            .padding(.vertical, 2.5)
            .background((scheme == "dark" ? Color.white : Color.black).opacity(0.08), in: Capsule())
        }
    }
}

/// Made-up art for snapshot pictures, so screenshots never need WebKit or a real scene: in a poster, two panels.
struct SampleArt: View {
    var seed: String
    var scheme: String
    var form: PictureForm = .window

    var body: some View {
        if form == .poster {
            let panels = Poster.standard.panels
            GeometryReader { g in
                HStack(spacing: g.size.width / Poster.standard.width) {
                    art(0).frame(width: g.size.width * panels[0].width / Poster.standard.width)
                    art(1).frame(width: g.size.width * panels[1].width / Poster.standard.width)
                }
            }
            .background(Color(nsColor: NSColor(hex: ScenePage.seam(scheme))))
        } else {
            art(0)
        }
    }

    func art(_ part: Int) -> some View {
        let h = Double(abs(seed.hashValue % 1000)) / 1000
        let hue = Double(seed.unicodeScalars.reduce(0) { ($0 * 31 + Int($1.value)) % 997 }) / 997
        let dark = scheme == "dark"
        return GeometryReader { g in
            ZStack {
                LinearGradient(colors: [Color(hue: hue, saturation: 0.45, brightness: dark ? 0.22 : 0.92),
                                        Color(hue: hue, saturation: 0.55, brightness: dark ? 0.12 : 0.78)], startPoint: .top, endPoint: .bottom)
                Circle().fill(Color(hue: (hue + 0.12).truncatingRemainder(dividingBy: 1), saturation: 0.5, brightness: dark ? 0.85 : 0.55).opacity(0.85))
                    .frame(width: min(g.size.width, g.size.height) * (part == 0 ? 0.34 : 0.22))
                    .position(x: g.size.width * (part == 0 ? 0.62 : 0.4), y: g.size.height * (part == 0 ? 0.22 : 0.4))
                Path { p in
                    p.move(to: CGPoint(x: 0, y: g.size.height))
                    for i in 0...8 {
                        let x = g.size.width * Double(i) / 8
                        p.addLine(to: CGPoint(x: x, y: g.size.height * (0.62 + 0.14 * sin(Double(i + part * 3) * 1.7 + hue * 9 + h))))
                    }
                    p.addLine(to: CGPoint(x: g.size.width, y: g.size.height))
                }
                .fill(Color(hue: hue, saturation: 0.6, brightness: dark ? 0.08 : 0.45).opacity(0.9))
            }
        }
    }
}

/// A faint chat column over the detail's picture, where Claude puts the conversation, so the picture reads as the
/// backdrop behind it: a question, a few lines of answer, the box to type in.
struct ChatMock: View {
    var scheme: String

    var body: some View {
        let ink: Color = scheme == "dark" ? .white : .black
        GeometryReader { g in
            let w = g.size.width, h = g.size.height
            // the clear middle every scene keeps runs from 25% to 79% of the width; the column sits inside it
            let left = w * 0.335, width = w * 0.37
            let line = max(h * 0.016, 2)
            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: h * 0.025, style: .continuous).fill(ink.opacity(0.09))
                    .frame(width: width * 0.52, height: h * 0.075)
                    .offset(x: left + width * 0.48, y: h * 0.09)
                ForEach(0..<5, id: \.self) { i in
                    Capsule().fill(ink.opacity(0.07))
                        .frame(width: width * [0.96, 0.9, 0.94, 0.7, 0.82][i], height: line)
                        .offset(x: left, y: h * (0.23 + 0.05 * Double(i)) + (i >= 3 ? h * 0.04 : 0))
                }
                RoundedRectangle(cornerRadius: h * 0.025, style: .continuous).fill(ink.opacity(0.09))
                    .frame(width: width * 0.4, height: h * 0.06)
                    .offset(x: left + width * 0.6, y: h * 0.56)
                RoundedRectangle(cornerRadius: h * 0.035, style: .continuous)
                    .fill(ink.opacity(0.05))
                    .overlay { RoundedRectangle(cornerRadius: h * 0.035, style: .continuous).strokeBorder(ink.opacity(0.14), lineWidth: 0.75) }
                    .frame(width: width, height: h * 0.11)
                    .offset(x: left, y: h * 0.82)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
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
            let look = scheme(d.drawing)
            let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
            VStack(alignment: .leading, spacing: Theme.Space.l) {
                ScenePicture(scene: d.drawing, scheme: look, strip: Edges.of(d.drawing, strip), form: .window, stills: stills, playing: place.inDetail,
                             folders: folders, compact: false)
                    .aspectRatio(16 / 10, contentMode: .fit)
                    .overlay { ChatMock(scheme: look) }
                    .clipShape(shape)
                    .overlay { shape.strokeBorder(Color.primary.opacity(0.10), lineWidth: 0.5) }
                    .background { shape.fill(Color(nsColor: NSColor(hex: ScenePage.background(look)))).shadow(color: .black.opacity(0.18), radius: 8, y: 4) }
                    .accessibilityIdentifier("preview")
                VStack(alignment: .leading, spacing: Theme.Space.s) {
                    Text(d.scene.shortName).font(.system(size: 20, weight: .bold)).lineLimit(2)
                    if let theme = d.scene.theme {
                        HStack(spacing: 6) {
                            TypeTile(type: theme, size: 18)
                            Text(theme).font(.system(size: 13, weight: .medium)).foregroundStyle(.secondary)
                        }
                    }
                    Flow(spacing: 6) {
                        if d.isOnShow { Pill(tint: Theme.accent) { Circle().fill(Theme.accent).frame(width: 6, height: 6); Text("On show") } }
                        if let busy = d.scene.busy { Pill { Text("Busy"); BusyDots(level: busy) } }
                        ForEach(d.scene.looksOrBoth, id: \.self) { look in
                            Pill { Image(systemName: look == "dark" ? "moon.fill" : "sun.max.fill"); Text(look.capitalized) }
                        }
                        ForEach(Self.tags(d.scene), id: \.0) { tag in
                            Pill { Image(systemName: tag.1); Text(tag.0) }
                        }
                    }
                    .padding(.top, 2)
                }
                // the scene's own columns, as the menus list them on its place; a click on a row is Enter on it
                Scroll(isSnapshot: isSnapshot) {
                    VStack(alignment: .leading, spacing: Theme.Space.m) {
                        ForEach(Self.groups(d.controls), id: \.first!.id) { group in
                            if group.count == 1, group[0].style == .list {
                                ListBox(control: group[0], typed: typed[group[0].key] ?? "", act: act)
                            } else {
                                SettingsBox(controls: group, act: act)
                            }
                        }
                        if let notice { Text(notice).font(.system(size: 11)).foregroundStyle(.secondary).lineLimit(1...3) }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.bottom, Theme.Space.s)
                }
                if let failure { Text(failure).font(.system(size: 11)).foregroundStyle(.red).lineLimit(2) }
            }
            .padding(Theme.Space.l)
            .padding(.top, Theme.Space.xs)
            .frame(maxHeight: .infinity, alignment: .top)
        } else {
            Color.clear
        }
    }

    /// The kinds a scene is, as Show names them, each with its mark.
    static func tags(_ scene: ThemeScene) -> [(String, String)] {
        [("live", "Live", "dot.radiowaves.left.and.right"), ("replay", "Replay", "gobackward"), ("playable", "Playable", "gamecontroller"), ("event", "Event", "star")]
            .filter { scene.tagList.contains($0.0) }.map { ($0.1, $0.2) }
    }

    /// The controls in the menus' order, a run of pop-ups and switches in one box, each list in a box of its own.
    static func groups(_ controls: [DetailControl]) -> [[DetailControl]] {
        var out: [[DetailControl]] = []
        for control in controls {
            if control.style != .list, let last = out.last, last.allSatisfy({ $0.style != .list }) {
                out[out.count - 1].append(control)
            } else {
                out.append([control])
            }
        }
        return out
    }
}

/// A run of a scene's settings in one box, titles in one column and their values lined up in the next: a pop-up of a
/// column's values, or a button that writes one setting.
struct SettingsBox: View {
    var controls: [DetailControl]
    var act: BrowseActions

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(controls.enumerated()), id: \.element.id) { index, control in
                if index > 0 { Divider() }
                ControlView(control: control, typed: "", act: act)
                    .padding(.vertical, 7)
            }
        }
        .padding(.horizontal, Theme.Space.m)
        .padding(.vertical, 3)
        .background(Theme.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.hairline) }
    }
}

/// One of a scene's columns as a list, in its own box under its title, with a field when the column has one.
struct ListBox: View {
    var control: DetailControl
    var typed: String
    var act: BrowseActions

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(control.title).font(.system(size: 11, weight: .semibold)).foregroundStyle(.secondary).padding(.leading, 4)
            ControlView(control: control, typed: typed, act: act)
                .padding(.horizontal, 10)
                .padding(.vertical, Theme.Space.s)
                .background(Theme.well, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                .overlay { RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Theme.hairline) }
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

    /// The titles' column in a settings box.
    static let titleWidth: CGFloat = 92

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
            HStack(spacing: Theme.Space.s) {
                Text(control.title).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(1).frame(width: Self.titleWidth, alignment: .leading)
                MenuChoice(selection: control.selected ?? control.rows.first?.key ?? "", options: control.rows.map { ($0.key, $0.label) }, width: nil) { key in
                    if let row = control.rows.first(where: { $0.key == key }) { act.click(control.key, row) }
                }
                .accessibilityIdentifier("control-\(control.title)")
            }
        case .action:
            if let row = control.rows.first {
                // "Callouts: on": the setting's name in the titles' column, its value on the button that changes it
                let parts = row.label.components(separatedBy: ": ")
                HStack(spacing: Theme.Space.s) {
                    if parts.count == 2 {
                        Text(parts[0]).font(.system(size: 12)).foregroundStyle(.secondary).lineLimit(1).frame(width: Self.titleWidth, alignment: .leading)
                    }
                    Button { act.click(control.key, row) } label: {
                        HStack(spacing: 6) {
                            Text(parts.count == 2 ? parts[1] : row.label).lineLimit(1)
                            Spacer(minLength: Theme.Space.xs)
                            Image(systemName: "arrow.triangle.2.circlepath").font(.system(size: 10, weight: .semibold)).foregroundStyle(.secondary)
                        }
                        .font(.system(size: 12))
                        .padding(.horizontal, Theme.Space.s)
                        .padding(.vertical, 4)
                        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .help(row.note)
                    .accessibilityIdentifier("control-\(row.label)")
                }
            }
        case .list:
            VStack(alignment: .leading, spacing: 2) {
                if control.text != nil {
                    FieldText(placeholder: placeholder, text: typed, set: { act.typeIn(control.key, $0) }, submit: { act.submit(control.key) })
                        .frame(maxWidth: .infinity)
                        .padding(.bottom, Theme.Space.xs)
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

/// A row of a column, drawn by what a click on it does: a value or a scene with its radio (filled when in force), a
/// row that opens a column with its chevron (down while open), Random with its shuffle mark.
struct RowButton: View {
    var row: MenuRow
    var isOpen: Bool
    var action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: Theme.Space.s) {
                switch row.kind {
                case .branch:
                    Image(systemName: isOpen ? "chevron.down" : "chevron.right").font(.system(size: 10, weight: .semibold))
                        .foregroundStyle(isOpen ? Theme.accent : .secondary).frame(width: 15)
                case .random:
                    Image(systemName: "shuffle").font(.system(size: 11)).foregroundStyle(.secondary).frame(width: 15)
                default:
                    Image(systemName: row.cur ? "largecircle.fill.circle" : "circle").foregroundStyle(row.cur ? Theme.accent : .secondary).frame(width: 15)
                }
                Text(row.label).lineLimit(1).fontDesign(row.key.hasPrefix("team:") ? .monospaced : .default)
                Spacer(minLength: 0)
                if let count = row.count { Badge(count: count) }
            }
            .font(.system(size: 13, weight: isOpen || row.cur ? .semibold : .regular))
            .foregroundStyle(row.dim ? .tertiary : .primary)
            .padding(.vertical, 4)
            .padding(.horizontal, 6)
            .background(isOpen ? Theme.selection : .clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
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
                Text(options.first { $0.0 == selection }?.1 ?? selection).lineLimit(1)
                Spacer()
                Image(systemName: "chevron.up.chevron.down").font(.system(size: 10))
            }
            .font(.system(size: 12))
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .frame(width: width.map { $0 - 20 })
            .frame(maxWidth: width == nil ? .infinity : nil, alignment: .leading)
            .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 6, style: .continuous))
        } else {
            Picker("", selection: Binding(get: { selection }, set: { choose($0) })) {
                ForEach(options, id: \.0) { Text($0.1).tag($0.0) }
            }
            .labelsHidden()
            .pickerStyle(.menu)
            .controlSize(.small)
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
            Capsule().fill(on ? Theme.accent : Color.primary.opacity(0.2))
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
