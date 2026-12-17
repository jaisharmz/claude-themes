import Foundation

/// The mod's `.themes-location` (its src/SETTINGS.md): a latitude and a longitude, and after them, when a menu chose
/// it, what it is: "here", the current location this app keeps (rounded to about 5 km), or a city's name
/// ("Portland, US"). Every reader takes the two numbers and leaves the rest.
public struct PlaceFile: Equatable, Sendable {
    public var lat: Double
    public var lon: Double
    public var label: String?

    public static let name = ".themes-location"
    /// Lower Manhattan, the mod's place until one is set (its hooks/runtime.ts HOME_PLACE).
    public static let home = PlaceFile(lat: 40.71, lon: -74.01)
    public static let hereLabel = "here"

    public init(lat: Double, lon: Double, label: String? = nil) {
        self.lat = lat
        self.lon = lon
        self.label = label.flatMap { $0.trimmingCharacters(in: .whitespaces).isEmpty ? nil : $0.trimmingCharacters(in: .whitespaces) }
    }

    /// Two numbers in range, then any words; nil when the numbers are not there.
    public static func parse(_ text: String?) -> PlaceFile? {
        let words = (text ?? "").split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" || $0 == "\r" }).map(String.init)
        guard words.count >= 2, let lat = Double(words[0]), let lon = Double(words[1]), lat.isFinite, lon.isFinite, abs(lat) <= 90, abs(lon) <= 180 else { return nil }
        return PlaceFile(lat: lat, lon: lon, label: words.count > 2 ? words.dropFirst(2).joined(separator: " ") : nil)
    }

    /// A latitude and a longitude typed ("51.5 -0.13" or "51.5, -0.13"), as the mod's parsePlace reads them.
    public static func typed(_ text: String) -> PlaceFile? {
        let words = text.split(whereSeparator: { $0 == " " || $0 == "," || $0 == "\t" }).map(String.init)
        guard words.count >= 2, let lat = Double(words[0]), let lon = Double(words[1]), lat.isFinite, lon.isFinite, abs(lat) <= 90, abs(lon) <= 180 else { return nil }
        return PlaceFile(lat: lat, lon: lon)
    }

    public var isHere: Bool { label == Self.hereLabel }
    /// The file's one line, the numbers as JavaScript prints them.
    public var text: String { "\(Self.numeral(lat)) \(Self.numeral(lon))\(label.map { " \($0)" } ?? "")" }
    /// What the menus' Place row says: "current location", the city, or the numbers.
    public var words: String { isHere ? "current location" : label ?? "\(Self.numeral(lat)), \(Self.numeral(lon))" }

    public static func words(_ file: PlaceFile?) -> String { file?.words ?? "not set" }

    /// About 5 km: a twentieth of a degree.
    public static func rounded(_ value: Double) -> Double { (value * 20).rounded() / 20 }

    static func numeral(_ v: Double) -> String {
        if v == v.rounded() && abs(v) < 1e15 { return String(Int(v)) }
        return String(v)
    }

    public static func read(in folder: URL) -> PlaceFile? {
        parse(try? String(contentsOf: folder.appendingPathComponent(name), encoding: .utf8))
    }

    public static func write(_ place: PlaceFile, in folder: URL) throws {
        try SettingsFile.replace(folder.appendingPathComponent(name), with: Data("\(place.text)\n".utf8))
    }
}

/// Words compared as typed, as the mod's `plain` does: lower case, accents dropped, single spaces.
public func plainWords(_ text: String) -> String {
    text.folding(options: [.diacriticInsensitive, .caseInsensitive], locale: Locale(identifier: "en_US_POSIX"))
        .lowercased()
        .split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).joined(separator: " ")
}

/// The mod's offline places (scenes/air-places.json, Natural Earth): its cities, the most populous first, and its
/// countries' codes and names.
public struct Places: Sendable, Equatable {
    public struct City: Sendable, Equatable {
        public var name: String
        public var ascii: String
        public var country: String
        public var lat: Double
        public var lon: Double
    }
    public struct Country: Sendable, Equatable {
        public var code: String
        public var iso3: String
        public var name: String
        public var names: [String]
    }

    public var cities: [City]
    public var countries: [Country]

    public static let file = "air-places.json"

    public static func parse(_ data: Data) -> Places? {
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        let cities = (object["cities"] as? [[Any]] ?? []).compactMap { row -> City? in
            guard row.count >= 5, let name = row[0] as? String, let lat = number(row[3]), let lon = number(row[4]) else { return nil }
            return City(name: name, ascii: row[1] as? String ?? "", country: row[2] as? String ?? "", lat: lat, lon: lon)
        }
        let countries = (object["countries"] as? [[Any]] ?? []).compactMap { row -> Country? in
            guard row.count >= 4, let code = row[0] as? String else { return nil }
            return Country(code: code, iso3: row[1] as? String ?? "", name: row[2] as? String ?? code, names: (row[3] as? String ?? "").components(separatedBy: "|"))
        }
        return Places(cities: cities, countries: countries)
    }

