import AVFoundation

/// No sound device or microphone. Compare both mixer channels to the sum of all
/// source buffers at their intended frames, independently of voice allocation.
@main
enum NativeClickRenderTest {
    private struct Batch: Decodable {
        struct Event: Decodable {
            let atTimeSec: Double
            let kind: String
        }
        let sampleRate: Double
        let endTimeSec: Double
        let clicks: [Event]
    }

    static func main() throws {
        if CommandLine.arguments.dropFirst() == ["--batch"] {
            let input = try JSONDecoder().decode(Batch.self, from: FileHandle.standardInput.readDataToEndOfFile())
            try check(rate: input.sampleRate, batch: input)
            return
        }
        for rate in [44_100.0, 48_000.0, 96_000.0] {
            try check(rate: rate)
        }
    }

    private static func check(rate: Double, batch: Batch? = nil) throws {
        precondition([44_100, 48_000, 96_000].contains(rate))
        let framesPerBlock: AVAudioFrameCount = 512
        let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)!
        let engine = AVAudioEngine()
        try engine.enableManualRenderingMode(.offline, format: format, maximumFrameCount: framesPerBlock)
        let renderer = try NativeClickRenderer(engine: engine, format: format, volume: 1)
        let block = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: framesPerBlock)!
        engine.prepare()
        defer { engine.stop() }

        let clicks: [NativeClickQueue.Click]
        let end: Double
        if let batch {
            end = batch.endTimeSec
            clicks = batch.clicks.map { .init(atTimeSec: $0.atTimeSec, kind: $0.kind) }
        } else {
            let lead = 0.100
            let beat = 60.0 / 400
            let main = lead + 4 * beat
            end = main + 8 * 4 * beat
            var rapid: [NativeClickQueue.Click] = []
            for i in 0..<4 {
                rapid.append(.init(atTimeSec: lead + Double(i) * beat, kind: "countIn"))
            }
            for i in 0..<128 {
                let kind = i % 16 == 0 ? "downbeat" : (i % 4 == 0 ? "beat" : "sub")
                rapid.append(.init(atTimeSec: main + Double(i) * beat / 4, kind: kind))
            }
            clicks = rapid
        }
        precondition(end > 0 && end <= 60)
        var queue = NativeClickQueue()
        queue.schedule(clicks, endTimeSec: end)

        let length = Int((end * rate).rounded())
        var reference = [Float](repeating: 0, count: length)
        var overlapCount = 0
        for click in clicks {
            let buffer = renderer.buffers[click.kind]!
            let start = Int((click.atTimeSec * rate).rounded())
            let samples = buffer.floatChannelData![0]
            for i in 0..<Int(buffer.frameLength) {
                if reference[start + i] != 0 && samples[i] != 0 { overlapCount += 1 }
                reference[start + i] += samples[i]
            }
        }
        if batch == nil { precondition(overlapCount > 0) }
        var rendered = Data()

        var frame = 0
        var count = 0
        var nextPump = 0.0
        let tolerance: Float = 0.000_02
        var maxError: Float = 0
        var firstMismatch: (frame: Int, channel: Int, expected: Float, actual: Float)?
        var peak: Float = 0
        var earlyFrames = Int.max
        while frame < length {
            let now = Double(frame) / rate
            if now >= nextPump {
                while let (voice, click) = queue.next(now: now) {
                    let start = AVAudioFramePosition((click.atTimeSec * rate).rounded())
                    let time = AVAudioTime(sampleTime: start, atRate: rate)
                    earlyFrames = min(earlyFrames, Int(start) - frame)
                    precondition(renderer.schedule(click, voice: voice, at: time))
                    count += 1
                }
                nextPump += 0.04
            }
            if frame == 0 {
                // Manual rendering can advance faster than wall time. Prepare the
                // first queue window and start all voices at the same sample.
                try engine.start()
                let origin = AVAudioTime(sampleTime: 0, atRate: rate)
                for player in renderer.players {
                    player.prepare(withFrameCount: framesPerBlock)
                    player.play(at: origin)
                }
                precondition(engine.manualRenderingSampleTime == 0)
            }
            let size = min(Int(framesPerBlock), length - frame)
            let status = try engine.renderOffline(AVAudioFrameCount(size), to: block)
            precondition(status == .success && block.frameLength == size)
            for channel in 0..<2 {
                let observed = block.floatChannelData![channel]
                for i in 0..<size {
                    peak = max(peak, abs(observed[i]))
                    let expected = reference[frame + i]
                    let error = abs(observed[i] - expected)
                    if firstMismatch == nil && !(error < tolerance) {
                        firstMismatch = (frame + i, channel, expected, observed[i])
                    }
                    maxError = max(maxError, error)
                }
            }
            if batch != nil {
                rendered.append(Data(bytes: block.floatChannelData![0], count: size * MemoryLayout<Float>.stride))
            }
            frame += size
        }
        // Crash output survives buffered stdout on CI. Batch stdout contains only raw PCM.
        if let first = firstMismatch {
            preconditionFailure(
                "Click mismatch at \(Int(rate)) Hz, frame \(first.frame), channel \(first.channel). " +
                "Expected \(first.expected), rendered \(first.actual), max error \(maxError), " +
                "scheduled \(count)/\(clicks.count), earliest \(earlyFrames) frames."
            )
        }
        precondition(count == clicks.count && earlyFrames > 0 && maxError < tolerance)
        if batch != nil {
            FileHandle.standardOutput.write(rendered)
            return
        }
        let subdivision = 60.0 / 400 / 4
        print("Offline mix \(Int(rate)) Hz, count-in 4 + 128, frames/sub \(rate * subdivision), scheduled \(count), mixed frames \(overlapCount), earliest \(earlyFrames), peak \(peak), max error \(maxError)")
        precondition(peak < 1 && peak > 0.4)
    }
}
