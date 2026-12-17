import AppKit
import ApplicationServices
import CoreGraphics
import ThemesKit

/// Reads Find My's window through the accessibility tree while the mod's Find My scene is on show, and writes what it
/// shows to .themes-findmy.json in the settings folder (ThemesKit's FindMy has the format). The rules, from the slack
/// skill's reader: it never types into Find My, never brings it forward, and presses nothing but its tabs, and those
/// only when the scene asks for devices and items (`findmy.things`); otherwise it reads the People list as it finds
/// it and presses nothing at all. Anything it moves (a tab, the list's scroll) it puts back. It never opens Find My,
/// never reads its caches or the keychain, logs nothing it reads, and sends nothing anywhere. It does nothing at all
/// while the scene is not asking (.themes-findmy-wanted.json older than six minutes). The file always keeps the last
/// good reading, so nothing that happens after it (Find My closed, the screen locked, a glitch) blanks the scene.
final class FindMyReader: @unchecked Sendable {
    static let shared = FindMyReader()

    private let queue = DispatchQueue(label: "local.themes.mac.findmy", qos: .utility)
    private var timer: DispatchSourceTimer?
    private var folders: Folders?
    private let env = ProcessInfo.processInfo.environment
    /// How often the lists are read while wanted; THEMES_FINDMY_EVERY (seconds) for tests.
    private var every: TimeInterval { Double(env["THEMES_FINDMY_EVERY"] ?? "") ?? 180 }
    /// The Devices and Items tabs are visited this often, and only when asked for, since a visit moves the map.
    private var devicesEvery: TimeInterval { Double(env["THEMES_FINDMY_DEVICES_EVERY"] ?? "") ?? 15 * 60 }
    /// A reading this recent is kept as it is when Find My's window cannot be found for a moment.
    private let holdFor: TimeInterval = 15 * 60

    private var wanted = false
    private var wantedCheckedAt = Date.distantPast
    private var lastRead: Date?
    private var last: FindMySnapshot?
    private var capturing = false
    private var gate = CaptureGate()
    private var reading = false

    func start(folders: Folders) {
        queue.async {
            guard self.timer == nil else { return }
            self.folders = folders
            // the last reading survives a restart, with each person's last-seen time
            if let data = try? Data(contentsOf: folders.settingsFolder.appendingPathComponent(FindMyFiles.snapshot)) { self.last = FindMy.snapshot(from: data) }
            let timer = DispatchSource.makeTimerSource(queue: self.queue)
            timer.schedule(deadline: .now() + 2, repeating: 3, leeway: .milliseconds(500))
            timer.setEventHandler { [weak self] in self?.tick() }
            timer.resume()
            self.timer = timer
        }
    }

    /// The test hook's acts: read now, or describe what the reader sees.
    func test(_ command: String, cache: URL) {
        queue.async {
            switch command {
            case "read":
                self.wanted = true
                self.wantedCheckedAt = Date()
                self.read()
            case "dump":
                let sample = Capture.sample()
                let probe: [String: Any] = [
                    "trusted": AXIsProcessTrusted(), "capturing": self.capturing, "capture": Capture.describe(),
                    "indicators": sample.indicators, "cursor": sample.cursor, "screenSharing": sample.screenSharing,
                    "locked": Screen.isLocked(), "wanted": self.folders.map { FindMy.isWanted(in: $0.settingsFolder) } ?? false,
                    "findMyRunning": FindMyApp.pid() != nil, "state": self.last?.state.rawValue ?? "",
                ]
                if let data = try? JSONSerialization.data(withJSONObject: probe, options: [.prettyPrinted, .sortedKeys]) {
                    try? FileManager.default.createDirectory(at: cache, withIntermediateDirectories: true)
                    try? data.write(to: cache.appendingPathComponent("findmy-probe.json"))
                }
            default: break
            }
        }
    }

    private func tick() {
        guard let folders, !reading else { return }
        let now = Date()
        if now.timeIntervalSince(wantedCheckedAt) >= 15 {
            wantedCheckedAt = now
            let was = wanted
            wanted = FindMy.isWanted(in: folders.settingsFolder, now: now)
            if wanted && !was { lastRead = nil }
        }
        guard wanted else { return }
        // a share or a recording, held five seconds, is told at once, so the scene can hide people
        let sample = Capture.sample()
        let sharing = gate.update(indicators: sample.indicators, cursor: sample.cursor, screenSharing: sample.screenSharing, now: now)
        if sharing != capturing {
            capturing = sharing
            if let snapshot = last { save(snapshot) }
        }
        if lastRead.map({ now.timeIntervalSince($0) >= every }) ?? true { read() }
    }