    public func country(code: String) -> Country? { countries.first { $0.code == code || $0.iso3 == code } }

    /// A country by its code or one of its names, as the mod's countryNamed reads one.
    public func country(named text: String) -> Country? {
        let word = plainWords(text)
        if word.isEmpty { return nil }
        return country(code: word.uppercased()) ?? countries.first { $0.names.contains { plainWords($0) == word } }
    }

    /// The cities a name typed begins, the most populous first, at most ten: "portland" lists Portland, US and
    /// Portland, AU; "portland, au" only the one (the mod's picker citiesFor).
    public func cities(for text: String) -> [City] {
        let comma = text.lastIndex(of: ",")
        let name = plainWords(comma.map { String(text[..<$0]) } ?? text)
        let after = comma.map { String(text[text.index(after: $0)...]).trimmingCharacters(in: .whitespaces) } ?? ""
        let wanted = after.isEmpty ? nil : country(named: after)
        if name.isEmpty || (!after.isEmpty && wanted == nil) { return [] }
        return Array(cities.filter { city in
            (wanted == nil || city.country == wanted?.code) && (plainWords(city.name).hasPrefix(name) || (!city.ascii.isEmpty && plainWords(city.ascii).hasPrefix(name)))
        }.prefix(10))
    }
}

/// The mod's airports (scenes/air-data.json, OurAirports), as its airWorldOf reads them: ICAO codes first, then the
/// IATA codes no ICAO code took.
public struct AirWorld: Sendable, Equatable {
    public struct Airport: Sendable, Equatable {
        public var code: String
        public var iata: String
        public var name: String
        public var city: String
        public var lat: Double
        public var lon: Double
        public var isLarge: Bool
        /// Every runway's length, in feet.
        public var runways: [Double]
        public var label: String { "\(iata.isEmpty ? code : iata) \(name)" }
    }

    public var airports: [Airport]
    var byCode: [String: Int]

    public static let file = "air-data.json"

    public static func parse(_ data: Data) -> AirWorld? {
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return nil }
        let airports = (object["airports"] as? [[Any]] ?? []).compactMap { row -> Airport? in
            guard row.count >= 10, let code = row[0] as? String, let lat = number(row[4]), let lon = number(row[5]) else { return nil }
            let runways = (row[9] as? [[Any]] ?? []).compactMap { $0.count > 6 ? number($0[6]) : nil }
            return Airport(code: code, iata: row[1] as? String ?? "", name: row[2] as? String ?? code, city: row[3] as? String ?? "",
                           lat: lat, lon: lon, isLarge: number(row[7]) == 2, runways: runways)
        }
        var byCode: [String: Int] = [:]
        for (i, a) in airports.enumerated() { byCode[a.code] = i }
        for (i, a) in airports.enumerated() where !a.iata.isEmpty && byCode[a.iata] == nil { byCode[a.iata] = i }
        return AirWorld(airports: airports, byCode: byCode)
    }

    public func airport(_ code: String?) -> Airport? {
        guard let code = code?.trimmingCharacters(in: .whitespaces).uppercased(), let i = byCode[code] else { return nil }
        return airports[i]
    }

    public static func distanceKm(_ aLat: Double, _ aLon: Double, _ bLat: Double, _ bLon: Double) -> Double {
        let rad = Double.pi / 180
        let dLat = (bLat - aLat) * rad, dLon = (bLon - aLon) * rad
        let h = pow(sin(dLat / 2), 2) + cos(aLat * rad) * cos(bLat * rad) * pow(sin(dLon / 2), 2)
        return 2 * 6371.0088 * asin(min(1, sqrt(h)))
    }

    /// The tower's airport by default: the large field within 100 km of the place with the most runway, nearer ones
    /// counting more; else the nearest large one (the mod's defaultTower).
    public func defaultTower(lat: Double, lon: Double) -> Airport? {
        var best: (Airport, Double)?, nearest: (Airport, Double)?
        for a in airports where a.isLarge {
            let km = Self.distanceKm(lat, lon, a.lat, a.lon)
            if nearest == nil || km < nearest!.1 { nearest = (a, km) }
            if km > 100 || a.runways.isEmpty { continue }
            let score = a.runways.reduce(0, +) / (1 + km / 50)
            if best == nil || score > best!.1 { best = (a, score) }
        }
        return best?.0 ?? nearest?.0
    }

    /// The large airports within 150 km of the place, nearest first, at most six, else the nearest one.
    public func near(lat: Double, lon: Double) -> [(airport: Airport, km: Double)] {
        let large = airports.filter(\.isLarge).map { ($0, Self.distanceKm(lat, lon, $0.lat, $0.lon)) }.sorted { $0.1 < $1.1 }
        let near = large.filter { $0.1 <= 150 }.prefix(6)
        return Array(near.isEmpty ? large.prefix(1) : near).map { (airport: $0.0, km: $0.1) }
    }
}
