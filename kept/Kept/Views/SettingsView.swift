import KeptCore
import SwiftUI

struct SettingsView: View {
    @Environment(AppModel.self) private var model
    @State private var newName = ""
    @State private var newDate = Date()

    private func binding<Value>(_ keyPath: WritableKeyPath<SettingsData, Value>) -> Binding<Value> {
        Binding(
            get: { model.settings.data[keyPath: keyPath] },
            set: { value in model.settings.update { $0[keyPath: keyPath] = value } }
        )
    }

    var body: some View {
        Form {
            Section {
                Picker("Blurry shots", selection: binding(\.blurSensitivity)) {
                    Text("Only the worst").tag(BlurSensitivity.relaxed)
                    Text("Balanced").tag(BlurSensitivity.balanced)
                    Text("Anything soft").tag(BlurSensitivity.strict)
                }
                Picker("Duplicates", selection: binding(\.duplicateTolerance)) {
                    Text("Identical only").tag(1)
                    Text("Near-identical").tag(3)
                    Text("Similar").tag(6)
                }
                Picker("Big videos", selection: binding(\.largeVideoMegabytes)) {
                    ForEach([50, 100, 250, 500, 1000], id: \.self) { size in
                        Text(size >= 1000 ? "Over 1 GB" : "Over \(size) MB").tag(size)
                    }
                }
            } header: {
                Text("Clean Up")
            } footer: {
                Text("These decide what a scan flags. Flagged items are only suggestions until you confirm.")
            }

            Section {
                ForEach(model.settings.data.birthdays) { birthday in
                    HStack {
                        Text(birthday.name)
                        Spacer()
                        Text(label(for: birthday)).foregroundStyle(.secondary)
                        Button {
                            model.settings.update { $0.birthdays.removeAll { $0.id == birthday.id } }
                        } label: {
                            Image(systemName: "minus.circle")
                        }
                        .buttonStyle(.borderless)
                        .accessibilityLabel("Remove \(birthday.name)")
                    }
                }
                HStack {
                    TextField("Name", text: $newName)
                    DatePicker("Date", selection: $newDate, displayedComponents: .date)
                        .labelsHidden()
                    Button("Add") {
                        let parts = Calendar.current.dateComponents([.month, .day], from: newDate)
                        let entry = Birthday(name: newName.trimmingCharacters(in: .whitespaces), month: parts.month ?? 1, day: parts.day ?? 1)
                        model.settings.update { $0.birthdays.append(entry) }
                        newName = ""
                    }
                    .disabled(newName.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            } header: {
                Text("Birthdays")
            } footer: {
                Text("Photos taken on these dates are offered as journal pages each year.")
            }

            Section("Journal") {
                LabeledContent("Skipped days", value: "\(model.settings.data.skippedDays.count)")
                Button("Offer skipped days again") {
                    model.settings.update { $0.skippedDays = [] }
                }
                .disabled(model.settings.data.skippedDays.isEmpty)
            }

            Section("Privacy") {
                Label("Sorting, search and journaling run on this device.", systemImage: "cpu")
                Label("Photos are never uploaded. There is no account.", systemImage: "lock")
                Label("Journal pages sync through your own iCloud.", systemImage: "icloud")
                Label("Place names are looked up from coordinates only.", systemImage: "mappin")
            }
            .font(.callout)
        }
        .formStyle(.grouped)
        .navigationTitle("Settings")
    }

    private func label(for birthday: Birthday) -> String {
        var parts = DateComponents()
        parts.year = 2024   // a leap year, so 29 February formats
        parts.month = birthday.month
        parts.day = birthday.day
        guard let date = Calendar.current.date(from: parts) else { return "\(birthday.day)/\(birthday.month)" }
        return date.formatted(.dateTime.day().month(.wide))
    }
}
