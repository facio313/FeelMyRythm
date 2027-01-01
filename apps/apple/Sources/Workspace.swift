import SwiftUI

struct Workspace: View {
    @ObservedObject var studio: Studio
    @Environment(\.scenePhase) private var scene
    @Environment(\.colorScheme) private var scheme
    @State private var extra = false
    @State private var collapsed = false
    @StateObject private var ensemble = Ensemble()
    @StateObject private var session = AppleSession()
    @StateObject private var room = ServerRoom()
    @State private var online = false
    private let shortcuts: [Space] = [.click, .songs, .scores, .diary]

    var body: some View {
        GeometryReader { geo in
            let rail = geo.size.width >= 760 && geo.size.height >= 465
            let metronome = studio.space == .click
            HStack(spacing: 0) {
                if !metronome && rail && !collapsed {
                    sidebar
                    Divider()
                }
                VStack(spacing: 0) {
                    if !metronome { header(rail: rail) }
                    screen.frame(maxWidth: .infinity, maxHeight: .infinity)
                    if studio.playing != nil && studio.space != .click && studio.space != .band {
                        MiniPlayer(studio: studio)
                    }
                    if !metronome && !rail { phoneBar }
                }
            }
            .background(scheme.canvas.ignoresSafeArea())
        }
        .tint(scheme.gold)
        .preferredColorScheme(studio.mode)
        .environmentObject(ensemble)
        .onAppear {
            ensemble.studio = studio
            room.studio = studio
            room.session = session
            room.nearby = ensemble
        }
        .onChange(of: room.active) { _, active in if active { online = true } }
        .onChange(of: session.generation) { _, _ in studio.sharedWritePending = false }
        .onChange(of: session.notice) { _, value in
            if let value { studio.message = value; session.notice = nil }
        }
        .sheet(isPresented: Binding(get: { session.browser != nil }, set: { if !$0 { session.cancelLogin() } })) {
            if let browser = session.browser { LoginWindow(portal: browser, session: session) }
        }
        .onChange(of: studio.space) { old, _ in
            if old == .tuner { studio.tuner.stop() }
        }
        .onChange(of: scene) { _, phase in
            if phase == .background {
                studio.tuner.stop()
                studio.pauseNotes()
            }
        }
        .onDisappear { room.leave(); ensemble.leave(); studio.tuner.stop(); studio.stop() }
        .alert("FeelMyRythm", isPresented: Binding(get: { studio.message != nil },
                                                 set: { if !$0 { studio.message = nil } })) {
            Button("확인", role: .cancel) { studio.message = nil }
        } message: { Text(studio.message ?? "") }
        .sheet(isPresented: $extra) {
            ScrollView {
                VStack(spacing: 12) {
                    ForEach(Space.allCases.filter { !shortcuts.contains($0) }) { item in
                        Button { studio.space = item; extra = false } label: {
                            Label(item.rawValue, systemImage: item.symbol).frame(maxWidth: .infinity, alignment: .leading)
                        }.buttonStyle(ActionStyle(primary: item == studio.space))
                    }
                    Button("닫기") { extra = false }.buttonStyle(ActionStyle())
                }.padding(24)
            }.frame(minWidth: 260).presentationDetents([.medium, .large])
        }
    }

    @ViewBuilder var screen: some View {
        switch studio.space {
        case .click: MetronomeView(studio: studio)
        case .songs: SongsView(studio: studio)
        case .scores: ScoreView(studio: studio)
        case .cloud:
            if session.account != nil {
                CloudView(studio: studio, session: session, room: room, online: $online).id(session.generation)
            } else { AccountEntry(session: session) }
        case .band:
            VStack(spacing: 0) {
                if !room.active && ensemble.mode == .idle && !ensemble.preparing {
                    Choice(names: ["근거리", "온라인"], index: Binding(
                        get: { online ? 1 : 0 }, set: { online = $0 == 1 }
                    )).frame(maxWidth: 400).padding(.horizontal, 16)
                }
                if room.active || online {
                    if session.account != nil {
                        ServerRoomView(studio: studio, room: room).id(session.generation)
                    } else { AccountEntry(session: session) }
                } else { BandView(studio: studio) }
            }
        case .diary: DiaryView(studio: studio)
        case .tuner: TuningView(studio: studio, tuner: studio.tuner)
        case .settings: SettingsView(studio: studio)
        }
    }

