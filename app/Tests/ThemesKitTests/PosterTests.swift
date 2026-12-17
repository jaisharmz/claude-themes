import Foundation
import Testing
@testable import ThemesKit

// A card shows a scene's poster, its two side gutters set side by side (Dec 17): a card of the whole window was mostly
// the empty middle every scene keeps for the chat. The mod draws the posters (src/poster.mjs, pinned by its
// tests/thumbs.test.ts); the app's moving preview of a card is laid out with these numbers, so they must agree.

@Test func thePosterIsTheModsTwoGuttersAtOneScale() {
    let p = Poster.standard
    #expect(p.width == 320 && p.height == 569)
    #expect(p.panels.count == 2)
    let (left, right) = (p.panels[0], p.panels[1])
    #expect(left.x == 0 && left.width == 165)
    #expect(right.x == 166 && right.width == 154)
    #expect(right.x + right.width == p.width)
    #expect(abs(left.from - 158.4) < 1e-9 && abs(right.from - 1137.6) < 1e-9)
    #expect(abs(p.top - 81) < 1e-9)
    // neither gutter stretched: both panels within a pixel of their gutter at the one scale
    #expect(abs(left.width - 201.6 * p.scale) < 0.5)
    #expect(abs(right.width - 187.2 * p.scale) < 1)
}

@Test func aMovedStripWidensTheRightPanelAndKeepsThePosterWide() {
    let wide = Poster.layout(strip: (left: 64, right: 95))
    #expect(wide.width == Poster.width)
    #expect(abs(wide.panels[1].from - 0.64 * 1440) < 1e-9)
    #expect(wide.panels[1].width > wide.panels[0].width * 2)
    // the same window height at a smaller scale: a wider, shorter poster
    #expect(wide.height < Poster.standard.height)
    #expect(Poster.layout(strip: (left: 79, right: 92)) == Poster.standard)
}

@Test func aThumbsGuttersAreCroppedWhereThePosterShowsThem() {
    let crops = Poster.standard.crops(ofWindow: (width: 480, height: 300))
    #expect(crops.count == 2)
    // a third of the window's pixels: the left gutter from 52.8, the right from 379.2, both from 27 down
    #expect(abs(crops[0].x - 52.8) < 1e-9 && abs(crops[1].x - 379.2) < 1e-9)
    #expect(abs(crops[0].y - 27) < 1e-9)
    #expect(abs(crops[0].height - 693.0 / 3) < 0.5)
    #expect(abs(crops[0].width - 201.6 / 3) < 0.5)
}

@Test func postersAreFoundBesideThumbsByTheSameName() {
    let folders = Folders(mod: URL(fileURLWithPath: "/m/themes"), mods: URL(fileURLWithPath: "/m"), settingsHome: URL(fileURLWithPath: "/s"),
                          cache: URL(fileURLWithPath: "/c"))
    #expect(folders.posters.path == "/m/themes/scenes/posters")
    #expect(folders.thumbs.path == "/m/themes/scenes/thumbs")
}
