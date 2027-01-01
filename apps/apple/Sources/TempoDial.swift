import SwiftUI

// The normal dial ends at 200. Turning through the remaining gap adds 100 BPM.
// Use the same continuous coordinates for the thumb and for relative gestures.
enum TempoDialScale {
    static let minimum = 20
    static let guideStart = 150
    static let mainMaximum = 200
    static let maximum = 300
    static let start = 140.0
    static let mainSweep = 260.0
    static let mainEnd = start + mainSweep
    static let end = start + 360

    // Positions are fractions of the 200...300 arc, independent of the dial size.
    struct Guide {
        let reach: Double
        // Keep the unfilled track subdued until the thumb approaches 200.
        var opacity: Double { reach * reach }
        // The feather narrows as the guide approaches the join at 300.
        var fadeStart: Double { max(0, 2 * reach - 1) }

        init(bpm: Double) {
            let fraction = (bpm - Double(guideStart)) / Double(mainMaximum - guideStart)
            reach = min(1, max(0, fraction))
        }
    }

    static func extensionProgress(for bpm: Double) -> Double {
        min(1, max(0, (bpm - Double(mainMaximum)) / Double(maximum - mainMaximum)))
    }

    static func angle(for bpm: Double) -> Double {
        if bpm <= Double(mainMaximum) {
            return start + (bpm - Double(minimum)) * mainSweep / Double(mainMaximum - minimum)
        }
        return mainEnd + extensionProgress(for: bpm) * (end - mainEnd)
    }

    static func tempo(at angle: Double) -> Double {
        let degrees = min(end, max(start, angle))
        if degrees <= mainEnd {
            return Double(minimum) + (degrees - start) * Double(mainMaximum - minimum) / mainSweep
        }
        return Double(mainMaximum) + (degrees - mainEnd) * Double(maximum - mainMaximum) / (end - mainEnd)
    }
}

// A drag starting on the ticks turns the dial. Across the number, retain the
// original fine adjustment of one BPM per two points, right or up.
struct TempoDrag {
    private let center: CGPoint
    private let rotary: Bool
    private var previous: CGPoint
    private var value: Double

    init(bpm: Int, start: CGPoint, center: CGPoint, diameter: CGFloat) {
        self.center = center
        previous = start
        value = Double(bpm)
        let distance = hypot(start.x - center.x, start.y - center.y)
        rotary = distance >= diameter * 0.34 && distance <= diameter * 0.55
    }

    mutating func move(to point: CGPoint) -> Int {
        if rotary {
            let a = atan2(previous.y - center.y, previous.x - center.x)
            let b = atan2(point.y - center.y, point.x - center.x)
            // The angle crosses ±π on the left of the dial.
            let delta = atan2(sin(b - a), cos(b - a)) * 180 / .pi
            value = TempoDialScale.tempo(at: TempoDialScale.angle(for: value) + delta)
        } else {
            let delta = ((point.x - previous.x) - (point.y - previous.y)) / 2
            value = min(Double(TempoDialScale.maximum), max(Double(TempoDialScale.minimum), value + delta))
        }
        previous = point
        return Int(value.rounded())
    }
}

struct TempoDial: View {
    @ObservedObject var studio: Studio
    let bpm: Int
    let signature: String
    @Binding var open: Bool
    let compact: CGFloat
    let expansion: CGFloat
    let diameter: CGFloat
    let settings: () -> Void
    @Environment(\.colorScheme) private var scheme
    @GestureState private var dragging = false
    @State private var adjustment: TempoDrag?
    @State private var deadline: ContinuousClock.Instant?

    // Keep the two 48-point controls inside the bottom arc in a short window.
    private var tightness: CGFloat { min(1, max(0, (280 - diameter) / 110)) }

