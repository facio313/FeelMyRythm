import SwiftUI

struct MetronomeView: View {
    @ObservedObject var studio: Studio
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(\.accessibilityDimFlashingLights) private var dimFlashes
    @Environment(\.scenePhase) private var scenePhase
    @State private var controls = false
    @State private var dialing = false
    @State private var tapping = false

    private var active: Bool { studio.playing != nil || studio.preparing }
    private var canEdit: Bool { studio.canEditTempo }

    var body: some View {
        TimelineView(.animation(minimumInterval: 1 / 60, paused: studio.playing == nil)) { _ in
            let meter = studio.activePattern?.sections.first?.meter ?? studio.meter
            let frame = MetronomeReading(meter: meter, run: studio.playing, now: mediaTime(), ensemble: studio.locked)
            VStack(spacing: 0) {
                header(frame)
                MetronomeStage(studio: studio, frame: frame, dialing: $dialing, tapping: $tapping, canEdit: canEdit,
                               playback: active ? 1 : 0, expansion: dialing ? 1 : 0) {
                    controls = true
                }
                .animation(reduceMotion ? nil : .smooth(duration: 0.38), value: active)
                .animation(reduceMotion ? nil : .smooth(duration: 0.32), value: dialing)
            }
            .background {
                if !reduceMotion && !dimFlashes {
                    Color(red: 244 / 255, green: 122 / 255, blue: 36 / 255)
                        .opacity(scheme == .dark ? 0.30 : 0.23)
                        .scaleEffect(x: frame.progress, y: 1, anchor: .leading)
                        .ignoresSafeArea()
                        .allowsHitTesting(false)
                        .accessibilityHidden(true)
                }
            }
        }
        .onChange(of: active) { _, _ in dialing = false }
        .onChange(of: controls) { _, shown in if shown { closeInputs() } }
        .onChange(of: canEdit) { _, allowed in if !allowed { closeInputs() } }
        .onChange(of: scenePhase) { _, phase in if phase != .active { closeInputs() } }
        .onDisappear { closeInputs() }
        .sheet(isPresented: $controls) {
            MetronomeSettings(studio: studio)
                .presentationDetents([.large])
        }
    }

    private func closeInputs() {
        dialing = false
        tapping = false
        studio.resetTaps()
    }

    private func header(_ frame: MetronomeReading) -> some View {
        HStack(spacing: 8) {
            Text(frame.caption).font(.headline.monospacedDigit()).lineLimit(1).minimumScaleFactor(0.65)
            if studio.locked || studio.playing?.plan.repeats == false || studio.activePattern != nil {
                Text(studio.locked ? "합주 중" : studio.playing?.title ?? "구간 연습")
                    .font(.callout).foregroundStyle(.secondary).lineLimit(1)
            }
            Spacer(minLength: 0)
            if !active { moreMenu }
        }
        .frame(minHeight: 48)
        .padding(.leading, 20).padding(.trailing, 8)
    }

    private var moreMenu: some View {
        Menu {
            Button { dialing = false; controls = true } label: {
                Label("박자 설정", systemImage: "slider.horizontal.3")
            }
            Divider()
            ForEach(Space.allCases.filter { $0 != .click && $0 != .settings }) { item in
                Button { studio.space = item } label: { Label(item.rawValue, systemImage: item.symbol) }
            }
            Divider()
            Button { studio.save { $0.theme = scheme == .dark ? 2 : 1 } } label: {
                Label(scheme == .dark ? "라이트 모드" : "다크 모드",
                      systemImage: scheme == .dark ? "sun.max" : "moon")
            }
            Button { studio.space = .settings } label: {
                Label(Space.settings.rawValue, systemImage: Space.settings.symbol)
            }
        } label: {
            Image(systemName: "ellipsis").font(.title2.weight(.semibold))
                .opacity(contrast == .increased ? 0.72 : (scheme == .dark ? 0.25 : 0.34))
                .frame(width: 48, height: 48).contentShape(Rectangle())
        }.menuStyle(.button).buttonStyle(.plain).menuIndicator(.hidden)
            .frame(width: 48, height: 48)
            .accessibilityLabel("더보기").help("박자 설정 및 더보기")
    }
}

