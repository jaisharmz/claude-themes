import Foundation
import Testing
@testable import ThemesKit

// Find My's accessibility tree as the reader sees it (Fixtures/findmy-tree.txt): made from a real read on macOS 26.6
// on Dec 13, every name, place and map label replaced by invented ones and every pin turned about My Location by the
// same angle, so the distances still agree with the map and no real person is in it. Sections: the People tab, its
// Devices and Items tabs, and a second page of the People list as it shows once paged down.

enum FindMyFixture {
    static let sections: [String: [FindMyNode]] = {
        let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().appendingPathComponent("Fixtures/findmy-tree.txt")
        let text = (try? String(contentsOf: url, encoding: .utf8)) ?? ""
        var out: [String: [FindMyNode]] = [:]
        var name = ""
        for line in text.components(separatedBy: "\n") {
            if line.hasPrefix("# ") { name = String(line.dropFirst(2)); continue }
            if let node = FindMyNode(line: line) { out[name, default: []].append(node) }
        }
        return out
    }()

    static func screen(_ name: String) -> FindMyScreen { FindMyScreen(nodes: sections[name] ?? []) }
}

// MARK: one row's words

@Test func aRowGivesNamePlaceTimeAndDistance() throws {
    let row = try #require(FindMyRow(text: "Avery Quill, Rivermont, CA , 2 min. ago, 0.3 mi"))
    #expect(row.name == "Avery Quill")
    #expect(row.place == "Rivermont, CA")
    #expect(row.time == "2 min. ago")
    #expect(row.ageMinutes == 2)
    #expect(row.miles == 0.3)
    #expect(row.status == .located)
}

@Test func distancesKeepTheirThousandsRangesAndUnits() throws {
    #expect(FindMyRow(text: "Bram Okafor, Austin, TX , 2 min. ago, 1,494 mi")?.miles == 1494)
    let range = try #require(FindMyRow(text: "Cleo Marsh, Old Town Square, CA , 2 min. ago, 1–6 mi"))
    #expect(range.miles == 1)
    #expect(range.milesHigh == 6)
    #expect(abs((FindMyRow(text: "Dario Ferro, Lyon, France , Now, 3 km")?.miles ?? 0) - 1.864) < 0.01)
    #expect(abs((FindMyRow(text: "Esme Varga, Lyon, France , Now, 0,5 km")?.miles ?? 0) - 0.311) < 0.01)
    #expect(abs((FindMyRow(text: "Felix Sato, Rivermont, CA , Now, 500 ft")?.miles ?? 0) - 0.0947) < 0.001)
    // a place with more commas in it
    let far = try #require(FindMyRow(text: "Greta Novak, Shibuya, Tokyo, Japan , 8 hr. ago, 5,387 mi"))
    #expect(far.place == "Shibuya, Tokyo, Japan")
    #expect(far.ageMinutes == 480)
    #expect(far.miles == 5387)
}

@Test func everyKindOfRowFindMyShows() {
    #expect(FindMyRow(text: "Me, Rivermont, CA")?.status == .me)
    #expect(FindMyRow(text: "Me, Rivermont, CA")?.place == "Rivermont, CA")
    #expect(FindMyRow(text: "Hugo Pryce, No location found")?.status == .noLocation)
    #expect(FindMyRow(text: "Iris Thorne, Can see your location")?.status == .canSeeYou)
    let mac = FindMyRow(text: "Sam’s MacBook Pro, This Mac, With You")
    #expect(mac?.status == .withYou)
    #expect(mac?.miles == 0)
    let unavailable = FindMyRow(text: "Jonah Zubiri, Address Unavailable , Now, 0 mi")
    #expect(unavailable?.status == .addressUnavailable)
    #expect(unavailable?.place == nil)
    #expect(unavailable?.miles == 0)
    let home = FindMyRow(text: "iPad, Home , Paused, 0 mi")
    #expect(home?.place == "Home")
    #expect(home?.isPaused == true)
    #expect(home?.ageMinutes == nil)
    let paused = FindMyRow(text: "Sam’s Backpack, Paused")
    #expect(paused?.status == .paused)
    #expect(paused?.miles == nil)
    #expect(FindMyRow(text: "no comma here") == nil)
}

