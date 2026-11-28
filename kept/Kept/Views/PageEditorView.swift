import KeptCore
import Photos
import SwiftData
import SwiftUI

struct PageEditorView: View {
    let dayKey: String

    @Environment(AppModel.self) private var model
    @Environment(\.modelContext) private var context
    @Environment(\.dismiss) private var dismiss
    @Query private var entries: [JournalEntry]

    @State private var page: JournalPage?
    @State private var thumbnails: [String: Data] = [:]
    @State private var selection: String?
    @State private var saveToken = 0

    // Each gesture keeps its own starting snapshot so pinching and twisting at
    // the same time do not fight over one.
    @State private var moveBase: PageItem?
    @State private var scaleBase: PageItem?
    @State private var rotateBase: PageItem?

    @State private var isPickingPhotos = false
    @State private var isPickingSticker = false
    @State private var isPickingTape = false
    @State private var isEditingText = false
    @State private var isConfirmingDelete = false

    init(dayKey: String) {
        self.dayKey = dayKey
        _entries = Query(filter: #Predicate<JournalEntry> { $0.dayKey == dayKey })
    }

    private var selectedItem: PageItem? {
        guard let selection else { return nil }
        return page?.items.first { $0.id == selection }
    }

    var body: some View {
        Group {
            if let page {
                VStack(spacing: 0) {
                    canvas(page)
                        .padding(18)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                    Divider()
                    toolbar
                }
                .background(Color.secondary.opacity(0.1))
            } else {
                waiting
            }
        }
        .navigationTitle(PageBuilder.subtitle(for: dayKey))
        .inlineTitle()
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Menu {
                    Picker("Paper", selection: paperBinding) {
                        ForEach(PaperStyle.allCases, id: \.self) { Text($0.title).tag($0) }
                    }
                    Divider()
                    Button("Delete page", systemImage: "trash", role: .destructive) { isConfirmingDelete = true }
                } label: {
                    Label("Page", systemImage: "doc.richtext")
                }
                .disabled(page == nil)
            }
        }
        .sheet(isPresented: $isPickingPhotos) {
            PagePhotoPickerSheet(dayKey: dayKey, onPick: addPhotos)
                .environment(model)
        }
        .sheet(isPresented: $isEditingText) {
            if let id = selection, let binding = textBinding(for: id) {
                TextEditorSheet(content: binding)
            }
        }
        .confirmationDialog("Delete this page?", isPresented: $isConfirmingDelete, titleVisibility: .visible) {
            Button("Delete page", role: .destructive) {
                page = nil
                JournalStore.delete(dayKey: dayKey, in: context)
                dismiss()
            }
        } message: {
            Text("Your photos are not affected. The page is removed from all your devices.")
        }
        // Offer this page to the user's other devices while it is open.
        .userActivity(Handoff.pageActivity, isActive: page != nil) { activity in
            activity.title = "Journal page for \(PageBuilder.subtitle(for: dayKey))"
            activity.isEligibleForHandoff = true
            activity.requiredUserInfoKeys = [Handoff.dayKeyField]
            activity.addUserInfoEntries(from: [Handoff.dayKeyField: dayKey])
        }
        .task { loadIfNeeded() }
        .onChange(of: entries.first?.pageData) { _, _ in mergeRemote() }
        // Save shortly after the last change rather than on every drag tick.
        .task(id: saveToken) {
            guard saveToken > 0 else { return }
            try? await Task.sleep(for: .milliseconds(500))
            guard !Task.isCancelled else { return }
            saveNow()
        }
        .onDisappear { saveNow() }
    }

    // MARK: Loading and saving

    private func loadIfNeeded() {
        guard page == nil, let entry = entries.max(by: { $0.modifiedAt < $1.modifiedAt }), let stored = entry.page else { return }
        page = stored
        thumbnails = entry.thumbnails
    }

    /// An edit arrived from another device while this page is open.
    private func mergeRemote() {
        guard let entry = entries.max(by: { $0.modifiedAt < $1.modifiedAt }), let stored = entry.page else { return }
        guard let local = page else {
            page = stored
            thumbnails = entry.thumbnails
            return
        }
        let merged = JournalPage.merged(local, stored)
        if merged != local { page = merged }
        thumbnails.merge(entry.thumbnails) { mine, _ in mine }
    }

    private func saveNow() {
        guard let current = page else { return }
        let saved = JournalStore.save(current, thumbnails: thumbnails, in: context)
        if saved != current { page = saved }
    }

    private func edit(_ change: (inout JournalPage) -> Void) {
        guard var copy = page else { return }
        change(&copy)
        page = copy
        saveToken += 1
    }

    /// Changes geometry while a gesture is in flight, without stamping the item
    /// as modified on every frame.
    private func nudge(_ id: String, _ change: (inout PageItem) -> Void) {
        guard let index = page?.items.firstIndex(where: { $0.id == id }) else { return }
        change(&page!.items[index])
    }

    private func commit(_ id: String) {
        edit { $0.update(id) { _ in } }
    }

    private func startBlankPage() {
        let composed = PageComposer.compose(dayKey: dayKey, title: "", subtitle: PageBuilder.subtitle(for: dayKey), photos: [])
        page = composed
        saveToken += 1
    }

    private var waiting: some View {
        ContentUnavailableView {
            Label("No page for this day yet", systemImage: "book.pages")
        } description: {
            Text("If you started it on another device, it will appear here once iCloud delivers it.")
        } actions: {
            Button("Start this page") { startBlankPage() }
                .buttonStyle(PrimaryButtonStyle())
        }
    }

    // MARK: Canvas

    private func canvas(_ page: JournalPage) -> some View {
        GeometryReader { proxy in
            let unit = proxy.size.width / PageCanvas.width
            ZStack(alignment: .topLeading) {
                PaperBackground(style: page.paper)
                    .onTapGesture { selection = nil }

                ForEach(page.sortedItems) { item in
                    PageItemView(item: item, unit: unit, thumbnails: thumbnails)
                        .overlay {
                            if selection == item.id {
                                Rectangle()
                                    .strokeBorder(Palette.accent, style: StrokeStyle(lineWidth: 1.5, dash: [6, 4]))
                                    .padding(-4)
                            }
                        }
                        .contentShape(Rectangle())
                        .onTapGesture(count: 2) {
                            selection = item.id
                            if item.kind == .text { isEditingText = true }
                        }
                        .onTapGesture { selection = item.id }
                        .gesture(moveGesture(item, unit: unit))
                        .simultaneousGesture(magnifyGesture(item))
                        .simultaneousGesture(rotateGesture(item))
                        .rotationEffect(.degrees(item.rotation))
                        .position(x: item.x * unit, y: item.y * unit)
                }

                if let item = selectedItem {
                    resizeKnob(for: item, unit: unit)
                }
            }
            .coordinateSpace(name: "page")
            .clipped()
        }
        .aspectRatio(PageCanvas.width / PageCanvas.height, contentMode: .fit)
        .shadow(color: .black.opacity(0.2), radius: 12, y: 6)
    }

    private func moveGesture(_ item: PageItem, unit: CGFloat) -> some Gesture {
        DragGesture(minimumDistance: 3, coordinateSpace: .named("page"))
            .onChanged { value in
                if moveBase?.id != item.id {
                    moveBase = item
                    selection = item.id
                }
                guard let base = moveBase else { return }
                nudge(item.id) {
                    $0.x = min(max(base.x + value.translation.width / unit, 0), PageCanvas.width)
                    $0.y = min(max(base.y + value.translation.height / unit, 0), PageCanvas.height)
                }
            }
            .onEnded { _ in
                moveBase = nil
                commit(item.id)
            }
    }

    private func magnifyGesture(_ item: PageItem) -> some Gesture {
        MagnifyGesture()
            .onChanged { value in
                guard selection == item.id else { return }
                if scaleBase?.id != item.id { scaleBase = item }
                guard let base = scaleBase else { return }
                nudge(item.id) { Self.scale(&$0, from: base, by: value.magnification) }
            }
            .onEnded { _ in
                guard scaleBase != nil else { return }
                scaleBase = nil
                commit(item.id)
            }
    }

    private func rotateGesture(_ item: PageItem) -> some Gesture {
        RotateGesture()
            .onChanged { value in
                guard selection == item.id else { return }
                if rotateBase?.id != item.id { rotateBase = item }
                guard let base = rotateBase else { return }
                nudge(item.id) { $0.rotation = base.rotation + value.rotation.degrees }
            }
            .onEnded { _ in
                guard rotateBase != nil else { return }
                rotateBase = nil
                commit(item.id)
            }
    }

    private static func scale(_ item: inout PageItem, from base: PageItem, by factor: Double) {
        let lower = 40 / max(base.width, 1)
        let upper = PageCanvas.height / max(base.width, 1)
        let clamped = min(max(factor, lower), upper)
        item.width = base.width * clamped
        item.height = base.height * clamped
        if let size = base.text?.size {
            item.text?.size = size * clamped
        }
    }

    /// A handle on the selected item's corner: drag outward to grow, around to turn.
    private func resizeKnob(for item: PageItem, unit: CGFloat) -> some View {
        let radians = item.rotation * .pi / 180
        let dx = item.width / 2
        let dy = item.height / 2
        let cornerX = item.x + dx * cos(radians) - dy * sin(radians)
        let cornerY = item.y + dx * sin(radians) + dy * cos(radians)

        return Image(systemName: "arrow.up.left.and.arrow.down.right.circle.fill")
            .font(.title2)
            .symbolRenderingMode(.palette)
            .foregroundStyle(.white, Palette.accent)
            .shadow(radius: 2)
            .position(x: cornerX * unit, y: cornerY * unit)
            .gesture(
                DragGesture(minimumDistance: 1, coordinateSpace: .named("page"))
                    .onChanged { value in
                        if scaleBase?.id != item.id { scaleBase = item }
                        guard let base = scaleBase else { return }
                        let baseRadians = base.rotation * .pi / 180
                        let startX = (base.width / 2) * cos(baseRadians) - (base.height / 2) * sin(baseRadians)
                        let startY = (base.width / 2) * sin(baseRadians) + (base.height / 2) * cos(baseRadians)
                        let nowX = value.location.x / unit - base.x
                        let nowY = value.location.y / unit - base.y
                        let startLength = max((startX * startX + startY * startY).squareRoot(), 1)
                        let nowLength = (nowX * nowX + nowY * nowY).squareRoot()
                        let turn = (atan2(nowY, nowX) - atan2(startY, startX)) * 180 / .pi
                        nudge(item.id) {
                            Self.scale(&$0, from: base, by: nowLength / startLength)
                            $0.rotation = base.rotation + turn
                        }
                    }
                    .onEnded { _ in
                        scaleBase = nil
                        commit(item.id)
                    }
            )
            .accessibilityLabel("Resize and rotate")
    }

    // MARK: Toolbar

    private var toolbar: some View {
        HStack(spacing: 4) {
            toolButton("Photo", "photo.badge.plus") { isPickingPhotos = true }
            toolButton("Text", "character.textbox") { addText() }
            toolButton("Sticker", "seal") { isPickingSticker = true }
                .popover(isPresented: $isPickingSticker) { stickerPicker }
            toolButton("Tape", "bandage") { isPickingTape = true }
                .popover(isPresented: $isPickingTape) { tapePicker }

            Spacer(minLength: 8)

            if let item = selectedItem {
                if item.kind == .text {
                    toolButton("Edit", "pencil") { isEditingText = true }
                }
                if item.kind == .photo {
                    toolButton("Frame", "square.dashed") { cycleFrame(item) }
                }
                toolButton("Forward", "square.2.layers.3d.top.filled") { edit { $0.bringToFront(item.id) } }
                toolButton("Back", "square.2.layers.3d.bottom.filled") { edit { $0.sendToBack(item.id) } }
                toolButton("Remove", "trash") {
                    selection = nil
                    edit { $0.remove(item.id) }
                }
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(.bar)
    }

    private func toolButton(_ title: String, _ symbol: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 3) {
                Image(systemName: symbol).font(.title3)
                Text(title).font(.caption2)
            }
            .frame(minWidth: 52, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var stickerPicker: some View {
        ScrollView {
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 64), spacing: 12)], spacing: 12) {
                ForEach(StickerCatalog.all) { sticker in
                    Button {
                        isPickingSticker = false
                        add(.sticker(sticker.name, x: PageCanvas.width / 2, y: PageCanvas.height / 2))
                    } label: {
                        StickerView(name: sticker.name).frame(width: 64, height: 64)
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel(sticker.name)
                }
            }
            .padding()
        }
        .frame(minWidth: 320, minHeight: 300)
    }

    private var tapePicker: some View {
        VStack(spacing: 12) {
            ForEach(TapeStyle.allCases, id: \.self) { style in
                Button {
                    isPickingTape = false
                    add(.tape(style, x: PageCanvas.width / 2, y: PageCanvas.height / 2, rotation: -4))
                } label: {
                    TapeView(style: style).frame(width: 200, height: 34)
                }
                .buttonStyle(.plain)
                .accessibilityLabel("\(style.rawValue) tape")
            }
        }
        .padding()
    }

    // MARK: Editing actions

    private func add(_ item: PageItem) {
        edit { $0.add(item) }
        selection = item.id
    }

    private func addText() {
        let item = PageItem.text(
            TextContent(string: "", placeholder: "Double-click to write"),
            x: PageCanvas.width / 2, y: PageCanvas.height / 2, width: 600, height: 160
        )
        add(item)
        isEditingText = true
    }

    private func cycleFrame(_ item: PageItem) {
        let all = PhotoFrame.allCases
        let current = all.firstIndex(of: item.frame ?? .instant) ?? 0
        edit { $0.update(item.id) { $0.frame = all[(current + 1) % all.count] } }
    }

    private func addPhotos(_ assets: [PHAsset]) {
        Task {
            let refs = await PhotoLibrary.makeRefs(for: assets)
            let extra = await PageBuilder.thumbnails(for: refs, loader: model.library.loader)
            thumbnails.merge(extra) { mine, _ in mine }
            for (index, ref) in refs.enumerated() {
                // Fan new photos out a little so they do not land in one pile.
                let offset = Double(index) * 46
                add(.photo(ref, x: PageCanvas.width / 2 - 120 + offset, y: PageCanvas.height / 2 - 80 + offset, width: 380, rotation: index.isMultiple(of: 2) ? -3 : 3))
            }
        }
    }

    private var paperBinding: Binding<PaperStyle> {
        Binding(get: { page?.paper ?? .cream }, set: { paper in edit { $0.setPaper(paper) } })
    }

    private func textBinding(for id: String) -> Binding<TextContent>? {
        guard page?.items.first(where: { $0.id == id })?.text != nil else { return nil }
        return Binding(
            get: { page?.items.first { $0.id == id }?.text ?? TextContent(string: "") },
            set: { content in
                edit { page in
                    page.update(id) { $0.text = content }
                    // The big heading doubles as the page's title in lists.
                    if content.placeholder == "Title" { page.setTitle(content.string) }
                }
            }
        )
    }
}

