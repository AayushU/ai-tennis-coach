import SwiftUI

@main
struct BaselineApp: App {
    @State private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .preferredColorScheme(.dark)
                .tint(Theme.strain)
                .task { await model.start() }
                .onChange(of: scenePhase) { _, phase in
                    // Pick up whatever synced while the app was in the background.
                    if phase == .active { Task { await model.refresh() } }
                }
        }
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @State private var tab = 0

    var body: some View {
        Group {
            if model.settings.hasOnboarded {
                TabView(selection: $tab) {
                    HomeView()
                        .tabItem { Label("Home", systemImage: "house") }
                        .tag(0)
                    TrendsView()
                        .tabItem { Label("Trends", systemImage: "chart.xyaxis.line") }
                        .tag(1)
                    SettingsView()
                        .tabItem { Label("Settings", systemImage: "gearshape") }
                        .tag(2)
                }
            } else {
                OnboardingView()
            }
        }
        .onAppear { tab = model.initialTab }
    }
}

/// First launch: pick where the data comes from.
struct OnboardingView: View {
    @Environment(AppModel.self) private var model
    @State private var working = false

    var body: some View {
        ZStack {
            Theme.background.ignoresSafeArea()
            VStack(alignment: .leading, spacing: 20) {
                Spacer()
                HStack(spacing: -18) {
                    Ring(progress: 0.87, color: Theme.sleep, lineWidth: 8).frame(width: 64, height: 64)
                    Ring(progress: 0.67, color: Theme.green, lineWidth: 8).frame(width: 64, height: 64)
                    Ring(progress: 0.53, color: Theme.strain, lineWidth: 8).frame(width: 64, height: 64)
                }
                Text("Baseline")
                    .font(.system(size: 40, weight: .bold, design: .rounded))
                    .foregroundStyle(Theme.textPrimary)
                Text("Sleep, recovery and strain scores from your Fitbit Air, worked out on this iPhone against your own baseline.")
                    .font(.system(size: 17))
                    .foregroundStyle(Theme.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
                Spacer()

                if model.healthAvailable {
                    Button {
                        working = true
                        Task { await model.connectHealth(); working = false }
                    } label: {
                        Label("Connect Apple Health", systemImage: "heart.fill")
                            .font(.system(size: 17, weight: .semibold))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 15)
                            .background(Theme.textPrimary, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                            .foregroundStyle(Color.black)
                    }
                    .disabled(working)
                }
                Button {
                    model.useDemo()
                } label: {
                    Text("Look around with demo data")
                        .font(.system(size: 17, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 15)
                        .background(Theme.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        .foregroundStyle(Theme.textPrimary)
                }
                Text("Turn on Apple Health sharing in the Google Health app first so your band's data is there to read. HRV comes from Google Health, which you can connect later in Settings.")
                    .font(.system(size: 13))
                    .foregroundStyle(Theme.textTertiary)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(.bottom, 8)
            }
            .padding(24)
        }
    }
}
