import AVFoundation
import SwiftUI

struct Pitch {
    let frequency: Double
    let reference: Int
    private var semitone: Double { 69 + 12 * log2(frequency / Double(reference)) }
    var note: Int { Int(semitone.rounded()) }
    var cents: Double { (semitone - Double(note)) * 100 }
    var name: String {
        let names = ["C", "C♯", "D", "D♯", "E", "F", "F♯", "G", "G♯", "A", "A♯", "B"]
        return names[(note % 12 + 12) % 12] + String(note / 12 - 1)
    }

    // Cumulative mean normalized difference with parabolic interpolation (YIN).
    static func detect(_ input: [Float], rate: Double) -> Double? {
        guard rate >= 8000, input.count >= 1024 else { return nil }
        let step = max(1, Int(rate / 12000))
        let sampleRate = rate / Double(step)
        let x = stride(from: 0, to: input.count - step + 1, by: step).map { i in
            input[i..<(i + step)].reduce(Float(0), +) / Float(step)
        }
        let limit = min(x.count / 2 - 1, Int(sampleRate / 45))
        let start = max(2, Int(sampleRate / 1200))
        guard start + 2 < limit, x.reduce(0.0, { $0 + $1 * $1 }) > Float(x.count) * 0.000_001 else { return nil }
        var scores = [Double](repeating: 1, count: limit + 1)
        var sum = 0.0
        for lag in 1...limit {
            var value: Float = 0
            for i in 0..<(x.count - limit) {
                let d = x[i] - x[i + lag]
                value += d * d
            }
            sum += Double(value)
            if sum > 0 { scores[lag] = Double(value) * Double(lag) / sum }
            let i = lag - 1
            if i >= start && scores[i] < 0.16 && scores[i] <= scores[lag] && scores[i] < scores[i - 1] {
                let a = scores[i - 1], b = scores[i], c = scores[lag]
                let refined = Double(i) + 0.5 * (a - c) / (a - 2 * b + c)
                return sampleRate / refined
            }
        }
        return nil
    }
}

@MainActor
final class Tuner: ObservableObject {
    @Published private(set) var frequency: Double?
    @Published private(set) var listening = false
    @Published private(set) var waiting = false
    private var engine: AVAudioEngine?
    private var generation = UUID()
    private let work = DispatchQueue(label: "dev.cks.fmr.pitch")

    func start() async throws {
        guard !waiting && !listening else { return }
        let token = UUID()
        generation = token
        waiting = true
        defer { if generation == token { waiting = false } }
        let allowed = await AVCaptureDevice.requestAccess(for: .audio)
        guard generation == token else { return }
        guard allowed else { throw RehearsalError("시스템 설정의 개인정보 보호에서 마이크 접근을 허용하세요.") }
        #if os(iOS)
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.record, mode: .measurement)
        try session.setActive(true)
        #endif
        let device = AVAudioEngine()
        engine = device
        let node = device.inputNode
        let format = node.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0 else {
            stop()
            throw RehearsalError("사용 가능한 마이크가 없습니다.")
        }
        let queue = work
        let rate = format.sampleRate
        node.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
            guard let channel = buffer.floatChannelData?[0] else { return }
            let samples = Array(UnsafeBufferPointer(start: channel, count: Int(buffer.frameLength)))
            queue.async { [weak self] in
                let hz = Pitch.detect(samples, rate: rate)
                Task { @MainActor [weak self] in
                    guard let self, self.generation == token else { return }
                    self.frequency = hz
                }
            }
        }
        listening = true
        do { try device.start() } catch { stop(); throw error }
    }

    func stop() {
        generation = UUID()
        if listening { engine?.inputNode.removeTap(onBus: 0) }
        engine?.stop()
        #if os(iOS)
        if engine != nil { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        #endif
        engine = nil
        listening = false
        waiting = false
        frequency = nil
    }
}
