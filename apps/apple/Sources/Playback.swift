import AVFoundation
#if os(iOS)
import UIKit
#endif

func mediaTime() -> Double { AVAudioTime.seconds(forHostTime: mach_absolute_time()) }

struct Playing {
    let id: UUID
    let plan: PlayPlan
    let anchor: Double
    let title: String
    var elapsed: Double { mediaTime() - anchor }

    func retimed(_ meter: Meter, at now: Double) -> (run: Playing, offset: Double) {
        let current = plan.location(now - anchor)
        let intro = current.pulse.kind == 4
        var modified = meter
        if !intro { modified.countIn = 0 }
        let plan = PlayPlan.continuous(modified)
        let beat = Double(current.pulse.index % meter.beats) + current.fraction
        let cycle = Double(meter.beats) * 60 / Double(meter.bpm)
        let offset = intro ? 0 : Double(current.bar - 1) * cycle
        let introElapsed = intro ? min(Double(modified.countIn - 1), floor(max(0, now - anchor) / (self.plan.cycle ?? cycle))) : 0
        let start = max(anchor, now) - offset - max(0, introElapsed) * cycle - beat * 60 / Double(meter.bpm)
        return (Playing(id: id, plan: plan, anchor: start, title: title), offset)
    }
}

// All AVAudioEngine state stays on one queue. The timer only refills the lookahead
// queue. AVAudioPlayerNode owns click deadlines, even during a long UI redraw.
final class ClickOutput {
    private let queue = DispatchQueue(label: "dev.cks.fmr.audio", qos: .userInteractive)
    private var engine: AVAudioEngine?
    private var renderer: NativeClickRenderer?
    private var timer: DispatchSourceTimer?
    private var active: Playing?
    private var pending = NativeClickQueue()
    private var nextIndex = 0
    private var offset = 0.0
    private var latency = 0.0
    private var end: ((UUID, String?) -> Void)?

    func play(plan: PlayPlan, title: String, volume: Double, anchor: Double? = nil,
              ended: @escaping (UUID, String?) -> Void) throws -> Playing {
        try queue.sync {
            finish()
            do {
                #if os(iOS)
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
                try session.setPreferredIOBufferDuration(0.005)
                try session.setActive(true)
                #endif
                let engine = AVAudioEngine()
                self.engine = engine
                let rate = engine.outputNode.outputFormat(forBus: 0).sampleRate
                guard rate > 0, let format = AVAudioFormat(standardFormatWithSampleRate: rate, channels: 2)
                else { throw RehearsalError("출력 장치를 연결한 뒤 다시 시도하세요.") }
                let renderer = try NativeClickRenderer(engine: engine, format: format, volume: Float(volume))
                self.renderer = renderer
                engine.prepare()
                try engine.start()
                latency = max(0, engine.outputNode.presentationLatency)
                for player in renderer.players { player.play() }
                let run = Playing(id: UUID(), plan: plan, anchor: anchor ?? mediaTime() + 0.09 + latency, title: title)
                active = run
                end = ended
                let timer = DispatchSource.makeTimerSource(queue: queue)
                timer.schedule(deadline: .now(), repeating: .milliseconds(25), leeway: .milliseconds(2))
                timer.setEventHandler { [weak self] in self?.pump() }
                self.timer = timer
                timer.resume()
                return run
            } catch {
                finish()
                throw error
            }
        }
    }

    func adjust(_ meter: Meter) -> Playing? {
        queue.sync {
            guard let run = active, run.plan.repeats else { return nil }
            let now = mediaTime()
            let (next, startOffset) = run.retimed(meter, at: now)
            // Leave the click sounding now alone. Replace only future buffers.
            let cutoff = now + 0.012
            for voice in pending.cancel(from: cutoff, now: now) {
                renderer?.players[voice].stop()
                renderer?.players[voice].play()
            }
            active = next
            offset = startOffset
            nextIndex = next.plan.pulses.firstIndex { next.anchor + startOffset + $0.time - latency >= cutoff }
                ?? next.plan.pulses.count
            pump()
            return next
        }
    }

    func setVolume(_ volume: Double) {
        queue.async { for player in self.renderer?.players ?? [] { player.volume = Float(volume) } }
    }

    func stop() { queue.sync { finish() } }

    private func pump() {
        guard let run = active, let renderer else { return }
        guard engine?.isRunning == true else {
            complete("오디오 연결이 바뀌어 재생을 멈췄습니다. 출력 장치를 확인하세요.")
            return
        }
        let now = mediaTime()
        if !run.plan.repeats && now >= run.anchor + run.plan.duration {
            complete(nil)
            return
        }
        var batch: [NativeClickQueue.Click] = []
        while true {
            if nextIndex == run.plan.pulses.count {
                guard let cycle = run.plan.cycle else { break }
                offset += cycle
                nextIndex = run.plan.pulses.firstIndex { $0.kind != 4 } ?? 0
                // Never replay an accumulation of missed clicks after sleep.
                if now - run.anchor - offset > run.plan.duration + cycle {
                    offset += floor((now - run.anchor - offset - run.plan.duration) / cycle) * cycle
                }
            }
            let pulse = run.plan.pulses[nextIndex]
            let when = run.anchor + offset + pulse.time - latency
            if when > now + 0.9 { break }
            if when >= now - 0.002, let sound = pulse.sound {
                batch.append(.init(atTimeSec: when, kind: sound))
            }
            nextIndex += 1
        }
        if !batch.isEmpty { pending.schedule(batch, endTimeSec: nil) }
        while let item = pending.next(now: now) {
            let time = AVAudioTime(hostTime: AVAudioTime.hostTime(forSeconds: item.click.atTimeSec))
            if !renderer.schedule(item.click, voice: item.voice, at: time) {
                complete("클릭음을 예약할 수 없습니다.")
                return
            }
        }
    }

    private func complete(_ reason: String?) {
        if let run = active { end?(run.id, reason) }
        finish()
    }

    private func finish() {
        timer?.cancel()
        timer = nil
        for player in renderer?.players ?? [] { player.stop() }
        engine?.stop()
        #if os(iOS)
        if engine != nil { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
        #endif
        renderer = nil
        engine = nil
        active = nil
        end = nil
        pending = NativeClickQueue()
        nextIndex = 0
        offset = 0
    }
}

@MainActor
final class PracticePower {
    #if os(macOS)
    private var activity: NSObjectProtocol?
    #else
    private var previousIdle: Bool?
    #endif
    func set(_ awake: Bool) {
        #if os(macOS)
        if awake && activity == nil {
            activity = ProcessInfo.processInfo.beginActivity(options: [.userInitiated, .idleDisplaySleepDisabled],
                                                             reason: "FeelMyRythm 연습")
        } else if !awake, let activity {
            ProcessInfo.processInfo.endActivity(activity)
            self.activity = nil
        }
        #else
        if awake && previousIdle == nil {
            previousIdle = UIApplication.shared.isIdleTimerDisabled
            UIApplication.shared.isIdleTimerDisabled = true
        } else if !awake, let previousIdle {
            UIApplication.shared.isIdleTimerDisabled = previousIdle
            self.previousIdle = nil
        }
        #endif
    }
}
