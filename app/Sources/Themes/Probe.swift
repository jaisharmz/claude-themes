import AppKit
import os
import QuartzCore

/// Debug measurement, on only with THEMES_TEST: signposts around the main-thread work the window does, and, while a
/// scroll run records, how long each piece took. `log stream --signpost --predicate 'subsystem == "local.themes.mac"'`
/// shows the intervals live.
@MainActor
enum Probe {
    static let on = ProcessInfo.processInfo.environment["THEMES_TEST"] != nil
    static let signposter = OSSignposter(subsystem: "local.themes.mac", category: .pointsOfInterest)
    static var recording = false { didSet { if recording { watchTurns() } } }
    /// name -> count, total and longest, in seconds, during the run that records
    static var costs: [String: (n: Int, total: Double, max: Double)] = [:]
    /// Main run-loop turns longer than a frame, by what ran in them (the names measured or counted in that turn).
    static var longTurns: [String: (n: Int, total: Double)] = [:]
    private static var tags = Set<String>()
    private static var turnStart: CFTimeInterval = 0
    private static var observer: CFRunLoopObserver?

    /// Times each turn of the main run loop, from waking to going back to sleep (after SwiftUI's update and Core
    /// Animation's commit, which run just before), and files any turn over a frame under what ran in it.
    private static func watchTurns() {
        guard observer == nil else { return }
        let activities = CFRunLoopActivity.afterWaiting.rawValue | CFRunLoopActivity.beforeWaiting.rawValue
        let o = CFRunLoopObserverCreateWithHandler(nil, activities, true, Int.max) { _, activity in
            MainActor.assumeIsolated {
                let now = CACurrentMediaTime()
                if activity == .afterWaiting {
                    turnStart = now
                    tags = []
                } else if recording, turnStart > 0 {
                    let d = now - turnStart
                    if d > 1.0 / 120 {
                        let key = tags.isEmpty ? "(nothing marked)" : tags.sorted().joined(separator: " + ")
                        var t = longTurns[key] ?? (0, 0)
                        t.n += 1
                        t.total += d
                        longTurns[key] = t
                    }
                    turnStart = 0
                }
            }
        }
        CFRunLoopAddObserver(CFRunLoopGetMain(), o, .commonModes)
        observer = o
    }

    static func measure<T>(_ name: StaticString, _ body: () throws -> T) rethrows -> T {
        guard on else { return try body() }
        let interval = signposter.beginInterval(name)
        let start = CACurrentMediaTime()
        defer {
            signposter.endInterval(name, interval)
            if recording { add("\(name)", CACurrentMediaTime() - start) }
        }
        return try body()
    }

    /// Something happened (a hover, a load), with no time of its own.
    static func count(_ name: StaticString) {
        guard on, recording else { return }
        add("\(name)", 0)
    }

    static func add(_ name: String, _ seconds: Double) {
        tags.insert(name)
        var c = costs[name] ?? (0, 0, 0)
        c.n += 1
        c.total += seconds
        c.max = max(c.max, seconds)
        costs[name] = c
    }
}

/// Scrolls the grid the way a trackpad does, by sending its scroll view one scroll-wheel event per display frame,
/// while a pointer rests at one spot over the grid (a mouse-moved event after each step, as AppKit sends when
/// content moves under it), and logs every frame's time. The window stays in the background: no event reaches the
/// screen, the real pointer, or any other app.
@MainActor
final class ScrollDriver: NSObject {
    private let window: NSWindow
    private let scroll: NSScrollView
    private let speed: Double
    private let duration: Double
    private let pointer: NSPoint?
    private let done: ([String: Any]) -> Void
    private var link: CADisplayLink?
    private var timer: Timer?
    private var clock = "display link"
    private var stamps: [CFTimeInterval] = []
    private var start: CFTimeInterval = 0
    private var last: CFTimeInterval = 0
    private var direction = 1.0
    private var carry = 0.0
    private var travelled = 0.0
    private var hoveredSeen = Set<String>()
    private var watch: (() -> String?)?
    static var running: ScrollDriver?

