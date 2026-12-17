import AppKit
import ImageIO
import Observation
import SwiftUI
import ThemesKit
import WebKit

/// A scene's SVG on a page the size of a Claude window (1440 by 900), scaled to fit whatever holds it, so a card
/// shows the whole backdrop at the window's shape rather than the scene laid out again at card size.
enum ScenePage {
    static let width = 1440.0, height = 900.0

    static func background(_ scheme: String) -> String { scheme == "dark" ? "#262624" : "#f5f4ef" }

    static func html(svg: String, scheme: String, strip: Edges? = nil) -> String {
        let svg = strip.map { stripped(svg, $0) } ?? svg
        return """
        <!doctype html><html style="color-scheme: \(scheme)"><head><meta charset="utf-8"><style>
        html,body{margin:0;height:100%;overflow:hidden;background:\(background(scheme))}
        #stage{position:absolute;left:0;top:0;width:\(Int(width))px;height:\(Int(height))px;transform-origin:0 0}
        </style></head><body><div id="stage">\(svg)</div><script>
        function fit(){var s=Math.min(innerWidth/\(Int(width)),innerHeight/\(Int(height))),st=document.getElementById('stage');
        st.style.transform='scale('+s+')';st.style.left=((innerWidth-\(Int(width))*s)/2)+'px';st.style.top=((innerHeight-\(Int(height))*s)/2)+'px'}
        fit();addEventListener('resize',fit)
        </script></body></html>
        """
    }

    static func stripped(_ svg: String, _ e: Edges) -> String { Strip.moved(svg, left: e.left, right: e.right) }

    static func num(_ v: Double) -> String { Strip.numeral(v) }

    /// Every animation paused at one moment, CSS and SMIL alike, so a still shows the scene under way.
    static let pause = """
    document.getAnimations().forEach(function(a){try{a.pause();a.currentTime=6000}catch(e){}});
    document.querySelectorAll('svg').forEach(function(s){try{s.pauseAnimations();s.setCurrentTime(6)}catch(e){}});1
    """

    static func file(_ scene: ThemeScene, in folders: Folders) -> URL? {
        guard let name = scene.file, !name.isEmpty else { return nil }
        return folders.scenes.appendingPathComponent(name)
    }
}

/// The sports strip's edges, in percent of the window's width, when they are not the mod's default (Narrow).
struct Edges: Equatable, Sendable {
    var left: Double
    var right: Double

    /// The edges a scene is drawn with: a sports scene's strip as set, nil for any other scene or the default.
    static func of(_ scene: ThemeScene, _ strip: Edges?) -> Edges? {
        guard ThemeMenu.sportOf(scene.id) != nil, let strip, !(strip.left == 79 && strip.right == 92) else { return nil }
        return strip
    }
}

/// The preview's web view takes no input. Hit testing never lands on it, so clicks and the pointer reach the card
/// beneath, and a scroll that reaches it anyway goes on up to the grid: a WKWebView keeps every wheel and trackpad
/// scroll for its page, even a page that cannot scroll, so a hovered card used to stop the grid under the pointer.
final class PreviewWebView: WKWebView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func scrollWheel(with event: NSEvent) { nextResponder?.scrollWheel(with: event) }
    override var acceptsFirstResponder: Bool { false }
}

/// What holds the preview takes no input either.
final class PassThroughView: NSView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
    override func scrollWheel(with event: NSEvent) { nextResponder?.scrollWheel(with: event) }
}

/// Every wheel event over the grid scrolls the grid, whatever the pointer rests on. It is handed to the grid's scroll
/// view before the window delivers it, so a card's preview, or any view WebKit puts in it, never gets one; and it
/// stops a card's preview at once (AppModel.scrolled), not only once the grid has moved, which a wheel event the
/// preview kept would never let it do.
@MainActor
final class WheelGuard {
    private var monitor: Any?
    private weak var grid: NSScrollView?

    func start(scrolled: @escaping @MainActor () -> Void) {
        guard monitor == nil else { return }
        monitor = NSEvent.addLocalMonitorForEvents(matching: .scrollWheel) { [weak self] event in
            // monitors run on the main thread
            let taken = MainActor.assumeIsolated { self?.take(event, scrolled) ?? false }
            return taken ? nil : event
        }
    }

