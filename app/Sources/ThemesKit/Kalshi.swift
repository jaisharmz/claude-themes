import Foundation

// Kalshi's markets found by words typed in the Market column's field, as the mod's hooks/kalshi.ts browseKalshi asks
// for them (the site's search, the events list if that fails, and today's games from the milestones) and its
// hooks/picker.tsx listingsOf lists them: the games first, then the events, each event once.

/// One market a search found: its event, its question, a few words (the leader and its chance, or when a game plays)
/// and whether it is a game's, which the field format can draw.
public struct KalshiListing: Equatable, Sendable {
    public var event: String
    public var title: String
    public var note: String?
    public var isGame: Bool

    public init(event: String, title: String, note: String? = nil, isGame: Bool) {
        self.event = event
        self.title = title
        self.note = note
        self.isGame = isGame
    }
}

/// What a search has come to: still asking, the markets it found, or why there are none.
public enum KalshiFound: Equatable, Sendable {
    case looking
    case found([KalshiListing])
    case failed(String)
}

public enum KalshiSearch {
    public static let api = "https://api.elections.kalshi.com/trade-api/v2"
    public static let search = "https://api.elections.kalshi.com/v1/search/series"
    /// As many as the mod's browse asks for when the picker gives no limit.
    public static let limit = 24

    /// The site's text search, open markets only (the mod's searchUrl).
    public static func searchURL(query: String, limit: Int = limit) -> URL {
        let words = query.trimmingCharacters(in: .whitespaces)
        let first = words.isEmpty ? "order_by=trending" : "query=\(encode(words))"
        return URL(string: "\(search)?\(first)&page_size=\(limit)&status=open")!
    }

    /// Today's games: every sports milestone from six hours ago on.
    public static func gamesURL(now: Date) -> URL {
        URL(string: "\(api)/milestones?category=Sports&minimum_start_date=\(encode(iso(now.addingTimeInterval(-6 * 3600))))&limit=200")!
    }

    /// The plain events list, when the search does not answer.
    public static let eventsURL = URL(string: "\(api)/events?status=open&limit=200")!

    /// As JavaScript's encodeURIComponent.
    static func encode(_ text: String) -> String {
        let allowed = CharacterSet(charactersIn: "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-_.!~*'()")
        return text.addingPercentEncoding(withAllowedCharacters: allowed) ?? text
    }

    /// An instant as the mod writes it for Kalshi: ISO 8601 in UTC, to the second.
    static func iso(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        f.timeZone = TimeZone(identifier: "UTC")
        return f.string(from: date)
    }

    // MARK: reading the answers

    /// An event the search or the events list names, with its outcomes priced.
    public struct Event: Equatable, Sendable {
        public var event: String
        public var title: String
        public var subtitle: String?
        public var category: String
        public var milestone: String?
        public var outcomes: [Outcome]
    }

    public struct Outcome: Equatable, Sendable {
        public var label: String
        public var price: Double
        public var isSettled: Bool
    }

    /// A game the milestones name.
    public struct Game: Equatable, Sendable {
        public var title: String
        public var league: String?
        public var startMs: Double?
        public var status: String?
        /// The game's winner market, else its first.
        public var event: String?
    }

