import AppKit
import SwiftUI
import ThemesKit

/// The window's look: its own warm accent (amber, the moon in the icon), surfaces a shade apart, and one spacing grid.
/// Colours are dynamic NSColors, so they follow light and dark in the window and in snapshots alike.
enum Theme {
    static func dynamic(light: String, dark: String) -> Color {
        Color(nsColor: NSColor(name: nil) { appearance in
            NSColor(hex: appearance.bestMatch(from: [.darkAqua, .aqua]) == .darkAqua ? dark : light)
        })
    }

    /// Rings, marks and text on a plain surface.
    static let accent = dynamic(light: "#b8730b", dark: "#f2b13e")
    /// A chosen chip or segment's fill, and the ink on it.
    static let accentFill = dynamic(light: "#f6c15a", dark: "#f2b13e")
    static let onAccent = Color(nsColor: NSColor(hex: "#2b1b05"))
    /// The chosen row's wash in the sidebar.
    static let selection = dynamic(light: "#f3dfb6", dark: "#4a3a1c")

    /// The sidebar and the detail, a shade off the grid's canvas.
    static let panel = dynamic(light: "#f1f0ed", dark: "#1d1d1f")
    static let canvas = dynamic(light: "#fafaf9", dark: "#262628")
    /// A grouped box of controls, a field, an idle chip.
    static let well = dynamic(light: "#ffffff", dark: "#2f2f32")
    static let hairline = Color.primary.opacity(0.09)

    /// The spacing grid: every gap and padding is one of these.
    enum Space {
        static let xs: CGFloat = 4, s: CGFloat = 8, m: CGFloat = 12, l: CGFloat = 16, xl: CGFloat = 24
    }
}

/// Each type's symbol and colour, for its tile, the way System Settings marks its panes. A type the mod adds later gets
/// a colour from its name and a plain mark.
enum TypeStyle {
    static let table: [String: (String, NSColor)] = [
        "Anthropic": ("quote.bubble.fill", .systemGray),
        "Automata": ("square.grid.3x3.fill", .systemMint),
        "Circuits": ("cpu", .systemTeal),
        "Arcade": ("gamecontroller.fill", .systemPurple),
        "Fields": ("wind", .systemCyan),
        "Turing complete": ("memorychip.fill", .systemIndigo),
        "Sports": ("sportscourt.fill", .systemGreen),
        "Christmas": ("snowflake", .systemRed),
        "Halloween": ("theatermasks.fill", .systemOrange),
        "Screensavers": ("display", .systemBlue),
        "Air traffic": ("airplane", .systemBlue),
        "Live Earth": ("globe.americas.fill", .systemTeal),
        "Looks": ("paintpalette.fill", .systemPink),
        "Runners": ("figure.run", .systemOrange),
        "Satisfying": ("circle.hexagongrid.fill", .systemMint),
        "Illusions": ("eye.fill", .systemPurple),
        "Space": ("sparkles", .systemIndigo),
        "Sky": ("moon.stars.fill", .systemIndigo),
        "Systems": ("gearshape.2.fill", .systemGray),
        "Puzzles": ("puzzlepiece.fill", .systemYellow),
        "Worlds": ("map.fill", .systemGreen),
        "Fractals": ("hurricane", .systemPurple),
        "Curves": ("scribble.variable", .systemPink),
        "Outer billiards": ("pentagon.fill", .systemTeal),
        "Sand": ("hourglass", .systemYellow),
        "Board games": ("checkerboard.rectangle", .systemBrown),
        "Table games": ("suit.spade.fill", .systemGreen),
        "Game Night": ("dice.fill", .systemRed),
        "Diwali": ("flame.fill", .systemOrange),
        "Thanksgiving": ("leaf.fill", .systemBrown),
        "Machine learning": ("brain.fill", .systemPink),
        "Tile worlds": ("square.grid.2x2.fill", .systemMint),
        "Heroes": ("bolt.shield.fill", .systemRed),
        "Platformer": ("figure.climbing", .systemOrange),
        "Flight": ("bird.fill", .systemCyan),
        "New Year's Eve": ("party.popper.fill", .systemYellow),
        "Lunar New Year": ("fireworks", .systemRed),
        "Hanukkah": ("flame", .systemBlue),
        "Algorithms": ("arrow.up.arrow.down", .systemBlue),
        "Shops": ("bag.fill", .systemPink),
        "Fight night": ("figure.boxing", .systemRed),
        "Geometry": ("triangle.fill", .systemTeal),
        "Tinkering": ("wrench.and.screwdriver.fill", .systemGray),
        "Night shift": ("moon.zzz.fill", .systemIndigo),
        "Dungeon": ("key.fill", .systemBrown),
        "Racing": ("flag.checkered", .systemRed),
        "Grandmasters": ("crown.fill", .systemYellow),
        "Kalshi": ("chart.line.uptrend.xyaxis", .systemGreen),
        "Network": ("speedometer", .systemBlue),
        "Find My": ("location.fill", .systemGreen),
        "Weather": ("cloud.sun.fill", .systemCyan),
    ]
    static let spare: [NSColor] = [.systemBlue, .systemGreen, .systemOrange, .systemPurple, .systemPink, .systemTeal, .systemIndigo, .systemBrown]