    func stop() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
        grid = nil
    }

    /// True when the event was over the grid and went to it.
    private func take(_ event: NSEvent, _ scrolled: () -> Void) -> Bool {
        guard let window = event.window, window.title == "Themes" else { return false }
        if grid?.window !== window { grid = ScrollDriver.gridScrollView(in: window) }
        guard let grid, grid.bounds.contains(grid.convert(event.locationInWindow, from: nil)) else { return false }
        scrolled()
        grid.scrollWheel(with: event)
        return true
    }
}

/// The one web view that plays a scene: on the card under the pointer, else in the detail pane. Moving it between
/// the two keeps a single WebKit page alive however many cards the grid holds.
@MainActor
final class SharedPreview {
    static let shared = SharedPreview()
    private var web: WKWebView?
    private var loaded: String?

    /// For tests: the size of the place the preview plays now, if it is in a window.
    var frame: NSRect? { web?.window == nil ? nil : web?.frame }
    /// Where it plays, in its window's coordinates.
    var inWindow: NSRect? { web.flatMap { $0.window == nil ? nil : $0.convert($0.bounds, to: nil) } }

    func view() -> WKWebView {
        if let web { return web }
        let web = PreviewWebView(frame: .zero, configuration: WKWebViewConfiguration())
        web.setValue(false, forKey: "drawsBackground")
        web.translatesAutoresizingMaskIntoConstraints = true
        web.autoresizingMask = [.width, .height]
        web.setAccessibilityElement(false)
        self.web = web
        return web
    }

    func play(_ scene: ThemeScene, scheme: String, strip: Edges?, folders: Folders, in container: NSView) {
        let web = view()
        if web.superview !== container {
            Probe.measure("preview-move") { container.addSubview(web) }
        }
        web.frame = container.bounds
        let key = "\(scene.file ?? scene.id)|\(scheme)\(strip.map { "|\($0.left)-\($0.right)" } ?? "")"
        Probe.measure("preview-load") {
            guard key != loaded, let url = ScenePage.file(scene, in: folders), let svg = try? String(contentsOf: url, encoding: .utf8) else { return }
            loaded = key
            web.appearance = NSAppearance(named: scheme == "dark" ? .darkAqua : .aqua)
            web.loadHTMLString(ScenePage.html(svg: svg, scheme: scheme, strip: strip), baseURL: folders.scenes)
        }
    }

    /// For the test dump: what is loaded, where it sits, and its animations and clock.
    func describe(_ done: @escaping ([String: Any]) -> Void) {
        guard let web else { done(["web": "none"]); return }
        let base: [String: Any] = ["loaded": loaded ?? "", "inWindow": web.window != nil, "frame": "\(Int(web.frame.width))x\(Int(web.frame.height))"]
        web.evaluateJavaScript("[document.getAnimations().length, Math.round(document.timeline.currentTime || 0)].join(' ')") { value, error in
            var d = base
            d["animations"] = (value as? String) ?? "\(error.map { "\($0)" } ?? "")"
            done(d)
        }
    }

    func leave(_ container: NSView) {
        if let web, web.superview === container { web.removeFromSuperview() }
    }

    /// The window closed: let the page go, so the menu bar alone stays light.
    func release() {
        web?.removeFromSuperview()
        web = nil
        loaded = nil
    }
}

/// A place the shared preview can play. Only the active slot holds it; the others show their still.
struct PreviewSlot: NSViewRepresentable {
    var scene: ThemeScene
    var scheme: String
    var strip: Edges?
    var folders: Folders
    var active: Bool

    func makeNSView(context: Context) -> NSView {
        let container = PassThroughView(frame: .zero)
        container.wantsLayer = true
        return container
    }

    func sizeThatFits(_ proposal: ProposedViewSize, nsView: NSView, context: Context) -> CGSize? {
        CGSize(width: proposal.width ?? 320, height: proposal.height ?? 200)
    }

    func updateNSView(_ container: NSView, context: Context) {
        if active {
            SharedPreview.shared.play(scene, scheme: scheme, strip: strip, folders: folders, in: container)
        } else {
            SharedPreview.shared.leave(container)
        }
    }

    static func dismantleNSView(_ container: NSView, coordinator: ()) {
        MainActor.assumeIsolated { SharedPreview.shared.leave(container) }
    }
}