struct MetronomeSettings: View {
    @ObservedObject var studio: Studio
    @Environment(\.dismiss) private var dismiss
    @State private var tab: Int
    @State private var draft: MetronomePattern?
    @State private var naming = false
    @State private var presetName = ""
    @State private var saving = false
    @State private var errorText: String?

    init(studio: Studio) {
        self.studio = studio
        _tab = State(initialValue: studio.activePattern == nil ? 0 : 1)
        _draft = State(initialValue: studio.library.pattern)
    }

    private var editingSections: Bool { tab == 1 }
    private var running: Bool { studio.preparing || studio.playing != nil }

    var body: some View {
        VStack(spacing: 14) {
            HStack {
                if editingSections {
                    Button("취소") { dismiss() }.buttonStyle(ActionStyle())
                } else {
                    GlyphButton("현재 설정 저장", "bookmark") { presetName = ""; naming = true }
                }
                Spacer()
                Text("박자 설정").font(.headline)
                Spacer()
                Button(editingSections || studio.activePattern != nil ? "적용" : "완료", action: finish)
                    .buttonStyle(ActionStyle(primary: true))
                    .disabled(studio.locked || (editingSections && running))
            }
            Choice(names: ["기본", "구간별"], index: Binding(get: { tab }, set: { selection in
                // Seed the first section from the latest edits on the basic tab.
                if selection == 1 && draft == nil { draft = MetronomePattern(meter: studio.meter) }
                tab = selection
                errorText = nil
            })).disabled(running || studio.locked)
            if let errorText { Text(errorText).font(.callout).foregroundStyle(.red) }
            ScrollView {
                if editingSections, let pattern = Binding($draft) {
                    SectionEditor(sections: pattern.sections, countMeasures: pattern.countIn, allowNoCountIn: true)
                    VolumeSlider(studio: studio).padding(.top, 12)
                } else {
                    basic
                }
            }.id(tab)
        }
        .disabled(saving)
        .padding(18)
        #if os(macOS)
        .frame(minWidth: 430, idealWidth: 540, minHeight: 400, idealHeight: 680)
        #endif
        .interactiveDismissDisabled(editingSections || saving)
    }

    private func finish() {
        if !editingSections && studio.activePattern == nil { dismiss(); return }
        let pattern = editingSections ? draft : nil
        saving = true
        Task {
            defer { saving = false }
            do {
                try await studio.applyPattern(pattern)
                dismiss()
            } catch { errorText = error.localizedDescription }
        }
    }

    private var basic: some View {
        VStack(alignment: .leading, spacing: 17) {
            MeterEditor(meter: Binding(get: { studio.meter }, set: { new in studio.updateMeter { $0 = new } }))
                .disabled(studio.locked)
            Divider()
            VolumeSlider(studio: studio)
            if !studio.library.presets.isEmpty {
                Caption("저장한 설정", "bookmark.fill")
                ForEach(studio.library.presets) { preset in
                    HStack {
                        Button {
                            studio.updateMeter { $0 = preset.meter }
                            finish()
                        } label: {
                            VStack(alignment: .leading, spacing: 4) {
                                Text(preset.name).lineLimit(2)
                                Text("\(preset.meter.bpm) BPM · \(preset.meter.signature)").foregroundStyle(.secondary)
                            }.frame(maxWidth: .infinity, minHeight: 48, alignment: .leading).contentShape(Rectangle())
                        }.buttonStyle(.plain).disabled(studio.locked)
                        GlyphButton("설정 삭제", "trash") { studio.save { $0.presets.removeAll { $0.id == preset.id } } }
                    }
                }
            }
        }
        .alert("현재 설정 저장", isPresented: $naming) {
            TextField("설정 이름", text: $presetName)
            Button("취소", role: .cancel) {}
            Button("저장") {
                let name = presetName.trimmingCharacters(in: .whitespacesAndNewlines)
                studio.save { $0.presets.insert(Preset(name: name, meter: $0.meter), at: 0) }
            }.disabled(presetName.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        }
    }
}

// Interpolate one layout for the whole stage. Animating the font, container and
// offset independently would let the tempo drift sideways during a quick start.
private struct MetronomeStage: View, Animatable {
    let studio: Studio
    let frame: MetronomeReading
    @Binding var dialing: Bool
    @Binding var tapping: Bool
    let canEdit: Bool
    var playback: CGFloat
    var expansion: CGFloat
    let settings: () -> Void
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @FocusState private var launcherFocused: Bool
    @AccessibilityFocusState private var launcherVoiceOver: Bool