// MARK: - Sheets

private struct TextEditorSheet: View {
    @Binding var content: TextContent
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextEditor(text: $content.string)
                        .font(content.face.font(size: 20))
                        .frame(minHeight: 140)
                }
                Section("Style") {
                    Picker("Lettering", selection: $content.face) {
                        ForEach(TextFace.allCases, id: \.self) { Text($0.title).tag($0) }
                    }
                    HStack {
                        Text("Ink")
                        Spacer()
                        ForEach(InkColor.allCases, id: \.self) { ink in
                            Button {
                                content.color = ink
                            } label: {
                                Circle()
                                    .fill(ink.color)
                                    .frame(width: 24, height: 24)
                                    .overlay(Circle().strokeBorder(.secondary.opacity(0.5), lineWidth: 1))
                                    .overlay(Circle().strokeBorder(Palette.accent, lineWidth: content.color == ink ? 3 : 0).padding(-4))
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel(ink.rawValue)
                        }
                    }
                    HStack {
                        Text("Size")
                        Slider(value: $content.size, in: 20...140)
                    }
                    Toggle("Centred", isOn: $content.isCentered)
                }
            }
            .formStyle(.grouped)
            .navigationTitle("Text")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") { dismiss() }
                }
            }
        }
        #if os(macOS)
        .frame(minWidth: 440, minHeight: 460)
        #endif
    }
}

