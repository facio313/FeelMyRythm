import SwiftUI

func durationText(_ seconds: Int) -> String {
    String(format: "%02d:%02d:%02d", seconds / 3600, seconds / 60 % 60, seconds % 60)
}

struct DiaryView: View {
    @ObservedObject var studio: Studio
    @State private var filter = 0
    @State private var removing: PracticeNote?
    @FocusState private var editing: Bool

    var notes: [PracticeNote] {
        studio.library.notes.filter { note in
            switch filter {
            case 1: note.pieceID == studio.piece?.id
            case 2: note.task && !note.done
            default: true
            }
        }
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Surface {
                    VStack(alignment: .leading, spacing: 14) {
                        HStack {
                            Caption(studio.piece?.title ?? "자유 연습", "music.note")
                            Spacer()
                            Menu("곡 선택") {
                                Button("자유 연습") { studio.select(nil) }
                                ForEach(studio.library.pieces) { song in Button(song.title) { studio.select(song) } }
                            }.fixedSize().disabled(studio.locked || studio.runningSince != nil)
                        }
                        HStack {
                            TimelineView(.periodic(from: .now, by: 1)) { _ in
                                Text(durationText(studio.elapsedSeconds))
                                    .font(.system(size: 34, weight: .medium, design: .rounded)).monospacedDigit()
                                    .lineLimit(1).minimumScaleFactor(0.65)
                            }
                            Spacer()
                            GlyphButton("시간 초기화", "arrow.counterclockwise") {
                                studio.runningSince = nil
                                studio.noteSeconds = 0
                            }.disabled(studio.runningSince != nil)
                            GlyphButton(studio.runningSince == nil ? "시간 측정" : "시간 정지",
                                        studio.runningSince == nil ? "timer" : "pause.fill") {
                                if studio.runningSince == nil { studio.runningSince = Date() }
                                else { studio.pauseNotes() }
                            }
                        }
                        TextField("연습 내용이나 다음에 할 일", text: $studio.activeNote, axis: .vertical)
                            .lineLimit(2...6).inputStyle().focused($editing)
                        HStack {
                            Button("할 일 추가") { studio.writeNote(task: true); editing = false }
                                .buttonStyle(ActionStyle())
                                .disabled(studio.activeNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                            Spacer()
                            Button("기록 저장") { studio.writeNote(task: false); editing = false }
                                .buttonStyle(ActionStyle(primary: true))
                                .disabled(studio.runningSince == nil && studio.noteSeconds == 0 &&
                                          studio.activeNote.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                        }
                    }
                }
                let today = studio.library.notes.filter { Calendar.current.isDateInToday($0.date) }
                Text("오늘 연습한 시간  \(durationText(today.reduce(0) { $0 + $1.seconds }))").font(.headline)
                Choice(names: ["전체", "현재 곡", "남은 할 일"], index: $filter)
                if notes.isEmpty {
                    ContentUnavailableView("기록이 없습니다", systemImage: "calendar",
                        description: Text("연습 시간을 재거나 다음 연습을 위한 메모를 남겨 보세요."))
                }
                ForEach(notes) { note in
                    HStack(alignment: .top) {
                        if note.task {
                            GlyphButton(note.done ? "완료 취소" : "완료", note.done ? "checkmark.circle.fill" : "circle") {
                                studio.save { shelf in
                                    if let i = shelf.notes.firstIndex(where: { $0.id == note.id }) {
                                        shelf.notes[i].done.toggle()
                                    }
                                }
                            }
                        }
                        VStack(alignment: .leading, spacing: 7) {
                            Text(note.title).font(.headline)
                            Text(note.date.formatted(date: .abbreviated, time: .shortened))
                                .font(.caption).foregroundStyle(.secondary)
                            if note.seconds > 0 { Text(durationText(note.seconds)).monospacedDigit().foregroundStyle(.tint) }
                            if !note.text.isEmpty { Text(note.text).strikethrough(note.done).textSelection(.enabled) }
                        }
                        Spacer()
                        GlyphButton("기록 삭제", "trash") { removing = note }
                    }
                    Divider()
                }
            }.readingWidth()
        }
        .scrollDismissesKeyboard(.interactively)
        .confirmationDialog("기록을 삭제할까요?", isPresented: Binding(get: { removing != nil },
                            set: { if !$0 { removing = nil } }), titleVisibility: .visible, presenting: removing) { note in
            Button("삭제", role: .destructive) { studio.save { $0.notes.removeAll { $0.id == note.id } } }
        }
    }
}