    var animatableData: AnimatablePair<CGFloat, CGFloat> {
        get { AnimatablePair(playback, expansion) }
        set { playback = newValue.first; expansion = newValue.second }
    }

    private var active: Bool { studio.playing != nil || studio.preparing }

    var body: some View {
        GeometryReader { geo in
            let sideBySide = geo.size.height < 362 && geo.size.width >= 536
            let layout = sideBySide ? AnyLayout(HStackLayout(spacing: 0)) : AnyLayout(VStackLayout(spacing: 0))
            let width = sideBySide ? min(max(geo.size.width * 0.47, 260), 380) : geo.size.width
            let playSize = min(86, max(60, geo.size.height * 0.11))
            let padding = min(24, max(6, geo.size.height * 0.025))
            let available = max(0, geo.size.height - playSize - padding * 2)
            let diameter = max(0, min(420, width - 24, available * (sideBySide ? 1 : 0.63)))
            let ready = min(124, max(72, available * 0.18))
            let running = min(62, max(48, available * 0.09))
            let collapsed = ready + (running - ready) * playback
            let height = collapsed + (diameter - collapsed) * expansion
            layout {
                BeatDisplay(frame: frame, compact: max(playback, expansion))
                    .contentShape(Rectangle())
                    .onTapGesture { dialing = false }
                VStack(spacing: 0) {
                    TempoDial(studio: studio, bpm: frame.bpm, signature: frame.signature, open: $dialing, compact: playback,
                              expansion: expansion, diameter: diameter, settings: settings)
                        .frame(height: height)
                        .offset(y: sideBySide ? (available - height) * 0.5 * playback * (1 - expansion) : 0)
                        .frame(height: sideBySide ? available : nil)
                    ZStack {
                        if tapping && canEdit {
                            TapTempoPad(studio: studio, height: playSize) {
                                studio.resetTaps()
                                tapping = false
                            }
                                .transition(.opacity.combined(with: .scale(scale: 0.85)))
                        } else {
                            transport(size: playSize, width: width)
                                .transition(.identity)
                        }
                    }
                    .frame(maxWidth: 420).frame(height: playSize)
                    .animation(reduceMotion ? nil : .smooth(duration: 0.2), value: tapping)
                    .onChange(of: tapping) { _, open in
                        if !open && canEdit { launcherFocused = true; launcherVoiceOver = true }
                    }
                    .padding(.vertical, padding)
                }.frame(width: width)
            }
        }
        .transaction { $0.animation = nil }
    }

    private func openTapPad() {
        guard studio.canEditTempo, !tapping else { return }
        studio.resetTaps()
        tapping = true
    }

    private func transport(size: CGFloat, width: CGFloat) -> some View {
        let gap = min(size * 0.12, max(0, (width - size - 96) / 2))
        return HStack(spacing: gap) {
            if canEdit { step(-5) }
            Button {
                // A hold opens the pad before the finger lifts. Ignore that release.
                guard !tapping else { return }
                dialing = false
                studio.toggle()
            } label: {
                Image(systemName: studio.locked ? "person.2.fill" : active ? "stop.fill" : "play.fill")
                    .font(.system(size: size * 0.39)).offset(x: studio.locked || active ? 0 : size * 0.03)
                    .foregroundStyle(Color.charcoal).frame(width: size, height: size)
                    .background(Color.brass, in: Circle()).contentShape(Circle())
            }.buttonStyle(.plain)
                .simultaneousGesture(LongPressGesture(minimumDuration: 0.45).onEnded { _ in openTapPad() })
                .focused($launcherFocused).accessibilityFocused($launcherVoiceOver)
                .accessibilityLabel(studio.locked ? "합주로 이동" : active ? "정지" : "재생")
                .accessibilityHint(canEdit ? "길게 누르면 탭 입력판이 열립니다." : "")
                .accessibilityActions {
                    if canEdit { Button("탭 입력판 열기", action: openTapPad) }
                }
                .help(canEdit ? "길게 눌러 탭 입력판 열기" : "")
            if canEdit { step(5) }
        }
        .frame(maxWidth: 420)
    }

