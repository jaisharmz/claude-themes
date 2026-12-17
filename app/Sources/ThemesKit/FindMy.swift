import Foundation

// Find My, read the way a screen reader reads it: the People, Devices and Items lists and the map's pins as the
// Find My app shows them on screen, through the macOS accessibility tree (the app target's FindMyReader walks the
// tree; everything here is pure, so the tests read a fixture of the tree's text). Nothing comes from Find My's
// caches or the keychain, and nothing leaves the Mac: the snapshot is written to the mod's settings folder as
// .themes-findmy.json, mode 600, for the theme mod's "Find My: around you" scene, and only while that scene asks for
// it through .themes-findmy-wanted.json.
//
// What the tree gives (macOS 26.6, Dec 13):
// - each list row as one text: "Name, Rivermont, CA , 2 min. ago, 0.3 mi", "Name, Home , Now, 0 mi",
//   "Name, Address Unavailable , Now, 0 mi", "Name, No location found", "Name, Can see your location",
//   "Device, This Mac, With You", and "Me, Rivermont, CA" first; after Find My has sat in the background a while,
//   every time reads "Paused";
// - each map pin as "Name,Map pin" (a cluster: "A, B, and 1 device, Map pin") with its frame on screen, the map's
//   own "My Location" pin, and the compass's heading. No coordinates: a pin's offset from My Location gives the
//   bearing, and the list's distances give the map's scale.

extension FindMyRow {
    /// The mod's Find My scene, by its catalog id.
    public static let sceneID = "findmy"
}

public enum FindMyFiles {
    public static let snapshot = ".themes-findmy.json"
    public static let wanted = ".themes-findmy-wanted.json"
    /// The scene asked within this long counts as on show.
    public static let wantedFor: TimeInterval = 6 * 60
}

/// One element of Find My's window, as the tree gives it.
public struct FindMyNode: Sendable, Equatable {
    public var path: String
    public var role: String
    public var roleDescription: String
    public var identifier: String
    public var x: Double, y: Double, width: Double, height: Double
    public var value: String
    public var text: String

    public init(path: String, role: String, roleDescription: String = "", identifier: String = "", x: Double = 0, y: Double = 0,
                width: Double = 0, height: Double = 0, value: String = "", text: String = "") {
        self.path = path
        self.role = role
        self.roleDescription = roleDescription
        self.identifier = identifier
        self.x = x
        self.y = y
        self.width = width
        self.height = height
        self.value = value
        self.text = text
    }

    /// One line of the tree's text, tab-separated: path, role, role description, identifier, "x,y,w,h", value, text.
    public init?(line: String) {
        let cols = line.components(separatedBy: "\t")
        guard cols.count >= 2, !line.hasPrefix("#") else { return nil }
        let frame = (cols.count > 4 ? cols[4] : "").split(separator: ",").compactMap { Double($0) }
        self.init(path: cols[0], role: cols[1], roleDescription: cols.count > 2 ? cols[2] : "", identifier: cols.count > 3 ? cols[3] : "",
                  x: frame.count == 4 ? frame[0] : 0, y: frame.count == 4 ? frame[1] : 0,
                  width: frame.count == 4 ? frame[2] : 0, height: frame.count == 4 ? frame[3] : 0,
                  value: cols.count > 5 ? cols[5] : "", text: cols.count > 6 ? cols[6] : "")
    }

    public var midX: Double { x + width / 2 }
    public var midY: Double { y + height / 2 }
}

public enum FindMyTab: String, Sendable, CaseIterable {
    case people = "People", devices = "Devices", items = "Items"
}

/// One row of a list, its words taken apart.
public struct FindMyRow: Sendable, Equatable {
    public enum Status: String, Sendable {
        case located, withYou = "with-you", noLocation = "no-location", addressUnavailable = "address-unavailable"
        case canSeeYou = "can-see-you", paused, me
    }

    public var name: String
    public var place: String?
    /// The time as shown: "Now", "2 min. ago", "Paused".
    public var time: String?
    /// Minutes since Find My last located it, when the time says.
    public var ageMinutes: Double?
    public var isPaused = false
    /// The distance from the person, in miles; a range ("1–6 mi") keeps its high end too.
    public var miles: Double?
    public var milesHigh: Double?
    public var status: Status
    /// A line under the row: an AirTag's battery.
    public var battery: String?

