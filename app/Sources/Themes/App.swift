import AppKit
import SwiftUI
import ThemesKit

@main
struct ThemesApp: App {
    @State private var model: AppModel
    @NSApplicationDelegateAdaptor(AppDelegate.self) private var delegate
    /// Opened by hand (Finder, Spotlight, the Dock), the app shows its window; a launch that sets THEMES_OPEN=none
    /// (background tests) keeps to the menu bar, and THEMES_OPEN=browse is the tests' way to ask for the window.
    private let openAtLaunch = ProcessInfo.processInfo.environment["THEMES_OPEN"] != "none"

    init() {
        // Headless modes: draw the icon or the screens to PNG and exit before any window opens.
        let arguments = CommandLine.arguments
        if let index = arguments.firstIndex(of: "--icon") {
            let folder = arguments.dropFirst(index + 1).first ?? "AppIcon.iconset"
            MainActor.assumeIsolated { Snapshot.iconset(into: URL(fileURLWithPath: folder)) }
            exit(0)
        }
        // Where the mod is, and how it was found (Folders.fromEnvironment), then exit: 1 when there is none.
        if arguments.contains("--where") {
            let folders = Folders.fromEnvironment()
            print("\(folders.sourceName)\t\(folders.mod.path)")
            exit(folders.source == .missing ? 1 : 0)
        }
        if let index = arguments.firstIndex(of: "--snapshot") {
            let folder = arguments.dropFirst(index + 1).first ?? "snapshots"
            MainActor.assumeIsolated { Snapshot.run(into: URL(fileURLWithPath: folder)) }
            exit(0)
        }
        let model = MainActor.assumeIsolated { AppModel() }
        _model = State(initialValue: model)
        AppDelegate.model = model
    }

    var body: some Scene {
        MenuBarExtra {
            BarMenu(items: model.barItems, run: model.run)
        } label: {
            BarLabel(title: model.barTitle)
        }
        .menuBarExtraStyle(.menu)

        Window("Themes", id: "browse") {
            BrowseRoot()
                .environment(model)
                // a Dock icon while the window is open, none once it closes
                .onAppear {
                    NSApp.setActivationPolicy(.regular)
                    model.windowOpened()
                }
                .onDisappear {
                    model.windowClosed()
                    NSApp.setActivationPolicy(.accessory)
                }
        }
        // no title strip: the sidebar, grid and detail run up under the window's buttons, as System Settings' do
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1200, height: 780)
        .defaultLaunchBehavior(openAtLaunch ? .presented : .suppressed)
        .restorationBehavior(.disabled)
    }
}

final class AppDelegate: NSObject, NSApplicationDelegate {
    @MainActor static var model: AppModel?

    @MainActor
    func applicationDidFinishLaunching(_ notification: Notification) {
        // A menu-bar app: no Dock icon until the browse window opens. Never activate at launch: a window that takes
        // focus at launch eats whatever the person is typing elsewhere.
        if ProcessInfo.processInfo.environment["THEMES_OPEN"] == "none" { NSApp.setActivationPolicy(.accessory) }
        // tests only: the app's own appearance, so a run can look at the window dark or light without changing the
        // person's own setting
        let env = ProcessInfo.processInfo.environment
        if env["THEMES_TEST"] != nil, let look = env["THEMES_APPEARANCE"] { NSApp.appearance = NSAppearance(named: look == "dark" ? .darkAqua : .aqua) }
        Self.model?.listenForTests()
    }

    /// Set by the menu-bar label, which SwiftUI always draws.
    @MainActor static var openBrowse: (() -> Void)?

    /// Opening the app while it already runs (a second double-click) shows the browse window.
    @MainActor
    func applicationShouldHandleReopen(_ sender: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if !hasVisibleWindows {
            NSApp.setActivationPolicy(.regular)
            Self.openBrowse?()
            NSApp.activate()
        }
        return true
    }

    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { false }
}
