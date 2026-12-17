import Foundation
import Testing
@testable import ThemesKit

// The team chain behind Home and Away, Kalshi's search and its Markets, a click as Enter, and the window's columns:
// the chips above the grid, Show's acts and Shuffle, and a scene's own columns in the detail. The teams and markets
// are made up (Fixtures/teams.json, Fixtures/kalshi); nothing here asks ESPN or Kalshi.

func fixture(_ path: String) throws -> Data {
    try Data(contentsOf: URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/\(path)"))
}

/// A menu on a scene, its settings on disk and the fixture's teams cached, opened on its place.
func teamMenu(_ settings: [String: Any], on theme: String) throws -> (ThemeMenu, SettingsFile) {
    let (_, file) = try scratch()
    let m = menu(settings, on: theme, file)
    try file.writeChoice(theme)
    m.teams = try #require(TeamsCache.parse(fixture("teams.json")))
    m.placeOn(theme)
    return (m, file)
}

func titles(_ m: ThemeMenu) -> [String] { m.columns().map(\.title) }
func column(_ m: ThemeMenu, _ title: String) -> MenuColumn? { m.columns().last { $0.title == title } }
func json(_ object: Any?) -> String {
    String(data: (try? JSONSerialization.data(withJSONObject: object ?? [:], options: [.sortedKeys])) ?? Data(), encoding: .utf8) ?? ""
}

// MARK: the teams

@Test func theTeamsCacheIsReadAsTheRuntimeWritesIt() throws {
    let cache = try #require(TeamsCache.parse(fixture("teams.json")))
    let nfl = try #require(cache.entry(League.of("football")[0]))
    #expect(nfl.teams.map(\.abbr) == ["BUF", "DAL", "GB", "KC", "MIA"])
    #expect(nfl.groups?.map(\.short) == ["AFC", "NFC"])
    #expect(cache.entry(League.of("basketball")[0])?.groups == nil)
    #expect(cache.leagues["broken/entry"] == nil)
    #expect(TeamsCache.parse(Data("{}".utf8)) == nil)
    #expect(League.groups("soccer").first?.name == "England" && League.groups("soccer").first?.leagues.map(\.id) == ["eng.1", "eng.2"])
    #expect(League.of("soccer", teams: ["league": "esp.1", "awayLeague": "ita.1"], side: "away").id == "ita.1")
    #expect(League.of("soccer", teams: ["league": "esp.1"], side: "home").id == "esp.1")
    #expect(League.of("football", teams: nil, side: "home").id == "nfl")
}

@Test func homeOpensConferenceDivisionAndTeamAndOnlyATeamIsWritten() throws {
    let (m, file) = try teamMenu(["look": "dark", "type": "Sports", "teams": ["football": ["home": "KC", "away": "DAL"]]], on: "friends")
    m.placeOn("football")
    #expect(m.click(column: "game:football", row: "home"))
    // the conference and division holding the saved team are the ones in force
    #expect(titles(m).suffix(4) == ["Game", "Conference", "Division", "Home team"])
    let conference = try #require(column(m, "Conference"))
    #expect(conference.rows.map(\.label) == ["All of the NFL", "AFC", "NFC", "Random"] && conference.current?.label == "AFC")
    #expect(conference.rows.first?.note == "5 teams" && conference.rows[1].note == "American Football Conference")
    #expect(column(m, "Division")?.rows.map(\.label) == ["All of the AFC", "AFC East", "AFC West", "Random"])
    #expect(column(m, "Division")?.current?.label == "AFC West")
    let team = try #require(column(m, "Home team"))
    #expect(team.rows.map(\.label) == ["Scene's own", "KC   Kansas City Chiefs", "Random", "A new team each game"])
    #expect(team.current?.label == "KC   Kansas City Chiefs" && team.text == "filter")
    // landing on a conference or a division writes nothing
    let before = json(file.read())
    #expect(m.click(column: "conference:football:home", row: "NFC"))
    #expect(column(m, "Division")?.rows.map(\.label) == ["All of the NFC", "NFC East", "NFC North", "Random"])
    #expect(column(m, "Home team")?.rows.map(\.label) == ["Scene's own", "DAL  Dallas Cowboys", "GB   Green Bay Packers", "Random", "A new team each game"])
    #expect(m.click(column: "division:football:home:NFC", row: "NFC North"))
    #expect(json(file.read()) == before && file.readChoice() == "friends")
    // a team is written and its sport shown
    #expect(m.click(column: "team:football:home:nfl", row: "team:GB"))
    #expect(setting(file.read(), "teams", "football", "home") as? String == "GB")
    #expect(setting(file.read(), "teams", "football", "away") as? String == "DAL")
    #expect(file.readChoice() == "football")
    // the scene's own takes the side's team away; a new team each game is "random"
    #expect(m.click(column: "team:football:home:nfl", row: "each"))
    #expect(setting(file.read(), "teams", "football", "home") as? String == "random")
    #expect(column(m, "Home team")?.current?.label == "A new team each game")
    #expect(column(m, "Game")?.rows.contains { $0.label == "Home: a new team each game" } == true)
    #expect(m.click(column: "team:football:home:nfl", row: "own"))
    #expect(setting(file.read(), "teams", "football", "home") == nil)
    #expect(column(m, "Home team")?.current?.label == "Scene's own")
    // Random writes one team of those listed
    #expect(m.click(column: "team:football:home:nfl", row: "random"))
    #expect(["DAL", "GB"].contains(setting(file.read(), "teams", "football", "home") as? String ?? ""))
}

@Test func aTeamShowsItsSportOnlyWhenNoneOfItsScenesIsOn() throws {
    let (m, file) = try teamMenu(["look": "dark", "teams": ["football": ["home": "KC"]]], on: "football-classic")
    #expect(m.click(column: "game:football", row: "away"))
    #expect(m.click(column: "conference:football:away", row: "all"))
    #expect(titles(m).suffix(3) == ["Game", "Conference", "Away team"])
    #expect(column(m, "Away team")?.rows.count == 5 + 3)
    #expect(m.click(column: "team:football:away:nfl", row: "team:BUF"))
    // the replay on show stays the replay
    #expect(file.readChoice() == "football-classic")
    #expect(setting(file.read(), "teams", "football", "away") as? String == "BUF")
}

@Test func mlbDivisionsLeaveOutTheLeaguesName() throws {
    let (m, _) = try teamMenu(["look": "dark", "teams": ["baseball": ["home": "NYY"]]], on: "baseball")
    #expect(m.click(column: "game:baseball", row: "home"))
    #expect(column(m, "Conference")?.current?.label == "AL")
    #expect(column(m, "Division")?.rows.map(\.label) == ["All of the AL", "East", "Random"])
    #expect(column(m, "Home team")?.rows.map(\.label) == ["Scene's own", "BOS  Boston Red Sox", "NYY  New York Yankees", "Random", "A new team each game"])
}

@Test func aLeagueCachedWithoutConferencesGoesStraightToItsTeams() throws {
    let (m, _) = try teamMenu(["look": "all"], on: "basketball")
    #expect(m.click(column: "game:basketball", row: "home"))
    #expect(titles(m).suffix(2) == ["Game", "Home team"])
    #expect(column(m, "Home team")?.current?.label == "Scene's own")
}

@Test func soccerGoesByCountryThenLeagueAndWritesTheSidesLeague() throws {
    let (m, file) = try teamMenu(["look": "dark", "teams": ["soccer": ["home": "LIV", "homeLeague": "eng.1", "away": "BAR", "league": "esp.1"]]], on: "soccer")
    #expect(m.click(column: "game:soccer", row: "home"))
    #expect(titles(m).suffix(4) == ["Game", "Country", "League", "Home team"])
    let country = try #require(column(m, "Country"))
    #expect(country.rows.map(\.label) == ["All countries"] + League.groups("soccer").map(\.name) + ["Random"])
    #expect(country.current?.label == "England" && country.rows.first?.note == "\(League.of("soccer").count) leagues")
    #expect(column(m, "League")?.rows.map(\.label) == ["Premier League", "Championship", "Random"])
    #expect(column(m, "Home team")?.current?.label == "LIV  Liverpool")
    #expect(m.click(column: "team:soccer:home:eng.1", row: "team:MUN"))
    #expect(setting(file.read(), "teams", "soccer", "home") as? String == "MUN")
    #expect(setting(file.read(), "teams", "soccer", "homeLeague") as? String == "eng.1")
    // every league under All countries; one whose teams are not cached says how to load them
    #expect(m.click(column: "country:soccer:home", row: "all"))
    #expect(column(m, "League")?.rows.count == League.of("soccer").count + 1)
    #expect(m.click(column: "league:soccer:home:all", row: "esp.1"))
    let missing = try #require(m.columns().last)
    #expect(missing.title == "Team" && missing.rows.isEmpty && missing.message?.contains("LaLiga teams are not loaded yet") == true)
    // the away side's league follows the shared one
    #expect(m.click(column: "game:soccer", row: "away"))
    #expect(column(m, "Country")?.current?.label == "Spain")
}

@Test func withNoTeamsCachedTheTeamColumnSaysSo() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark"], on: "football", file)
    m.placeOn("football")
    #expect(m.click(column: "game:football", row: "home"))
    let last = try #require(m.columns().last)
    #expect(last.title == "Team" && last.rows.isEmpty)
    #expect(last.message == "The NFL teams are not loaded yet: open /themes or pick to load them.")
}