    private func step(_ delta: Int) -> some View {
        Button {
            studio.updateMeter { $0.bpm = min(300, max(20, $0.bpm + delta)) }
        } label: {
            Text(delta < 0 ? "−5" : "+5").font(.system(size: 18, weight: .semibold))
                .frame(width: 48, height: 48).contentShape(Rectangle())
        }.buttonStyle(.plain).buttonRepeatBehavior(.enabled)
            .disabled(delta < 0 ? studio.meter.bpm <= 20 : studio.meter.bpm >= 300)
            .accessibilityLabel(delta < 0 ? "BPM 5 낮추기" : "BPM 5 높이기")
    }
}

private struct TapTempoPad: View {
    @ObservedObject var studio: Studio
    let height: CGFloat
    let close: () -> Void
    @Environment(\.colorScheme) private var scheme
    @State private var feedback = ""
    @State private var pressedAt: Double?
    @FocusState private var focused: Bool
    @AccessibilityFocusState private var voiceOver: Bool

    var body: some View {
        HStack(spacing: 0) {
            if studio.playing != nil {
                Button { studio.stop() } label: {
                    Image(systemName: "stop.fill").font(.system(size: 18))
                        .frame(width: 48, height: height).contentShape(Rectangle())
                }.buttonStyle(.plain).foregroundStyle(scheme.gold).accessibilityLabel("메트로놈 정지")
            }
            Button {
                studio.tap(at: pressedAt ?? mediaTime())
            } label: {
                Text(feedback.isEmpty ? "탭" : feedback)
                    .font(.title3.weight(.semibold).monospacedDigit())
                    .lineLimit(1).minimumScaleFactor(0.5)
                    .padding(.leading, studio.playing == nil ? 48 : 0)
                    .frame(maxWidth: .infinity).frame(height: height).contentShape(Rectangle())
            }
            .buttonStyle(TapPadStyle(pressedAt: $pressedAt))
            .focused($focused).accessibilityFocused($voiceOver)
            .accessibilityLabel("박자에 맞춰 탭").accessibilityValue(feedback)
            .accessibilityHint("원하는 속도로 두 번 이상 탭하세요.")
            .task(id: studio.tapTempo.lastTap) {
                let count = studio.tapTempo.count
                guard count > 0 else { feedback = ""; return }
                feedback = count == 1 ? "다시 탭" : "\(count)회"
                do {
                    try await Task.sleep(for: .seconds(2))
                    if !Task.isCancelled { feedback = "" }
                } catch { /* The next tap or closing the pad cancels this feedback. */ }
            }
            Button(action: close) {
                Image(systemName: "xmark").font(.system(size: 17, weight: .medium))
                    .frame(width: 48, height: height).contentShape(Rectangle())
            }.buttonStyle(.plain).foregroundStyle(.secondary)
                .accessibilityLabel("탭 템포 닫기").keyboardShortcut(.cancelAction)
        }
        .background(pressedAt == nil ? scheme.panel : scheme.gold.opacity(0.16))
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .overlay {
            RoundedRectangle(cornerRadius: 16).strokeBorder(pressedAt == nil ? Color.line : scheme.gold)
                .allowsHitTesting(false)
        }
        .padding(.horizontal, 8)
        .accessibilityAction(.escape, close)
        .onAppear { focused = true; voiceOver = true }
    }
}

// Measure from touch-down while keeping Button's cancellation and keyboard behavior.
private struct TapPadStyle: ButtonStyle {
    @Binding var pressedAt: Double?

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .onChange(of: configuration.isPressed) { _, pressed in
                pressedAt = pressed ? mediaTime() : nil
            }
    }
}

struct PlayButton: View {
    @ObservedObject var studio: Studio
    var body: some View {
        let active = studio.playing != nil || studio.preparing
        Button { studio.toggle() } label: {
            Label(studio.locked ? "합주로 이동" : active ? "정지" : "재생",
                  systemImage: studio.locked ? "person.2" : active ? "stop.fill" : "play.fill")
                .font(.title3.weight(.semibold)).frame(maxWidth: .infinity, minHeight: 58)
        }.buttonStyle(ActionStyle(primary: true))
    }
}

