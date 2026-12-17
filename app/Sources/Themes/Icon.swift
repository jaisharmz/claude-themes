import SwiftUI

// The logo, drawn in code: a window at dusk, half lit. scripts/bundle.sh redraws the Dock icon only when this file
// changes, so the bundle's signature stays the same from one build to the next.

struct AppMark: View {
    var size: CGFloat

    var body: some View {
        RoundedRectangle(cornerRadius: size * 0.225, style: .continuous)
            .fill(LinearGradient(colors: [Color(red: 0.13, green: 0.16, blue: 0.30), Color(red: 0.05, green: 0.07, blue: 0.14)],
                                 startPoint: .top, endPoint: .bottom))
            .overlay {
                ZStack {
                    // pines along the bottom
                    ForEach(0..<5) { i in
                        Triangle()
                            .fill(Color(red: 0.10, green: 0.26, blue: 0.22))
                            .frame(width: size * 0.2, height: size * (0.26 + 0.06 * Double(i % 2)))
                            .offset(x: size * (-0.34 + 0.17 * Double(i)), y: size * 0.27)
                    }
                    // the moon, half light and half dark, as the menu bar's mark
                    Circle().fill(Color(red: 0.98, green: 0.93, blue: 0.80))
                        .frame(width: size * 0.42)
                        .mask(alignment: .leading) { Rectangle().frame(width: size * 0.21) }
                        .frame(width: size * 0.42, alignment: .leading)
                        .offset(y: -size * 0.08)
                    Circle().strokeBorder(Color(red: 0.98, green: 0.93, blue: 0.80), lineWidth: size * 0.022)
                        .frame(width: size * 0.42)
                        .offset(y: -size * 0.08)
                    ForEach(0..<6) { i in
                        Circle().fill(.white.opacity(0.8))
                            .frame(width: size * 0.018)
                            .offset(x: size * [-0.33, -0.25, 0.30, 0.36, -0.05, 0.22][i], y: size * [-0.33, -0.12, -0.30, -0.05, -0.38, 0.08][i])
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: size * 0.225, style: .continuous))
            .frame(width: size, height: size)
    }
}

struct Triangle: Shape {
    func path(in rect: CGRect) -> Path {
        Path { p in
            p.move(to: CGPoint(x: rect.midX, y: rect.minY))
            p.addLine(to: CGPoint(x: rect.maxX, y: rect.maxY))
            p.addLine(to: CGPoint(x: rect.minX, y: rect.maxY))
            p.closeSubpath()
        }
    }
}

struct AppIconView: View {
    var body: some View {
        // macOS icons sit inside a 1024 canvas with a margin (824 is Apple's grid).
        AppMark(size: 824)
            .shadow(color: .black.opacity(0.25), radius: 18, y: 10)
            .frame(width: 1024, height: 1024)
    }
}