    public init(name: String, place: String? = nil, time: String? = nil, ageMinutes: Double? = nil, isPaused: Bool = false,
                miles: Double? = nil, milesHigh: Double? = nil, status: Status, battery: String? = nil) {
        self.name = name
        self.place = place
        self.time = time
        self.ageMinutes = ageMinutes
        self.isPaused = isPaused
        self.miles = miles
        self.milesHigh = milesHigh
        self.status = status
        self.battery = battery
    }

    private static let distance = try! NSRegularExpression(pattern: #"(\d[\d,.]*)(?:\s*[–-]\s*(\d[\d,.]*))?\s*(mi|km|ft|yd|m)$"#)

    /// A number as Find My writes it: "1,494" (a thousands comma), "0.5", or "0,5" in a locale with a decimal comma.
    static func number(_ words: String) -> Double? {
        var digits = words
        if let comma = digits.lastIndex(of: ","), !digits.contains(".") {
            let after = digits[digits.index(after: comma)...]
            digits = after.count == 3 ? digits.replacingOccurrences(of: ",", with: "") : digits.replacingOccurrences(of: ",", with: ".")
        } else {
            digits = digits.replacingOccurrences(of: ",", with: "")
        }
        return Double(digits)
    }

    static func miles(_ value: Double, _ unit: String) -> Double {
        switch unit {
        case "km": return value / 1.609344
        case "m": return value / 1609.344
        case "ft": return value / 5280
        case "yd": return value / 1760
        default: return value
        }
    }

    /// "Now" is 0, "2 min. ago" 2, "1 hr. ago" 60; "Paused" and anything else are unknown.
    static func age(_ time: String) -> Double? {
        let t = time.lowercased()
        if t == "now" { return 0 }
        let parts = t.split(separator: " ")
        guard let first = parts.first, let n = Double(first), parts.count >= 2 else { return nil }
        let unit = parts[1]
        if unit.hasPrefix("min") { return n }
        if unit.hasPrefix("hr") || unit.hasPrefix("hour") { return n * 60 }
        if unit.hasPrefix("day") { return n * 1440 }
        if unit.hasPrefix("sec") { return n / 60 }
        return nil
    }

    public init?(text raw: String) {
        let text = raw.trimmingCharacters(in: .whitespaces)
        guard let comma = text.range(of: ", ") else { return nil }
        let name = String(text[..<comma.lowerBound]).trimmingCharacters(in: .whitespaces)
        let rest = String(text[comma.upperBound...])
        guard !name.isEmpty else { return nil }
        if name == "Me" {
            self.init(name: name, place: rest.trimmingCharacters(in: .whitespaces), status: .me)
            return
        }
        // " , " ends the place: what follows is the time and the distance
        if let split = rest.range(of: " , ") {
            let place = rest[..<split.lowerBound].trimmingCharacters(in: .whitespaces)
            var tail = String(rest[split.upperBound...]).trimmingCharacters(in: .whitespaces)
            var miles: Double?, high: Double?
            let range = NSRange(tail.startIndex..., in: tail)
            if let match = Self.distance.firstMatch(in: tail, range: range), let whole = Range(match.range, in: tail),
               let low = Range(match.range(at: 1), in: tail), let unit = Range(match.range(at: 3), in: tail),
               let value = Self.number(String(tail[low])) {
                let u = String(tail[unit])
                miles = Self.miles(value, u)
                if let top = Range(match.range(at: 2), in: tail), let topValue = Self.number(String(tail[top])) { high = Self.miles(topValue, u) }
                tail = String(tail[..<whole.lowerBound]).trimmingCharacters(in: CharacterSet(charactersIn: ", "))
            }
            let time = tail.isEmpty ? nil : tail
            let paused = time?.lowercased() == "paused"
            let unavailable = place == "Address Unavailable"
            self.init(name: name, place: unavailable || place.isEmpty ? nil : place, time: time, ageMinutes: time.flatMap(Self.age),
                      isPaused: paused, miles: miles, milesHigh: high, status: unavailable ? .addressUnavailable : .located)
            return
        }
        let words = rest.trimmingCharacters(in: .whitespaces)
        switch words {
        case "No location found": self.init(name: name, status: .noLocation)
        case "Can see your location": self.init(name: name, status: .canSeeYou)
        case "Paused": self.init(name: name, time: "Paused", isPaused: true, status: .paused)
        default:
            if words.hasSuffix("With You") {
                self.init(name: name, place: "With You", ageMinutes: 0, miles: 0, status: .withYou)
            } else {
                self.init(name: name, place: words, status: .located)
            }
        }
    }
}

/// A pin on the map: who it stands for, and where on screen.
public struct FindMyPin: Sendable, Equatable {
    public var names: [String]
    public var x: Double, y: Double
    public var isCluster: Bool { names.count > 1 }