struct BeatStrip: View {
    @ObservedObject var studio: Studio
    @Environment(\.accessibilityReduceMotion) private var reduce
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        TimelineView(.animation(minimumInterval: reduce ? 0.1 : 1 / 60, paused: studio.playing == nil)) { _ in
            let run = studio.playing
            let position = run?.plan.location(run?.elapsed ?? 0)
            let isLive = (run?.elapsed ?? -1) >= 0
            let count = position?.pulse.count ?? studio.meter.beats
            let index = position?.pulse.index ?? 0
            let progress = (Double(index) + (reduce ? 0 : position?.fraction ?? 0)) / Double(max(1, count))
            VStack(spacing: 16) {
                HStack {
                    Text(position?.pulse.kind == 4 ? "예비박" : isLive ? "\(position?.bar ?? 1) 마디" : run == nil ? "자유 연습" : "시작 대기")
                    Spacer()
                    if let position, run?.plan.repeats == false {
                        Text("\(Int(position.pulse.bpm.rounded())) BPM").monospacedDigit()
                        Spacer()
                    }
                    Text("\(index + 1) / \(count) 박").monospacedDigit()
                }.font(.subheadline.weight(.medium)).foregroundStyle(.secondary)
                if count <= 16 {
                    HStack(spacing: 6) {
                        ForEach(0..<count, id: \.self) { i in
                            let accent = run?.plan.repeats == false ? (i == 0 ? 2 : 1)
                                : studio.meter.accents.indices.contains(i) ? studio.meter.accents[i] : 1
                            let lit = isLive && i == index
                            let ink = accent == 2 || lit ? scheme.gold : Color.secondary
                            Circle().fill(lit ? ink : ink.opacity(accent == 0 ? 0 : 0.13))
                                .overlay { Circle().strokeBorder(ink.opacity(accent == 0 ? 0.3 : 0.68), lineWidth: 1.6) }
                                .overlay {
                                    if count <= 8 {
                                        Text(accent == 0 ? "–" : "\(i + 1)").font(.headline.monospacedDigit())
                                            .foregroundStyle(lit ? scheme.canvas : ink)
                                    }
                                }.aspectRatio(1, contentMode: .fit).frame(maxWidth: .infinity, maxHeight: 55)
                        }
                    }.frame(maxWidth: 475, minHeight: 44)
                }
                GeometryReader { geo in
                    Capsule().fill(Color.soft).overlay(alignment: .leading) {
                        Capsule().fill(scheme.gold).frame(width: isLive ? geo.size.width * progress : 0)
                    }
                }.frame(height: 4)
            }.padding(.horizontal, 4)
        }
    }
}

struct MeterEditor: View {
    @Binding var meter: Meter
    var free = true
    @Environment(\.colorScheme) private var scheme
    private let units = [2,4,8,16]
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Counter(label: "한 마디", value: $meter.beats, bounds: 1...16, suffix: "박")
            Caption("기준 음표")
            Choice(names: ["2분", "4분", "8분", "16분"],
                   index: Binding(get: { units.firstIndex(of: meter.denominator) ?? 1 },
                                  set: { meter.denominator = units[$0] }))
            Caption("세분 박")
            Choice(names: ["기본", "2분할", "3분할", "4분할"],
                   index: Binding(get: { meter.division - 1 }, set: { meter.division = $0 + 1 }))
            if free {
                Caption("예비박")
                Choice(names: ["없음", "1마디", "2마디"], index: $meter.countIn)
            }
            Caption("박별 강세")
            LazyVGrid(columns: [GridItem(.adaptive(minimum: 48, maximum: 74), spacing: 6)], alignment: .leading) {
                ForEach(meter.accents.indices, id: \.self) { i in
                    let accent = meter.accents[i]
                    Button { meter.accents[i] = (accent + 2) % 3 } label: {
                        VStack(spacing: 4) {
                            Image(systemName: ["speaker.slash", "circle.fill", "chevron.up.2"][accent]).font(.caption)
                            Text("\(i + 1)").monospacedDigit()
                        }.frame(maxWidth: .infinity, minHeight: 50)
                            .foregroundStyle(accent == 2 ? scheme.gold : .primary)
                            .background(accent == 2 ? scheme.gold.opacity(0.15) : .soft, in: RoundedRectangle(cornerRadius: 10))
                    }.buttonStyle(.plain).accessibilityLabel("\(i + 1)박 \(["무음", "보통", "강하게"][accent])")
                }
            }
            Text("눌러서 강하게 · 보통 · 무음 전환").font(.caption).foregroundStyle(.secondary)
        }
    }
}