@Test func wordsTypedNarrowTheTeamsAndOneLeftIsChosen() throws {
    let (m, file) = try teamMenu(["look": "dark"], on: "football")
    #expect(m.click(column: "game:football", row: "home"))
    #expect(m.click(column: "conference:football:home", row: "all"))
    m.type(column: "team:football:home:nfl", text: "bills")
    #expect(column(m, "Home team")?.rows.map(\.label) == ["Scene's own", "BUF  Buffalo Bills", "Random", "A new team each game"])
    m.submit(column: "team:football:home:nfl")
    #expect(setting(file.read(), "teams", "football", "home") as? String == "BUF")
}

// MARK: Kalshi's search

let kalshiNow = ISO8601DateFormatter().date(from: "2026-12-15T20:00:00Z")!
var utc: Calendar {
    var c = Calendar(identifier: .gregorian)
    c.timeZone = TimeZone(identifier: "UTC")!
    return c
}

@Test func kalshisAnswersBecomeGamesThenEventsEachOnce() throws {
    let events = try #require(KalshiSearch.events(fromSearch: fixture("kalshi/search.json")))
    #expect(events.map(\.event) == ["EXELECT-28", "EXGAME-26DEC15AB", "EXRATE-26"])
    let games = try #require(KalshiSearch.games(fromMilestones: fixture("kalshi/milestones.json"), query: "", now: kalshiNow))
    // a sport's games of the next 30 hours, live first, then by start; curling is none of them
    #expect(games.map(\.event) == ["EXGAME-26DEC15AB", "EXSOC", "EXHOOPS-26DEC15LE"])
    let listings = KalshiSearch.listings(events: events, games: games, calendar: utc)
    #expect(listings.map(\.event) == ["EXGAME-26DEC15AB", "EXSOC", "EXHOOPS-26DEC15LE", "EXELECT-28", "EXRATE-26"])
    #expect(listings.map(\.note) == ["NFL, live now", "Dec 15 7:00 PM", "NBA, Dec 15 11:00 PM", "Candidate B 62%, In 2028", "11%"])
    #expect(listings.map(\.isGame) == [true, true, true, false, false])
    // a game the search lists too is the milestone's, once; the search's own game is a game by its milestone
    let alone = KalshiSearch.listings(events: events, games: [], calendar: utc)
    #expect(alone.map(\.event) == ["EXELECT-28", "EXRATE-26", "EXGAME-26DEC15AB"])
    #expect(alone.last?.isGame == true && alone.last?.note == "Example City 55%")
    // the words narrow the games by title
    let some = try #require(KalshiSearch.games(fromMilestones: fixture("kalshi/milestones.json"), query: " Example ", now: kalshiNow))
    #expect(some.map(\.event) == ["EXGAME-26DEC15AB", "EXHOOPS-26DEC15LE"])
    // the events list stands in for a search that did not answer, narrowed to the words
    #expect(try KalshiSearch.events(fromList: fixture("kalshi/events.json"), query: "example city")?.map(\.event) == ["EXONE"])
    #expect(try KalshiSearch.events(fromSearch: fixture("kalshi/error.json")) == nil)
    #expect(KalshiSearch.events(fromSearch: Data("not json".utf8)) == nil)
}