/// Each card's picture, decoded off the main thread at card size and kept decoded in memory, so a card that scrolls
/// back into view draws at once and scrolling never waits on a file or a JPEG decode. The picture is, in order: the
/// mod's own thumbnail (scenes/thumbs, drawn by its src/thumbs.mjs), a still this app drew earlier (its cache folder),
/// or, when neither exists (a new scene, the sports strip at another width), a still WebKit draws now with the
/// animations paused at six seconds. Scene files carry a hash of their contents in their names, so a changed scene
/// gets a new picture.
@MainActor
final class StillStore {
    /// Set again when the app finds the mod somewhere else (an install, an update).
    var folders: Folders
    /// Snapshot mode: pictures are only read, never drawn.
    var readOnly = false
    /// While the grid scrolls, WebKit starts no new still; the cards waiting get theirs once it rests.
    var paused = false { didSet { if !paused { pump() } } }
    /// The widest card at 2x, and the size the mod's thumbnails are drawn at.
    nonisolated static let pixels = 480
    private let decoded = NSCache<NSString, CGImage>()
    private var reading: [String: Task<(CGImage, Bool)?, Never>] = [:]
    private struct Job: Sendable { var key: String; var scene: ThemeScene; var scheme: String; var strip: Edges? }
    /// Stills WebKit has yet to draw, the newest last: it is drawn first, since it belongs to a card on screen now.
    private var queue: [Job] = []
    private var waiters: [String: [(token: Int, continuation: CheckedContinuation<CGImage?, Never>)]] = [:]
    private var drawing: String?
    private var maker: StillMaker?
    private var failed = Set<String>()
    private var tokens = 0
    /// For the test dump: where pictures came from, and how long the first screen of them took after the window opened.
    private(set) var counts = ["thumb": 0, "cache": 0, "drawn": 0]
    private var openedAt: CFTimeInterval?
    private var firstAsk: CFTimeInterval?
    /// From the window opening, and from the first card asking, to the last picture of its first screen.
    private(set) var firstScreenMs = 0
    private(set) var firstScreenFromAskMs = 0

    init(folders: Folders) {
        self.folders = folders
        // about a hundred decoded pictures at 480 by 300
        decoded.totalCostLimit = 64 << 20
    }

    static func key(_ scene: ThemeScene, _ scheme: String, _ strip: Edges? = nil) -> String {
        "\((scene.file ?? scene.id).replacingOccurrences(of: ".svg", with: ""))-\(scheme)\(strip.map { "-strip\(ScenePage.num($0.left))-\(ScenePage.num($0.right))" } ?? "")"
    }

    func url(_ key: String) -> URL { folders.stills.appendingPathComponent("\(key).jpg") }

    /// The mod's thumbnail: scenes/thumbs/<file stem>.jpg, or <file stem>-dark.jpg. It shows the strip at its default
    /// width, so a sports scene with the strip moved has none.
    func thumb(_ scene: ThemeScene, _ scheme: String, _ strip: Edges?) -> URL? {
        guard strip == nil, let file = scene.file, !file.isEmpty else { return nil }
        return folders.thumbs.appendingPathComponent("\(file.replacingOccurrences(of: ".svg", with: ""))\(scheme == "dark" ? "-dark" : "").jpg")
    }

    /// The picture, if it is decoded and in memory now. Never reads a file.
    func now(_ scene: ThemeScene, scheme: String, strip: Edges?) -> CGImage? {
        guard !scene.isDrawnLive else { return nil }
        return decoded.object(forKey: Self.key(scene, scheme, strip) as NSString)
    }

    /// Snapshot mode, where nothing waits: the picture read and decoded right away.
    func readNow(_ scene: ThemeScene, scheme: String, strip: Edges?) -> CGImage? {
        guard !scene.isDrawnLive else { return nil }
        let key = Self.key(scene, scheme, strip)
        return now(scene, scheme: scheme, strip: strip) ?? [thumb(scene, scheme, strip), url(key)].compactMap { $0 }.lazy.compactMap { Self.decode($0) }.first
    }

    func windowOpened() {
        openedAt = CACurrentMediaTime()
        firstAsk = nil
        firstScreenMs = 0
        firstScreenFromAskMs = 0
    }

