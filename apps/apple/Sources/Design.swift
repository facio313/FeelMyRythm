import SwiftUI

extension Color {
    static let brass = Color(red: 0.88, green: 0.71, blue: 0.39)
    static let charcoal = Color(red: 0.058, green: 0.060, blue: 0.072)
    static let soft = Color.primary.opacity(0.062)
    static let line = Color.primary.opacity(0.105)
}

extension ColorScheme {
    var canvas: Color { self == .dark ? .charcoal : Color(white: 0.964) }
    var panel: Color { self == .dark ? Color(red: 0.098, green: 0.103, blue: 0.12) : .white }
    var gold: Color { self == .dark ? .brass : Color(red: 0.52, green: 0.34, blue: 0.05) }

    // Amber to deep orange. Keep the high end bright enough against charcoal.
    func tempoOrange(_ intensity: Double) -> Color {
        if self == .dark {
            return Color(red: 1, green: 0.70 - 0.42 * intensity, blue: 0.31 - 0.26 * intensity)
        }
        return Color(red: 0.81 - 0.22 * intensity, green: 0.43 - 0.28 * intensity, blue: 0.10 - 0.08 * intensity)
    }
}

struct BrandMark: View {
    var body: some View {
        HStack(alignment: .center, spacing: 4) {
            ForEach(0..<3) { n in
                Capsule().fill(Color.brass).frame(width: 3.5, height: n == 1 ? 25 : 15)
                    .overlay(alignment: .bottom) {
                        Circle().fill(n == 1 ? Color.brass : Color.white).frame(width: 7).offset(y: 3)
                    }
            }
        }.frame(width: 40, height: 40).background(Color.charcoal, in: RoundedRectangle(cornerRadius: 11))
    }
}

struct Surface<Content: View>: View {
    @Environment(\.colorScheme) var scheme
    var padding: CGFloat = 18
    @ViewBuilder var content: () -> Content
    var body: some View {
        content().padding(padding).frame(maxWidth: .infinity, alignment: .leading)
            .background(scheme.panel, in: RoundedRectangle(cornerRadius: 18, style: .continuous))
            .overlay { RoundedRectangle(cornerRadius: 18, style: .continuous).strokeBorder(Color.line) }
    }
}

struct ActionStyle: ButtonStyle {
    @Environment(\.isEnabled) var enabled
    var primary = false
    var danger = false
    func makeBody(configuration: Configuration) -> some View {
        configuration.label.font(.body.weight(.semibold)).padding(.horizontal, 13)
            .frame(minWidth: 46, minHeight: 48)
            .foregroundStyle(primary ? Color.charcoal : danger ? Color.red : Color.primary)
            .background(primary ? Color.brass : Color.soft, in: RoundedRectangle(cornerRadius: 13))
            .contentShape(Rectangle()).opacity(enabled ? (configuration.isPressed ? 0.65 : 1) : 0.42)
    }
}

struct GlyphButton: View {
    var text: String
    var symbol: String
    var action: () -> Void
    init(_ text: String, _ symbol: String, action: @escaping () -> Void) {
        self.text = text
        self.symbol = symbol
        self.action = action
    }
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 17, weight: .medium))
                .frame(width: 48, height: 48).background(Color.soft, in: Circle()).contentShape(Circle())
        }.buttonStyle(.plain).accessibilityLabel(text).help(text)
    }
}

struct Caption: View {
    var title: String
    var symbol: String?
    init(_ title: String, _ symbol: String? = nil) { self.title = title; self.symbol = symbol }
    var body: some View {
        HStack(spacing: 7) {
            if let symbol { Image(systemName: symbol) }
            Text(title)
        }.foregroundStyle(.secondary).font(.subheadline.weight(.semibold))
    }
}

struct Choice: View {
    @Environment(\.colorScheme) var scheme
    var names: [String]
    @Binding var index: Int
    var body: some View {
        HStack(spacing: 3) {
            ForEach(names.indices, id: \.self) { n in
                Button { index = n } label: {
                    Text(names[n]).font(.body.weight(.medium)).lineLimit(1).minimumScaleFactor(0.7)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(n == index ? scheme.panel : Color.clear, in: RoundedRectangle(cornerRadius: 10))
                        .foregroundStyle(n == index ? scheme.gold : .secondary)
                        .contentShape(Rectangle())
                }.buttonStyle(.plain)
                    .accessibilityAddTraits(n == index ? .isSelected : [])
            }
        }.padding(3).background(Color.soft, in: RoundedRectangle(cornerRadius: 13))
    }
}

struct Counter: View {
    let label: String
    @Binding var value: Int
    let bounds: ClosedRange<Int>
    var suffix: String = ""
    var body: some View {
        HStack(spacing: 6) {
            Text(label).frame(maxWidth: .infinity, alignment: .leading)
            GlyphButton(label + " 줄이기", "minus") { value = max(bounds.lowerBound, value - 1) }
                .buttonRepeatBehavior(.enabled).disabled(value <= bounds.lowerBound)
            Text("\(value)\(suffix)").monospacedDigit().fontWeight(.medium).frame(minWidth: 44)
            GlyphButton(label + " 늘리기", "plus") { value = min(bounds.upperBound, value + 1) }
                .buttonRepeatBehavior(.enabled).disabled(value >= bounds.upperBound)
        }.accessibilityElement(children: .combine)
            .accessibilityAdjustableAction { direction in
                value = min(bounds.upperBound, max(bounds.lowerBound, value + (direction == .increment ? 1 : -1)))
            }
    }
}

struct VolumeSlider: View {
    @ObservedObject var studio: Studio
    var body: some View {
        HStack(spacing: 12) {
            Image(systemName: studio.library.volume == 0 ? "speaker.slash.fill" : "speaker.wave.2.fill")
            Slider(value: Binding(get: { studio.library.volume }, set: studio.volume), in: 0...1)
                .accessibilityLabel("클릭 음량")
            Text("\(Int((studio.library.volume * 100).rounded()))%").font(.callout.monospacedDigit())
        }.foregroundStyle(.secondary).frame(minHeight: 48)
    }
}

extension View {
    func readingWidth() -> some View { frame(maxWidth: 940).padding(20).frame(maxWidth: .infinity) }
    func inputStyle() -> some View {
        textFieldStyle(.plain).padding(.horizontal, 12).frame(minHeight: 48)
            .background(Color.soft, in: RoundedRectangle(cornerRadius: 12))
    }
}
