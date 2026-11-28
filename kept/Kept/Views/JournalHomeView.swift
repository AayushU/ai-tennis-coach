import KeptCore
import SwiftData
import SwiftUI

struct JournalHomeView: View {
    @Environment(AppModel.self) private var model
    @Environment(\.modelContext) private var context
    @Query(sort: \JournalEntry.dayKey, order: .reverse) private var entries: [JournalEntry]

    @State private var suggestions: [SuggestedDay] = []
    @State private var isLookingForDays = false
    @State private var busyDay: String?
    @State private var isCreating = false
    @State private var newPageDate = Date()

    private let columns = [GridItem(.adaptive(minimum: 170, maximum: 240), spacing: 18)]

    private var months: [(key: String, entries: [JournalEntry])] {
        Dictionary(grouping: entries) { DayKey.monthKey(of: $0.dayKey) }
            .map { (key: $0.key, entries: $0.value) }
            .sorted { $0.key > $1.key }
    }

    var body: some View {
        @Bindable var model = model
        NavigationStack(path: $model.journalPath) {
            ScrollView {
                VStack(alignment: .leading, spacing: 26) {
                    if !suggestions.isEmpty || isLookingForDays {
                        suggestionShelf
                    }
                    if entries.isEmpty {
                        emptyState
                    } else {
                        ForEach(months, id: \.key) { month in
                            VStack(alignment: .leading, spacing: 12) {
                                Text(monthTitle(month.key))
                                    .font(.title3.weight(.semibold))
                                LazyVGrid(columns: columns, alignment: .leading, spacing: 18) {
                                    ForEach(month.entries) { entry in
                                        NavigationLink(value: entry.dayKey) {
                                            PageTile(entry: entry)
                                        }
                                        .buttonStyle(.plain)
                                    }
                                }
                            }
                        }
                    }
                }
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .background(Palette.paper.opacity(0.3))
            .navigationTitle("Journal")
            .navigationDestination(for: String.self) { dayKey in
                PageEditorView(dayKey: dayKey)
            }
            .toolbar {
                ToolbarItem(placement: .primaryAction) {
                    Button {
                        newPageDate = Date()
                        isCreating = true
                    } label: {
                        Label("New page", systemImage: "plus")
                    }
                }
            }
            .sheet(isPresented: $isCreating) { newPageSheet }
        }
        .task(id: model.library.changeCount) { await findDays() }
        .onChange(of: entries.count) { _, _ in
            JournalStore.mergeDuplicates(in: context)
            let existing = Set(entries.map(\.dayKey))
            suggestions.removeAll { existing.contains($0.id) }
        }
    }

    private func monthTitle(_ key: String) -> String {
        guard let date = DayKey.date(from: key + "-01") else { return key }
        return date.formatted(.dateTime.month(.wide).year())
    }

    private var emptyState: some View {
        ContentUnavailableView {
            Label("Your journal starts here", systemImage: "book.pages")
        } description: {
            Text("Keep a suggested day above, or start a page for any date. Pages sync to your other devices through your own iCloud.")
        } actions: {
            Button("New page") {
                newPageDate = Date()
                isCreating = true
            }
            .buttonStyle(PrimaryButtonStyle())
        }
        .frame(maxWidth: .infinity)
        .padding(.top, 30)
    }

    // MARK: Suggestions

    private var suggestionShelf: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text("Days worth keeping").font(.title3.weight(.semibold))
                if isLookingForDays { ProgressView().controlSize(.small) }
            }
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 14) {
                    ForEach(suggestions) { day in
                        SuggestionCard(
                            day: day,
                            isBusy: busyDay == day.id,
                            onKeep: { Task { await accept(day, open: false) } },
                            onEdit: { Task { await accept(day, open: true) } },
                            onSkip: { skip(day) }
                        )
                    }
                }
                .padding(.vertical, 4)
            }
        }
    }

    private func findDays() async {
        guard model.library.hasAccess else { return }
        isLookingForDays = true
        defer { isLookingForDays = false }

        let records = await model.indexer.cache.all()
        var labels: [String: [String: Float]] = [:]
        for record in records {
            if let found = record.labels { labels[record.id] = found }
        }
        let frozenLabels = labels
        let scan = await Task.detached(priority: .utility) { Suggester.scan(labels: frozenLabels) }.value

        let birthdays = Set(model.settings.data.birthdays.map { MonthDay(month: $0.month, day: $0.day) })
        let found = DayAnalyzer().suggestions(
            days: scan.days,
            birthdays: birthdays,
            existingPages: Set(entries.map(\.dayKey)),
            skipped: Set(model.settings.data.skippedDays)
        )
        var days = found.prefix(12).map {
            SuggestedDay(suggestion: $0, placeName: nil, previewIDs: scan.previews[$0.dayKey] ?? [])
        }
        suggestions = days

        // Names arrive one at a time; the geocoder is rate limited.
        for index in days.indices {
            guard let anchor = days[index].suggestion.anchor else { continue }
            if let name = await model.placeName(for: anchor) {
                days[index].placeName = name
                if let live = suggestions.firstIndex(where: { $0.id == days[index].id }) {
                    suggestions[live].placeName = name
                }
            }
            if Task.isCancelled { return }
        }
    }

    private func accept(_ day: SuggestedDay, open: Bool) async {
        busyDay = day.id
        let composed = await PageBuilder.compose(
            dayKey: day.id,
            title: day.title,
            sticker: day.suggestion.reason.stickerName,
            loader: model.library.loader
        )
        JournalStore.save(composed.page, thumbnails: composed.thumbnails, in: context)
        suggestions.removeAll { $0.id == day.id }
        busyDay = nil
        if open { model.openPage(day.id) }
    }

    private func skip(_ day: SuggestedDay) {
        model.settings.update { $0.skippedDays.append(day.id) }
        withAnimation { suggestions.removeAll { $0.id == day.id } }
    }

    // MARK: New page

    private var newPageSheet: some View {
        NavigationStack {
            Form {
                DatePicker("Day", selection: $newPageDate, in: ...Date(), displayedComponents: .date)
                    .datePickerStyle(.graphical)
                Text("The page starts with that day's best photos. You can change everything afterwards.")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            .formStyle(.grouped)
            .navigationTitle("New page")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { isCreating = false }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Create") {
                        let dayKey = DayKey.make(from: newPageDate)
                        isCreating = false
                        Task { await create(dayKey) }
                    }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 420, minHeight: 460)
        #endif
    }

    private func create(_ dayKey: String) async {
        if JournalStore.entry(for: dayKey, in: context) == nil {
            let composed = await PageBuilder.compose(dayKey: dayKey, title: "", sticker: nil, loader: model.library.loader)
            JournalStore.save(composed.page, thumbnails: composed.thumbnails, in: context)
        }
        model.openPage(dayKey)
    }
}