    private func save(_ snapshot: FindMySnapshot) {
        var snapshot = snapshot
        snapshot.capturing = capturing
        last = snapshot
        guard let folders else { return }
        try? FindMy.write(snapshot, in: folders.settingsFolder)
    }

    /// How Find My stands now, over the last good reading, which stays in the file as it was.
    private func carry(_ state: FindMyState, now: Date, things: Bool) {
        var held = last ?? FindMySnapshot(at: now, state: state)
        held.state = state
        held.checkedAt = now
        if !things {
            held.devices = []
            held.items = []
            held.devicesAt = nil
        }
        save(held)
    }

    private func read() {
        reading = true
        defer { reading = false }
        let now = Date()
        lastRead = now
        let things = folders.map { FindMy.wantsThings(SettingsFile.read($0.settingsFile)) } ?? false
        // a locked screen hides every window from the tree
        if Screen.isLocked() { return carry(.locked, now: now, things: things) }
        guard AXIsProcessTrusted() else {
            askOnce()
            return carry(.noAccess, now: now, things: things)
        }
        guard let pid = FindMyApp.pid() else { return carry(.notOpen, now: now, things: things) }
        let app = AXUIElementCreateApplication(pid)
        AXUIElementSetMessagingTimeout(app, 3)
        var look = Tree.read(app)
        if !look.hasWindow {
            // a window the tree misses for a moment (a Space switch, a slow answer) is looked for once more
            Thread.sleep(forTimeInterval: 1)
            look = Tree.read(app)
        }
        guard look.hasWindow else {
            if let last, last.state == .ok, now.timeIntervalSince(last.at) < holdFor { return carry(.ok, now: now, things: things) }
            return carry(.noWindow, now: now, things: things)
        }
        let original = look.screen.tab
        // people only: Find My left on Devices or Items is left there, and the last people stay
        if !things && original != .people { return carry(.otherTab, now: now, things: things) }
        var screens: [FindMyTab: [FindMyScreen]] = [:]
        var restored = true
        if let original { screens[original] = [look.screen] }
        if original == .people, !FindMyApp.isFront(pid) {
            let paged = page(app, from: look)
            screens[.people, default: []] += paged.screens
            restored = restored && paged.restored
            look = Tree.read(app)
        }
        if things {
            let devicesDue = last?.devicesAt.map { now.timeIntervalSince($0) >= devicesEvery } ?? true
            var visited = false
            for tab in FindMyTab.allCases where tab != original {
                guard tab == .people || devicesDue else { continue }
                // the person is using Find My: leave its tabs alone
                guard !FindMyApp.isFront(pid), let shown = select(app, tab, in: look) else { break }
                visited = true
                look = shown
                screens[tab] = [look.screen]
                if tab == .people {
                    let paged = page(app, from: look)
                    screens[.people, default: []] += paged.screens
                    restored = restored && paged.restored
                    look = Tree.read(app)
                }
            }
            if visited, let original {
                let back = select(app, original, in: look)
                restored = restored && back?.screen.tab == original
            }
        }
        guard let people = screens[.people] else { return carry(.otherTab, now: now, things: things) }
        var snapshot = FindMySnapshot(at: now, state: .ok)
        snapshot.checkedAt = now
        snapshot.restored = restored
        let mapped = people.first { $0.me != nil && !$0.pins.isEmpty }
        snapshot.pxPerMile = FindMy.scale(rows: people.flatMap(\.rows), pins: mapped?.pins ?? [], me: mapped?.me)
        snapshot.heading = mapped?.heading ?? 0
        snapshot.is3D = mapped?.is3D ?? false
        snapshot.mePlace = FindMy.mePlace(people)
        snapshot.people = FindMy.entries(people, scale: snapshot.pxPerMile, previous: last?.people ?? [], at: now)
        if things, let devices = screens[.devices] {
            let scale = FindMy.scale(rows: devices.flatMap(\.rows), pins: devices.first?.pins ?? [], me: devices.first?.me)
            snapshot.devices = FindMy.entries(devices, scale: scale, previous: last?.devices ?? [], at: now)
            snapshot.items = FindMy.entries(screens[.items] ?? [], scale: nil, previous: last?.items ?? [], at: now)
            snapshot.devicesAt = now
        } else if things, let last {
            snapshot.devices = last.devices
            snapshot.items = last.items
            snapshot.devicesAt = last.devicesAt
        }
        save(snapshot)
    }