@Test func clusteredPinsNameEveryoneInThemWithoutTheCounts() {
    #expect(FindMyPin.names("Avery Quill,Map pin") == ["Avery Quill"])
    #expect(FindMyPin.names("Sam’s MacBook Pro, Sam’s iPhone, and 1 device, Map pin") == ["Sam’s MacBook Pro", "Sam’s iPhone"])
    #expect(FindMyPin.names("Avery Quill, Bram Okafor, and 3 people, Map pin") == ["Avery Quill", "Bram Okafor"])
    #expect(FindMyPin.names("Map pin") == [])
    #expect(FindMyPin.names("Mill Park") == nil)
}

// MARK: the fixture

@Test func thePeopleTabReadsItsRowsPinsAndMap() throws {
    let screen = FindMyFixture.screen("people")
    #expect(screen.tab == .people)
    #expect(screen.tabPaths.count == 3)
    #expect(screen.rows.first?.status == .me)
    #expect(screen.rows.first?.place == "Rivermont, CA")
    #expect(screen.rows.count == 14)
    #expect(screen.rows.dropFirst().allSatisfy { $0.isPaused && $0.miles != nil })
    #expect(screen.mayScroll)
    #expect(screen.me != nil)
    #expect(screen.heading == 0)
    #expect(!screen.is3D)
    // each pin once, though the tree lists the map's pins twice; map labels are never pins
    let names = screen.pins.flatMap(\.names)
    #expect(names.count == Set(names).count)
    #expect(names.count > 40)
    #expect(!names.contains("Mill Park"))
}

@Test func theMapsScaleComesFromPinsAndListedDistances() throws {
    let screen = FindMyFixture.screen("people")
    let scale = try #require(FindMy.scale(rows: screen.rows, pins: screen.pins, me: screen.me))
    #expect(scale > 70 && scale < 90)
    let entries = FindMy.entries([screen], scale: scale, previous: [], at: Date())
    // measured on the map, each within the list's own rounding of what the list says
    for entry in entries where (entry.row.miles ?? 0) >= 0.2 && entry.mapMiles != nil {
        #expect(abs((entry.mapMiles ?? 0) - (entry.row.miles ?? 0)) < 0.12, "\(entry.row.name)")
    }
    #expect(entries.filter { $0.bearing != nil }.count >= 10)
    #expect(entries.allSatisfy { ($0.bearing ?? 0) >= 0 && ($0.bearing ?? 0) < 360 })
}

@Test func bearingsTurnWithTheMapsHeading() {
    let pin = FindMyPin(names: ["Avery Quill"], x: 110, y: 100)
    #expect(FindMy.bearing(from: (100, 100), to: pin, heading: 0) == 90)
    #expect(FindMy.bearing(from: (100, 100), to: FindMyPin(names: ["A"], x: 100, y: 90), heading: 0) == 0)
    #expect(FindMy.bearing(from: (100, 100), to: pin, heading: 45) == 135)
    #expect(FindMy.bearing(from: (100, 100), to: FindMyPin(names: ["A"], x: 90, y: 100), heading: 0) == 270)
}

@Test func pagesOfTheListMergeEachNameOnce() throws {
    let first = FindMyFixture.screen("people")
    var second = FindMyScreen()
    second.rows = FindMyFixture.screen("people page 2").rows + first.rows.suffix(2)
    let entries = FindMy.entries([first, second], scale: nil, previous: [], at: Date())
    let names = entries.map(\.row.name)
    #expect(names.count == Set(names).count)
    #expect(!names.contains("Me"))
    #expect(names.count == 13 + FindMyFixture.screen("people page 2").rows.count)
    // the first page's order holds: nearest first, as Find My lists them
    #expect(Array(names.prefix(13)) == first.rows.dropFirst().map(\.name))
}

@Test func devicesAndItemsReadTheirOwnTabs() throws {
    let devices = FindMyFixture.screen("devices")
    #expect(devices.tab == .devices)
    #expect(devices.rows.first?.status == .withYou)
    #expect(devices.rows.contains { $0.place == "Home" && $0.miles == 0 })
    #expect(devices.pins.contains { $0.isCluster })
    let items = FindMyFixture.screen("items")
    #expect(items.tab == .items)
    let tag = try #require(items.rows.first)
    #expect(tag.status == .paused)
    #expect(tag.battery == "Battery charge is 15 percent.")
}