    /// The picture, decoded off the main thread; drawn by WebKit first if there is no file for it yet.
    func load(_ scene: ThemeScene, scheme: String, strip: Edges?) async -> CGImage? {
        guard !scene.isDrawnLive else { return nil }
        let key = Self.key(scene, scheme, strip)
        if let image = decoded.object(forKey: key as NSString) { return image }
        if openedAt != nil && firstAsk == nil { firstAsk = CACurrentMediaTime() }
        let thumb = thumb(scene, scheme, strip), own = url(key)
        let task = reading[key] ?? Task.detached(priority: .userInitiated) { () -> (CGImage, Bool)? in
            if let thumb, let image = Self.decode(thumb) { return (image, true) }
            return Self.decode(own).map { ($0, false) }
        }
        reading[key] = task
        let found = await task.value
        reading[key] = nil
        if let (image, fromThumb) = found {
            keep(image, key)
            counts[fromThumb ? "thumb" : "cache", default: 0] += 1
            return image
        }
        guard !readOnly, !failed.contains(key), !Task.isCancelled else { return nil }
        let image = await drawn(Job(key: key, scene: scene, scheme: scheme, strip: strip))
        return image
    }

    private func keep(_ image: CGImage, _ key: String) {
        decoded.setObject(image, forKey: key as NSString, cost: image.bytesPerRow * image.height)
        Probe.count("still-arrive")
        let now = CACurrentMediaTime()
        if let openedAt, now - openedAt < 2 {
            firstScreenMs = Int((now - openedAt) * 1000)
            if let firstAsk { firstScreenFromAskMs = Int((now - firstAsk) * 1000) }
        }
    }

    /// A JPEG read and decoded at card size, off the main thread, so drawing it later costs nothing.
    nonisolated static func decode(_ url: URL) -> CGImage? {
        guard FileManager.default.fileExists(atPath: url.path),
              let source = CGImageSourceCreateWithURL(url as CFURL, [kCGImageSourceShouldCache: false] as CFDictionary) else { return nil }
        let options: [CFString: Any] = [
            kCGImageSourceCreateThumbnailFromImageAlways: true,
            kCGImageSourceThumbnailMaxPixelSize: pixels,
            kCGImageSourceCreateThumbnailWithTransform: true,
            kCGImageSourceShouldCacheImmediately: true,
        ]
        return CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary)
    }

    /// Waits for WebKit to draw the still. A card that scrolls away stops waiting, and its still is not drawn unless
    /// another card still wants it.
    private func drawn(_ job: Job) async -> CGImage? {
        tokens += 1
        let token = tokens, key = job.key
        return await withTaskCancellationHandler {
            await withCheckedContinuation { (continuation: CheckedContinuation<CGImage?, Never>) in
                if Task.isCancelled { continuation.resume(returning: nil); return }
                waiters[key, default: []].append((token, continuation))
                queue.removeAll { $0.key == key }
                if drawing != key { queue.append(job) }
                pump()
            }
        } onCancel: {
            Task { @MainActor in self.stopWaiting(key, token) }
        }
    }

    private func stopWaiting(_ key: String, _ token: Int) {
        guard var list = waiters[key], let at = list.firstIndex(where: { $0.token == token }) else { return }
        list.remove(at: at).continuation.resume(returning: nil)
        waiters[key] = list.isEmpty ? nil : list
        if list.isEmpty { queue.removeAll { $0.key == key } }
    }

    private func pump() {
        guard drawing == nil, !paused, let job = queue.popLast() else { return }
        drawing = job.key
        let folders = folders
        Probe.count("still-draw")
        Task { [weak self] in
            // the scene's file is read and its page put together off the main thread
            let html = await Task.detached(priority: .userInitiated) { () -> String? in
                guard let file = ScenePage.file(job.scene, in: folders), let svg = try? String(contentsOf: file, encoding: .utf8) else { return nil }
                return ScenePage.html(svg: svg, scheme: job.scheme, strip: job.strip)
            }.value
            guard let self else { return }
            guard let html else { self.finished(job.key, nil); return }
            let maker = self.maker ?? StillMaker()
            self.maker = maker
            maker.draw(html: html, scheme: job.scheme, base: folders.scenes) { [weak self] image in self?.finished(job.key, image) }
        }
    }

    /// WebKit's snapshot is written as a JPEG and read back off the main thread, so a card gets the same plain decoded
    /// bitmap as from any other file, never a snapshot the main thread would have to convert as it draws.
    private func finished(_ key: String, _ snapshot: CGImage?) {
        guard let snapshot else { delivered(key, nil); return }
        let out = url(key)
        Task { [weak self] in
            let image = await Task.detached(priority: .userInitiated) { () -> CGImage? in
                Self.writeJPEG(snapshot, to: out)
                return Self.decode(out)
            }.value
            self?.delivered(key, image)
        }
    }

    private func delivered(_ key: String, _ image: CGImage?) {
        drawing = nil
        if let image {
            keep(image, key)
            counts["drawn", default: 0] += 1
        } else {
            failed.insert(key)
        }
        for waiter in waiters.removeValue(forKey: key) ?? [] { waiter.continuation.resume(returning: image) }
        if queue.isEmpty {
            // nothing left to draw: let WebKit's page go once no more cards ask for a while
            DispatchQueue.main.asyncAfter(deadline: .now() + 3) {
                MainActor.assumeIsolated { if self.queue.isEmpty, self.drawing == nil { self.maker = nil } }
            }
        } else {
            pump()
        }
    }

    nonisolated static func writeJPEG(_ image: CGImage, to url: URL) {
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let temporary = url.deletingLastPathComponent().appendingPathComponent(".\(url.lastPathComponent).\(getpid()).tmp")
        guard let destination = CGImageDestinationCreateWithURL(temporary as CFURL, "public.jpeg" as CFString, 1, nil) else { return }
        CGImageDestinationAddImage(destination, image, [kCGImageDestinationLossyCompressionQuality: 0.82] as CFDictionary)
        if CGImageDestinationFinalize(destination) { _ = rename(temporary.path, url.path) } else { try? FileManager.default.removeItem(at: temporary) }
    }

    /// Stills of scenes no longer in the catalog go.
    func prune(keeping catalog: Catalog) {
        // a form's drawing is kept too: a scene with options previews it
        let stems = Set((catalog.scenes + catalog.forms).compactMap { $0.file.map { $0.replacingOccurrences(of: ".svg", with: "") } })
        let dir = folders.stills
        DispatchQueue.global(qos: .utility).async {
            for name in (try? FileManager.default.contentsOfDirectory(atPath: dir.path)) ?? [] where name.hasSuffix(".jpg") {
                // <stem>-<light|dark>[-strip<l>-<r>].jpg
                let cut = [name.range(of: "-light", options: .backwards), name.range(of: "-dark", options: .backwards)].compactMap { $0 }.max { $0.lowerBound < $1.lowerBound }
                let stem = cut.map { String(name[..<$0.lowerBound]) } ?? name
                guard !stems.contains(stem) else { continue }
                try? FileManager.default.removeItem(at: dir.appendingPathComponent(name))
            }
        }
    }

    /// The window closed: the decoded pictures and the queue go, so the menu bar alone stays light.
    func trim() {
        decoded.removeAllObjects()
        queue.removeAll()
        for list in waiters.values { for waiter in list { waiter.continuation.resume(returning: nil) } }
        waiters.removeAll()
        openedAt = nil
    }
}