@Test func kalshiIsAskedAsTheModAsksIt() {
    #expect(KalshiSearch.searchURL(query: " rate rise ").absoluteString == "https://api.elections.kalshi.com/v1/search/series?query=rate%20rise&page_size=24&status=open")
    #expect(KalshiSearch.gamesURL(now: kalshiNow).absoluteString
        == "https://api.elections.kalshi.com/trade-api/v2/milestones?category=Sports&minimum_start_date=2026-12-15T14%3A00%3A00Z&limit=200")
}

@Test func aSearchFallsBackToTheEventsListAndSaysWhenNothingAnswers() async throws {
    let search = try fixture("kalshi/search.json"), milestones = try fixture("kalshi/milestones.json"), list = try fixture("kalshi/events.json")
    let both = await KalshiSearch.find("", now: kalshiNow) { url in url.path.hasSuffix("/milestones") ? milestones : search }
    guard case .found(let rows) = both else { Issue.record("found nothing"); return }
    #expect(rows.first?.event == "EXGAME-26DEC15AB" && rows.count == 5)
    let fallback = await KalshiSearch.find("example city", now: kalshiNow) { url in
        if url.path.hasSuffix("/series") { throw URLError(.timedOut) }
        return url.path.hasSuffix("/events") ? list : Data("{\"milestones\": []}".utf8)
    }
    #expect(fallback == .found([KalshiListing(event: "EXONE", title: "Example City wins the cup", note: "This season", isGame: false)]))
    let none = await KalshiSearch.find("x", now: kalshiNow) { _ in throw URLError(.notConnectedToInternet) }
    guard case .failed(let why) = none else { Issue.record("no failure"); return }
    #expect(why.hasPrefix("Kalshi did not answer"))
}

