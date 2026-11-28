import SwiftUI
import BaselineKit

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var busy = false
    @State private var confirmClear = false

    var body: some View {
        @Bindable var model = model
        NavigationStack {
            Form {
                Section {
                    if model.healthAvailable {
                        HStack {
                            Label("Apple Health", systemImage: "heart.fill")
                            Spacer()
                            if model.settings.healthKitEnabled {
                                Text("Connected").foregroundStyle(Theme.green)
                            } else {
                                Button("Connect") { run { await model.connectHealth() } }
                            }
                        }
                    } else {
                        Label("Apple Health is not available on this device", systemImage: "heart.slash")
                            .foregroundStyle(Theme.textSecondary)
                    }
                } header: {
                    Text("Apple Health")
                } footer: {
                    Text("In the Google Health app, open your profile, then Partner apps, and turn on Apple Health. Your Fitbit Air's heart rate, sleep, steps and workouts then appear here. If readings are missing, check Health → Sharing → Apps → Baseline.")
                }

                Section {
                    TextField("Client ID (…apps.googleusercontent.com)", text: $model.settings.googleClientID, axis: .vertical)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .font(.system(size: 14, design: .monospaced))
                    HStack {
                        Label("Google Health", systemImage: "g.circle.fill")
                        Spacer()
                        if model.googleConnected {
                            Button("Disconnect", role: .destructive) { model.disconnectGoogle() }
                        } else {
                            Button("Connect") { run { await model.connectGoogle() } }
                                .disabled(GoogleAuth.redirectScheme(clientID: model.settings.googleClientID) == nil)
                        }
                    }
                    ForEach(model.sourceNotes, id: \.self) { note in
                        Text(note).font(.system(size: 13)).foregroundStyle(Theme.textSecondary)
                    }
                } header: {
                    Text("Google Health")
                } footer: {
                    Text("Google Health does not pass HRV to Apple Health, and recovery leans on HRV. Connect directly to read it. You need your own free Google Cloud OAuth client of type iOS with this app's bundle ID; the README walks through it in a few minutes.")
                }

                Section {
                    Stepper("Age: \(model.settings.profile.age)", value: profileBinding(\.age), in: 13...100)
                    Picker("Sex", selection: profileBinding(\.sex)) {
                        Text("Male").tag(Sex.male)
                        Text("Female").tag(Sex.female)
                        Text("Not set").tag(Sex.unspecified)
                    }
                    Toggle("Set max heart rate myself", isOn: Binding(
                        get: { model.settings.profile.maxHeartRateOverride != nil },
                        set: { on in
                            model.settings.profileEditedByHand = true
                            model.settings.profile.maxHeartRateOverride = on ? (208 - 0.7 * Double(model.settings.profile.age)).rounded() : nil
                        }))
                    if let override = model.settings.profile.maxHeartRateOverride {
                        Stepper("Max heart rate: \(Int(override)) bpm", value: Binding(
                            get: { override },
                            set: { model.settings.profile.maxHeartRateOverride = $0 }), in: 120...230, step: 1)
                    } else {
                        LabeledContent("Max heart rate", value: "\(Int(model.effectiveMaxHeartRate.rounded())) bpm (\(model.maxHeartRateIsObserved ? "highest recorded" : "estimated"))")
                    }
                    Stepper("Sleep goal: \(Format.hoursMinutesLong(model.settings.profile.sleepGoalHours * 3600))",
                            value: profileBinding(\.sleepGoalHours), in: 6...10, step: 0.25)
                } header: {
                    Text("About you")
                } footer: {
                    Text("Max heart rate sets your zones and strain. Baseline starts from 208 − 0.7 × age and moves up to the highest minute it has recorded. If you know your true maximum, enter it.")
                }

                Section("Display") {
                    Toggle("Show strain as a percentage", isOn: $model.settings.strainAsPercent)
                    Toggle("Use demo data", isOn: $model.settings.useDemoData)
                }

                Section {
                    Button(busy || model.isSyncing ? "Syncing…" : "Sync now") { run { await model.refresh() } }
                        .disabled(busy || model.isSyncing)
                    if let lastSync = model.lastSync {
                        LabeledContent("Last sync", value: lastSync.formatted(date: .abbreviated, time: .shortened))
                    }
                    if let error = model.syncError {
                        Text(error).font(.system(size: 13)).foregroundStyle(Theme.orange)
                    }
                    Button("Clear stored data", role: .destructive) { confirmClear = true }
                } header: {
                    Text("Data")
                } footer: {
                    Text("Everything is computed and kept on this iPhone. Baseline is not a medical device, and its scores are estimates that will differ from WHOOP's, whose formulas are not public.")
                }
            }
            .scrollContentBackground(.hidden)
            .background(Theme.background)
            .navigationTitle("Settings")
            .confirmationDialog("Clear the days stored on this iPhone? They are fetched again on the next sync.",
                                isPresented: $confirmClear, titleVisibility: .visible) {
                Button("Clear stored data", role: .destructive) { run { await model.clearCache() } }
            }
        }
    }

    /// Edits to the profile mark it as hand-set so Health no longer overwrites it.
    private func profileBinding<Value>(_ keyPath: WritableKeyPath<UserProfile, Value>) -> Binding<Value> {
        Binding(
            get: { model.settings.profile[keyPath: keyPath] },
            set: {
                model.settings.profileEditedByHand = true
                model.settings.profile[keyPath: keyPath] = $0
            })
    }

    private func run(_ work: @escaping () async -> Void) {
        busy = true
        Task {
            await work()
            busy = false
        }
    }
}