    var body: some View {
        GeometryReader { geo in
            let regular = min(geo.size.width * 0.16, 74, geo.size.height * 0.63)
            let collapsed = regular + (min(34, regular) - regular) * compact
            let expanded = diameter * (0.27 - 0.03 * tightness)
            let size = collapsed + (expanded - collapsed) * expansion
            let labelGap: CGFloat = 7 - 2 * compact
            let signatureWidth: CGFloat = 56
            let fade = 2 * Double(expansion) - 1
            let showSignature = expansion < 0.5
            let canOpenSettings = studio.canEditTempo || (!studio.locked && studio.playing == nil && !studio.preparing)
            ZStack {
                if expansion > 0 {
                    ring
                        .frame(width: diameter, height: diameter)
                        .scaleEffect(0.4 + 0.6 * expansion)
                        .opacity(max(0, fade))
                        .allowsHitTesting(open)
                        .accessibilityHidden(!open)
                }
                HStack(alignment: .lastTextBaseline, spacing: labelGap) {
                    let number = Text("\(bpm)").font(.system(size: size, weight: .medium, design: .rounded))
                        .monospacedDigit().fixedSize()
                        .frame(minWidth: 48, minHeight: 48).contentShape(Rectangle())
                    if studio.canEditTempo {
                        Button { open.toggle() } label: { number }
                            .buttonStyle(.plain)
                            .overlay {
                                if expansion > 0.5 {
                                    Text("BPM").font(.system(size: min(14, max(9, diameter * 0.04)), weight: .medium))
                                        .foregroundStyle(.secondary).opacity(0.68 * fade)
                                        .offset(y: -size * 0.58)
                                        .allowsHitTesting(false).accessibilityHidden(true)
                                }
                            }
                            .accessibilityLabel("템포").accessibilityValue("\(bpm) BPM")
                            .accessibilityHint(open ? "200을 지나 계속 돌리면 300까지 조절할 수 있습니다. 눌러서 닫기" : "눌러서 다이얼 열기")
                            .accessibilityAdjustableAction { direction in change(direction == .increment ? 1 : -1) }
                    } else if canOpenSettings {
                        Button(action: settings) { number }.buttonStyle(.plain)
                            .accessibilityLabel("\(bpm) BPM, 구간별 설정")
                    } else {
                        number.accessibilityLabel("\(bpm) BPM")
                    }
                    if showSignature {
                        let meter = Text(signature).font(.system(size: 17 - compact * 3, weight: .medium))
                            .monospacedDigit().fixedSize()
                            .padding(.top, 14 * compact)
                            .frame(width: signatureWidth, height: 48, alignment: .leading)
                            .contentShape(Rectangle()).foregroundStyle(.secondary)
                            .opacity(-fade)
                        if canOpenSettings {
                            Button(action: settings) { meter }.buttonStyle(.plain)
                                .accessibilityLabel("\(signature)박자, 박자 설정")
                        } else {
                            meter.accessibilityLabel("\(signature)박자")
                        }
                    }
                }
                // Balance the signature so the number stays centered at every tempo.
                .padding(.leading, showSignature ? signatureWidth + labelGap : 0)
                .offset(y: -diameter * 0.16 * tightness * expansion)
            }
            .frame(width: geo.size.width, height: geo.size.height)
            .contentShape(Rectangle())
            .highPriorityGesture(drag(in: geo.size), including: open ? .all : .subviews)
            #if os(macOS)
            .overlay {
                if open {
                    TempoWheel(change: change)
                        .frame(width: diameter, height: diameter)
                        .accessibilityHidden(true)
                }
            }
            #endif
        }
        .onChange(of: open) { _, _ in refreshDeadline() }
        .onChange(of: dragging) { _, pressed in
            if !pressed { adjustment = nil }
            refreshDeadline()
        }
        .onChange(of: bpm) { _, _ in if open && !dragging { refreshDeadline() } }
        .task(id: deadline) {
            guard let deadline else { return }
            do {
                try await Task.sleep(until: deadline, clock: .continuous)
                if !Task.isCancelled && !dragging && self.deadline == deadline { open = false }
            } catch { /* A new interaction or leaving the screen cancels the idle timeout. */ }
        }
    }

    private func refreshDeadline() {
        deadline = open && !dragging ? .now.advanced(by: .seconds(3)) : nil
    }

    private func change(_ step: Int) {
        guard studio.canEditTempo else { return }
        studio.updateMeter { $0.bpm = min(TempoDialScale.maximum, max(TempoDialScale.minimum, $0.bpm + step)) }
        refreshDeadline()
    }

    private func drag(in size: CGSize) -> some Gesture {
        DragGesture(minimumDistance: 4)
            .updating($dragging) { _, pressed, _ in pressed = true }
            .onChanged { value in
                guard open && studio.canEditTempo else { return }
                let center = CGPoint(x: size.width / 2, y: size.height / 2)
                var motion = adjustment ?? TempoDrag(bpm: bpm, start: value.startLocation,
                                                     center: center, diameter: diameter)
                let next = motion.move(to: value.location)
                adjustment = motion
                if next != bpm { studio.updateMeter { $0.bpm = next } }
            }
    }

