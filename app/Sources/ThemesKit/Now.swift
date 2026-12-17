import Foundation

/// A JSON value that can travel in a Sendable menu row: what a row writes into the settings file. `.null` removes the key.
public indirect enum JSONValue: Equatable, Sendable {
    case null
    case bool(Bool)
    case number(Double)
    case string(String)
    case array([JSONValue])
    case object([String: JSONValue])

    public init(_ any: Any?) {
        switch any {
        case nil, is NSNull: self = .null
        case let n as NSNumber: self = CFGetTypeID(n) == CFBooleanGetTypeID() ? .bool(n.boolValue) : .number(n.doubleValue)
        case let s as String: self = .string(s)
        case let a as [Any]: self = .array(a.map { JSONValue($0) })
        case let o as [String: Any]: self = .object(o.mapValues { JSONValue($0) })
        default: self = .null
        }
    }

    /// As JSONSerialization writes it; nil for `.null`, which takes the key out. A whole number is written as one.
    public var any: Any? {
        switch self {
        case .null: return nil
        case .bool(let b): return b
        case .number(let n): return n == n.rounded() && abs(n) < 1e15 ? Int(n) as Any : n
        case .string(let s): return s
        case .array(let a): return a.map { $0.any ?? NSNull() }
        case .object(let o): return o.compactMapValues { $0.any }
        }
    }
}

/// One key of the settings file and what to set it to.
public struct SettingWrite: Equatable, Sendable {
    public var keys: [String]
    public var value: JSONValue
    public init(_ keys: [String], _ value: JSONValue) {
        self.keys = keys
        self.value = value
    }
}

/// What the scene on show displays that a person may pick, as the mod's runtime writes it to `.themes-now.json`
/// (its src/SETTINGS.md, "On screen now"): Kalshi's markets, the planes an Air traffic view names, the day's games, a
/// Grandmasters pair's games, the satellites overhead, Find My's people. The menus list them at the end of the column
/// that chooses such a thing.
public struct NowItem: Equatable, Sendable {
    public var id: String
    public var label: String
    public var note: String
    public var isShown: Bool
    /// The scene Enter shows.
    public var applies: String
    /// The settings Enter writes, by the mod's chooseNow rule: an object merges one level down (a null inside takes
    /// that key out), any other value replaces its key; none, when the item is in force already.
    public var writes: [SettingWrite]
    public var find: String?
    public var isGame: Bool
    /// The pinned event or market a Kalshi item writes, for its Format column.
    public var kalshiEvent: String?
    public var kalshiMarket: String?
}

public struct NowSection: Equatable, Sendable {
    public var id: String
    public var title: String
    public var why: String?
    public var items: [NowItem]
}

public struct NowFile: Equatable, Sendable {
    public var scene: String?
    public var waiting: String?
    public var sections: [NowSection]

    public static let name = ".themes-now.json"

    public static func read(in folder: URL) -> NowFile? {
        (try? Data(contentsOf: folder.appendingPathComponent(name))).flatMap(parse)
    }

    public static func parse(_ data: Data) -> NowFile? {
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let sections = object["sections"] as? [[String: Any]] else { return nil }
        return parse(object: object, sections: sections)
    }

    public static func parse(object: [String: Any]) -> NowFile? {
        guard let sections = object["sections"] as? [[String: Any]] else { return nil }
        return parse(object: object, sections: sections)
    }

    static func parse(object: [String: Any], sections: [[String: Any]]) -> NowFile {
        NowFile(scene: object["scene"] as? String, waiting: object["waiting"] as? String, sections: sections.map { s in
            NowSection(id: s["id"] as? String ?? "", title: s["title"] as? String ?? "", why: s["why"] as? String,
                       items: (s["items"] as? [[String: Any]] ?? []).map { i in
                           let writes = i["writes"] as? [String: Any] ?? [:]
                           let kalshi = writes["kalshi"] as? [String: Any]
                           return NowItem(id: i["id"] as? String ?? "", label: i["label"] as? String ?? "", note: i["note"] as? String ?? "",
                                          isShown: (i["isShown"] as? Bool) == true, applies: i["applies"] as? String ?? "", writes: Self.writes(writes),
                                          find: i["find"] as? String, isGame: (i["isGame"] as? Bool) == true,
                                          kalshiEvent: kalshi?["event"] as? String, kalshiMarket: kalshi?["market"] as? String)
                       })
        })
    }

    /// An item's writes as single keys, as pick's writeNow sets them, in a fixed order.
    static func writes(_ object: [String: Any]) -> [SettingWrite] {
        var out: [SettingWrite] = []
        for key in object.keys.sorted() {
            if let inner = object[key] as? [String: Any] {
                for innerKey in inner.keys.sorted() { out.append(SettingWrite([key, innerKey], JSONValue(inner[innerKey]))) }
            } else {
                out.append(SettingWrite([key], JSONValue(object[key])))
            }
        }
        return out
    }
}