    /// The answer as an object, or why it is not one (the mod's fetchJson).
    static func object(_ data: Data) -> [String: Any]? {
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], object["error"] == nil else { return nil }
        return object
    }

    /// A trimmed string, or a finite number as text.
    static func textOf(_ value: Any?) -> String? {
        if let s = value as? String {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            return t.isEmpty ? nil : t
        }
        if let n = number(value), n.isFinite { return n == n.rounded() && abs(n) < 1e15 ? String(Int(n)) : String(n) }
        return nil
    }

    static func numberOf(_ value: Any?) -> Double? {
        if let n = number(value), n.isFinite { return n }
        if let s = value as? String, !s.trimmingCharacters(in: .whitespaces).isEmpty, let n = Double(s.trimmingCharacters(in: .whitespaces)), n.isFinite { return n }
        return nil
    }

    static func msOf(_ value: Any?) -> Double? {
        guard let text = textOf(value) else { return nil }
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: text) { return d.timeIntervalSince1970 * 1000 }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: text).map { $0.timeIntervalSince1970 * 1000 }
    }

    /// The chance a market shows: the last trade, unless the book has moved away from it, then the middle of the book.
    static func chance(bid: Double?, ask: Double?, last: Double?) -> Double {
        let hasBook = bid != nil && ask != nil && ask! > 0 && ask! >= bid!
        if let last, last > 0, !hasBook || (last >= (bid ?? 0) && last <= (ask ?? 1)) { return last }
        if hasBook { return ((bid ?? 0) + (ask ?? 0)) / 2 }
        return last ?? bid ?? 0
    }

    static func outcome(_ market: [String: Any], eventTitle: String?) -> Outcome? {
        guard let ticker = textOf(market["ticker"]) else { return nil }
        let result = textOf(market["result"])
        let status = textOf(market["status"]) ?? ""
        let isSettled = result == "yes" || result == "no" || status == "finalized" || status == "settled"
        let price = result == "yes" ? 1 : result == "no" ? 0
            : chance(bid: numberOf(market["yes_bid_dollars"]), ask: numberOf(market["yes_ask_dollars"]), last: numberOf(market["last_price_dollars"]))
        let question = textOf(market["title"]) ?? eventTitle ?? ticker
        let label = textOf(market["yes_sub_title"]) ?? textOf(market["yes_subtitle"]) ?? question
        return Outcome(label: label, price: min(1, max(0, price)), isSettled: isSettled)
    }

    /// The outcomes still trading, most likely first; settled ones only when nothing else is left.
    static func ranked(_ outcomes: [Outcome]) -> [Outcome] {
        let open = outcomes.filter { !$0.isSettled }
        return (open.isEmpty ? outcomes : open).sorted { a, b in
            a.price != b.price ? a.price > b.price : a.label.localizedCompare(b.label) == .orderedAscending
        }
    }

    /// The search's events, in its order; nil when the answer is not one.
    public static func events(fromSearch data: Data) -> [Event]? {
        guard let value = object(data) else { return nil }
        return (value["current_page"] as? [Any] ?? []).compactMap { raw in
            let item = raw as? [String: Any] ?? [:]
            guard let event = textOf(item["event_ticker"]) else { return nil }
            let title = textOf(item["event_title"]) ?? event
            return Event(event: event, title: title, subtitle: textOf(item["event_subtitle"]), category: textOf(item["category"]) ?? "Other",
                         milestone: textOf(item["milestone_id"]),
                         outcomes: (item["markets"] as? [Any] ?? []).compactMap { outcome($0 as? [String: Any] ?? [:], eventTitle: title) })
        }
    }

    /// The plain events list, narrowed to the words as the mod narrows it; nil when the answer is not one.
    public static func events(fromList data: Data, query: String, limit: Int = limit) -> [Event]? {
        guard let value = object(data) else { return nil }
        let words = query.trimmingCharacters(in: .whitespaces).lowercased()
        let all = (value["events"] as? [Any] ?? []).compactMap { raw -> Event? in
            let e = raw as? [String: Any] ?? [:]
            let event = textOf(e["event_ticker"]) ?? ""
            guard !event.isEmpty else { return nil }
            return Event(event: event, title: textOf(e["title"]) ?? "", subtitle: textOf(e["sub_title"]), category: textOf(e["category"]) ?? "Other", milestone: nil, outcomes: [])
        }
        return Array(all.filter { words.isEmpty || "\($0.title) \($0.subtitle ?? "")".lowercased().contains(words) }.prefix(limit))
    }

    /// The milestones' games of the next 30 hours whose title holds the words, live ones first, then by start.
    public static func games(fromMilestones data: Data, query: String, now: Date) -> [Game]? {
        guard let value = object(data) else { return nil }
        let words = query.trimmingCharacters(in: .whitespaces).lowercased()
        let nowMs = now.timeIntervalSince1970 * 1000
        var out: [Game] = []
        for raw in value["milestones"] as? [Any] ?? [] {
            let m = raw as? [String: Any] ?? [:]
            guard let id = textOf(m["id"]), let type = textOf(m["type"]),
                  ["basketball", "football", "baseball", "soccer", "hockey"].contains(where: { type.hasPrefix($0) }) else { continue }
            let start = msOf(m["start_date"])
            if let start, start > nowMs + 30 * 3600_000 { continue }
            let details = m["details"] as? [String: Any] ?? [:]
            let title = textOf(m["title"]) ?? id
            if !words.isEmpty && !title.lowercased().contains(words) { continue }
            let events = (m["primary_event_tickers"] as? [Any] ?? []).compactMap { textOf($0) }
            out.append(Game(title: title, league: textOf(details["league"]), startMs: start, status: textOf(details["status"]),
                            event: textOf(details["main_game_event_ticker"]) ?? events.first))
        }
        let rank = { (g: Game) -> Int in
            let s = g.status ?? ""
            return s.range(of: "live|progress", options: .regularExpression) != nil ? 0 : s.range(of: "closed|final|finished", options: .regularExpression) != nil ? 2 : 1
        }
        return out.enumerated().sorted { a, b in
            let (ra, rb) = (rank(a.element), rank(b.element))
            if ra != rb { return ra < rb }
            let (sa, sb) = (a.element.startMs ?? 0, b.element.startMs ?? 0)
            return sa != sb ? sa < sb : a.offset < b.offset
        }.map(\.element)
    }

    /// When a game starts, in this Mac's time: "Dec 15 7:30 PM".
    static func when(_ ms: Double?, calendar: Calendar = .current) -> String? {
        guard let ms else { return nil }
        let parts = calendar.dateComponents([.month, .day, .hour, .minute], from: Date(timeIntervalSince1970: ms / 1000))
        let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        let hour = parts.hour ?? 0, minute = parts.minute ?? 0
        return "\(months[(parts.month ?? 1) - 1]) \(parts.day ?? 1) \(hour % 12 == 0 ? 12 : hour % 12):\(minute < 10 ? "0" : "")\(minute) \(hour < 12 ? "AM" : "PM")"
    }

    /// The rows the Markets column lists: today's games first, then the events grouped by category in the order each
    /// category first comes, each event once.
    public static func listings(events: [Event], games: [Game], calendar: Calendar = .current) -> [KalshiListing] {
        var out: [KalshiListing] = []
        for g in games {
            guard let event = g.event else { continue }
            let isLive = (g.status ?? "").range(of: "live|progress", options: .regularExpression) != nil
            let note = [g.league, isLive ? "live now" : when(g.startMs, calendar: calendar)].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
            out.append(KalshiListing(event: event, title: g.title, note: note.isEmpty ? nil : note, isGame: true))
        }
        var categories: [String] = []
        for e in events where !categories.contains(e.category) { categories.append(e.category) }
        for category in categories {
            for e in events where e.category == category {
                let lead = ranked(e.outcomes).first
                let price = lead.map { "\(e.outcomes.count > 1 ? "\($0.label) " : "")\(Int(($0.price * 100).rounded()))%" }
                let note = [price, e.subtitle].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: ", ")
                out.append(KalshiListing(event: e.event, title: e.title, note: note.isEmpty ? nil : note, isGame: e.milestone != nil))
            }
        }
        var seen = Set<String>()
        return out.filter { seen.insert($0.event).inserted }
    }

    /// Searches Kalshi for the words, with today's games, as the mod's browse does: the two requests at once, the
    /// events list in place of a search that did not answer. `get` fetches one URL; it is URLSession's in the app and
    /// never called by the tests.
    public static func find(_ query: String, now: Date = Date(), get: @escaping @Sendable (URL) async throws -> Data) async -> KalshiFound {
        async let searched = quietly(get, searchURL(query: query))
        async let milestones = quietly(get, gamesURL(now: now))
        let (s, m) = await (searched, milestones)
        // the events list is asked for only when the search did not answer
        let list = s.flatMap { Self.events(fromSearch: $0) } == nil ? await quietly(get, eventsURL) : nil
        return found(query, now: now, search: s, milestones: m, list: list)
    }

    /// The same search answered at once, from answers already in hand (the parity cases' `answers`): `get` gives a
    /// URL's body, or nil for one that does not answer.
    public static func findNow(_ query: String, now: Date = Date(), get: (URL) -> Data?) -> KalshiFound {
        let s = get(searchURL(query: query))
        let list = s.flatMap { Self.events(fromSearch: $0) } == nil ? get(eventsURL) : nil
        return found(query, now: now, search: s, milestones: get(gamesURL(now: now)), list: list)
    }

    /// What the answers come to: the listings, or why there are none when nothing answered at all.
    static func found(_ query: String, now: Date, search: Data?, milestones: Data?, list: Data?) -> KalshiFound {
        var problems: [String] = []
        var found = search.flatMap { Self.events(fromSearch: $0) }
        if found == nil {
            problems.append("the search")
            found = list.flatMap { Self.events(fromList: $0, query: query) }
            if found == nil { problems.append("the events list") }
        }
        let games = milestones.flatMap { Self.games(fromMilestones: $0, query: query, now: now) }
        if games == nil { problems.append("today's games") }
        let rows = listings(events: found ?? [], games: games ?? [])
        // nothing came back at all: say so, rather than that no market matched
        if rows.isEmpty && found == nil && games == nil { return .failed("Kalshi did not answer (\(problems.joined(separator: ", "))).") }
        return .found(rows)
    }

    static func quietly(_ get: @Sendable (URL) async throws -> Data, _ url: URL) async -> Data? { try? await get(url) }

    /// URLSession's fetch, for the app: a status other than 200 is a failure.
    public static func fetch(_ url: URL) async throws -> Data {
        var request = URLRequest(url: url, timeoutInterval: 15)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        let (data, response) = try await URLSession.shared.data(for: request)
        if let http = response as? HTTPURLResponse, http.statusCode != 200 { throw URLError(.badServerResponse) }
        return data
    }
}
