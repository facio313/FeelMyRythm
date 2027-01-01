import SwiftUI
import PDFKit
import UniformTypeIdentifiers

struct ScoreView: View {
    @ObservedObject var studio: Studio
    @State private var importing = false
    @State private var importingNow = false
    @State private var remove = false
    @State private var ink = false
    @State private var color = 0
    @State private var zoom: CGFloat = 1
    @State private var mapping = false
    @State private var measure = 1
    @State private var export: ExportFile?
    @State private var exporting = false

    var body: some View {
        VStack(spacing: 10) {
            HStack(spacing: 8) {
                Menu {
                    ForEach(studio.library.parts) { part in
                        Button(part.name) { studio.selectPart(part) }
                    }
                } label: {
                    Label(studio.part?.name ?? "악보 선택", systemImage: "book")
                        .lineLimit(1).frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                }.disabled(studio.library.parts.isEmpty || studio.locked)
                if importingNow { ProgressView().controlSize(.small) }
                GlyphButton("악보 추가", "plus") { importing = true }.disabled(importingNow)
                if let part = studio.part {
                    Menu {
                        Button("첫 마디 지정") {
                            measure = part.anchors[part.page] ?? max(1, studio.start)
                            mapping = true
                        }
                        Button("필기 포함 PDF 저장") {
                            do {
                                export = ExportFile(try SheetRenderer.annotated(studio.store.pdf(part.id), part))
                                exporting = true
                            } catch { studio.message = error.localizedDescription }
                        }
                        Menu("연결할 곡") {
                            Button("자유 연습") { link(nil) }
                            ForEach(studio.library.pieces) { song in Button(song.title) { link(song) } }
                        }.disabled(studio.locked)
                        Button("악보 삭제", role: .destructive) { remove = true }
                    } label: { Image(systemName: "ellipsis.circle").font(.title2).frame(width: 48, height: 48) }
                        .menuStyle(.borderlessButton).fixedSize().accessibilityLabel("악보 메뉴")
                }
                if studio.playing == nil { GlyphButton("재생", "play.fill") { studio.toggle() } }
            }
            if let part = studio.part {
                HStack {
                    Text(studio.piece?.title ?? "자유 연습").lineLimit(1)
                    if let first = part.anchors[part.page] {
                        Text("· \(first)마디부터").foregroundStyle(.secondary)
                    }
                    Spacer()
                    if !studio.following && studio.playing?.plan.repeats == false {
                        Button("따라가기") { ink = false; studio.following = true }.buttonStyle(ActionStyle())
                    }
                }.font(.callout)
                SheetPage(studio: studio, part: part, ink: ink, color: color, zoom: zoom)
                    .id(part.id)
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        GlyphButton("이전 페이지", "chevron.left") { turn(-1) }.disabled(part.page == 0)
                        Text("\(part.page + 1) / \(part.pages)").font(.body.monospacedDigit())
                        GlyphButton("다음 페이지", "chevron.right") { turn(1) }.disabled(part.page + 1 == part.pages)
                        Divider().frame(height: 32)
                        GlyphButton(ink ? "필기 종료" : "필기", ink ? "pencil.circle.fill" : "pencil") {
                            ink.toggle()
                            if ink { studio.following = false }
                        }.foregroundStyle(ink ? Color.brass : .primary)
                        if ink {
                            GlyphButton("필기 색 전환", "circle.fill") { color = (color + 1) % 3 }
                                .foregroundStyle(SheetRenderer.inkColor(color))
                            GlyphButton("마지막 획 취소", "arrow.uturn.backward") {
                                studio.updatePart { p in
                                    if let i = p.marks.lastIndex(where: { $0.page == p.page }) { p.marks.remove(at: i) }
                                }
                            }.disabled(!part.marks.contains { $0.page == part.page })
                        }
                        GlyphButton("축소", "minus.magnifyingglass") { zoom = max(1, zoom - 0.25) }.disabled(zoom <= 1)
                        Button("\(Int(zoom * 100))%") { zoom = 1 }.buttonStyle(ActionStyle()).help("전체 페이지 보기")
                        GlyphButton("확대", "plus.magnifyingglass") { zoom = min(4, zoom + 0.25) }.disabled(zoom >= 4)
                    }
                }.scrollBounceBehavior(.basedOnSize)
                if let run = studio.playing, !run.plan.repeats && studio.following && !ink {
                    TimelineView(.animation(minimumInterval: 0.08)) { _ in
                        let bar = run.plan.location(run.elapsed).bar
                        Color.clear.frame(height: 0).onChange(of: bar, initial: true) { _, number in
                            if let page = part.page(for: number), page != part.page {
                                studio.updatePart { $0.page = page }
                            }
                        }
                    }
                }
            } else {
                ContentUnavailableView {
                    Label("악보를 펼쳐 보세요", systemImage: "book")
                } description: {
                    Text(studio.piece.map { "추가한 악보를 ‘\($0.title)’에 연결합니다." } ?? "PDF 또는 이미지로 가져와 필기하고 마디를 연결하세요.")
                } actions: {
                    Button("악보 가져오기") { importing = true }.buttonStyle(ActionStyle(primary: true)).disabled(importingNow)
                }
            }
        }.padding(.horizontal, 16).padding(.bottom, 8)
        .onChange(of: studio.library.lastPart) { _, _ in zoom = 1; ink = false }
        .fileImporter(isPresented: $importing, allowedContentTypes: [.pdf, .image]) { result in
            do {
                let url = try result.get()
                importingNow = true
                Task { await studio.addScore(url); importingNow = false }
            } catch { studio.message = error.localizedDescription }
        }
        .fileExporter(isPresented: $exporting, document: export, contentType: .pdf,
                      defaultFilename: (studio.part?.name ?? "악보") + " 필기") { result in
            if case .failure(let error) = result { studio.message = error.localizedDescription }
        }
        .confirmationDialog("저장된 악보와 필기를 삭제할까요?", isPresented: $remove, titleVisibility: .visible) {
            Button("악보 삭제", role: .destructive) { if let id = studio.part?.id { studio.deletePart(id) } }
        } message: { Text("가져오기 전의 원본 파일은 유지됩니다.") }
        .sheet(isPresented: $mapping) {
            VStack(alignment: .leading, spacing: 20) {
                Text("이 페이지의 첫 마디").font(.headline)
                Counter(label: "마디", value: $measure, bounds: 1...max(studio.length, 999))
                HStack {
                    Button("취소") { mapping = false }.buttonStyle(ActionStyle())
                    Button("해제") { studio.updatePart { $0.anchors.removeValue(forKey: $0.page) }; mapping = false }
                        .buttonStyle(ActionStyle())
                    Spacer()
                    Button("저장") {
                        mapping = false
                        studio.updatePart { try $0.map(measure, to: $0.page) }
                    }.buttonStyle(ActionStyle(primary: true))
                }
            }.padding(22).frame(minWidth: 290).presentationDetents([.medium])
        }
    }

    func turn(_ delta: Int) {
        studio.following = false
        studio.updatePart { $0.page += delta }
    }

    func link(_ song: Piece?) {
        let current = studio.part?.id
        studio.updatePart { $0.pieceID = song?.id }
        studio.select(song)
        studio.save { $0.lastPart = current }
    }
}