/// One web view in no window, alive only while stills are missing: load, pause at six seconds, snapshot, next.
@MainActor
final class StillMaker: NSObject, WKNavigationDelegate {
    private let web: WKWebView
    private var done: ((CGImage?) -> Void)?

    override init() {
        web = WKWebView(frame: NSRect(x: 0, y: 0, width: 480, height: 300), configuration: WKWebViewConfiguration())
        super.init()
        web.navigationDelegate = self
    }

    func draw(html: String, scheme: String, base: URL, done: @escaping (CGImage?) -> Void) {
        self.done = done
        web.appearance = NSAppearance(named: scheme == "dark" ? .darkAqua : .aqua)
        web.loadHTMLString(html, baseURL: base)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        webView.evaluateJavaScript(ScenePage.pause) { [weak self] _, _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) {
                let config = WKSnapshotConfiguration()
                // points: 240 is 480 pixels on a Retina screen, the size of the mod's thumbnails
                config.snapshotWidth = NSNumber(value: StillStore.pixels / 2)
                webView.takeSnapshot(with: config) { image, _ in
                    MainActor.assumeIsolated { self?.finish(Probe.measure("still-snapshot") { image?.cgImage(forProposedRect: nil, context: nil, hints: nil) }) }
                }
            }
        }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { finish(nil) }
    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { finish(nil) }

    private func finish(_ image: CGImage?) {
        let done = self.done
        self.done = nil
        done?(image)
    }
}