@Test func wordsTypedInMarketSearchKalshiAndAMarketFoundIsWrittenInItsFormat() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark", "type": "Kalshi", "kalshi": ["format": "board"]], on: "kalshi", file)
    try file.writeChoice("kalshi")
    var asked: [String] = []
    m.lookUp = { asked.append($0) }
    m.placeOn("kalshi")
    m.type(column: "market", text: "example")
    let market = try #require(column(m, "Market"))
    #expect(market.text == "search" && market.rows.first?.label == "Search \"example\"")
    #expect(titles(m) == ["Show", "Type", "Market", "Markets"])
    #expect(column(m, "Markets")?.message == "Looking up markets on Kalshi..." && column(m, "Markets")?.rows.isEmpty == true)
    _ = m.columns()
    #expect(asked == ["example"])
    let found = KalshiSearch.listings(events: try #require(KalshiSearch.events(fromSearch: fixture("kalshi/search.json"))),
                                      games: try #require(KalshiSearch.games(fromMilestones: fixture("kalshi/milestones.json"), query: "", now: kalshiNow)), calendar: utc)
    m.kalshiFound["example"] = .found(found)
    #expect(column(m, "Markets")?.rows.map(\.label) == ["All of these, in turn"] + found.map(\.title) + ["Random"])
    // a game's market can show as a field; another cannot
    #expect(m.click(column: "markets:example", row: "market:EXELECT-28") == true)
    #expect(column(m, "Format")?.rows.map(\.label) == ["Chart", "Board", "Ticker", "Random"])
    #expect(setting(file.read(), "kalshi", "event") as? String == "EXELECT-28" && setting(file.read(), "kalshi", "format") as? String == "board")
    #expect(m.click(column: "markets:example", row: "market:EXGAME-26DEC15AB"))
    #expect(column(m, "Format")?.rows.map(\.label) == ["Chart", "Board", "Ticker", "Field", "Random"])
    #expect(m.click(column: "format:EXGAME-26DEC15AB", row: "field"))
    let k = try #require(setting(file.read(), "kalshi") as? [String: Any])
    #expect(k["event"] as? String == "EXGAME-26DEC15AB" && k["format"] as? String == "field" && k["turn"] == nil && k["market"] == nil)
    #expect(file.readChoice() == "kalshi")
    // all of them in turn: the search's words, with today's games
    #expect(m.click(column: "markets:example", row: "all"))
    #expect(json(setting(file.read(), "kalshi", "turn")) == #"{"games":true,"query":"example"}"#)
    #expect(setting(file.read(), "kalshi", "event") == nil)
    // the words cleared, Search… heads the column again and the search in turn stays a row of its own
    m.type(column: "market", text: "")
    #expect(column(m, "Market")?.rows.first?.label == "Search…" && titles(m).last == "Format")
    #expect(column(m, "Market")?.rows.contains { $0.label == "Search \"example\", in turn" && $0.cur } == true)
    // nothing found
    m.type(column: "market", text: "nothing")
    m.kalshiFound["nothing"] = .found([])
    #expect(column(m, "Markets")?.message == "No open markets found." && column(m, "Markets")?.rows.map(\.label) == ["Random"])
}

