import SwiftUI

// Sample the output clock once for the number, the lights and the whole-screen sweep.
// PlayPlan.location skips subdivisions, so a faster click never restarts the main beat.
struct MetronomeReading {
    let caption: String
    let beat: Int?
    let count: Int
    let signature: String
    let bpm: Int
    let emphasized: Bool
    let progress: Double

    init(meter: Meter, run: Playing?, now: Double, ensemble: Bool) {
        // Keep the resting display during the local audio engine's short lead-in.
        // A scheduled entrance, in contrast, must never look like a cue to play.
        guard let run, now >= run.anchor || ensemble || !run.plan.repeats else {
            caption = "마디 1"
            beat = 1
            count = meter.beats
            signature = meter.signature
            bpm = meter.bpm
            emphasized = meter.accents.first == 2
            progress = 0
            return
        }
        let elapsed = now - run.anchor
        let position = run.plan.location(elapsed)
        let pulse = position.pulse
        let waiting = elapsed < 0
        let intro = pulse.kind == 4
        caption = waiting ? "시작 대기" : intro ? "예비박" : "마디 \(position.bar)"
        beat = waiting ? nil : pulse.index + 1
        count = pulse.count
        signature = pulse.signature
        bpm = Int(pulse.bpm.rounded())
        emphasized = pulse.kind == 2 || intro
        progress = waiting || intro ? 0 : position.fraction
    }
}

struct BeatDisplay: View {
    let frame: MetronomeReading
    let compact: CGFloat
    @Environment(\.colorScheme) private var scheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        GeometryReader { geo in
            let width = geo.size.width
            let height = geo.size.height
            let lightsHeight = min(98 - 26 * compact, height * 0.18)
            let numberHeight = height - lightsHeight
            // Reserve the widest number for the entire bar, including the change from 9 to 10.
            let digits = CGFloat(String(frame.count).count)
            let fontSize = max(1, min(numberHeight * (1.06 + 0.10 * compact), width * 1.34 / digits))
            VStack(spacing: 0) {
                Text(frame.beat.map(String.init) ?? "")
                    .contentTransition(.identity)
                    .font(.system(size: fontSize, weight: .semibold)).monospacedDigit()
                    .foregroundStyle(scheme == .dark ? Color(red: 0.96, green: 0.95, blue: 0.91) : .charcoal)
                    .fixedSize().frame(width: width, height: numberHeight)
                if lightsHeight >= 16 && frame.count <= 16 {
                    lights(width: width, height: lightsHeight)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(frame.beat.map { "\(frame.count)박 중 \($0)박" } ?? "시작 대기")
    }

    private func lights(width: CGFloat, height: CGFloat) -> some View {
        let n = CGFloat(frame.count)
        let diameter = max(1, min(height * 0.66, (width - 24) / (n + (n - 1) * 0.28)))
        return HStack(spacing: diameter * 0.28) {
            ForEach(1...frame.count, id: \.self) { beat in
                let current = frame.beat == beat
                let fill = frame.emphasized ? Color.brass : Color.primary
                Circle().fill(current ? fill : Color.soft)
                    .overlay {
                        if diameter >= 21 {
                            Text("\(beat)").font(.system(size: diameter * 0.32, weight: .semibold))
                                .monospacedDigit().foregroundStyle(current ? (frame.emphasized ? .charcoal : scheme.canvas) : .secondary)
                        }
                    }
                    .frame(width: diameter, height: diameter)
                    .scaleEffect(current && !reduceMotion ? 1.13 : 1)
            }
        }.frame(width: width, height: height)
    }
}