    init(window: NSWindow, scroll: NSScrollView, speed: Double, duration: Double, pointer: NSPoint?, hovered: @escaping () -> String?,
         done: @escaping ([String: Any]) -> Void) {
        self.window = window
        self.scroll = scroll
        self.speed = speed
        self.duration = duration
        self.pointer = pointer
        self.watch = hovered
        self.done = done
    }

    /// The scroll view the grid sits in: the widest one in the window.
    static func gridScrollView(in window: NSWindow) -> NSScrollView? {
        var found: [NSScrollView] = []
        func walk(_ v: NSView) {
            if let s = v as? NSScrollView { found.append(s) }
            v.subviews.forEach(walk)
        }
        if let content = window.contentView { walk(content) }
        return found.max { $0.frame.width < $1.frame.width }
    }

    func run() {
        Self.running = self
        Probe.costs = [:]
        Probe.longTurns = [:]
        Probe.recording = true
        start = CACurrentMediaTime()
        last = start
        send(phase: 1, dy: 0)
        let link = (window.contentView ?? scroll).displayLink(target: self, selector: #selector(frame(_:)))
        link.preferredFrameRateRange = CAFrameRateRange(minimum: 60, maximum: 120, preferred: 120)
        link.add(to: .main, forMode: .common)
        self.link = link
        // a window that is covered may get no display-link frames; a 120 Hz timer stands in for it then
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { [weak self] in
            guard let self, self.stamps.count < 5, self.link != nil else { return }
            self.link?.invalidate()
            self.link = nil
            self.clock = "timer"
            self.stamps = []
            let t = Timer(timeInterval: 1.0 / 120, repeats: true) { [weak self] _ in MainActor.assumeIsolated { self?.step() } }
            RunLoop.main.add(t, forMode: .common)
            self.timer = t
        }
    }

    @objc private func frame(_ link: CADisplayLink) { step() }

    private func step() {
        let now = CACurrentMediaTime()
        stamps.append(now)
        let dt = min(now - last, 0.1)
        last = now
        if now - start >= duration { finish(); return }
        // back up at either end, so the run keeps scrolling for its whole length
        if let doc = scroll.documentView {
            let y = scroll.contentView.bounds.origin.y, room = doc.frame.height - scroll.contentView.bounds.height
            if direction > 0 && y >= room - 2 { direction = -1 } else if direction < 0 && y <= 2 { direction = 1 }
        }
        carry += speed * dt * direction
        let whole = carry.rounded(.towardZero)
        carry -= whole
        travelled += abs(whole)
        send(phase: 2, dy: -whole)
        if let pointer {
            let e = NSEvent.mouseEvent(with: .mouseMoved, location: pointer, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                       windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0)
            if let e { window.sendEvent(e) }
        }
        if let h = watch?() { hoveredSeen.insert(h) }
    }

    /// kCGScrollPhaseBegan 1, Changed 2, Ended 4
    private func send(phase: Int64, dy: Double) {
        guard let cg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(dy), wheel2: 0, wheel3: 0) else { return }
        cg.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
        cg.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
        cg.setDoubleValueField(.scrollWheelEventPointDeltaAxis1, value: dy)
        cg.setDoubleValueField(.scrollWheelEventFixedPtDeltaAxis1, value: dy)
        let mid = scroll.convert(NSPoint(x: scroll.bounds.midX, y: scroll.bounds.midY), to: nil)
        let screen = window.convertPoint(toScreen: mid)
        cg.location = CGPoint(x: screen.x, y: (NSScreen.screens.first?.frame.height ?? 0) - screen.y)
        if let e = NSEvent(cgEvent: cg) { scroll.scrollWheel(with: e) }
    }