    static func of(_ type: String?) -> (symbol: String, color: Color) {
        guard let type, !type.isEmpty else { return ("square.stack.fill", Color(nsColor: .systemGray)) }
        if let (symbol, color) = table[type] { return (symbol, Color(nsColor: color)) }
        let hash = type.unicodeScalars.reduce(0) { ($0 * 31 + Int($1.value)) % 9973 }
        return ("square.on.square", Color(nsColor: spare[hash % spare.count]))
    }
}

/// A type's tile: its symbol in white on its colour, a rounded square.
struct TypeTile: View {
    var type: String?
    var size: CGFloat = 20

    var body: some View {
        let style = TypeStyle.of(type)
        RoundedRectangle(cornerRadius: size * 0.26, style: .continuous)
            .fill(style.color.gradient)
            .frame(width: size, height: size)
            .overlay {
                Image(systemName: style.symbol)
                    .font(.system(size: size * 0.52, weight: .semibold))
                    .foregroundStyle(.white)
            }
            .accessibilityHidden(true)
    }
}

/// A count, set quietly in a capsule.
struct Badge: View {
    var count: Int
    var strong = false

    var body: some View {
        Text("\(count)")
            .font(.system(size: 11, weight: .medium))
            .monospacedDigit()
            .foregroundStyle(strong ? Color.primary : Color.secondary)
            .padding(.horizontal, 6)
            .padding(.vertical, 1.5)
            .background(Color.primary.opacity(strong ? 0.10 : 0.06), in: Capsule())
    }
}

/// A small fact about a scene: its look, a tag, how busy, whether it is on show.
struct Pill<Content: View>: View {
    var tint: Color? = nil
    @ViewBuilder var content: Content

    var body: some View {
        HStack(spacing: 5) { content }
            .font(.system(size: 11, weight: .medium))
            .foregroundStyle(tint ?? Color.secondary)
            .padding(.horizontal, 8)
            .padding(.vertical, 3)
            .background((tint ?? Color.primary).opacity(tint == nil ? 0.06 : 0.14), in: Capsule())
    }
}

/// A card's lift under the pointer, kept in the modifier's own state, so a hover redraws the lift and not the card;
/// `hover` hears the pointer too (the preview plays on the card it rests on).
struct Lift: ViewModifier {
    var enabled: Bool
    var hover: (Bool) -> Void
    @State private var over = false

    func body(content: Content) -> some View {
        content
            .offset(y: over && enabled ? -3 : 0)
            .animation(.easeOut(duration: 0.14), value: over)
            .onHover { inside in
                // a card the grid carries under a resting pointer stays down; the pointer moving onto one lifts it
                over = inside && !AppModel.gridScrolling
                hover(inside)
            }
    }
}
