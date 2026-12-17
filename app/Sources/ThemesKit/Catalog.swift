import Foundation

/// One option of a scene with options (the mod's src/SETTINGS.md, "Scenes with options"): a Style, Players. Its default
/// "turn" is All, in turn.
public struct SceneOption: Codable, Hashable, Sendable {
    public struct Value: Codable, Hashable, Sendable {
        public var id: String
        public var name: String
        public init(id: String, name: String) {
            self.id = id
            self.name = name
        }
    }

    public var key: String
    public var title: String
    public var `default`: String
    public var values: [Value]

    public init(key: String, title: String, default value: String, values: [Value]) {
        self.key = key
        self.title = title
        self.default = value
        self.values = values
    }
}

/// One choice of the mod's catalog.json: a scene, or Off; or one of the hidden drawings of a scene with options (a
/// form, from `forms`), which is listed nowhere and whose id still draws it.
public struct ThemeScene: Codable, Hashable, Identifiable, Sendable {
    public var id: String
    public var name: String
    public var theme: String?
    public var by: String?
    public var busy: Int?
    public var looks: [String]?
    /// A scene with options whose drawings each keep one window (Grandmasters' styles): listed under Light and Dark for
    /// the drawings each has, not under System, which lists the scenes that follow the computer.
    public var oneWay: Bool?
    public var tags: [String]?
    public var find: String?
    public var blurb: String
    /// The scene's SVG in scenes/, from hooks/catalog.ts; nil when the mod draws it at run time (a sky, Kalshi, the
    /// DSN, Lichess TV, the weather) or the build has not written one.
    public var file: String?
    /// What the mod draws it from at run time ("daylight", "kalshi", "weather"...), from hooks/catalog.ts.
    public var live: String?
    /// How a holiday scene is drawn ("Painted", "Pixel", "ASCII", "Live weather"), for the menus' Style column.
    public var style: String?
    /// What a scene with options lets a menu choose; empty for one that only follows the window.
    public var options: [SceneOption]?
    /// A form's scene, and the option values it stands for ({"style": "Pixel"}).
    public var of: String?
    public var values: [String: String]?

    public init(id: String, name: String, theme: String? = nil, by: String? = "you", busy: Int? = nil, looks: [String]? = nil, oneWay: Bool? = nil,
                tags: [String]? = nil, find: String? = nil, blurb: String = "", file: String? = nil, live: String? = nil, style: String? = nil,
                options: [SceneOption]? = nil, of: String? = nil, values: [String: String]? = nil) {
        self.id = id
        self.name = name
        self.theme = theme
        self.by = by
        self.busy = busy
        self.looks = looks
        self.oneWay = oneWay
        self.tags = tags
        self.find = find
        self.blurb = blurb
        self.file = file
        self.live = live
        self.style = style
        self.options = options
        self.of = of
        self.values = values
    }

    public var isOff: Bool { id == "off" }
    /// A scene with options a menu can choose.
    public var hasOptions: Bool { !(options ?? []).isEmpty }
    /// A scene with no looks of its own shows in either window, as the mod's build says.
    public var looksOrBoth: [String] { looks ?? ["light", "dark"] }
    /// Follows the computer's window: drawn both ways, and not a scene whose drawings each keep their own.
    public var isTwoWay: Bool { looksOrBoth.contains("light") && looksOrBoth.contains("dark") && oneWay != true }
    public var tagList: [String] { tags ?? [] }
    public func has(_ tag: String) -> Bool { tagList.contains(tag) }
    /// "Sports: Super Bowl LI" is "Super Bowl LI" inside its own type.
    public var shortName: String {
        if let theme, name.hasPrefix("\(theme): ") { return String(name.dropFirst(theme.count + 2)) }
        return name
    }
    /// The blurb without the "yours · " the catalog puts before the operator's own scenes.
    public var plainBlurb: String {
        if let range = blurb.range(of: " · ") { return String(blurb[range.upperBound...]) }
        return blurb
    }
    /// Drawn by the mod at run time, with no file to preview: the skies, Kalshi, the weather, the holidays drawn for
    /// the day (live "holiday"), Live Earth, Find My.
    public var isDrawnLive: Bool { !isOff && (file ?? "").isEmpty }
    /// What the mod draws it from at run time, as hooks/catalog.ts says; for a catalog read without it (the parity
    /// tests' catalog.json), the kind its id names.
    public var liveKind: String? {
        if let live, !live.isEmpty { return live }
        if id.hasPrefix("sky-") { return String(id.dropFirst(4)) }
        if id.hasPrefix("air-") || id.hasPrefix("earth-") { return id }
        return ["kalshi": "kalshi", "lichess-tv": "lichess", "dsn": "dsn", "network": "net", "findmy": "findmy"][id]
    }
    public var busyDots: String { ThemeMenu.busyDots(busy ?? 0) }
}

