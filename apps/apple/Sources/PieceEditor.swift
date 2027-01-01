import SwiftUI

struct PieceEditor: View {
    @ObservedObject var studio: Studio
    @State var draft: Piece
    var remoteSave: ((Piece) async throws -> Void)? = nil
    @Environment(\.dismiss) private var dismiss
    @State private var errorText: String?
    @State private var saving = false
    @State private var advanced = false

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                Button("취소") { dismiss() }.buttonStyle(ActionStyle()).disabled(saving)
                Spacer()
                Text("템포맵").font(.headline)
                Spacer()
                Button(remoteSave == nil ? "저장" : "그룹에 저장") { commit() }.buttonStyle(ActionStyle(primary: true))
                    .disabled(saving || draft.title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            }
            if let errorText { Text(errorText).foregroundStyle(.red).font(.callout).textSelection(.enabled) }
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    if remoteSave == nil { TextField("곡 이름", text: $draft.title).inputStyle() }
                    else {
                        Label(draft.title, systemImage: "person.3").font(.headline)
                        Text("저장하면 모든 단원이 새 템포맵을 볼 수 있습니다. 기기 보관함은 그대로 유지됩니다.")
                            .font(.callout).foregroundStyle(.secondary)
                    }
                    if let json = draft.imported {
                        Text("반복과 이동 지시를 포함한 원본을 보존합니다. 저장 전에 전체 연주 순서를 검사합니다.")
                            .font(.callout).foregroundStyle(.secondary)
                        DisclosureGroup("원본 JSON 편집", isExpanded: $advanced) {
                            TextEditor(text: Binding(get: { draft.imported ?? json }, set: { draft.imported = $0 }))
                                .font(.system(.caption, design: .monospaced)).frame(minHeight: 310)
                                .autocorrectionDisabled()
                        }
                    } else {
                        SectionEditor(sections: $draft.sections, countMeasures: $draft.countMeasures)
                    }
                }.disabled(saving)
            }
        }.padding(18)
        #if os(macOS)
        .frame(minWidth: 430, idealWidth: 540, minHeight: 400, idealHeight: 670)
        #endif
        .interactiveDismissDisabled()
    }

    func commit() {
        var song = draft
        song.title = song.title.trimmingCharacters(in: .whitespacesAndNewlines)
        if remoteSave == nil && studio.library.pieces.contains(where: { $0.id == song.id }) { song.revision += 1 }
        let candidate = song
        saving = true
        Task {
            defer { saving = false }
            do {
                let plan = try await Task.detached { try ScoreClock.compile(candidate.json()) }.value
                if let remoteSave { try await remoteSave(candidate); dismiss() }
                else if studio.savePiece(candidate, total: plan.total) { dismiss() }
                else { errorText = studio.message ?? "합주를 마친 뒤 저장하세요." }
            } catch { errorText = error.localizedDescription }
        }
    }
}

struct SectionEditor: View {
    @Binding var sections: [SectionDraft]
    @Binding var countMeasures: Int
    var allowNoCountIn = false

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack {
                Text("예비박").fixedSize()
                let first = allowNoCountIn ? 0 : 1
                Choice(names: allowNoCountIn ? ["없음", "1마디", "2마디"] : ["1마디", "2마디"],
                       index: Binding(get: { countMeasures - first }, set: { countMeasures = $0 + first }))
            }
            ForEach($sections) { $section in
                if let i = sections.firstIndex(where: { $0.id == section.id }) {
                    Surface(padding: 12) { editSection($section, index: i) }
                }
            }
            Button {
                sections.append(SectionDraft(meter: sections.last?.meter ?? Meter()))
            } label: { Label("구간 추가", systemImage: "plus").frame(maxWidth: .infinity) }
                .buttonStyle(ActionStyle())
        }
    }

    func editSection(_ section: Binding<SectionDraft>, index: Int) -> some View {
        let start = sections.prefix(index).reduce(1) { $0 + $1.measures }
        return VStack(alignment: .leading, spacing: 13) {
            HStack {
                Caption("\(start)–\(start + section.wrappedValue.measures - 1)마디")
                Spacer()
                GlyphButton("앞으로 이동", "arrow.up") { sections.swapAt(index, index - 1) }.disabled(index == 0)
                GlyphButton("뒤로 이동", "arrow.down") { sections.swapAt(index, index + 1) }
                    .disabled(index + 1 == sections.count)
                GlyphButton("구간 삭제", "trash") { sections.remove(at: index) }.disabled(sections.count == 1)
            }
            TextField("구간 \(index + 1)", text: section.label).inputStyle()
            Counter(label: "마디 수", value: section.measures, bounds: 1...999)
            Counter(label: "BPM", value: section.meter.bpm, bounds: 20...300)
            DisclosureGroup("박자와 강세 · \(section.wrappedValue.meter.signature)") {
                MeterEditor(meter: section.meter, free: false).padding(.top, 10)
            }
            DisclosureGroup("속도 변화와 쉼") {
                VStack(spacing: 12) {
                    Toggle("점진적 속도 변화", isOn: Binding(
                        get: { section.wrappedValue.target != nil },
                        set: { section.wrappedValue.target = $0 ? max(20, section.wrappedValue.meter.bpm - 10) : nil }))
                    if section.wrappedValue.target != nil {
                        Counter(label: "목표 BPM", value: Binding(get: { section.wrappedValue.target ?? 100 },
                                                              set: { section.wrappedValue.target = $0 }), bounds: 20...300)
                    }
                    Toggle("마지막 박 한 박 늘이기", isOn: section.hold)
                    Toggle("구간 뒤 1초 쉬고 예비박", isOn: section.breath)
                }.toggleStyle(.switch).padding(.top, 10)
            }
        }
    }
}