    /// Chooses a tab (an AXPress on its radio button, the one press the rules allow) and waits for its list.
    private func select(_ app: AXUIElement, _ tab: FindMyTab, in look: Tree.Look) -> Tree.Look? {
        guard let button = look.tabs[tab] else { return nil }
        guard AXUIElementPerformAction(button, kAXPressAction as CFString) == .success else { return nil }
        let until = Date().addingTimeInterval(3)
        while Date() < until {
            Thread.sleep(forTimeInterval: 0.3)
            let next = Tree.read(app)
            if next.screen.tab == tab {
                // the map's pins move to the new list a moment after the tab
                Thread.sleep(forTimeInterval: 0.9)
                return Tree.read(app)
            }
        }
        return nil
    }

    /// The People list shows only the rows on screen: page down through the rest, then scroll back to the row that
    /// was first. Never while Find My is in front.
    private func page(_ app: AXUIElement, from look: Tree.Look) -> (screens: [FindMyScreen], restored: Bool) {
        guard look.screen.mayScroll, let table = look.table, let first = look.screen.firstRow else { return ([], true) }
        var screens: [FindMyScreen] = []
        var names = Set(look.screen.rows.map(\.name))
        var pages = 0
        while pages < 12 {
            guard AXUIElementPerformAction(table, "AXScrollDownByPage" as CFString) == .success else { break }
            pages += 1
            Thread.sleep(forTimeInterval: 0.5)
            let next = Tree.read(app)
            let fresh = next.screen.rows.filter { !names.contains($0.name) }
            if fresh.isEmpty { break }
            fresh.forEach { names.insert($0.name) }
            // only the rows: the pins were read with the first page
            var rowsOnly = FindMyScreen()
            rowsOnly.rows = next.screen.rows
            screens.append(rowsOnly)
        }
        guard pages > 0 else { return (screens, true) }
        for _ in 0...pages {
            AXUIElementPerformAction(Tree.read(app).table ?? table, "AXScrollUpByPage" as CFString)
            Thread.sleep(forTimeInterval: 0.25)
        }
        var back = Tree.read(app)
        var tries = 0
        while back.screen.firstRow != first && tries < 6, let element = back.table {
            AXUIElementPerformAction(element, "AXScrollUpByPage" as CFString)
            Thread.sleep(forTimeInterval: 0.25)
            back = Tree.read(app)
            tries += 1
        }
        return (screens, back.screen.firstRow == first)
    }

    /// macOS's own prompt for the Accessibility list, once per build, so Themes is in the list for the person to
    /// switch on. The answer is theirs; THEMES_FINDMY_PROMPT=0 keeps it away in tests.
    private func askOnce() {
        guard env["THEMES_FINDMY_PROMPT"] != "0" else { return }
        let key = "findmy.asked.\(Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "dev")"
        guard !UserDefaults.standard.bool(forKey: key) else { return }
        UserDefaults.standard.set(true, forKey: key)
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        _ = AXIsProcessTrustedWithOptions(options)
    }
}

enum FindMyApp {
    static func pid() -> pid_t? {
        NSWorkspace.shared.runningApplications.first { $0.bundleIdentifier == "com.apple.findmy" && !$0.isTerminated }?.processIdentifier
    }

    static func isFront(_ pid: pid_t) -> Bool { NSWorkspace.shared.frontmostApplication?.processIdentifier == pid }
}

/// Find My's window as nodes, with the elements the reader may act on: the three tabs and the list.
enum Tree {
    struct Look {
        var nodes: [FindMyNode] = []
        var screen = FindMyScreen()
        var tabs: [FindMyTab: AXUIElement] = [:]
        var table: AXUIElement?
        var hasWindow = false
    }