    /// "Name,Map pin", "A, B, and 1 device, Map pin": the names, without the counts of the rest.
    public static func names(_ text: String) -> [String]? {
        guard let cut = text.range(of: "Map pin", options: .backwards), cut.upperBound == text.endIndex else { return nil }
        let body = text[..<cut.lowerBound].trimmingCharacters(in: CharacterSet(charactersIn: ", "))
        guard !body.isEmpty else { return [] }
        let parts = body.replacingOccurrences(of: ", and ", with: ", ").replacingOccurrences(of: " and ", with: ", ").components(separatedBy: ", ")
        return parts.map { $0.trimmingCharacters(in: .whitespaces) }.filter { part in
            !part.isEmpty && part.range(of: #"^\d+ (devices?|people|persons?|items?|more)$"#, options: .regularExpression) == nil
        }
    }
}

/// One look at the window: the tab chosen, its list, the pins, and the map's frame of reference.
public struct FindMyScreen: Sendable, Equatable {
    public var tab: FindMyTab?
    public var rows: [FindMyRow] = []
    /// The rows' first-text paths, for scrolling back: the first row on screen.
    public var firstRow: String?
    public var pins: [FindMyPin] = []
    public var me: (x: Double, y: Double)?
    public var heading: Double = 0
    public var is3D = false
    public var tabPaths: [FindMyTab: String] = [:]
    public var tablePath: String?
    /// The list's last row reaches the table's foot, so more may be below.
    public var mayScroll = false

    public init() {}

    public static func == (a: FindMyScreen, b: FindMyScreen) -> Bool {
        a.tab == b.tab && a.rows == b.rows && a.pins == b.pins && a.me?.x == b.me?.x && a.me?.y == b.me?.y && a.heading == b.heading && a.is3D == b.is3D
    }

    public init(nodes: [FindMyNode]) {
        self.init()
        for node in nodes where node.role == "RadioButton" {
            let word = node.text.components(separatedBy: " | ").first ?? node.text
            guard let tab = FindMyTab(rawValue: word) else { continue }
            tabPaths[tab] = node.path
            // the tree prints a tab as "People | 1": its value is 1 when chosen
            let selected = node.value == "1" || node.text.hasSuffix("| 1")
            if selected { self.tab = tab }
        }
        let table = nodes.first { $0.roleDescription == "table" }
        tablePath = table?.path
        if let table {
            let prefix = table.path + "."
            // each row is a group under the table; its first text is the row's words, and what follows (a battery) is extra
            var byRow: [String: [FindMyNode]] = [:]
            var order: [String] = []
            for node in nodes where node.path.hasPrefix(prefix) {
                let steps = node.path.dropFirst(prefix.count).split(separator: ".")
                guard let first = steps.first else { continue }
                let key = String(first)
                if byRow[key] == nil { order.append(key) }
                byRow[key, default: []].append(node)
            }
            for key in order {
                let parts = byRow[key] ?? []
                guard let words = parts.first(where: { $0.role == "StaticText" && !$0.text.isEmpty }), var row = FindMyRow(text: words.text) else { continue }
                if let battery = parts.first(where: { $0.text.hasPrefix("Battery") })?.text { row.battery = battery }
                if firstRow == nil { firstRow = row.name }
                rows.append(row)
            }
            // the list draws only the rows on screen: one that reaches within a row of the foot may have more below
            if let last = byRow[order.last ?? ""]?.first, last.height > 0, last.y + last.height >= table.y + table.height - last.height { mayScroll = true }
        }
        var seen = Set<String>()
        for node in nodes where node.identifier != "VKPointFeature" {
            if node.text == "My Location" || node.value == "My Location" {
                if me == nil { me = (node.midX, node.midY) }
                continue
            }
            guard let names = FindMyPin.names(node.text), !names.isEmpty, !seen.contains(node.text) else { continue }
            seen.insert(node.text)
            pins.append(FindMyPin(names: names, x: node.midX, y: node.midY))
        }
        for node in nodes where node.role == "Button" {
            let words = node.value + " " + node.text
            if let range = words.range(of: #"Heading: (-?\d+(\.\d+)?) degrees"#, options: .regularExpression) {
                let number = words[range].split(separator: " ")[1]
                heading = Double(number) ?? 0
            }
            if node.text.lowercased() == "show in 2d" { is3D = true }
        }
    }
}

/// One thing on a list as the snapshot keeps it.
public struct FindMyEntry: Sendable, Equatable {
    public var row: FindMyRow
    /// The true bearing from the person, from the pin's place on Find My's map.
    public var bearing: Double?
    /// The distance measured on the map, from the pin and the map's scale.
    public var mapMiles: Double?
    public var isCluster = false
    /// When Find My last said where it was, as far as this app has seen.
    public var seenAt: Date?