@Test func aClickOnAMarketRowIsEnterAndShowsKalshi() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark", "type": "Kalshi", "kalshi": ["format": "ticker"]], on: "friends", file)
    m.placeOn("kalshi")
    #expect(m.click(column: "market", row: "cat:Politics"))
    let k = try #require(setting(file.read(), "kalshi") as? [String: Any])
    #expect(json(k["turn"]) == #"{"category":"Politics"}"# && k["format"] as? String == "ticker")
    #expect(file.readChoice() == "kalshi")
    // a row that opens a column only opens it
    m.type(column: "market", text: "rates")
    let before = json(file.read())
    #expect(m.click(column: "market", row: "search"))
    #expect(json(file.read()) == before && titles(m).last == "Markets")
}

// MARK: a click is Enter

@Test func aClickOnAGameRowAppliesItAndSettingsShowTheSport() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark", "teams": ["football": ["home": "KC", "away": "BUF"]]], on: "friends", file)
    m.placeOn("football")
    #expect(m.click(column: "game:football", row: "follow:KC"))
    #expect(setting(file.read(), "live", "football") as? String == "KC" && file.readChoice() == "football")
    #expect(m.click(column: "game:football", row: "sim"))
    #expect(setting(file.read(), "live", "football") == nil)
    // the length, the callouts and the strip are written, and the sport is shown when none of its scenes is
    try file.writeChoice("friends")
    m.reload(settings: file.read(), theme: "friends")
    m.placeOn("football")
    #expect(m.click(column: "game:football", row: "callouts"))
    #expect((setting(file.read(), "callouts") as? Bool) == false && file.readChoice() == "football")
    try file.writeChoice("football-classic")
    m.reload(settings: file.read(), theme: "football-classic")
    #expect(m.click(column: "game:football", row: "strip"))
    #expect(number(setting(file.read(), "strip", "left")) == 72 && file.readChoice() == "football-classic")
    #expect(m.click(column: "game:football", row: "length"))
    #expect(setting(file.read(), "sports", "length") as? String == "full" && file.readChoice() == "football-classic")
    // the column's Random is a one-off pick that leaves the column as it was
    #expect(m.click(column: "game:football", row: "random"))
    #expect(["football", "football-classic"].contains(file.readChoice() ?? ""))
    #expect(m.click(column: "nowhere", row: "sim") == false)
}

// MARK: the window

@Test func grandmastersIsOneCardWhoseStylePlayersAndGameAreItsDetailEachWrittenAtOnce() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark", "type": "Grandmasters"], on: "friends", file)
    try file.writeChoice("friends")
    let list = m.browse()
    #expect(list.scenes.map(\.id) == ["grandmasters"] && list.filters.isEmpty && list.sceneActs.isEmpty)
    let detail = m.controls(for: "grandmasters")
    #expect(detail.map(\.title) == ["Style", "Players"])
    #expect(detail.first?.rows.first?.label == "All, in turn" && detail.first?.selected == "turn")
    // a click on a style or a pair writes it and shows the scene; a pair opens its Game
    #expect(m.click(column: "grandmasters-style", row: "noir"))
    #expect(setting(file.read(), "grandmasters", "style") as? String == "noir" && file.readChoice() == "grandmasters")
    #expect(m.click(column: "grandmasters-players", row: "magnus-fabi"))
    #expect(setting(file.read(), "grandmasters", "players") as? String == "magnus-fabi")
    #expect(m.columns().last?.title == "Game" && m.columns().last?.rows.map(\.label) == ["All, in turn", "Engine", "Random"])
    #expect(m.controls(for: "grandmasters", picks: m.sel).map(\.title) == ["Style", "Players", "Game"])
    // Engine draws the pair's engine form, which the card then previews
    #expect(m.click(column: "gm-game-magnus-fabi", row: "engine"))
    #expect(setting(file.read(), "grandmasters", "magnus-fabi") as? String == "engine")
    #expect(m.preview(of: try #require(Parity.catalog.scene("grandmasters"))).id == "gm-noir-magnus-fabi-engine")
    // All, in turn, the default, takes the style out
    #expect(m.click(column: "grandmasters-style", row: "turn"))
    #expect(setting(file.read(), "grandmasters", "style") == nil)
}

