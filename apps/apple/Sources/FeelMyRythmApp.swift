import SwiftUI

@main
struct FeelMyRythmApp: App {
    @StateObject private var studio = Studio()
    var body: some Scene {
        #if os(macOS)
        Window("FeelMyRythm", id: "practice") {
            Workspace(studio: studio)
                .frame(minWidth: 620, minHeight: 480)
                .onDisappear { studio.stop(); studio.tuner.stop() }
        }
        .windowStyle(.hiddenTitleBar)
        .defaultSize(width: 1220, height: 812)
        .commands {
            CommandGroup(replacing: .newItem) {}
            PracticeCommands(studio: studio)
        }
        #else
        WindowGroup { Workspace(studio: studio) }
        .commands { PracticeCommands(studio: studio) }
        #endif
    }
}

struct PracticeCommands: Commands {
    @ObservedObject var studio: Studio
    var body: some Commands {
        CommandMenu("연습") {
            Button(studio.playing == nil ? "재생" : "정지") { studio.toggle() }
                .keyboardShortcut(.return, modifiers: .command)
            Button("탭 템포") { studio.tap() }.keyboardShortcut("t", modifiers: [.command, .shift])
                .disabled(studio.space != .click || studio.locked)
            Divider()
            ForEach(Array(Space.allCases.enumerated()), id: \.element.id) { n, item in
                Button(item.rawValue) { studio.space = item }
                    .keyboardShortcut(KeyEquivalent(Character(String(n + 1))), modifiers: .command)
            }
        }
    }
}
