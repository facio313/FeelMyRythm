import SwiftUI

struct MetronomeView: View {
    @ObservedObject var studio: Studio
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.colorScheme) private var scheme
    @State private var controls = false
    @State private var naming = false
    @State private var presetName = ""

    var settings: some View {
        VStack(alignment: .leading, spacing: 17) {
            HStack {
                Text("박자 설정").font(.headline)
                Spacer()
                GlyphButton("현재 설정 저장", "bookmark") { presetName = ""; naming = true }
            }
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
                            controls = false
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

    var body: some View {
        GeometryReader { geo in
            let wide = geo.size.width >= 775 && geo.size.height >= 506 && !typeSize.isAccessibilitySize
            let small = geo.size.height < 565
            let margin: CGFloat = wide ? 24 : 16
            HStack(alignment: .top, spacing: 18) {
                VStack(spacing: 12) {
                    ScrollView {
                        VStack(spacing: small ? 8 : 18) {
                            if !wide {
                                Button { controls = true } label: {
                                    HStack {
                                        Image(systemName: "slider.horizontal.3")
                                        Text("\(studio.meter.signature) 박자")
                                        Divider().frame(height: 15)
                                        Text(studio.meter.division == 1 ? "기본 박" : "\(studio.meter.division)분할")
                                        Spacer()
                                        Image(systemName: "chevron.down").font(.caption)
                                    }.frame(maxWidth: .infinity)
                                }.buttonStyle(ActionStyle())
                            }
                            if studio.locked || studio.playing?.plan.repeats == false {
                                Text(studio.locked ? "합주 화면에서 재생을 제어하세요." : "곡 재생을 멈추면 자유 연습을 시작할 수 있습니다.")
                                    .font(.callout).foregroundStyle(.secondary)
                            }
                            Spacer(minLength: 0)
                            BeatStrip(studio: studio)
                            TempoDial(studio: studio)
                                .frame(maxWidth: .infinity)
                                .frame(height: min(380, max(small ? 182 : 240, geo.size.height * 0.48)))
                                .disabled(studio.locked)
                            Spacer(minLength: 0)
                        }.frame(minHeight: max(0, geo.size.height - (wide ? 134 : 110)))
                    }.scrollBounceBehavior(.basedOnSize)
                    HStack(spacing: 12) {
                        Button { studio.tap() } label: {
                            Label("탭", systemImage: "hand.tap").frame(minWidth: 54, minHeight: 58)
                        }.buttonStyle(ActionStyle()).disabled(studio.locked).accessibilityLabel("탭 템포")
                        PlayButton(studio: studio)
                    }
                }.padding(.horizontal, wide ? 22 : 0)
                    .padding(.vertical, wide ? 18 : 4)
                    .background(wide ? scheme.panel : .clear, in: RoundedRectangle(cornerRadius: 21))
                    .overlay { if wide { RoundedRectangle(cornerRadius: 21).strokeBorder(Color.line) } }
                if wide {
                    ScrollView { Surface { settings } }.frame(width: min(370, geo.size.width * 0.375))
                        .scrollBounceBehavior(.basedOnSize)
                }
            }.padding(.horizontal, margin).padding(.bottom, wide ? 22 : 10)
        }
        .sheet(isPresented: $controls) {
            VStack {
                HStack { Spacer(); Button("완료") { controls = false }.buttonStyle(ActionStyle()) }
                ScrollView { settings }
            }.padding(20).frame(minWidth: 300, minHeight: 340).presentationDetents([.large])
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

struct TempoDial: View {
    @ObservedObject var studio: Studio
    @Environment(\.colorScheme) private var scheme
    @State private var initial: Int?
    var body: some View {
        GeometryReader { geo in
            let d = min(geo.size.height * 1.09, geo.size.width)
            let proportion = Double(studio.meter.bpm - 20) / 280
            let gold = scheme.gold
            ZStack {
                Canvas { context, size in
                    let center = CGPoint(x: size.width / 2, y: size.height * 0.56)
                    let radius = d * 0.466
                    var arc = Path()
                    arc.addArc(center: center, radius: radius, startAngle: .degrees(140),
                               endAngle: .degrees(400), clockwise: false)
                    context.stroke(arc, with: .color(Color.soft), style: .init(lineWidth: 6, lineCap: .round))
                    context.stroke(arc.trimmedPath(from: 0, to: proportion), with: .color(gold),
                                   style: .init(lineWidth: 6, lineCap: .round))
                    for i in 0...56 {
                        let angle = (140 + 260 * Double(i) / 56) * Double.pi / 180
                        func point(_ r: Double) -> CGPoint {
                            CGPoint(x: center.x + cos(angle) * r, y: center.y + sin(angle) * r)
                        }
                        var tick = Path()
                        tick.move(to: point(radius - 12))
                        tick.addLine(to: point(radius - (i % 4 == 0 ? 24 : 17)))
                        context.stroke(tick, with: .color(Double(i) / 56 <= proportion ? gold : .secondary.opacity(0.45)),
                                       lineWidth: i % 4 == 0 ? 2 : 1)
                    }
                    let a = (140 + 260 * proportion) * Double.pi / 180
                    let x = center.x + radius * cos(a), y = center.y + radius * sin(a)
                    context.fill(Path(ellipseIn: CGRect(x: x - 8, y: y - 8, width: 16, height: 16)), with: .color(gold))
                }
                VStack(spacing: 0) {
                    Text("\(studio.meter.bpm)").font(.system(size: d * 0.29, weight: .medium, design: .rounded))
                        .monospacedDigit().tracking(-2)
                    Text("BPM").font(.system(size: max(12, d * 0.047), weight: .semibold)).tracking(3)
                        .foregroundStyle(gold)
                }.offset(y: -d * 0.01)
            }.frame(width: geo.size.width, height: geo.size.height)
            .contentShape(Rectangle())
            .gesture(DragGesture(minimumDistance: 4).onChanged { change in
                if initial == nil { initial = studio.meter.bpm }
                let delta = change.translation.width - change.translation.height
                let value = (initial ?? 100) + Int((delta / 2).rounded())
                studio.updateMeter { $0.bpm = min(300, max(20, value)) }
            }.onEnded { _ in initial = nil })
            .accessibilityElement(children: .ignore).accessibilityLabel("템포")
            .accessibilityValue("\(studio.meter.bpm) BPM")
            .accessibilityAdjustableAction { step in studio.updateMeter { $0.bpm += step == .increment ? 1 : -1 } }
            .overlay(alignment: .bottom) {
                HStack(spacing: max(26, d * 0.25)) {
                    GlyphButton("템포 낮추기", "minus") { studio.updateMeter { $0.bpm -= 1 } }
                        .buttonRepeatBehavior(.enabled).disabled(studio.meter.bpm == 20)
                    GlyphButton("템포 높이기", "plus") { studio.updateMeter { $0.bpm += 1 } }
                        .buttonRepeatBehavior(.enabled).disabled(studio.meter.bpm == 300)
                }
            }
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
