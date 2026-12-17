import Foundation

/// A scene's poster: the two side gutters it draws its subject in, cropped to the height the subject uses and set side
/// by side with a hairline between them. Every scene keeps the middle of the window clear for the chat, so a card of
/// the whole window was mostly empty middle. The mod draws one for each scene and look (its src/poster.mjs and
/// src/thumbs.mjs, into scenes/posters); these are the same numbers, so a card's moving preview, laid out here, lines
/// up with its still.
public struct Poster: Equatable, Sendable {
    /// The window a scene is drawn on.
    public static let page = (width: 1440.0, height: 900.0)
    /// Where scenes draw their subject, as fractions of the window: the left gutter, the right one (where the sports
    /// strip sits by default), and the height both use.
    public static let left = (0.11, 0.25), right = (0.79, 0.92), top = 0.09, bottom = 0.86
    /// The poster's width in pixels, and the hairline between its panels.
    public static let width = 320.0, gap = 1.0

    /// One panel: where it sits in the poster (`x`, `width`), and the window's x its left edge shows (`from`).
    public struct Panel: Equatable, Sendable {
        public var from: Double
        public var x: Double
        public var width: Double
    }

    /// Window units to poster pixels, the same for both panels so neither gutter is stretched.
    public var scale: Double
    public var width: Double
    public var height: Double
    /// The window's y the poster's top shows.
    public var top: Double
    public var panels: [Panel]

    public var aspect: Double { width / height }

    /// The poster as the mod draws it.
    public static let standard = layout()

    /// The layout, with the right gutter at the sports strip's edges (percent of the window's width) when it is moved.
    public static func layout(strip: (left: Double, right: Double)? = nil) -> Poster {
        let rightEdges = strip.map { ($0.left / 100, $0.right / 100) } ?? right
        let leftFrom = left.0 * page.width, leftWidth = (left.1 - left.0) * page.width
        let rightFrom = rightEdges.0 * page.width, rightWidth = (rightEdges.1 - rightEdges.0) * page.width
        let scale = (width - gap) / (leftWidth + rightWidth)
        let leftPanel = (leftWidth * scale).rounded()
        return Poster(scale: scale, width: width, height: ((bottom - top) * page.height * scale).rounded(), top: top * page.height,
                      panels: [Panel(from: leftFrom, x: 0, width: leftPanel), Panel(from: rightFrom, x: leftPanel + gap, width: width - gap - leftPanel)])
    }

    /// The two gutters of a picture of the whole window, `size` in pixels, in that picture's own pixels (origin top
    /// left): what a card shows of a scene whose mod has thumbs but no posters.
    public func crops(ofWindow size: (width: Double, height: Double)) -> [(x: Double, y: Double, width: Double, height: Double)] {
        let k = size.width / Self.page.width
        return panels.map { (x: $0.from * k, y: top * k, width: $0.width / scale * k, height: height / scale * k) }
    }
}