    private func finish() {
        send(phase: 4, dy: 0)
        link?.invalidate()
        timer?.invalidate()
        link = nil
        timer = nil
        Probe.recording = false
        let period = 1.0 / Double(max(window.screen?.maximumFramesPerSecond ?? 120, 1))
        let gaps = zip(stamps.dropFirst(), stamps).map { $0 - $1 }.sorted()
        func pct(_ p: Double) -> Double { gaps.isEmpty ? 0 : gaps[min(gaps.count - 1, Int(Double(gaps.count) * p))] * 1000 }
        // a gap of n periods means n - 1 frames were missed
        let dropped = gaps.reduce(0) { $0 + max(0, Int(($1 / period).rounded()) - 1) }
        let costs = Probe.costs.mapValues { ["n": $0.n, "totalMs": ($0.total * 10000).rounded() / 10, "maxMs": ($0.max * 10000).rounded() / 10] }
        let turns = Probe.longTurns.mapValues { ["n": $0.n, "totalMs": ($0.total * 10000).rounded() / 10] }
        let report: [String: Any] = [
            "clock": clock, "periodMs": (period * 10000).rounded() / 10, "frames": gaps.count,
            "seconds": stamps.count > 1 ? ((stamps.last! - stamps.first!) * 100).rounded() / 100 : 0,
            "p50Ms": (pct(0.5) * 10).rounded() / 10, "p95Ms": (pct(0.95) * 10).rounded() / 10, "p99Ms": (pct(0.99) * 10).rounded() / 10,
            "maxMs": ((gaps.last ?? 0) * 10000).rounded() / 10,
            "dropped": dropped, "over2Periods": gaps.filter { $0 > period * 2 }.count, "over50Ms": gaps.filter { $0 > 0.05 }.count,
            "scrolledPt": Int(travelled), "hoveredDuringRun": hoveredSeen.sorted(), "costs": costs, "longTurns": turns,
        ]
        Self.running = nil
        done(report)
    }
}

extension ScrollDriver {
    /// The same screen budget every run: the fastest screen (the built-in 120 Hz one, not a 30 Hz external), moved and
    /// sent behind every other window, never brought forward.
    static func place(_ window: NSWindow) {
        if let fast = NSScreen.screens.max(by: { $0.maximumFramesPerSecond < $1.maximumFramesPerSecond }), window.screen != fast {
            let v = fast.visibleFrame
            window.setFrame(NSRect(x: v.minX + 20, y: v.maxY - min(window.frame.height, v.height) - 20, width: min(window.frame.width, v.width - 40),
                                   height: min(window.frame.height, v.height - 40)), display: true)
        }
        window.orderBack(nil)
    }

    /// A scroll-wheel event whose location in the window is `point`. An event made from a CGEvent belongs to no
    /// window, and its location in the window is its place on the screen, so it is put on the screen at the window's
    /// own coordinates; the window then hit-tests it exactly there.
    static func windowWheel(at point: NSPoint, dy: Double, phase: Int64) -> NSEvent? {
        guard let cg = CGEvent(scrollWheelEvent2Source: nil, units: .pixel, wheelCount: 1, wheel1: Int32(dy), wheel2: 0, wheel3: 0) else { return nil }
        cg.setIntegerValueField(.scrollWheelEventIsContinuous, value: 1)
        cg.setIntegerValueField(.scrollWheelEventScrollPhase, value: phase)
        cg.setDoubleValueField(.scrollWheelEventPointDeltaAxis1, value: dy)
        cg.setDoubleValueField(.scrollWheelEventFixedPtDeltaAxis1, value: dy)
        cg.location = CGPoint(x: point.x, y: (NSScreen.screens.first?.frame.height ?? 0) - point.y)
        return NSEvent(cgEvent: cg)
    }

    static func mouseMoved(_ window: NSWindow, at point: NSPoint) {
        if let e = NSEvent.mouseEvent(with: .mouseMoved, location: point, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                      windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 0, pressure: 0) {
            window.sendEvent(e)
        }
    }