@Test func aPinesSceneHasItsStyleAfterItAndAFormSavedBeforeTheMergeIsItsScene() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark", "type": "Christmas"], on: "pixel-cabin", file)
    try file.writeChoice("pixel-cabin")
    // the form marks its scene on show, with its values
    #expect(m.onShowScene == "cabin" && m.browse().scenes.contains { $0.id == "cabin" })
    #expect(m.valuesNow(try #require(Parity.catalog.scene("cabin")))["style"] == "Pixel")
    #expect(m.controls(for: "cabin").last?.title == "Style" && m.controls(for: "cabin").last?.selected == "Pixel")
    let friends = try #require(Parity.catalog.scene("friends"))
    #expect(m.preview(of: friends).id == "friends")
    #expect(m.controls(for: "friends").last?.rows.map(\.label) == ["All, in turn", "Painted", "Pixel", "ASCII", "Random"])
    // ASCII is written under styles and shows the scene, which previews its ASCII form; Painted takes the key out
    m.place("friends", picks: [:])
    #expect(m.click(column: "friends-style", row: "ASCII"))
    #expect(setting(file.read(), "styles", "friends") as? String == "ASCII" && file.readChoice() == "friends")
    #expect(m.preview(of: friends).id == Parity.catalog.forms(of: "friends").first { $0.values?["style"] == "ASCII" }?.id)
    #expect(m.click(column: "friends-style", row: "Painted"))
    #expect(setting(file.read(), "styles", "friends") == nil && m.preview(of: friends).id == "friends")
}

@Test func sportsHaveTheirSportChipsFromAllSports() {
    let m = menu(["look": "dark", "type": "Sports"], on: "friends")
    let list = m.browse()
    let sports = list.filters.first { $0.key == "sport" }
    #expect(sports?.rows.first?.label == "All sports" && sports?.chosen == "all")
    #expect(sports?.rows.dropFirst().map(\.key) == ["football", "soccer", "basketball", "baseball"])
    let dark = atLook("dark", type: "Sports")
    #expect(sports?.rows.filter(\.dim).map(\.key) == ["football", "soccer", "basketball", "baseball"].filter { s in !dark.contains { ThemeMenu.sportOf($0.id) == s } })
    #expect(list.scenes.map(\.id) == atLook("dark", type: "Sports").map(\.id))
    #expect(list.sceneActs.map(\.label) == ["Random"])
    let football = m.browse(filters: ["sport": "football"])
    #expect(football.scenes.map(\.id) == ["football", "football-classic"])
    #expect(football.line.contains("Football"))
}

@Test func showHasRandomAndOffAndShuffleIsWrittenFromTheWindow() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark", "type": "Fractals"], on: "friends", file)
    let list = m.browse()
    #expect(list.showActs.map(\.label) == ["Random", "Off"])
    #expect(list.sceneActs.map(\.label) == ["All, in turn", "Random"])
    m.run(list.showActs[1])
    #expect(file.readChoice() == "off")
    m.run(list.showActs[0])
    // Random may land on a form of a scene with options: its own id is then the choice
    #expect(atLook("dark").map(\.id).contains(Parity.catalog.sceneOf(file.readChoice() ?? "")))
    // Every waits for its From, whose row in force (else the first) is written with it
    #expect(m.settingsColumns("shuffle").map(\.title) == ["Every"])
    m.clickSetting("shuffle", column: "shuffle-every", row: "15")
    #expect(number(setting(file.read(), "shuffle", "every")) == 15 && setting(file.read(), "shuffle", "within") as? String == "type")
    #expect(m.settingsColumns("shuffle").map(\.title) == ["Every", "From"])
    m.clickSetting("shuffle", column: "shuffle-within", row: "all")
    #expect(number(setting(file.read(), "shuffle", "every")) == 15 && setting(file.read(), "shuffle", "within") as? String == "all")
    m.clickSetting("shuffle", column: "shuffle-every", row: "0")
    #expect(setting(file.read(), "shuffle", "every") == nil)
}

