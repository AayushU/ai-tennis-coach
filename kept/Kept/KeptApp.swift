import SwiftData
import SwiftUI

@main
struct KeptApp: App {
    @State private var model = AppModel()
    private let container = JournalStore.makeContainer()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environment(model)
                .tint(Palette.accent)
                #if os(macOS)
                .frame(minWidth: 980, minHeight: 640)
                #endif
        }
        .modelContainer(container)

        #if os(macOS)
        Settings {
            SettingsView()
                .environment(model)
                .frame(width: 520, height: 560)
        }
        .modelContainer(container)
        #endif
    }
}

struct RootView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.modelContext) private var context

    var body: some View {
        @Bindable var model = model
        Group {
            if model.library.hasAccess {
                MainView()
            } else {
                WelcomeView()
            }
        }
        .sheet(isPresented: $model.isPaywallShown) {
            PaywallView()
                .environment(model)
        }
        // A page being edited on another of the user's devices arrives here.
        .onContinueUserActivity(Handoff.pageActivity) { activity in
            if let dayKey = activity.userInfo?[Handoff.dayKeyField] as? String {
                model.openPage(dayKey)
            }
        }
        .task {
            model.library.startObserving()
            JournalStore.mergeDuplicates(in: context)
        }
    }
}

struct MainView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        @Bindable var model = model
        #if os(macOS)
        NavigationSplitView {
            List(selection: Binding(get: { Optional(model.section) }, set: { model.section = $0 ?? model.section })) {
                ForEach(AppSection.available) { section in
                    Label(section.title, systemImage: section.symbol).tag(section)
                }
            }
            .navigationSplitViewColumnWidth(min: 180, ideal: 200)
            .safeAreaInset(edge: .bottom) {
                if !model.isPro {
                    Button("Unlock Pro") { model.isPaywallShown = true }
                        .buttonStyle(PrimaryButtonStyle())
                        .padding()
                }
            }
        } detail: {
            SectionView(section: model.section)
        }
        #else
        TabView(selection: $model.section) {
            ForEach(AppSection.available) { section in
                SectionView(section: section)
                    .tabItem { Label(section.title, systemImage: section.symbol) }
                    .tag(section)
            }
        }
        #endif
    }
}

struct SectionView: View {
    let section: AppSection

    var body: some View {
        switch section {
        case .journal:
            JournalHomeView()
        case .footprints:
            FootprintsView()
        case .settings:
            NavigationStack { SettingsView() }
        case .sort:
            sort
        case .cleanUp:
            cleanUp
        case .discover:
            discover
        case .archive:
            archive
        }
    }

    // Each platform only builds the screens it offers.
    @ViewBuilder private var sort: some View {
        #if os(iOS)
        SwipeSortView()
        #else
        EmptyView()
        #endif
    }

    @ViewBuilder private var cleanUp: some View {
        #if os(macOS)
        CleanUpView()
        #else
        EmptyView()
        #endif
    }

    @ViewBuilder private var discover: some View {
        #if os(macOS)
        DiscoverView()
        #else
        EmptyView()
        #endif
    }

    @ViewBuilder private var archive: some View {
        #if os(macOS)
        ArchiveView()
        #else
        EmptyView()
        #endif
    }
}

struct WelcomeView: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        VStack(spacing: 22) {
            Image(systemName: "book.pages")
                .font(.system(size: 64, weight: .light))
                .foregroundStyle(Palette.accent)
            Text("Sort the roll. Keep the days.")
                .font(.largeTitle.weight(.semibold))
                .multilineTextAlignment(.center)
            VStack(alignment: .leading, spacing: 14) {
                Label("Clear out duplicates, screenshots and blurry shots. Nothing is deleted until you confirm.", systemImage: "sparkles")
                Label("Turn the days that matter into journal pages with your photos and your words.", systemImage: "book.pages")
                Label("Everything is worked out on this device. No uploads, no account.", systemImage: "lock")
            }
            .frame(maxWidth: 460, alignment: .leading)

            if model.library.authorization == .denied || model.library.authorization == .restricted {
                Text("Photo access is turned off. Allow it in Settings, under Privacy & Security, then Photos.")
                    .font(.callout)
                    .foregroundStyle(.secondary)
                    .multilineTextAlignment(.center)
                    .frame(maxWidth: 420)
            } else {
                Button("Allow access to Photos") {
                    Task { await model.library.requestAccess() }
                }
                .buttonStyle(PrimaryButtonStyle())
            }
        }
        .padding(32)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.paper.opacity(0.35))
    }
}
