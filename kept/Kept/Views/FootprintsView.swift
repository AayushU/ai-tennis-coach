import KeptCore
import MapKit
import SwiftUI

/// A map of everywhere the library's photos were taken.
struct FootprintsView: View {
    @Environment(AppModel.self) private var model

    @State private var located: [(id: String, point: GeoPoint)] = []
    @State private var clusters: [GeoCluster] = []
    @State private var stats: FootprintStats?
    @State private var position: MapCameraPosition = .automatic
    @State private var region: MKCoordinateRegion?
    @State private var selected: GeoCluster?
    @State private var selectedName: String?
    @State private var isLoading = true

    var body: some View {
        NavigationStack {
            ZStack(alignment: .top) {
                Map(position: $position) {
                    ForEach(clusters) { cluster in
                        Annotation("", coordinate: CLLocationCoordinate2D(latitude: cluster.center.latitude, longitude: cluster.center.longitude)) {
                            ClusterPin(cluster: cluster, isSelected: selected?.id == cluster.id)
                                .onTapGesture { select(cluster) }
                        }
                    }
                }
                .mapStyle(.standard(elevation: .flat, pointsOfInterest: .excludingAll))
                .onMapCameraChange(frequency: .onEnd) { context in
                    region = context.region
                    recluster()
                }

                if let stats, stats.locatedPhotos > 0 {
                    HStack(spacing: 10) {
                        StatTile(value: stats.locatedPhotos.formatted(), label: "photos with a place")
                        StatTile(value: stats.places.formatted(), label: "places")
                        if stats.farthestKm >= 1 {
                            StatTile(value: Measurement(value: stats.farthestKm, unit: UnitLength.kilometers).formatted(.measurement(width: .abbreviated, usage: .road)), label: "farthest from home")
                        }
                    }
                    .padding(12)
                } else if !isLoading {
                    Text("None of your photos carry a location yet.")
                        .padding(12)
                        .background(.regularMaterial, in: Capsule())
                        .padding(12)
                }

                if isLoading {
                    ProgressView("Reading locations…")
                        .padding()
                        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: 12))
                        .frame(maxHeight: .infinity)
                }
            }
            .navigationTitle("Footprints")
            .inlineTitle()
            .sheet(item: $selected) { cluster in
                ClusterSheet(cluster: cluster, name: selectedName)
                    .environment(model)
            }
        }
        .task(id: model.library.changeCount) { await load() }
    }

    private func load() async {
        guard model.library.hasAccess else { return }
        let scan = await Task.detached(priority: .userInitiated) { Suggester.scan() }.value
        located = scan.located
        let points = scan.located.map(\.point)
        let home = DayAnalyzer().inferHome(from: scan.days)
        stats = FootprintStats.compute(points: points, home: home)
        isLoading = false
        recluster()
    }

    /// Regroup pins for the visible part of the map at the current zoom.
    private func recluster() {
        let span = region?.span.longitudeDelta ?? 360
        let cell = GeoClusterer.cellDegrees(forLongitudeSpan: span)
        var visible = located
        if let region {
            // A margin keeps pins from popping in at the edges while panning.
            let latSpan = region.span.latitudeDelta * 0.75
            let lonSpan = region.span.longitudeDelta * 0.75
            visible = located.filter {
                abs($0.point.latitude - region.center.latitude) <= latSpan
                    && abs($0.point.longitude - region.center.longitude) <= lonSpan
            }
        }
        clusters = Array(GeoClusterer.cluster(visible, cellDegrees: cell).prefix(160))
    }

    private func select(_ cluster: GeoCluster) {
        selectedName = nil
        selected = cluster
        Task {
            let name = await model.placeName(for: cluster.center)
            if selected?.id == cluster.id { selectedName = name }
        }
    }
}

private struct ClusterPin: View {
    let cluster: GeoCluster
    var isSelected: Bool

    private var side: CGFloat {
        // Grows slowly: 1 photo and 5,000 photos both need to be tappable.
        28 + min(CGFloat(log10(Double(max(cluster.count, 1)))) * 9, 30)
    }

    var body: some View {
        Text(cluster.count < 1000 ? "\(cluster.count)" : String(format: "%.1fk", Double(cluster.count) / 1000))
            .font(.caption2.weight(.bold))
            .monospacedDigit()
            .foregroundStyle(.white)
            .frame(width: side, height: side)
            .background(isSelected ? Palette.navy : Palette.accent, in: Circle())
            .overlay(Circle().strokeBorder(.white, lineWidth: 2))
            .shadow(color: .black.opacity(0.25), radius: 3, y: 1)
            .accessibilityLabel("\(cluster.count) photos")
    }
}

private struct ClusterSheet: View {
    let cluster: GeoCluster
    var name: String?

    @Environment(\.dismiss) private var dismiss
    private let columns = [GridItem(.adaptive(minimum: 104), spacing: 6)]

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVGrid(columns: columns, spacing: 6) {
                    ForEach(cluster.memberIDs.prefix(600), id: \.self) { id in
                        AssetThumbnail(assetID: id, side: 104)
                            .frame(minWidth: 104, minHeight: 104)
                            .aspectRatio(1, contentMode: .fill)
                            .clipShape(RoundedRectangle(cornerRadius: 8))
                    }
                }
                .padding(8)
            }
            .navigationTitle(name ?? "\(cluster.count) photos")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 560, minHeight: 480)
        #endif
    }
}