    public init(row: FindMyRow, bearing: Double? = nil, mapMiles: Double? = nil, isCluster: Bool = false, seenAt: Date? = nil) {
        self.row = row
        self.bearing = bearing
        self.mapMiles = mapMiles
        self.isCluster = isCluster
        self.seenAt = seenAt
    }
}

public enum FindMyState: String, Sendable {
    /// otherTab: Find My shows Devices or Items, and the reader, asked for people only, leaves its tabs alone
    case ok, noAccess = "no-access", notOpen = "not-open", noWindow = "no-window", locked, failed, otherTab = "other-tab"
}

/// The file keeps the last good reading whatever happens after it: `at` is when its people were read, `state` and
/// `checkedAt` how Find My stood at the latest look. The scene keeps its map until a newer reading comes.
public struct FindMySnapshot: Sendable {
    public var at: Date
    public var state: FindMyState
    public var checkedAt: Date?
    public var capturing = false
    public var mePlace: String?
    public var heading: Double = 0
    public var is3D = false
    public var pxPerMile: Double?
    public var people: [FindMyEntry] = []
    public var devices: [FindMyEntry] = []
    public var items: [FindMyEntry] = []
    public var devicesAt: Date?
    /// The list was left as it was found (scrolled back, the same tab chosen).
    public var restored = true

    public init(at: Date, state: FindMyState) {
        self.at = at
        self.state = state
    }
}

public enum FindMy {
    /// Screen points per mile: the middle of pixel distance over listed distance, for pins whose row gives a
    /// distance far enough out that its rounding (0.1 mi) matters little.
    public static func scale(rows: [FindMyRow], pins: [FindMyPin], me: (x: Double, y: Double)?) -> Double? {
        guard let me else { return nil }
        var ratios: [Double] = []
        for pin in pins where !pin.isCluster {
            guard let name = pin.names.first, let row = rows.first(where: { $0.name == name }), let miles = row.miles,
                  row.milesHigh == nil, miles >= 0.2, miles <= 300 else { continue }
            let px = hypot(pin.x - me.x, pin.y - me.y)
            if px > 1 { ratios.append(px / miles) }
        }
        guard !ratios.isEmpty else { return nil }
        ratios.sort()
        return ratios[ratios.count / 2]
    }

