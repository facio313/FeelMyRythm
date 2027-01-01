#if os(iOS)
import SwiftUI
import UIKit

// Bind an entire stroke to the first finger or Pencil. Coalesced samples keep
// fast curves smooth while a supporting hand rests elsewhere on the page.
struct InkInput: UIViewRepresentable {
    let sample: (CGPoint) -> Void
    let finish: () -> Void
    let cancel: () -> Void

    func makeUIView(context: Context) -> InputView {
        let view = InputView()
        view.backgroundColor = .clear
        view.isMultipleTouchEnabled = true
        view.input = self
        return view
    }

    func updateUIView(_ view: InputView, context: Context) { view.input = self }

    final class InputView: UIView {
        var input: InkInput?
        private var current: UITouch?

        override func touchesBegan(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard current == nil, let first = touches.first(where: { $0.type == .pencil }) ?? touches.first else { return }
            current = first
            input?.sample(first.preciseLocation(in: self))
        }
        override func touchesMoved(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard let current, touches.contains(current) else { return }
            for touch in event?.coalescedTouches(for: current) ?? [current] {
                input?.sample(touch.preciseLocation(in: self))
            }
        }
        override func touchesEnded(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard let current, touches.contains(current) else { return }
            input?.sample(current.preciseLocation(in: self))
            self.current = nil
            input?.finish()
        }
        override func touchesCancelled(_ touches: Set<UITouch>, with event: UIEvent?) {
            guard let current, touches.contains(current) else { return }
            self.current = nil
            input?.cancel()
        }
    }
}
#endif
