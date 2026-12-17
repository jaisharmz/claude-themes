import Foundation

/// The sports strip moved the way the mod's runtime moves it (its src/SETTINGS.md, strip): every <svg> or <rect> tag
/// carrying both x="79%" and width="13%" takes the new left edge as x and the strip's width as width, so a preview
/// shows the width that is set.
public enum Strip {
    public static func moved(_ svg: String, left: Double, right: Double) -> String {
        let regex = try! NSRegularExpression(pattern: "<(svg|rect)\\b[^>]*>")
        let out = NSMutableString(string: svg)
        for m in regex.matches(in: svg, range: NSRange(location: 0, length: out.length)).reversed() {
            let tag = out.substring(with: m.range)
            guard tag.contains(" x=\"79%\""), tag.contains(" width=\"13%\"") else { continue }
            let moved = tag.replacingOccurrences(of: " x=\"79%\"", with: " x=\"\(numeral(left))%\"")
                .replacingOccurrences(of: " width=\"13%\"", with: " width=\"\(numeral(right - left))%\"")
            out.replaceCharacters(in: m.range, with: moved)
        }
        return out as String
    }

    public static func numeral(_ v: Double) -> String { v == v.rounded() ? String(Int(v)) : String(format: "%.1f", v) }
}
