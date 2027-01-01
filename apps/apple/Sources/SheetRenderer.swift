import SwiftUI
import PDFKit

#if os(macOS)
typealias NativeImage = NSImage
typealias NativeColor = NSColor
typealias InkPath = NSBezierPath
#else
typealias NativeImage = UIImage
typealias NativeColor = UIColor
typealias InkPath = UIBezierPath
#endif

enum SheetRenderer {
    static func inkColor(_ value: Int) -> Color {
        switch value {
        case 1: Color(red: 0.05, green: 0.32, blue: 0.85)
        case 2: .black
        default: Color(red: 0.85, green: 0.12, blue: 0.14)
        }
    }

    static func size(_ page: PDFPage) -> CGSize {
        let rect = page.bounds(for: .cropBox)
        return page.rotation % 180 == 0 ? rect.size : CGSize(width: rect.height, height: rect.width)
    }

    static func render(_ url: URL, page index: Int) throws -> NativeImage {
        guard let document = PDFDocument(url: url), let page = document.page(at: index) else {
            throw RehearsalError("악보 페이지를 불러오지 못했습니다.")
        }
        let bounds = size(page)
        guard bounds.width > 0, bounds.height > 0 else { throw RehearsalError("페이지 크기가 올바르지 않습니다.") }
        let factor = 2600 / max(bounds.width, bounds.height)
        return withExtendedLifetime(document) {
            page.thumbnail(of: CGSize(width: bounds.width * factor, height: bounds.height * factor), for: .cropBox)
        }
    }

    static func annotated(_ url: URL, _ part: Part) throws -> Data {
        guard let doc = PDFDocument(url: url) else { throw RehearsalError("악보를 열 수 없습니다.") }
        for mark in part.marks {
            guard let page = doc.page(at: mark.page), let ref = page.pageRef, !mark.points.isEmpty else {
                throw RehearsalError("필기 페이지를 찾지 못했습니다.")
            }
            let rect = page.bounds(for: .cropBox)
            let display = size(page)
            let inverse = ref.getDrawingTransform(.cropBox, rect: CGRect(origin: .zero, size: display),
                                                  rotate: 0, preserveAspectRatio: true).inverted()
            let line = InkPath()
            for (index, point) in mark.points.enumerated() {
                let raw = CGPoint(x: point.x * display.width, y: (1 - point.y) * display.height).applying(inverse)
                let local = CGPoint(x: raw.x - rect.minX, y: raw.y - rect.minY)
                if index == 0 { line.move(to: local) }
                else {
                    #if os(macOS)
                    line.line(to: local)
                    #else
                    line.addLine(to: local)
                    #endif
                }
            }
            let annotation = PDFAnnotation(bounds: rect, forType: .ink, withProperties: nil)
            annotation.color = NativeColor(inkColor(mark.color))
            let border = PDFBorder()
            border.lineWidth = display.width * 0.003
            annotation.border = border
            annotation.add(line)
            page.addAnnotation(annotation)
        }
        guard let bytes = doc.dataRepresentation() else { throw RehearsalError("필기를 담은 PDF를 만들지 못했습니다.") }
        return bytes
    }
}

struct SheetPage: View {
    @ObservedObject var studio: Studio
    let part: Part
    let ink: Bool
    let color: Int
    let zoom: CGFloat
    @State private var image: NativeImage?
    @State private var failure: String?
    @State private var stroke: [CGPoint] = []

    var body: some View {
        GeometryReader { geo in
            if let image {
                let ratio = image.size.width / max(1, image.size.height)
                let width = max(1, min(geo.size.width, geo.size.height * ratio)) * zoom
                let size = CGSize(width: width, height: width / max(0.01, ratio))
                ScrollView([.horizontal, .vertical]) {
                    ZStack {
                        #if os(macOS)
                        Image(nsImage: image).resizable()
                        #else
                        Image(uiImage: image).resizable()
                        #endif
                        Canvas { context, drawing in
                            for mark in part.marks where mark.page == part.page {
                                draw(mark.points, mark.color, in: &context, drawing)
                            }
                            draw(stroke, color, in: &context, drawing)
                        }
                        if ink {
                            #if os(iOS)
                            InkInput(sample: { append($0, size: size) }, finish: finishStroke, cancel: { stroke = [] })
                            #else
                            Color.clear.contentShape(Rectangle()).gesture(
                                DragGesture(minimumDistance: 0, coordinateSpace: .local)
                                    .onChanged { append($0.location, size: size) }
                                    .onEnded { _ in finishStroke() }
                            )
                            #endif
                        }
                    }.frame(width: size.width, height: size.height).background(.white)
                        .clipped().frame(minWidth: geo.size.width, minHeight: geo.size.height)
                        .accessibilityElement(children: .ignore)
                        .accessibilityLabel("\(part.name) \(part.page + 1)페이지")
                }.scrollDisabled(ink).id(part.page)
            } else if let failure {
                ContentUnavailableView(failure, systemImage: "doc.badge.ellipsis")
            } else { ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity) }
        }
        .task(id: part.page) {
            stroke = []
            image = nil
            failure = nil
            let file = studio.store.pdf(part.id), index = part.page
            do {
                let next = try await Task.detached { try SheetRenderer.render(file, page: index) }.value
                if !Task.isCancelled { image = next }
            } catch { if !Task.isCancelled { failure = error.localizedDescription } }
        }
        .onChange(of: ink) { _, _ in stroke = [] }
    }

    private func append(_ point: CGPoint, size: CGSize) {
        guard size.width > 0, size.height > 0 else { return }
        let p = CGPoint(x: min(1, max(0, point.x / size.width)), y: min(1, max(0, point.y / size.height)))
        if stroke.last != p { stroke.append(p) }
    }

    private func finishStroke() {
        guard !stroke.isEmpty else { return }
        if let first = stroke.first, stroke.count == 1 {
            stroke.append(CGPoint(x: first.x + (first.x < 0.999 ? 0.001 : -0.001), y: first.y))
        }
        let mark = Mark(page: part.page, points: stroke, color: color)
        if studio.part?.id == part.id && studio.part?.page == part.page {
            studio.updatePart { $0.marks.append(mark) }
        }
        stroke = []
    }

    private func draw(_ points: [CGPoint], _ color: Int, in context: inout GraphicsContext, _ size: CGSize) {
        guard !points.isEmpty else { return }
        var path = Path()
        for (i, p) in points.enumerated() {
            let target = CGPoint(x: p.x * size.width, y: p.y * size.height)
            if i == 0 { path.move(to: target) } else { path.addLine(to: target) }
        }
        context.stroke(path, with: .color(SheetRenderer.inkColor(color)),
                       style: StrokeStyle(lineWidth: size.width * 0.003, lineCap: .round, lineJoin: .round))
    }
}