    private var ring: some View {
        let gold = scheme.gold
        let angle = TempoDialScale.angle(for: Double(bpm))
        let guide = TempoDialScale.Guide(bpm: Double(bpm))
        let progress = TempoDialScale.extensionProgress(for: Double(bpm))
        return Canvas { context, size in
            let center = CGPoint(x: size.width / 2, y: size.height / 2)
            let radius = size.width * 0.46
            let line = StrokeStyle(lineWidth: 6, lineCap: .round)
            func arc(_ from: Double, _ to: Double) -> Path {
                var path = Path()
                path.addArc(center: center, radius: radius, startAngle: .degrees(from),
                            endAngle: .degrees(to), clockwise: false)
                return path
            }
            func point(_ degrees: Double, _ r: CGFloat) -> CGPoint {
                let a = degrees * .pi / 180
                return CGPoint(x: center.x + CGFloat(cos(a)) * r, y: center.y + CGFloat(sin(a)) * r)
            }
            let end = TempoDialScale.mainEnd
            let thumb = point(angle, radius)
            let sweep = TempoDialScale.end - end
            func shade(_ stops: [Gradient.Stop]) -> GraphicsContext.Shading {
                .conicGradient(Gradient(stops: stops), center: center, angle: .degrees(end))
            }
            func stop(_ position: Double, _ color: Color) -> Gradient.Stop {
                .init(color: color, location: position * sweep / 360)
            }
            // The first orange stop stays near 200 so the filled arc deepens as it grows.
            // Return to gold past the 300/20 seam when the thumb closes the circle.
            let ink = shade([stop(0, gold),
                             stop(0.12, scheme.tempoOrange(progress * 0.45)),
                             stop(max(0.3, progress), scheme.tempoOrange(progress)),
                             stop(max(1, progress + 0.2), gold),
                             .init(color: gold, location: 1)])
            func tick(_ value: Int) -> Path {
                let degrees = TempoDialScale.angle(for: Double(value))
                var path = Path()
                path.move(to: point(degrees, radius * 0.92))
                path.addLine(to: point(degrees, radius * (value.isMultiple(of: 20) ? 0.84 : 0.89)))
                return path
            }
            if guide.reach == 0 {
                context.stroke(arc(TempoDialScale.start, end), with: .color(Color.soft), style: line)
            } else if guide.reach > progress {
                // One unfilled arc crosses 200. Only the thumb separates it from the selected tempo.
                let track = arc(angle, end + guide.reach * sweep)
                let width = line.lineWidth + (2 - line.lineWidth) * CGFloat(guide.reach)
                context.drawLayer { layer in
                    if guide.reach < 1 {
                        layer.stroke(track, with: .color(Color.soft), lineWidth: width)
                    }
                    layer.opacity = guide.opacity
                    layer.stroke(track, with: ink, lineWidth: width)
                    layer.opacity = 1
                    for value in stride(from: TempoDialScale.mainMaximum + 5, to: TempoDialScale.maximum, by: 5)
                        where value > bpm {
                        layer.stroke(tick(value), with: .color(.secondary.opacity(0.45)),
                                     lineWidth: value.isMultiple(of: 20) ? 2 : 1)
                    }
                    if guide.reach < 1 {
                        // Start the mask at 20 so the fade has no wraparound seam at 200.
                        let fade = (TempoDialScale.mainSweep + guide.fadeStart * sweep) / 360
                        let limit = (TempoDialScale.mainSweep + guide.reach * sweep) / 360
                        let mask = Gradient(stops: [.init(color: .white, location: 0),
                                                    .init(color: .white, location: fade),
                                                    .init(color: .clear, location: limit),
                                                    .init(color: .clear, location: 1)])
                        layer.blendMode = .destinationIn
                        layer.fill(Path(CGRect(origin: .zero, size: size)),
                                   with: .conicGradient(mask, center: center, angle: .degrees(TempoDialScale.start)))
                    }
                }
            }
            context.stroke(arc(TempoDialScale.start, min(end, angle)), with: ink, style: line)
            if angle > end { context.stroke(arc(end, angle), with: ink, style: line) }
            // 300 and 20 share one position, so draw that tick only once.
            for value in stride(from: TempoDialScale.minimum, to: TempoDialScale.maximum, by: 5)
                where value <= max(bpm, TempoDialScale.mainMaximum) {
                context.stroke(tick(value), with: value <= bpm ? ink : .color(.secondary.opacity(0.45)),
                               lineWidth: value.isMultiple(of: 20) ? 2 : 1)
            }
            context.fill(Path(ellipseIn: CGRect(x: thumb.x - 8, y: thumb.y - 8, width: 16, height: 16)),
                         with: ink)
        }
        .accessibilityHidden(true)
        .overlay {
            HStack(spacing: max(2, diameter * 0.19 * (1 - tightness))) {
                GlyphButton("템포 낮추기", "minus") { change(-1) }
                    .buttonRepeatBehavior(.enabled).disabled(bpm == TempoDialScale.minimum)
                GlyphButton("템포 높이기", "plus") { change(1) }
                    .buttonRepeatBehavior(.enabled).disabled(bpm == TempoDialScale.maximum)
            }
            .offset(y: diameter * (0.22 - 0.07 * tightness))
        }
    }
}

#if os(macOS)
// Only the open dial accepts wheel input. Clicks and drags remain SwiftUI gestures.
private struct TempoWheel: NSViewRepresentable {
    let change: (Int) -> Void

    func makeNSView(context: Context) -> WheelView { WheelView() }
    func updateNSView(_ view: WheelView, context: Context) { view.change = change }

    final class WheelView: NSView {
        var change: ((Int) -> Void)?
        private var remainder: CGFloat = 0

        override func hitTest(_ point: NSPoint) -> NSView? {
            NSApp.currentEvent?.type == .scrollWheel ? super.hitTest(point) : nil
        }

        override func scrollWheel(with event: NSEvent) {
            // Never coast past the tempo selected when the fingers lift.
            guard event.momentumPhase.isEmpty else { return }
            if event.phase.contains(.began) { remainder = 0 }
            remainder += event.scrollingDeltaY / (event.hasPreciseScrollingDeltas ? 3 : 1)
            let steps = Int(remainder)
            remainder -= CGFloat(steps)
            if steps != 0 { change?(steps) }
        }
    }
}
#endif