@Test func aSportsCardsDetailIsItsGameColumnAndTheChainBehindHome() throws {
    let (m, _) = try teamMenu(["look": "dark", "type": "Sports", "teams": ["football": ["home": "KC", "away": "BUF"]]], on: "friends")
    let game = m.controls(for: "football")
    #expect(game.map(\.title) == ["Game"])
    let labels = game.first?.rows.map(\.label) ?? []
    #expect(Array(labels.prefix(3)) == ["Simulated", "Follow KC", "Follow BUF"])
    #expect(labels.contains("Home: KC") && labels.contains("Away: BUF") && labels.contains("Length: Full game") && labels.contains("Random"))
    #expect(game.first?.style == .list)
    // the replay's card has the same column
    #expect(m.controls(for: "football-classic").map(\.title) == ["Game"])
    let chain = m.controls(for: "football", picks: ["game:football": "home"])
    #expect(chain.map(\.title) == ["Game", "Conference", "Division", "Home team"])
    #expect(chain.first?.open == "home" && chain.last?.text == "filter")
    // Kalshi's own columns: no column holds its scene, so every one after Type is its
    #expect(m.controls(for: "kalshi").map(\.title) == ["Market", "Format"])
}

@Test func aViewColumnsAllInTurnSitsBesideTheGridAndEachScenesOwnColumnIsItsDetail() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark", "type": "Live Earth"], on: "friends", file)
    let list = m.browse()
    #expect(list.sceneActs.map(\.label) == ["All, in turn", "Random"])
    m.run(list.sceneActs[0])
    #expect(number(setting(file.read(), "shuffle", "every")) == 15 && setting(file.read(), "shuffle", "within") as? String == "type")
    #expect(file.read()["type"] as? String == "Live Earth" && setting(file.read(), "shuffle", "busy") == nil)
    // a card's detail is the column after its place, whether or not it is on show
    #expect(m.controls(for: "earth-github").map(\.title) == ["Repository"])
    #expect(m.controls(for: "board-chess-classics").map(\.title) == ["Game"])
    #expect(m.controls(for: "board-chess-classics").first?.rows.map(\.label) == ["Every game in turn"])
    #expect(m.controls(for: "dsn").map(\.title) == ["Spacecraft"])
    #expect(m.controls(for: "lichess-tv").first?.rows.first?.label == "All channels")
}

@Test func aHiddenCardIsDimmedAndAClickOnItSetsTheLookToAll() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "light", "type": "Space"], on: "friends", file)
    try file.writeChoice("friends")
    let list = m.browse()
    let hidden = atLook("all", type: "Space").filter { !list.scenes.contains($0) }
    #expect(!hidden.isEmpty && list.hidden.map(\.id) == hidden.map(\.id))
    m.apply(hidden[0].id)
    #expect(file.read()["look"] as? String == "all" && file.readChoice() == hidden[0].id)
}

@Test func randomOnASceneWithOptionsPicksOneOfItsDrawingsThatShow() throws {
    let (_, file) = try scratch()
    let m = menu(["look": "dark"], on: "friends", file)
    let gm = try #require(Parity.catalog.scene("grandmasters"))
    var seen = Set<String>()
    for _ in 0..<40 {
        m.enter(.drawing("grandmasters"))
        let chosen = try #require(file.readChoice())
        #expect(Parity.catalog.sceneOf(chosen) == "grandmasters")
        #expect(ThemeMenu.lists(try #require(Parity.catalog.drawing(chosen)), look: "dark", show: "", type: "", busy: 0))
        seen.insert(chosen)
    }
    // the forms are reached, each written as the choice
    #expect(seen.count > 1 && seen.allSatisfy { Parity.catalog.form($0)?.of == gm.id })
    // an Anthropic scene's Window: at Dark, Follow (the scene) or Dark (its night form), never its day form
    var windows = Set<String>()
    for _ in 0..<30 {
        m.enter(.drawing("plotter-tide"))
        windows.insert(try #require(file.readChoice()))
    }
    #expect(windows == ["plotter-tide", "plotter-tide-night"])
    // a scene with no options is itself
    m.enter(.drawing("snake"))
    #expect(file.readChoice() == "snake")
}

