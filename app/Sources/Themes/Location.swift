import CoreLocation
import Foundation
import ThemesKit

/// The current location, for the theme mod's place (.themes-location): while the file says "here" (the person chose
/// Current location in a menu), this asks Core Location now and then and writes the place rounded to a twentieth of a
/// degree, about 5 km, as "lat lon here". It asks nothing while the file names a city or numbers, so the location
/// prompt only ever follows the person's own choice; whether to allow it is theirs. THEMES_LOCATION=0 turns it off
/// (the tests).
@MainActor
final class LocationKeeper: NSObject, CLLocationManagerDelegate {
    static let shared = LocationKeeper()

    private let manager = CLLocationManager()
    private var folders: Folders?
    private var askedAt: Date?
    private var changed: () -> Void = {}
    private let isOn = ProcessInfo.processInfo.environment["THEMES_LOCATION"] != "0"
    /// What macOS says, for the sidebar: nil while all is well.
    private(set) var status: String?

    /// How often the place is looked up again while it is the current location.
    static let every: TimeInterval = 15 * 60

    func start(folders: Folders, changed: @escaping () -> Void) {
        self.folders = folders
        self.changed = changed
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyThreeKilometers
    }

    private var isWanted: Bool {
        guard isOn, let folders else { return false }
        return PlaceFile.read(in: folders.settingsFolder)?.isHere == true
    }

    /// Called every second with the app's poll: asks again once the last answer is old.
    func tick() {
        guard isWanted else { return }
        if let askedAt, Date().timeIntervalSince(askedAt) < Self.every { return }
        ask()
    }

    /// The person just chose Current location: ask now.
    func now() {
        askedAt = nil
        tick()
    }

    private func ask() {
        askedAt = Date()
        switch manager.authorizationStatus {
        case .notDetermined:
            status = "waiting for Location Services"
            manager.requestWhenInUseAuthorization()
        case .denied, .restricted:
            status = "Location Services are off for Themes (System Settings › Privacy & Security › Location Services)"
        default:
            status = nil
            manager.requestLocation()
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            guard self.isWanted else { return }
            self.askedAt = nil
            self.tick()
            self.changed()
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let last = locations.last else { return }
        let lat = PlaceFile.rounded(last.coordinate.latitude), lon = PlaceFile.rounded(last.coordinate.longitude)
        Task { @MainActor in self.found(lat: lat, lon: lon) }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        let said = error.localizedDescription
        Task { @MainActor in
            self.status = "no location yet: \(said)"
            self.changed()
        }
    }

    private func found(lat: Double, lon: Double) {
        guard isWanted, let folders else { return }
        let place = PlaceFile(lat: lat, lon: lon, label: PlaceFile.hereLabel)
        status = nil
        if PlaceFile.read(in: folders.settingsFolder) != place { try? PlaceFile.write(place, in: folders.settingsFolder) }
        changed()
    }
}