    static func read(_ app: AXUIElement) -> Look {
        var look = Look()
        let windows = (attribute(app, "AXWindows") as? [AXUIElement]) ?? []
        guard let window = windows.first else { return look }
        look.hasWindow = true
        var tabElements: [String: AXUIElement] = [:]
        var tableElement: (String, AXUIElement)?
        func walk(_ element: AXUIElement, _ path: String, _ depth: Int) {
            let role = string(element, "AXRole").replacingOccurrences(of: "AX", with: "")
            let description = string(element, "AXRoleDescription")
            let title = string(element, "AXTitle"), words = string(element, "AXDescription")
            let frame = rect(element)
            let node = FindMyNode(path: path, role: role, roleDescription: description, identifier: string(element, "AXIdentifier"),
                                  x: frame.minX, y: frame.minY, width: frame.width, height: frame.height, value: string(element, "AXValue"),
                                  text: title.isEmpty ? words : (words.isEmpty || words == title ? title : "\(title) | \(words)"))
            look.nodes.append(node)
            if role == "RadioButton" { tabElements[path] = element }
            if description == "table" && tableElement == nil { tableElement = (path, element) }
            guard depth < 25 else { return }
            for (index, child) in ((attribute(element, "AXChildren") as? [AXUIElement]) ?? []).enumerated() { walk(child, "\(path).\(index)", depth + 1) }
        }
        walk(window, "0", 0)
        look.screen = FindMyScreen(nodes: look.nodes)
        for (tab, path) in look.screen.tabPaths { look.tabs[tab] = tabElements[path] }
        look.table = tableElement?.1
        return look
    }

    static func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
        var value: AnyObject?
        return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
    }

    static func string(_ element: AXUIElement, _ name: String) -> String {
        guard let value = attribute(element, name) else { return "" }
        if let text = value as? String { return text }
        if let number = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() { return number.stringValue }
        if CFGetTypeID(value) == CFBooleanGetTypeID() { return (value as? Bool) == true ? "1" : "0" }
        return ""
    }

    static func rect(_ element: AXUIElement) -> CGRect {
        guard let value = attribute(element, "AXFrame"), CFGetTypeID(value) == AXValueGetTypeID() else { return .zero }
        var frame = CGRect.zero
        AXValueGetValue(value as! AXValue, .cgRect, &frame)
        return frame
    }
}

/// What macOS shows of a capture, for ThemesKit's CaptureGate to judge: the Window Server's StatusIndicator windows
/// (a capture, the microphone or a screenshot just taken), its own cursor window on screen (drawn apart only while
/// the screen is captured), and an incoming Screen Sharing session (screensharingd). Without the Screen Recording
/// grant macOS may withhold window names; then the indicators are the small top-layer windows of their size.
enum Capture {
    static func windows() -> [[String: Any]] {
        (CGWindowListCopyWindowInfo([.optionOnScreenOnly], kCGNullWindowID) as? [[String: Any]] ?? []).filter {
            ($0[kCGWindowOwnerName as String] as? String) == "Window Server" && ($0[kCGWindowLayer as String] as? Int ?? 0) >= 2_147_483_000
        }
    }

    static func sample() -> (indicators: Bool, cursor: Bool, screenSharing: Bool) {
        var indicators = false
        var cursor = false
        for window in windows() {
            let name = window[kCGWindowName as String] as? String
            let bounds = window[kCGWindowBounds as String] as? [String: Any] ?? [:]
            let width = (bounds["Width"] as? Double) ?? 0, height = (bounds["Height"] as? Double) ?? 0
            let isIndicatorSize = (26...30).contains(width) && (26...30).contains(height)
            if name == "StatusIndicator" || (name == nil && isIndicatorSize) { indicators = true }
            else if name == "Cursor" || (name == nil && width <= 64 && height <= 64) { cursor = true }
        }
        return (indicators, cursor, isRunning("screensharingd"))
    }

    /// A process by name, from the kernel's list: no process is started to ask.
    static func isRunning(_ name: String) -> Bool {
        let count = proc_listallpids(nil, 0)
        guard count > 0 else { return false }
        var pids = [pid_t](repeating: 0, count: Int(count) + 32)
        let filled = proc_listallpids(&pids, Int32(pids.count * MemoryLayout<pid_t>.size))
        var buffer = [CChar](repeating: 0, count: 256)
        for pid in pids.prefix(Int(max(0, filled))) where pid > 0 {
            if proc_name(pid, &buffer, UInt32(buffer.count)) > 0, String(cString: buffer) == name { return true }
        }
        return false
    }

    /// For the test hook: what the Window Server's top-layer windows look like to this app.
    static func describe() -> [String] {
        windows().map { window in
            let bounds = window[kCGWindowBounds as String] as? [String: Any] ?? [:]
            return "\(window[kCGWindowName as String] as? String ?? "<no name>") \(bounds["Width"] ?? 0)x\(bounds["Height"] ?? 0)"
        }
    }
}

enum Screen {
    static func isLocked() -> Bool {
        let session = CGSessionCopyCurrentDictionary() as? [String: Any] ?? [:]
        guard let value = session["CGSSessionScreenIsLocked"] as? NSNumber else { return false }
        return value.intValue != 0
    }
}
