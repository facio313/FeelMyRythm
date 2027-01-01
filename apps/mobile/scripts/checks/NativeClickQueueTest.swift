@main
enum NativeClickQueueTest {
    static func main() {
        var queue = NativeClickQueue()
        queue.schedule([.init(atTimeSec: 3, kind: "beat")], endTimeSec: 9)
        precondition(queue.next(now: 2) == nil)
        precondition(queue.next(now: 2.5)?.click.atTimeSec == 3)
        precondition(queue.next(now: 3.02) == nil)
        precondition(queue.endTimeSec == 9)
        precondition(queue.cancel(from: 4, now: 3.02).isEmpty)
        precondition(queue.endTimeSec == nil)
        queue.schedule([], endTimeSec: 13)
        precondition(queue.next(now: 3.5) == nil && queue.endTimeSec == 13)

        // At 400 BPM with four subdivisions, adjacent buffers can overlap.
        queue = NativeClickQueue()
        let clicks = (0..<16).map { index in
            NativeClickQueue.Click(atTimeSec: 10.0 + Double(index) * 0.0375,
                                   kind: index == 0 ? "downbeat" : "sub")
        }
        queue.schedule(clicks, endTimeSec: 11)
        let first = queue.next(now: 9.92)!
        let second = queue.next(now: 9.92)!
        precondition(first.voice != second.voice)
        precondition(first.click.atTimeSec == 10 && second.click.atTimeSec == 10.0375)
        let removed = queue.cancel(from: 10.0375, now: 10.01)
        precondition(removed == [second.voice])
        queue.schedule([.init(atTimeSec: 10.05, kind: "beat")], endTimeSec: 11)
        let changed = queue.next(now: 10.02)!
        precondition(changed.voice != first.voice && changed.click.atTimeSec == 10.05)
        precondition(queue.next(now: 10.02) == nil)
        queue.resume(now: 10.03)
        precondition(queue.next(now: 10.03)?.click.atTimeSec == 10.05)
        precondition(queue.next(now: 10.03) == nil)

        queue = NativeClickQueue()
        queue.schedule(clicks, endTimeSec: 11)
        var scheduled: [Double] = []
        for index in 0..<20 {
            let now = 9.92 + Double(index) * 0.04
            while let next = queue.next(now: now) {
                scheduled.append(next.click.atTimeSec)
                precondition(next.click.atTimeSec >= now)
            }
        }
        precondition(scheduled == clicks.map(\.atTimeSec))
        queue = NativeClickQueue()
        let long = (0..<250_000).map { NativeClickQueue.Click(atTimeSec: Double($0), kind: "beat") }
        queue.schedule(long, endTimeSec: 250_010)
        for index in 0..<long.count {
            let now = Double(index) - 0.01
            precondition(queue.next(now: now)?.click.atTimeSec == Double(index))
            precondition(queue.next(now: now) == nil)
        }
        precondition(queue.endTimeSec == 250_010)
        print("Verified Swift click queue timing, replacement, interruptions, rests and long playback.")
    }
}
