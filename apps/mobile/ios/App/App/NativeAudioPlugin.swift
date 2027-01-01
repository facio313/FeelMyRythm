import AVFoundation
import Capacitor
import Darwin

import MediaPlayer

private final class NativeAudioController: @unchecked Sendable {
    static let shared = NativeAudioController()

    private let queue = DispatchQueue(label: "work.bonifacio.feelmyrythm.native-audio", qos: .userInteractive)
    private var engine: AVAudioEngine?
    private var renderer: NativeClickRenderer?
    private var players: [AVAudioPlayerNode] { renderer?.players ?? [] }
    private var timeline = NativeClickQueue()
    private var timer: DispatchSourceTimer?
    private let playback = NativePlaybackSession()
    private var observers: [NSObjectProtocol] = []
    private var remoteCommands: [(MPRemoteCommand, Any)] = []
    private var stopListener: ((String, Int) -> Void)?

    private static func now() -> Double {
        AVAudioTime.seconds(forHostTime: mach_absolute_time())
    }

    private func observePlayback(_ run: NativePlaybackSession.Run) {
        let center = NotificationCenter.default
        observers.append(center.addObserver(
            forName: AVAudioSession.interruptionNotification, object: nil, queue: nil
        ) { [weak self] notification in
            self?.handleInterruption(notification, run: run)
        })
        observers.append(center.addObserver(
            forName: AVAudioSession.routeChangeNotification, object: nil, queue: nil
        ) { [weak self] notification in
            guard let raw = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                  let reason = AVAudioSession.RouteChangeReason(rawValue: raw),
                  [.oldDeviceUnavailable, .newDeviceAvailable, .override, .noSuitableRouteForCategory,
                   .routeConfigurationChange].contains(reason) else { return }
            self?.queue.async { [weak self] in
                if self?.playback.current === run { self?.finish(reason: "routeChanged") }
            }
        })
        observers.append(center.addObserver(
            forName: AVAudioSession.mediaServicesWereResetNotification, object: nil, queue: nil
        ) { [weak self] _ in
            self?.queue.async { [weak self] in
                if self?.playback.current === run { self?.finish(reason: "streamError") }
            }
        })
        let commands = MPRemoteCommandCenter.shared()
        for command in [commands.stopCommand, commands.pauseCommand, commands.togglePlayPauseCommand] {
            let token = command.addTarget { [weak self] _ in
                self?.queue.async { [weak self] in
                    if self?.playback.current === run { self?.finish(reason: "mediaControl") }
                }
                return .success
            }
            remoteCommands.append((command, token))
        }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: "FeelMyRythm",
            MPNowPlayingInfoPropertyPlaybackRate: 1.0
        ]
    }

    func start(volume: Double, id: Int, from bridge: UUID, completion: @escaping (Result<(Double, Double, Double), Error>) -> Void) {
        let startedAt = Self.now()
        queue.async {
            if self.playback.accepts(bridge) { self.finish() }
            guard let run = self.playback.begin(id, from: bridge) else {
                completion(.failure(NSError(domain: "NativeAudio", code: 4)))
                return
            }
            do {
                try self.prepareEngine(volume: Float(volume), run: run)
                self.observePlayback(run)
                let session = AVAudioSession.sharedInstance()
                let latency = session.outputLatency + session.ioBufferDuration
                completion(.success((startedAt, Self.now(), latency)))
            } catch {
                self.finish()
                completion(.failure(error))
            }
        }
    }

    func setStopListener(for bridge: UUID, _ listener: @escaping (String, Int) -> Void) {
        queue.async {
            // A replacement WebView cannot control the old renderer or authenticate its owner.
            self.finish()
            self.playback.attach(bridge)
            self.stopListener = listener
        }
    }

    func schedule(_ incoming: [NativeClickQueue.Click], endTimeSec: Double?, replaceFromSec: Double?,
                  from bridge: UUID, completion: @escaping (Bool) -> Void) {
        queue.async {
            guard self.playback.accepts(bridge), self.playback.current != nil else {
                completion(false)
                return
            }
            if let cutoff = replaceFromSec { self.removeFuture(from: cutoff) }
            self.timeline.schedule(incoming, endTimeSec: endTimeSec)
            self.pump()
            completion(true)
        }
    }

    private func removeFuture(from cutoff: Double) {
        for index in timeline.cancel(from: cutoff, now: Self.now()) {
            players[index].stop()
            if !playback.interrupted { players[index].play() }
        }
    }

    func cancelScheduled(from cutoff: Double, bridge: UUID, completion: @escaping () -> Void) {
        queue.async {
            if self.playback.accepts(bridge) { self.removeFuture(from: cutoff) }
            completion()
        }
    }

    func setVolume(_ value: Double, from bridge: UUID, completion: @escaping () -> Void) {
        queue.async {
            if self.playback.accepts(bridge) {
                for player in self.players { player.volume = Float(value) }
            }
            completion()
        }
    }

    func stop(from bridge: UUID, completion: @escaping () -> Void) {
        queue.async {
            if self.playback.accepts(bridge) { self.finish() }
            completion()
        }
    }

    private func finish(reason: String? = nil) {
        guard let id = playback.finish() else { return }
        timer?.cancel()
        timer = nil
        timeline = NativeClickQueue()
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
        observers.removeAll()
        for (command, token) in remoteCommands { command.removeTarget(token) }
        if !remoteCommands.isEmpty { MPNowPlayingInfoCenter.default().nowPlayingInfo = nil }
        remoteCommands.removeAll()
        for player in players { player.stop() }
        engine?.stop()
        engine = nil
        renderer = nil
        do {
            try AVAudioSession.sharedInstance().setActive(false, options: [.notifyOthersOnDeactivation])
        } catch {
            NSLog("Could not deactivate the metronome audio session")
        }
        if let reason, let listener = stopListener {
            DispatchQueue.main.async { listener(reason, id) }
        }
    }

    private func prepareEngine(volume: Float, run: NativePlaybackSession.Run) throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try session.setPreferredSampleRate(48_000)
        try session.setPreferredIOBufferDuration(0.005)
        try session.setActive(true)

        let engine = AVAudioEngine()
        self.engine = engine
        guard let format = AVAudioFormat(
            standardFormatWithSampleRate: session.sampleRate, channels: 2
        ) else { throw NSError(domain: "NativeAudio", code: 1) }
        renderer = try NativeClickRenderer(engine: engine, format: format, volume: volume)
        engine.prepare()
        try engine.start()
        for player in players { player.play() }
        let timer = DispatchSource.makeTimerSource(queue: queue)
        timer.schedule(deadline: .now(), repeating: .milliseconds(40), leeway: .milliseconds(4))
        timer.setEventHandler { [weak self] in
            if self?.playback.current === run { self?.pump() }
        }
        timer.resume()
        self.timer = timer
    }

    private func pump() {
        guard playback.current != nil else { return }
        let now = Self.now()
        if let end = timeline.endTimeSec, now >= end {
            finish(reason: "naturalEnd")
            return
        }
        guard !playback.interrupted else { return }
        guard engine?.isRunning == true else {
            finish(reason: "streamError")
            return
        }
        while let (voice, click) = timeline.next(now: now) {
            let hostTime = AVAudioTime.hostTime(forSeconds: click.atTimeSec)
            guard renderer?.schedule(click, voice: voice, at: AVAudioTime(hostTime: hostTime)) == true else {
                finish(reason: "scheduleError")
                return
            }
        }
    }

    private func handleInterruption(_ notification: Notification, run: NativePlaybackSession.Run) {
        guard let raw = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
              let type = AVAudioSession.InterruptionType(rawValue: raw) else { return }
        let options = AVAudioSession.InterruptionOptions(
            rawValue: notification.userInfo?[AVAudioSessionInterruptionOptionKey] as? UInt ?? 0
        )
        queue.async {
            let action = self.playback.interruption(
                run,
                began: type == .began,
                canResume: options.contains(.shouldResume),
                now: Self.now(),
                endTimeSec: self.timeline.endTimeSec
            ) {
                try AVAudioSession.sharedInstance().setActive(true)
                guard let engine = self.engine else { throw NSError(domain: "NativeAudio", code: 3) }
                if !engine.isRunning { try engine.start() }
                for player in self.players {
                    player.stop()
                    player.play()
                }
                self.timeline.resume(now: Self.now())
            }
            switch action {
            case .ignore: break
            case .pause:
                for player in self.players { player.pause() }
                self.engine?.pause()
            case .resumed: self.pump()
            case .finish(let reason): self.finish(reason: reason)
            }
        }
    }
}