    /// Screen up is the map's heading (0 is north); y grows down the screen.
    public static func bearing(from me: (x: Double, y: Double), to pin: FindMyPin, heading: Double) -> Double {
        let screen = atan2(pin.x - me.x, -(pin.y - me.y)) * 180 / .pi
        return ((screen + heading).truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
    }

    /// The entries of one list from every look at it (pages of a scrolled list), each name once, the first look's row
    /// kept, with bearings from the look that had the pins.
    public static func entries(_ screens: [FindMyScreen], scale: Double?, previous: [FindMyEntry], at now: Date) -> [FindMyEntry] {
        var rows: [FindMyRow] = []
        var names = Set<String>()
        for screen in screens {
            for row in screen.rows where row.status != .me && row.status != .canSeeYou && !names.contains(row.name) {
                names.insert(row.name)
                rows.append(row)
            }
        }
        let mapped = screens.first { $0.me != nil && !$0.pins.isEmpty && !$0.is3D }
        let prior = Dictionary(previous.map { ($0.row.name, $0) }, uniquingKeysWith: { first, _ in first })
        return rows.map { row in
            var entry = FindMyEntry(row: row)
            if let mapped, let me = mapped.me, let pin = mapped.pins.first(where: { $0.names.contains(row.name) }) {
                let px = hypot(pin.x - me.x, pin.y - me.y)
                if px >= 2 { entry.bearing = (bearing(from: me, to: pin, heading: mapped.heading) * 10).rounded() / 10 }
                if let scale { entry.mapMiles = ((px / scale) * 1000).rounded() / 1000 }
                entry.isCluster = pin.isCluster
            }
            if let age = row.ageMinutes {
                entry.seenAt = now.addingTimeInterval(-age * 60)
            } else if let before = prior[row.name], before.row.place == row.place, before.row.miles == row.miles {
                // paused: still where it was when last seen, so it was last seen then
                entry.seenAt = before.seenAt
            }
            return entry
        }
    }

    /// The person's own place, from the People list's "Me" row.
    public static func mePlace(_ screens: [FindMyScreen]) -> String? {
        screens.lazy.flatMap(\.rows).first { $0.status == .me }?.place
    }

    // MARK: the file

    static let iso: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    /// The mod stamps with JavaScript's toISOString, which carries milliseconds ("…:58.729Z"); the plain
    /// formatter refuses those, which left the reader never seeing a request.
    static let isoFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    static func date(_ text: String) -> Date? { isoFractional.date(from: text) ?? iso.date(from: text) }

    static func json(_ entry: FindMyEntry) -> [String: Any] {
        let row = entry.row
        var out: [String: Any] = ["name": row.name, "status": row.status.rawValue]
        if let v = row.place { out["place"] = v }
        if let v = row.time { out["time"] = v }
        if let v = row.ageMinutes { out["age"] = v }
        if row.isPaused { out["paused"] = true }
        if let v = row.miles { out["miles"] = (v * 1000).rounded() / 1000 }
        if let v = row.milesHigh { out["milesHigh"] = (v * 1000).rounded() / 1000 }
        if let v = row.battery { out["battery"] = v }
        if let v = entry.bearing { out["bearing"] = v }
        if let v = entry.mapMiles { out["mapMiles"] = v }
        if entry.isCluster { out["cluster"] = true }
        if let v = entry.seenAt { out["seen"] = iso.string(from: v) }
        return out
    }

    public static func json(_ snapshot: FindMySnapshot) -> [String: Any] {
        var out: [String: Any] = ["v": 1, "at": iso.string(from: snapshot.at), "state": snapshot.state.rawValue, "capturing": snapshot.capturing]
        if let at = snapshot.checkedAt { out["checked"] = iso.string(from: at) }
        guard snapshot.state == .ok || !snapshot.people.isEmpty || !snapshot.devices.isEmpty else { return out }
        var map: [String: Any] = ["heading": snapshot.heading, "is3d": snapshot.is3D]
        if let v = snapshot.pxPerMile { map["pxPerMile"] = (v * 10).rounded() / 10 }
        out["map"] = map
        if let place = snapshot.mePlace { out["me"] = ["place": place] }
        out["people"] = snapshot.people.map(json)
        out["devices"] = snapshot.devices.map(json)
        out["items"] = snapshot.items.map(json)
        if let at = snapshot.devicesAt { out["devicesAt"] = iso.string(from: at) }
        if !snapshot.restored { out["restored"] = false }
        return out
    }

    /// Written whole to a file readable by this user alone, then renamed over the old one: a reader sees the old
    /// file or the new one, never part of one, and never a moment of either open to others.
    public static func write(_ snapshot: FindMySnapshot, in folder: URL) throws {
        let data = try JSONSerialization.data(withJSONObject: json(snapshot), options: [.sortedKeys, .withoutEscapingSlashes])
        let url = folder.appendingPathComponent(FindMyFiles.snapshot)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        let temporary = folder.appendingPathComponent("\(FindMyFiles.snapshot).\(getpid()).tmp")
        guard FileManager.default.createFile(atPath: temporary.path, contents: data + Data("\n".utf8), attributes: [.posixPermissions: 0o600]) else {
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(EIO), userInfo: [NSLocalizedDescriptionKey: "could not write \(temporary.path)"])
        }
        if rename(temporary.path, url.path) != 0 {
            let error = errno
            try? FileManager.default.removeItem(at: temporary)
            throw NSError(domain: NSPOSIXErrorDomain, code: Int(error), userInfo: [NSLocalizedDescriptionKey: String(cString: strerror(error))])
        }
    }