@Test func aPausedRowKeepsWhenItWasLastSeen() throws {
    let then = Date(timeIntervalSince1970: 1_800_000_000)
    let fresh = try #require(FindMyRow(text: "Avery Quill, Rivermont, CA , 4 min. ago, 0.3 mi"))
    var page = FindMyScreen()
    page.rows = [fresh]
    let before = FindMy.entries([page], scale: nil, previous: [], at: then)
    #expect(before.first?.seenAt == then.addingTimeInterval(-240))
    page.rows = [try #require(FindMyRow(text: "Avery Quill, Rivermont, CA , Paused, 0.3 mi"))]
    let after = FindMy.entries([page], scale: nil, previous: before, at: then.addingTimeInterval(600))
    #expect(after.first?.seenAt == then.addingTimeInterval(-240))
    // moved while paused reads as unknown, not as the old time
    page.rows = [try #require(FindMyRow(text: "Avery Quill, Rivermont, CA , Paused, 0.9 mi"))]
    #expect(FindMy.entries([page], scale: nil, previous: before, at: then).first?.seenAt == nil)
}

// MARK: the file

@Test func theSnapshotIsWrittenForThisUserAlone() throws {
    let (folders, _) = try scratch()
    let folder = folders.settingsHome
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let screen = FindMyFixture.screen("people")
    var snapshot = FindMySnapshot(at: Date(timeIntervalSince1970: 1_800_000_000), state: .ok)
    snapshot.mePlace = FindMy.mePlace([screen])
    snapshot.pxPerMile = FindMy.scale(rows: screen.rows, pins: screen.pins, me: screen.me)
    snapshot.people = FindMy.entries([screen], scale: snapshot.pxPerMile, previous: [], at: snapshot.at)
    try FindMy.write(snapshot, in: folder)
    let url = folder.appendingPathComponent(".themes-findmy.json")
    let mode = try FileManager.default.attributesOfItem(atPath: url.path)[.posixPermissions] as? Int
    #expect(mode == 0o600)
    let object = try #require(try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
    #expect(object["state"] as? String == "ok")
    #expect(object["at"] as? String == "2027-01-15T08:00:00Z")
    #expect((object["me"] as? [String: Any])?["place"] as? String == "Rivermont, CA")
    let people = try #require(object["people"] as? [[String: Any]])
    #expect(people.count == 13)
    #expect(people.first?["paused"] as? Bool == true)
    #expect(people.contains { $0["bearing"] != nil && $0["mapMiles"] != nil })
    // no coordinates: the tree has none
    #expect(!people.contains { $0["lat"] != nil || $0["lon"] != nil })
}

@Test func aMissingStateWritesNoPeople() throws {
    let json = FindMy.json(FindMySnapshot(at: Date(), state: .noAccess))
    #expect(json["state"] as? String == "no-access")
    #expect(json["people"] == nil)
    #expect(FindMy.json(FindMySnapshot(at: Date(), state: .notOpen))["state"] as? String == "not-open")
}

@Test func theReaderWaitsForTheSceneToAsk() throws {
    let (folders, _) = try scratch()
    let folder = folders.settingsHome
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    let now = Date(timeIntervalSince1970: 1_800_000_000)
    #expect(!FindMy.isWanted(in: folder, now: now))
    let url = folder.appendingPathComponent(".themes-findmy-wanted.json")
    try Data(#"{"at":"2027-01-15T07:57:00Z"}"#.utf8).write(to: url)
    #expect(FindMy.isWanted(in: folder, now: now))
    try Data(#"{"at":"2027-01-15T07:50:00Z"}"#.utf8).write(to: url)
    #expect(!FindMy.isWanted(in: folder, now: now))
    // the mod writes JavaScript's toISOString, with milliseconds
    try Data(#"{"at":"2027-01-15T07:57:00.729Z","scene":"findmy"}"#.utf8).write(to: url)
    #expect(FindMy.isWanted(in: folder, now: now))
}

// MARK: sharing, and the last reading kept

// What the Window Server showed on Dec 13: dictation and the seconds after a screenshot put up the same indicators as
// a recording, and only a recording put the cursor window on screen as well.
/// The gate's answers over a run of looks: seconds, then indicators, cursor and Screen Sharing.
func gateRun(_ looks: [(Double, Bool, Bool, Bool)]) -> [Bool] {
    var gate = CaptureGate()
    let start = Date(timeIntervalSince1970: 1_800_000_000)
    return looks.map { look in gate.update(indicators: look.1, cursor: look.2, screenSharing: look.3, now: start.addingTimeInterval(look.0)) }
}

@Test func theMicrophoneAndAScreenshotNeverHideAnyone() {
    // a dictation of half a minute: indicators, no cursor window; then the cursor window alone
    let dictation = stride(from: 0.0, through: 30, by: 3).map { ($0, true, false, false) } + [(33, false, false, false), (40, false, true, false)]
    #expect(gateRun(dictation).allSatisfy { !$0 })
}

@Test func aRecordingHidesAfterFiveSecondsAndStaysHiddenUntilItEnds() {
    let recording = gateRun([(0, true, true, false), (3, true, true, false), (6, true, true, false), (9, true, false, false), (12, false, false, false)])
    // held five seconds; the cursor hiding while typing is still the share; it ends with the indicators
    #expect(recording == [false, false, true, true, false])
    // an incoming Screen Sharing session counts without any indicator
    #expect(gateRun([(0, false, false, true), (6, false, false, true)]) == [false, true])
}

@Test func theFileReadsBackWithEachPersonsLastSeenTime() throws {
    let screen = FindMyFixture.screen("people")
    let at = Date(timeIntervalSince1970: 1_800_000_000)
    var snapshot = FindMySnapshot(at: at, state: .ok)
    snapshot.mePlace = FindMy.mePlace([screen])
    snapshot.pxPerMile = FindMy.scale(rows: screen.rows, pins: screen.pins, me: screen.me)
    var entries = FindMy.entries([screen], scale: snapshot.pxPerMile, previous: [], at: at)
    entries[0].seenAt = at.addingTimeInterval(-600)
    snapshot.people = entries
    let data = try JSONSerialization.data(withJSONObject: FindMy.json(snapshot))
    let back = try #require(FindMy.snapshot(from: data))
    #expect(back.at == at)
    #expect(back.people.count == entries.count)
    #expect(back.people[0].seenAt == at.addingTimeInterval(-600))
    #expect(back.people[0].bearing == entries[0].bearing)
    #expect(back.mePlace == snapshot.mePlace)
    // a paused row read after a restart keeps the time it was last seen
    let again = FindMy.entries([screen], scale: back.pxPerMile, previous: back.people, at: at.addingTimeInterval(900))
    #expect(again[0].seenAt == at.addingTimeInterval(-600))
}

@Test func aLaterStateKeepsTheLastReadingsPeople() throws {
    let screen = FindMyFixture.screen("people")
    var held = FindMySnapshot(at: Date(timeIntervalSince1970: 1_800_000_000), state: .ok)
    held.people = FindMy.entries([screen], scale: nil, previous: [], at: held.at)
    held.state = .notOpen
    held.checkedAt = held.at.addingTimeInterval(300)
    let json = FindMy.json(held)
    #expect(json["state"] as? String == "not-open")
    #expect((json["people"] as? [[String: Any]])?.count == 13)
    #expect(json["at"] as? String == "2027-01-15T08:00:00Z")
    #expect(json["checked"] as? String == "2027-01-15T08:05:00Z")
}

@Test func theViewsAndTheThingsSettingComeFromTheModsFiles() throws {
    let (folders, _) = try scratch()
    let folder = folders.settingsHome
    try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    #expect(FindMy.views(in: folder).isEmpty)
    try Data(#"{"at":"2027-01-15T07:57:00.123Z","views":[{"id":"nearby","label":"Nearby"},{"id":"city:rivermont","label":"Rivermont"},{"id":""}]}"#.utf8)
        .write(to: folder.appendingPathComponent(".themes-findmy-wanted.json"))
    #expect(FindMy.views(in: folder).map(\.label) == ["Nearby", "Rivermont"])
    #expect(FindMy.isWanted(in: folder, now: Date(timeIntervalSince1970: 1_800_000_000)))
    #expect(!FindMy.wantsThings([:]))
    #expect(FindMy.wantsThings(["findmy": ["things": "on"]]))
    #expect(!FindMy.wantsThings(["findmy": ["things": "off"]]))
}