/// Choose photos for a page: that day's first, or anything recent.
private struct PagePhotoPickerSheet: View {
    let dayKey: String
    var onPick: ([PHAsset]) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var showsAllRecent = false
    @State private var assets: [PHAsset] = []
    @State private var chosen: [String] = []

    private let columns = [GridItem(.adaptive(minimum: 100), spacing: 6)]

    var body: some View {
        NavigationStack {
            ScrollView {
                if assets.isEmpty {
                    ContentUnavailableView("No photos", systemImage: "photo.on.rectangle", description: Text(showsAllRecent ? "Your library is empty." : "Nothing was taken on this day. Try Recent."))
                        .padding(.top, 60)
                }
                LazyVGrid(columns: columns, spacing: 6) {
                    ForEach(assets, id: \.localIdentifier) { asset in
                        SelectableThumbnail(
                            assetID: asset.localIdentifier,
                            side: 100,
                            isMarked: chosen.contains(asset.localIdentifier),
                            markSymbol: "checkmark.circle.fill",
                            markColor: Palette.keep
                        ) {
                            if let index = chosen.firstIndex(of: asset.localIdentifier) {
                                chosen.remove(at: index)
                            } else {
                                chosen.append(asset.localIdentifier)
                            }
                        }
                    }
                }
                .padding(8)
            }
            .navigationTitle("Add photos")
            .inlineTitle()
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Cancel") { dismiss() }
                }
                ToolbarItem(placement: .principal) {
                    Picker("Source", selection: $showsAllRecent) {
                        Text("This day").tag(false)
                        Text("Recent").tag(true)
                    }
                    .pickerStyle(.segmented)
                    .frame(maxWidth: 220)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Add \(chosen.count)") {
                        let byID = Dictionary(assets.map { ($0.localIdentifier, $0) }, uniquingKeysWith: { first, _ in first })
                        onPick(chosen.compactMap { byID[$0] })
                        dismiss()
                    }
                    .disabled(chosen.isEmpty)
                }
            }
            .task(id: showsAllRecent) {
                let recent = showsAllRecent
                let key = dayKey
                assets = await Task.detached(priority: .userInitiated) {
                    recent
                        ? Array(PhotoLibrary.fetchAssets(includeVideos: false, newestFirst: true).prefix(400))
                        : PhotoLibrary.fetchAssets(onDay: key).filter { !$0.isVideo }
                }.value
            }
        }
        #if os(macOS)
        .frame(minWidth: 560, minHeight: 520)
        #endif
    }
}