public struct Catalog: Sendable, Equatable {
    public var defaultID: String
    public var choices: [ThemeScene]
    /// The hidden drawings of the scenes with options, each `of` its scene.
    public var forms: [ThemeScene]

    public init(defaultID: String, choices: [ThemeScene], forms: [ThemeScene] = []) {
        self.defaultID = defaultID
        self.choices = choices
        self.forms = forms
    }

    /// Every scene but Off.
    public var scenes: [ThemeScene] { choices.filter { !$0.isOff } }
    /// Each type once, in catalog order.
    public var types: [String] {
        var seen = Set<String>(), out: [String] = []
        for theme in choices.compactMap(\.theme) where !theme.isEmpty && seen.insert(theme).inserted { out.append(theme) }
        return out
    }
    public func scene(_ id: String) -> ThemeScene? { choices.first { $0.id == id } }
    public func form(_ id: String) -> ThemeScene? { forms.first { $0.id == id } }
    /// A choice or a form: anything a saved choice may name.
    public func drawing(_ id: String) -> ThemeScene? { scene(id) ?? form(id) }
    /// The scene a choice belongs to: a form's scene, else itself.
    public func sceneOf(_ id: String) -> String { form(id)?.of ?? id }
    public func forms(of scene: String) -> [ThemeScene] { forms.filter { $0.of == scene } }

    /// catalog.json for the choices, and hooks/catalog.ts for each scene's file (catalog.json does not carry it).
    public static func load(from folders: Folders) throws -> Catalog {
        let data = try Data(contentsOf: folders.catalogJSON)
        var catalog = try parse(json: data)
        if let ts = try? String(contentsOf: folders.catalogTS, encoding: .utf8) {
            let files = Catalog.files(fromCatalogTS: ts)
            for index in catalog.choices.indices {
                if let entry = files[catalog.choices[index].id] {
                    catalog.choices[index].file = entry.file.isEmpty ? nil : entry.file
                    catalog.choices[index].live = entry.live
                }
            }
            for index in catalog.forms.indices {
                if let entry = files[catalog.forms[index].id] {
                    catalog.forms[index].file = entry.file.isEmpty ? nil : entry.file
                    catalog.forms[index].live = entry.live
                }
            }
        }
        return catalog
    }

    public static func parse(json data: Data) throws -> Catalog {
        struct Raw: Decodable { var `default`: String?; var choices: [ThemeScene]; var forms: [ThemeScene]? }
        let raw = try JSONDecoder().decode(Raw.self, from: data)
        return Catalog(defaultID: raw.default ?? raw.choices.first?.id ?? "off", choices: raw.choices, forms: raw.forms ?? [])
    }

    /// Each entry of hooks/catalog.ts is one line: `{ id: "friends", ..., file: "snow-pines-friends-mavyon.svg", ... }`.
    public static func files(fromCatalogTS text: String) -> [String: (file: String, live: String?)] {
        var out: [String: (file: String, live: String?)] = [:]
        let id = try! NSRegularExpression(pattern: #"^\s*\{\s*id:\s*"([^"]+)""#)
        let file = try! NSRegularExpression(pattern: #"\bfile:\s*"([^"]*)""#)
        let live = try! NSRegularExpression(pattern: #"\blive:\s*"([^"]*)""#)
        func first(_ regex: NSRegularExpression, in line: String) -> String? {
            let range = NSRange(line.startIndex..., in: line)
            guard let match = regex.firstMatch(in: line, range: range), let r = Range(match.range(at: 1), in: line) else { return nil }
            return String(line[r])
        }
        for line in text.split(separator: "\n", omittingEmptySubsequences: true).map(String.init) {
            guard let key = first(id, in: line), let path = first(file, in: line) else { continue }
            out[key] = (path, first(live, in: line))
        }
        return out
    }
}
