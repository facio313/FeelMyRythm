import Foundation

@main
enum NativePlaybackSessionTest {
    static func main() {
        let state = NativePlaybackSession()
        let retired = UUID()
        let bridge = UUID()
        var activations = 0
        func interrupted(
            _ run: NativePlaybackSession.Run,
            began: Bool = false,
            canResume: Bool = true,
            now: Double = 10,
            fail: Bool = false
        ) -> NativePlaybackSession.Interruption {
            state.interruption(run, began: began, canResume: canResume, now: now, endTimeSec: 20) {
                activations += 1
                if fail { throw NSError(domain: "Engine", code: 1) }
            }
        }

        state.attach(retired)
        let previous = state.begin(1, from: retired)!
        precondition(interrupted(previous, began: true) == .pause)
        precondition(state.finish() == 1)
        precondition(interrupted(previous) == .ignore)
        state.attach(bridge)
        precondition(!state.accepts(retired) && state.begin(1, from: retired) == nil)
        let current = state.begin(1, from: bridge)!
        precondition(previous.id == current.id && previous !== current)
        precondition(interrupted(previous, began: true) == .ignore)
        precondition(interrupted(current) == .ignore)
        precondition(interrupted(current, began: true) == .pause)
        precondition(interrupted(current, began: true) == .ignore)
        precondition(interrupted(previous) == .ignore && state.interrupted)
        precondition(activations == 0)
        precondition(interrupted(current) == .resumed && !state.interrupted)
        precondition(interrupted(current) == .ignore && activations == 1)
        precondition(interrupted(current, began: true) == .pause)
        precondition(interrupted(current, fail: true) == .finish("resumeFailed"))
        precondition(state.finish() == 1 && !state.interrupted)
        precondition(state.finish() == nil)
        precondition(interrupted(current) == .ignore && activations == 2)

        let ended = state.begin(2, from: bridge)!
        precondition(interrupted(ended, began: true) == .pause)
        precondition(interrupted(ended, now: 20) == .finish("naturalEnd"))
        precondition(state.finish() == 2)
        let denied = state.begin(3, from: bridge)!
        precondition(interrupted(denied, began: true) == .pause)
        precondition(interrupted(denied, canResume: false) == .finish("audioFocusLoss"))
        precondition(state.finish() == 3 && activations == 2)
        print("Verified iOS bridge ownership, stale notifications, interruption recovery and timeline expiry.")
    }
}
