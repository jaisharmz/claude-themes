import Foundation

// The real teams the sports scenes can wear, as the mod's hooks/teams.ts has them: each sport's leagues (ESPN's), and
// the lists its runtime fetched and keeps in `.themes-teams.json` beside the settings. The app only reads that file:
// it never asks ESPN, so a league no menu has loaded yet has no list here.

/// One of ESPN's leagues: its id, the path its lists are fetched and cached by, its name, and for soccer the country
/// (or competition group) it sits under.
public struct League: Equatable, Sendable {
    public var id: String
    public var path: String
    public var name: String
    public var group: String?

    static func soccer(_ group: String, _ id: String, _ name: String) -> League { League(id: id, path: "soccer/\(id)", name: name, group: group) }

    /// Each sport's leagues, the first its default (the mod's LEAGUES).
    public static let all: [String: [League]] = [
        "football": [League(id: "nfl", path: "football/nfl", name: "NFL")],
        "basketball": [League(id: "nba", path: "basketball/nba", name: "NBA")],
        "baseball": [League(id: "mlb", path: "baseball/mlb", name: "MLB")],
        "soccer": [
            soccer("England", "eng.1", "Premier League"),
            soccer("England", "eng.2", "Championship"),
            soccer("Spain", "esp.1", "LaLiga"),
            soccer("Spain", "esp.2", "LaLiga 2"),
            soccer("Germany", "ger.1", "Bundesliga"),
            soccer("Germany", "ger.2", "2. Bundesliga"),
            soccer("Italy", "ita.1", "Serie A"),
            soccer("Italy", "ita.2", "Serie B"),
            soccer("France", "fra.1", "Ligue 1"),
            soccer("France", "fra.2", "Ligue 2"),
            soccer("Netherlands", "ned.1", "Eredivisie"),
            soccer("Portugal", "por.1", "Primeira Liga"),
            soccer("Scotland", "sco.1", "Premiership"),
            soccer("Belgium", "bel.1", "Pro League"),
            soccer("Turkey", "tur.1", "Super Lig"),
            soccer("United States", "usa.1", "MLS"),
            soccer("United States", "usa.nwsl", "NWSL"),
            soccer("Mexico", "mex.1", "Liga MX"),
            soccer("Brazil", "bra.1", "Serie A"),
            soccer("Argentina", "arg.1", "Liga Profesional"),
            soccer("Europe", "uefa.champions", "Champions League"),
            soccer("Europe", "uefa.europa", "Europa League"),
            soccer("National teams", "fifa.world", "World Cup"),
            soccer("National teams", "uefa.euro", "European Championship"),
            soccer("National teams", "conmebol.america", "Copa America"),
            soccer("National teams", "concacaf.gold", "Gold Cup"),
            soccer("National teams", "fifa.wwc", "Women's World Cup"),
        ],
    ]

    public static func of(_ sport: String) -> [League] { all[sport] ?? [] }

    /// A sport's leagues grouped as the menus show them: soccer by country, in the order the list first names each,
    /// the rest one group of one (the mod's leagueGroups).
    public static func groups(_ sport: String) -> [(name: String, leagues: [League])] {
        var out: [(name: String, leagues: [League])] = []
        for league in of(sport) {
            let name = league.group ?? league.name
            if let at = out.firstIndex(where: { $0.name == name }) { out[at].leagues.append(league) } else { out.append((name, [league])) }
        }
        return out
    }

    /// The league of one side of a sport, as the settings name it (`teams.<sport>.homeLeague`, else `league`), else
    /// the sport's first (the mod's leagueOf).
    public static func of(_ sport: String, teams pick: [String: Any]?, side: String) -> League {
        let leagues = of(sport)
        let own = pick?[side == "home" ? "homeLeague" : "awayLeague"] as? String
        let id = own ?? pick?["league"] as? String
        return leagues.first { $0.id == id } ?? leagues[0]
    }
}

/// A team from ESPN's list, as the runtime caches it.
public struct Team: Equatable, Sendable {
    public var abbr: String
    public var name: String
    public var color: String
    public var alt: String

    public init(abbr: String, name: String, color: String, alt: String) {
        self.abbr = abbr
        self.name = name
        self.color = color
        self.alt = alt
    }
}

/// A league's conference and its divisions, each by its teams' abbreviations (the NFL, NBA and MLB have them).
public struct TeamGroup: Equatable, Sendable {
    public struct Division: Equatable, Sendable {
        public var name: String
        public var teams: [String]

        public init(name: String, teams: [String]) {
            self.name = name
            self.teams = teams
        }
    }

    public var name: String
    public var short: String
    public var divisions: [Division]

    public init(name: String, short: String, divisions: [Division]) {
        self.name = name
        self.short = short
        self.divisions = divisions
    }
}

/// `.themes-teams.json`: each league's list and, where ESPN has them, its conferences, by the league's path
/// ("football/nfl", "soccer/eng.1"), as the mod's runtime writes it (hooks/teams.ts TeamsCache).
public struct TeamsCache: Equatable, Sendable {
    public struct Entry: Equatable, Sendable {
        public var teams: [Team]
        public var groups: [TeamGroup]?

        public init(teams: [Team], groups: [TeamGroup]? = nil) {
            self.teams = teams
            self.groups = groups
        }
    }

    public var leagues: [String: Entry]

    public static let name = ".themes-teams.json"

    public init(leagues: [String: Entry] = [:]) { self.leagues = leagues }

    public static func read(in folder: URL) -> TeamsCache? {
        (try? Data(contentsOf: folder.appendingPathComponent(name))).flatMap(parse)
    }

    /// A file the runtime did not write, or a broken one, reads as nil; a league whose entry is not a list is left out.
    public static func parse(_ data: Data) -> TeamsCache? {
        guard let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any], let leagues = object["leagues"] as? [String: Any] else { return nil }
        var out: [String: Entry] = [:]
        for (key, value) in leagues {
            guard let entry = value as? [String: Any], let list = entry["teams"] as? [[String: Any]] else { continue }
            let teams = list.compactMap { t -> Team? in
                guard let abbr = t["abbr"] as? String, !abbr.isEmpty else { return nil }
                let color = t["color"] as? String ?? "#777777"
                return Team(abbr: abbr, name: t["name"] as? String ?? abbr, color: color, alt: t["alt"] as? String ?? color)
            }
            let groups = (entry["groups"] as? [[String: Any]])?.map { g in
                TeamGroup(name: g["name"] as? String ?? "", short: g["short"] as? String ?? g["name"] as? String ?? "",
                          divisions: (g["divisions"] as? [[String: Any]] ?? []).map { d in
                              TeamGroup.Division(name: d["name"] as? String ?? "", teams: d["teams"] as? [String] ?? [])
                          })
            }
            out[key] = Entry(teams: teams, groups: groups?.isEmpty == true ? nil : groups)
        }
        return TeamsCache(leagues: out)
    }

    /// A league's list, by its path as the runtime keys it, or by its id.
    public func entry(_ league: League) -> Entry? { leagues[league.path] ?? leagues[league.id] }
}