    /// The file as it was last written, read back when the app starts, so a restart keeps the last reading and
    /// each person's last-seen time.
    public static func snapshot(from data: Data) -> FindMySnapshot? {
        guard let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let at = (object["at"] as? String).flatMap(date),
              let state = (object["state"] as? String).flatMap(FindMyState.init(rawValue:)) else { return nil }
        var out = FindMySnapshot(at: at, state: state)
        out.checkedAt = (object["checked"] as? String).flatMap(date)
        out.capturing = object["capturing"] as? Bool ?? false
        out.mePlace = (object["me"] as? [String: Any])?["place"] as? String
        if let map = object["map"] as? [String: Any] {
            out.heading = number(map["heading"]) ?? 0
            out.is3D = map["is3d"] as? Bool ?? false
            out.pxPerMile = number(map["pxPerMile"])
        }
        func entries(_ key: String) -> [FindMyEntry] {
            ((object[key] as? [[String: Any]]) ?? []).compactMap { raw in
                guard let name = raw["name"] as? String, let status = (raw["status"] as? String).flatMap(FindMyRow.Status.init(rawValue:)) else { return nil }
                let row = FindMyRow(name: name, place: raw["place"] as? String, time: raw["time"] as? String, ageMinutes: number(raw["age"]),
                                    isPaused: raw["paused"] as? Bool ?? false, miles: number(raw["miles"]), milesHigh: number(raw["milesHigh"]),
                                    status: status, battery: raw["battery"] as? String)
                return FindMyEntry(row: row, bearing: number(raw["bearing"]), mapMiles: number(raw["mapMiles"]), isCluster: raw["cluster"] as? Bool ?? false,
                                   seenAt: (raw["seen"] as? String).flatMap(date))
            }
        }
        out.people = entries("people")
        out.devices = entries("devices")
        out.items = entries("items")
        out.devicesAt = (object["devicesAt"] as? String).flatMap(date)
        return out
    }

    /// The views the scene offers, as its last request listed them (id and words), for the app's View row.
    public static func views(in folder: URL) -> [(id: String, label: String)] {
        let url = folder.appendingPathComponent(FindMyFiles.wanted)
        guard let data = try? Data(contentsOf: url), let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return [] }
        return ((object["views"] as? [[String: Any]]) ?? []).compactMap { view in
            guard let id = view["id"] as? String, let label = view["label"] as? String, !id.isEmpty, !label.isEmpty else { return nil }
            return (id, label)
        }
    }

    /// The person's own devices and AirTags are read only when the scene asks for them (`findmy.things: "on"`).
    public static func wantsThings(_ settings: [String: Any]) -> Bool {
        let value = setting(settings, "findmy", "things")
        return (value as? String) == "on" || (value as? Bool) == true
    }

    /// Whether the mod's scene asked for Find My lately: it writes the wanted file at each of its loads while on show.
    public static func isWanted(in folder: URL, now: Date = Date()) -> Bool {
        let url = folder.appendingPathComponent(FindMyFiles.wanted)
        guard let data = try? Data(contentsOf: url),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let at = (object["at"] as? String).flatMap({ date($0) }) else { return false }
        return now.timeIntervalSince(at) <= FindMyFiles.wantedFor && at.timeIntervalSince(now) < 120
    }
}

/// Whether the screen is being shared or recorded, from what macOS shows, held a moment before it counts.
///
/// Every capture of the screen puts the Window Server's StatusIndicator windows up, but so does the microphone (each
/// dictation, Dec 13) and the few seconds after a screenshot, with the same size and place. What only a capture adds,
/// in every recording tried, is the Window Server's own cursor window on screen: a capture draws the cursor apart.
/// So the indicators count only once that cursor window has shown while they are up, and then until they go; an
/// incoming Screen Sharing session counts at once. Either must hold for `settle` seconds before it hides anyone.
public struct CaptureGate: Sendable {
    public var settle: TimeInterval = 5
    private var latched = false
    private var since: Date?

    public init(settle: TimeInterval = 5) { self.settle = settle }

    public mutating func update(indicators: Bool, cursor: Bool, screenSharing: Bool, now: Date) -> Bool {
        latched = indicators && (cursor || latched)
        let raw = screenSharing || latched
        if !raw {
            since = nil
            return false
        }
        if since == nil { since = now }
        return now.timeIntervalSince(since ?? now) >= settle
    }
}