    var sidebar: some View {
        VStack(alignment: .leading, spacing: 16) {
            HStack(spacing: 10) {
                BrandMark()
                Text("FeelMyRythm").font(.system(size: 19, weight: .bold, design: .rounded)).tracking(-0.5)
            }.padding(.leading, 6).padding(.top, 14)
            ScrollView {
                VStack(alignment: .leading, spacing: 3) {
                    Caption("연습").padding(.leading, 12).padding(.vertical, 9)
                    ForEach([Space.click, .songs, .scores, .cloud, .band]) { item in row(item) }
                    Caption("도구").padding(.leading, 12).padding(.top, 22).padding(.bottom, 9)
                    ForEach([Space.diary, .tuner]) { item in row(item) }
                }
            }
            if let piece = studio.piece {
                Button { studio.space = .songs } label: {
                    VStack(alignment: .leading, spacing: 8) {
                        Caption("선택한 곡", "music.note")
                        Text(piece.title).lineLimit(2).fontWeight(.medium)
                    }.frame(maxWidth: .infinity, alignment: .leading).padding(12)
                        .background(Color.soft, in: RoundedRectangle(cornerRadius: 12))
                }.buttonStyle(.plain)
            }
            Divider()
            row(.settings)
        }.padding(14).frame(width: 224).background(scheme.panel.ignoresSafeArea())
    }

    func row(_ item: Space) -> some View {
        let chosen = studio.space == item
        return Button { studio.space = item } label: {
            HStack(spacing: 12) {
                Image(systemName: item.symbol).frame(width: 23)
                Text(item.rawValue)
                Spacer()
                if item == .songs && !studio.library.pieces.isEmpty {
                    Text("\(studio.library.pieces.count)").font(.caption).foregroundStyle(.secondary)
                }
                if item == .band && studio.locked { Circle().fill(.green).frame(width: 7) }
            }.font(.system(size: 16, weight: chosen ? .semibold : .regular))
                .foregroundStyle(chosen ? scheme.gold : .primary)
                .padding(.horizontal, 12).frame(minHeight: 48)
                .background(chosen ? scheme.gold.opacity(0.13) : .clear, in: RoundedRectangle(cornerRadius: 12))
                .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
    }

    func header(rail: Bool) -> some View {
        HStack(spacing: 12) {
            if rail {
                Button { collapsed.toggle() } label: {
                    Image(systemName: "sidebar.left").font(.title3).frame(width: 44, height: 48)
                }.buttonStyle(.plain).foregroundStyle(.secondary).accessibilityLabel("사이드바 전환")
            }
            Text(studio.space.rawValue).font(.title2.bold()).lineLimit(1)
            Spacer()
            if studio.locked && studio.space != .band {
                Button("합주 중") { studio.space = .band }.buttonStyle(ActionStyle())
            }
            Button { studio.save { $0.theme = scheme == .dark ? 2 : 1 } } label: {
                Image(systemName: scheme == .dark ? "sun.max" : "moon")
                    .font(.system(size: 19)).frame(width: 48, height: 48).contentShape(Circle())
            }.buttonStyle(.plain).accessibilityLabel(scheme == .dark ? "라이트 모드" : "다크 모드")
        }.padding(.horizontal, rail ? 20 : 16).padding(.vertical, rail ? 10 : 2)
    }

    var phoneBar: some View {
        VStack(spacing: 0) {
            Divider()
            HStack(spacing: 0) {
                ForEach(shortcuts) { item in
                    tab(item.rawValue, item.symbol, studio.space == item) { studio.space = item }
                }
                tab("더보기", "ellipsis", !shortcuts.contains(studio.space)) { extra = true }
            }.padding(.top, 4)
        }.background(.regularMaterial)
    }

    func tab(_ name: String, _ symbol: String, _ chosen: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 5) {
                Image(systemName: symbol).font(.system(size: 18))
                Text(name).font(.caption2).lineLimit(1).minimumScaleFactor(0.7)
            }.frame(maxWidth: .infinity, minHeight: 52).foregroundStyle(chosen ? scheme.gold : .secondary)
                .contentShape(Rectangle())
        }.buttonStyle(.plain).accessibilityAddTraits(chosen ? .isSelected : [])
    }
}

struct MiniPlayer: View {
    @ObservedObject var studio: Studio
    var body: some View {
        if let run = studio.playing {
            HStack {
                Image(systemName: "waveform").foregroundStyle(.tint)
                Text(run.title).lineLimit(1)
                Spacer()
                TimelineView(.animation(minimumInterval: 0.06)) { _ in
                    let position = run.plan.location(run.elapsed)
                    Text(position.pulse.kind == 4 ? "예비박" : "\(position.bar)마디 · \(position.pulse.index + 1)박")
                        .monospacedDigit()
                }
                GlyphButton(studio.locked ? "합주로 이동" : "정지", studio.locked ? "person.2" : "stop.fill") {
                    studio.toggle()
                }
            }.padding(.horizontal, 16).padding(.vertical, 5).background(.ultraThickMaterial)
        }
    }
}