@objc(NativeAudioPlugin)
public final class NativeAudioPlugin: CAPPlugin, CAPBridgedPlugin {
    private let bridgeID = UUID()
    public let identifier = "NativeAudioPlugin"
    public let jsName = "NativeAudio"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "start", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "scheduleClicks", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "cancelScheduledFrom", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "setVolume", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "stop", returnType: CAPPluginReturnPromise)
    ]

    @objc override public func load() {
        NativeAudioController.shared.setStopListener(for: bridgeID) { [weak self] reason, playbackID in
            self?.notifyListeners(
                "stopped",
                data: ["reason": reason, "playbackId": playbackID],
                retainUntilConsumed: false
            )
        }
    }

    @objc override public func removeAllListeners(_ call: CAPPluginCall?) {
        if let call {
            super.removeAllListeners(call)
            return
        }
        afterDocumentReset { [bridgeID] in
            NativeAudioController.shared.stop(from: bridgeID) {}
        }
    }

    deinit {
        NativeAudioController.shared.stop(from: bridgeID) {}
    }

    @objc public func start(_ call: CAPPluginCall) {
        guard let volume = boundedVolume(call) else { return }
        guard let id = call.getInt("playbackId"), id > 0 else {
            call.reject("playbackId is required")
            return
        }
        NativeAudioController.shared.start(volume: volume, id: id, from: bridgeID) { result in
            switch result {
            case .success(let (startTimeSec, nativeTimeSec, outputLatencySec)):
                call.resolve([
                    "startTimeSec": startTimeSec,
                    "nativeTimeSec": nativeTimeSec,
                    "outputLatencySec": outputLatencySec
                ])
            case .failure(let error):
                call.reject("Native audio could not start", nil, error)
            }
        }
    }

    @objc public func scheduleClicks(_ call: CAPPluginCall) {
        guard let rawClicks = call.getArray("clicks", JSObject.self) else {
            call.reject("clicks is required")
            return
        }
        let endTimeSec = call.getDouble("endTimeSec")
        let replaceFromSec = call.getDouble("replaceFromSec")
        guard endTimeSec?.isFinite != false, replaceFromSec?.isFinite != false else {
            call.reject("Schedule boundaries must be finite")
            return
        }
        var clicks: [NativeClickQueue.Click] = []
        clicks.reserveCapacity(rawClicks.count)
        let validKinds = Set(["downbeat", "beat", "sub", "countIn"])
        for raw in rawClicks {
            guard let atTimeSec = raw["atTimeSec"] as? Double,
                  atTimeSec.isFinite,
                  let kind = raw["kind"] as? String,
                  validKinds.contains(kind) else {
                call.reject("Every click requires a finite atTimeSec and valid kind")
                return
            }
            clicks.append(.init(atTimeSec: atTimeSec, kind: kind))
        }
        NativeAudioController.shared.schedule(
            clicks, endTimeSec: endTimeSec, replaceFromSec: replaceFromSec, from: bridgeID
        ) { running in
            if running { call.resolve() }
            else { call.reject("Native audio stopped before scheduling") }
        }
    }

    @objc public func cancelScheduledFrom(_ call: CAPPluginCall) {
        guard let atTimeSec = call.getDouble("atTimeSec"), atTimeSec.isFinite else {
            call.reject("atTimeSec must be finite")
            return
        }
        NativeAudioController.shared.cancelScheduled(from: atTimeSec, bridge: bridgeID) { call.resolve() }
    }

    @objc public func setVolume(_ call: CAPPluginCall) {
        guard let volume = boundedVolume(call) else { return }
        NativeAudioController.shared.setVolume(volume, from: bridgeID) { call.resolve() }
    }

    @objc public func stop(_ call: CAPPluginCall) {
        NativeAudioController.shared.stop(from: bridgeID) { call.resolve() }
    }

    private func boundedVolume(_ call: CAPPluginCall) -> Double? {
        guard let volume = call.getDouble("volume"), volume.isFinite, volume >= 0, volume <= 1 else {
            call.reject("volume must be between 0 and 1")
            return nil
        }
        return volume
    }
}