private struct PageTile: View {
    let entry: JournalEntry

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let page = entry.page {
                PagePreview(page: page, thumbnails: entry.thumbnails)
            } else {
                RoundedRectangle(cornerRadius: 6)
                    .fill(Palette.paperShade)
                    .aspectRatio(PageCanvas.width / PageCanvas.height, contentMode: .fit)
            }
            Text(entry.title.isEmpty ? "Untitled" : entry.title)
                .font(.subheadline.weight(.semibold))
                .lineLimit(1)
            Text(DayKey.date(from: entry.dayKey)?.formatted(date: .abbreviated, time: .omitted) ?? entry.dayKey)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
        .contentShape(Rectangle())
    }
}

private struct SuggestionCard: View {
    let day: SuggestedDay
    var isBusy: Bool
    var onKeep: () -> Void
    var onEdit: () -> Void
    var onSkip: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ZStack {
                ForEach(Array(day.previewIDs.prefix(3).enumerated()), id: \.element) { index, id in
                    AssetThumbnail(assetID: id, side: 120)
                        .frame(width: 118, height: 118)
                        .clipped()
                        .padding(6)
                        .background(.white)
                        .shadow(color: .black.opacity(0.18), radius: 4, y: 2)
                        .rotationEffect(.degrees(Double(index - 1) * 7))
                        .offset(x: CGFloat(index - 1) * 46)
                }
            }
            .frame(width: 250, height: 150)

            VStack(alignment: .leading, spacing: 2) {
                Text(day.suggestion.reason.headline.uppercased())
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(Palette.accent)
                Text(day.title)
                    .font(.headline)
                    .lineLimit(1)
                Text("\(DayKey.date(from: day.id)?.formatted(date: .abbreviated, time: .omitted) ?? day.id) · \(day.suggestion.photoCount) photos")
                    .font(.caption)
                    .foregroundStyle(.secondary)
            }

            HStack(spacing: 8) {
                if isBusy {
                    ProgressView().controlSize(.small)
                    Text("Laying out…").font(.caption).foregroundStyle(.secondary)
                } else {
                    Button("Keep", action: onKeep).buttonStyle(.borderedProminent)
                    Button("Edit", action: onEdit).buttonStyle(.bordered)
                    Button("Skip", action: onSkip).buttonStyle(.borderless)
                }
            }
            .controlSize(.small)
        }
        .padding(14)
        .frame(width: 278, alignment: .leading)
        .background(.background, in: RoundedRectangle(cornerRadius: 16))
        .shadow(color: .black.opacity(0.08), radius: 8, y: 3)
    }
}