struct TuningView: View {
    @ObservedObject var studio: Studio
    @ObservedObject var tuner: Tuner
    var body: some View {
        let pitch = tuner.frequency.map { Pitch(frequency: $0, reference: studio.library.reference) }
        let cents = pitch?.cents ?? 0
        let aligned = abs(cents) <= 5
        ScrollView {
            VStack(spacing: 22) {
                Surface(padding: 25) {
                    VStack(spacing: 20) {
                        Caption("반음계 튜너", "tuningfork")
                        Text(pitch?.name ?? "—").font(.system(size: 94, weight: .medium, design: .rounded))
                        Text(pitch.map { String(format: "%.1f Hz    %+.1f cent", $0.frequency, $0.cents) }
                             ?? (tuner.listening ? "한 음을 길게 연주하세요" : "마이크 대기 중")).monospacedDigit()
                        GeometryReader { geo in
                            let width = geo.size.width
                            ZStack(alignment: .leading) {
                                Capsule().fill(Color.soft).frame(height: 5)
                                Capsule().fill(Color.green.opacity(0.35)).frame(width: width / 10, height: 12)
                                    .offset(x: width * 0.45)
                                if pitch != nil {
                                    Capsule().fill(aligned ? .green : Color.brass).frame(width: 4, height: 34)
                                        .offset(x: width * (cents + 50) / 100 - 2)
                                }
                            }.frame(height: 34)
                        }.frame(height: 34)
                        HStack {
                            Text("낮음").foregroundStyle(.secondary)
                            Spacer()
                            Text(pitch == nil ? "0" : aligned ? "맞습니다" : cents < 0 ? "음을 높이세요" : "음을 낮추세요")
                                .fontWeight(.semibold)
                            Spacer()
                            Text("높음").foregroundStyle(.secondary)
                        }
                        Button {
                            if tuner.listening { tuner.stop() }
                            else {
                                studio.stop()
                                Task {
                                    do { try await tuner.start() }
                                    catch { studio.message = error.localizedDescription }
                                }
                            }
                        } label: {
                            Label(tuner.listening ? "측정 정지" : "마이크로 측정",
                                  systemImage: tuner.listening ? "stop.fill" : "mic.fill").frame(maxWidth: .infinity)
                        }.buttonStyle(ActionStyle(primary: true)).disabled(tuner.waiting || studio.locked)
                    }
                }
                Counter(label: "기준음 A4", value: Binding(get: { studio.library.reference },
                       set: { value in studio.save { $0.reference = value } }), bounds: 415...466, suffix: " Hz")
                Text("측정을 시작하면 재생을 멈춥니다. 소리는 이 기기에서만 분석하고 저장하지 않습니다.")
                    .font(.callout).foregroundStyle(.secondary).frame(maxWidth: .infinity, alignment: .leading)
            }.frame(maxWidth: 540).readingWidth()
        }
    }
}

struct SettingsView: View {
    @ObservedObject var studio: Studio
    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 20) {
                Surface {
                    VStack(alignment: .leading, spacing: 14) {
                        Caption("화면 모드", "circle.lefthalf.filled")
                        Choice(names: ["시스템", "다크", "라이트"], index: Binding(get: { studio.library.theme },
                              set: { value in studio.save { $0.theme = value } }))
                        Divider()
                        Caption("클릭 음량", "speaker.wave.2")
                        VolumeSlider(studio: studio)
                    }
                }
                Surface {
                    VStack(alignment: .leading, spacing: 14) {
                        Caption("이 기기의 보관함", "internaldrive")
                        Text("곡 \(studio.library.pieces.count)개 · 악보 \(studio.library.parts.count)개 · 기록 \(studio.library.notes.count)개")
                        Text("개인 악보와 일지는 이 기기에 저장합니다. 다른 기기와 공유할 자료는 그룹에서 직접 선택하세요. 필기한 PDF는 악보 메뉴에서 내보낼 수 있습니다.")
                            .foregroundStyle(.secondary)
                    }
                }
                #if os(macOS)
                Surface {
                    VStack(alignment: .leading, spacing: 12) {
                        Caption("키보드 단축키", "keyboard")
                        LabeledContent("재생 및 정지", value: "⌘ ↵")
                        LabeledContent("탭 템포", value: "⇧ ⌘ T")
                        LabeledContent("화면 전환", value: "⌘ 1 – 8")
                    }
                }
                #endif
                HStack {
                    BrandMark()
                    Text("FeelMyRythm").font(.headline)
                    Text(Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String ?? "").foregroundStyle(.secondary)
                }
            }.readingWidth()
        }
    }
}