    /// The card under a point, by the accessibility element there ("scene-<id>").
    static func card(at point: NSPoint, in window: NSWindow) -> String? {
        var element = window.contentView?.accessibilityHitTest(window.convertPoint(toScreen: point)) as? NSObject
        for _ in 0..<8 {
            guard let e = element else { break }
            let id = e.responds(to: NSSelectorFromString("accessibilityIdentifier"))
                ? e.perform(NSSelectorFromString("accessibilityIdentifier"))?.takeUnretainedValue() as? String : nil
            if let id, id.hasPrefix("scene-") { return String(id.dropFirst(6)) }
            element = e.responds(to: NSSelectorFromString("accessibilityParent"))
                ? e.perform(NSSelectorFromString("accessibilityParent"))?.takeUnretainedValue() as? NSObject : nil
        }
        return nil
    }

    /// Rest the pointer on a card until its preview plays, then swipe there through the window, and say how far the
    /// grid moved. A preview that keeps the scroll leaves the grid where it was.
    static func wheelTest(window: NSWindow, scroll: NSScrollView, hovered: @escaping () -> String?, hover: @escaping (String) -> Void,
                          done: @escaping ([String: Any]) -> Void) {
        Task { @MainActor in
            place(window)
            // the window has moved: let its layout and its tracking areas settle before the pointer arrives
            try? await Task.sleep(for: .milliseconds(500))
            // a point on a card: where the rows fall moves with what the window lists above the grid, so the pointer
            // goes down and up from the middle until a card is under it
            let points = [0.45, 0.35, 0.55, 0.25, 0.65, 0.15, 0.75].map { scroll.convert(NSPoint(x: scroll.bounds.width * 0.35, y: scroll.bounds.height * $0), to: nil) }
            var point = points[0]
            for each in points where hovered() == nil {
                point = each
                for _ in 0..<4 where hovered() == nil {
                    mouseMoved(window, at: each)
                    try? await Task.sleep(for: .milliseconds(120))
                }
            }
            var how = "mouse moved"
            if hovered() == nil, let id = card(at: point, in: window) {
                hover(id)
                how = "the card's accessibility element, then hover"
            }
            try? await Task.sleep(for: .milliseconds(800))
            let card = hovered() ?? ""
            let preview = SharedPreview.shared.frame.map { "\(Int($0.width))x\(Int($0.height))" } ?? "none"
            // aim at the middle of the moving picture itself, not the card's label under it
            var aim = point
            if let r = SharedPreview.shared.inWindow, r.width < 260 { aim = NSPoint(x: r.midX, y: r.midY) }
            let frameView = window.contentView?.superview
            let hit = frameView?.hitTest(frameView!.convert(aim, from: nil))
            let before = scroll.contentView.bounds.origin.y
            // handed to the window, whose hit testing picks the view that gets each event, as it does a real one
            var located = ""
            for sent in 0...24 {
                let phase: Int64 = sent == 0 ? 1 : sent == 24 ? 4 : 2
                if let e = windowWheel(at: aim, dy: phase == 2 ? -10 : 0, phase: phase) {
                    if sent == 1 { located = "event at \(Int(e.locationInWindow.x)),\(Int(e.locationInWindow.y)), card point \(Int(aim.x)),\(Int(aim.y))" }
                    window.sendEvent(e)
                }
                try? await Task.sleep(for: .milliseconds(16))
            }
            try? await Task.sleep(for: .milliseconds(300))
            let after = scroll.contentView.bounds.origin.y
            done(["hoveredCard": card, "hoveredBy": how, "previewWhileHovered": preview, "pointerRest": "\(Int(point.x)),\(Int(point.y))", "hitView": hit.map { "\(type(of: $0))" } ?? "none",
                  "events": 23, "eventCheck": located, "offsetBefore": Int(before), "offsetAfter": Int(after), "movedPt": Int(after - before),
                  "screen": window.screen?.localizedName ?? "none", "grid": "\(Int(scroll.frame.minX)),\(Int(scroll.frame.minY)) \(Int(scroll.frame.width))x\(Int(scroll.frame.height))", "window": "\(Int(window.frame.width))x\(Int(window.frame.height))", "cardAtPoints": points.map { ScrollDriver.card(at: $0, in: window) ?? "-" }.joined(separator: " ")])
        }
    }
}
