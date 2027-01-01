import AVFoundation

/// The live host clock and the offline sample clock use the same nodes, PCM and scheduling.
struct NativeClickRenderer {
    let players: [AVAudioPlayerNode]
    let buffers: [String: AVAudioPCMBuffer]

    init(engine: AVAudioEngine, format: AVAudioFormat, volume: Float) throws {
        let bank = Self.makeBuffers(format: format)
        guard bank.count == 4 else { throw NSError(domain: "NativeAudio", code: 2) }
        buffers = bank
        players = (0..<NativeClickQueue.voiceCount).map { _ in
            let player = AVAudioPlayerNode()
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: format)
            player.volume = volume
            return player
        }
    }

    func schedule(_ click: NativeClickQueue.Click, voice: Int, at time: AVAudioTime) -> Bool {
        guard let buffer = buffers[click.kind] else { return false }
        players[voice].scheduleBuffer(buffer, at: time, options: [])
        return true
    }

    private static func makeBuffers(format: AVAudioFormat) -> [String: AVAudioPCMBuffer] {
        let definitions: [String: (Double, Double, Double, Double)] = [
            "downbeat": (1_760, 2.1, 0.055, 0.95),
            "beat": (1_180, 2.4, 0.045, 0.72),
            "sub": (760, 1.7, 0.028, 0.46),
            "countIn": (2_240, 1.45, 0.060, 0.82)
        ]
        var result: [String: AVAudioPCMBuffer] = [:]
        for (kind, definition) in definitions {
            let length = AVAudioFrameCount(max(1, ceil(definition.2 * format.sampleRate)))
            guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: length),
                  let channels = buffer.floatChannelData else { continue }
            buffer.frameLength = length
            for frame in 0..<Int(length) {
                let time = Double(frame) / format.sampleRate
                let attack = min(1, time / 0.0008)
                let envelope = attack * exp(-time * (kind == "sub" ? 115 : 78))
                let primary = sin(2 * Double.pi * definition.0 * time)
                let overtone = sin(2 * Double.pi * definition.0 * definition.1 * time + 0.35)
                let noiseSeed = sin(Double(frame + 1) * 12.9898) * 43_758.5453
                let transient = ((noiseSeed - floor(noiseSeed)) * 2 - 1) * exp(-time * 260)
                let sample = Float(
                    definition.3 * envelope * (0.68 * primary + 0.24 * overtone + 0.08 * transient)
                )
                for channel in 0..<Int(format.channelCount) { channels[channel][frame] = sample }
            }
            result[kind] = buffer
        }
        return result
    }
}
