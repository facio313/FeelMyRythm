import Foundation

// The development API uses a URLSession socket. On the SSO host the socket
// must be opened by the same isolated session that passed the central gate.
@MainActor
final class AppleWireSocket {
    private let id = UUID().uuidString
    private let native: URLSessionWebSocketTask?
    private weak var central: CentralSession?
    private let url: URL
    private var opening: Task<Void, Error>?
    private var closed: Int?
    var maximumMessageSize = 16 * 1024 * 1024 {
        didSet { native?.maximumMessageSize = maximumMessageSize }
    }
    struct Code { let rawValue: Int }
    var closeCode: Code { Code(rawValue: closed ?? native?.closeCode.rawValue ?? 0) }

    init(url: URL, native: URLSessionWebSocketTask?, central: CentralSession?) {
        self.url = url
        self.native = native
        self.central = central
        native?.maximumMessageSize = maximumMessageSize
    }

    func resume() {
        if let native { native.resume(); return }
        guard let central, opening == nil, closed == nil else { return }
        opening = Task { [id, url, maximumMessageSize] in
            try Task.checkCancellation()
            let opened = try await central.evaluate("""
                const socket = new WebSocket(target)
                const link = { socket, frames: [], waiting: null, end: 0, count: 0 }
                fmrSockets.set(key, link)
                return await new Promise(resolve => {
                  const deadline = setTimeout(() => { socket.close(); resolve(false) }, 15000)
                  socket.onopen = () => { clearTimeout(deadline); resolve(true) }
                  socket.onclose = e => {
                    clearTimeout(deadline)
                    link.end = e.code
                    resolve(false)
                    if (link.waiting) { link.waiting({code:e.code}); link.waiting = null }
                  }
                  socket.onmessage = e => {
                    if (typeof e.data !== 'string' || e.data.length + link.count > limit || link.frames.length > 256) {
                      socket.close(4001); return
                    }
                    if (link.waiting) { link.waiting({text:e.data}); link.waiting = null }
                    else { link.count += e.data.length; link.frames.push(e.data) }
                  }
                })
                """, ["key": id, "target": url.absoluteString, "limit": maximumMessageSize])
            guard opened as? Bool == true else { throw URLError(.cannotConnectToHost) }
        }
    }

    func send(_ message: URLSessionWebSocketTask.Message) async throws {
        if let native { try await native.send(message); return }
        try await opening?.value
        guard let central, closed == nil else { throw URLError(.notConnectedToInternet) }
        guard case .string(let text) = message else { throw URLError(.cannotParseResponse) }
        _ = try await central.evaluate("""
            const item = fmrSockets.get(key)
            if (!item || item.socket.readyState !== 1) throw new Error('Disconnected')
            item.socket.send(frame)
            return true
            """, ["key": id, "frame": text])
    }

    func send(_ message: URLSessionWebSocketTask.Message, completionHandler: @escaping (Error?) -> Void) {
        Task {
            do { try await send(message); completionHandler(nil) }
            catch { completionHandler(error) }
        }
    }

    func receive() async throws -> URLSessionWebSocketTask.Message {
        if let native { return try await native.receive() }
        try await opening?.value
        guard let central, closed == nil else { throw URLError(.networkConnectionLost) }
        let frame = try await central.evaluate("""
            const item = fmrSockets.get(key)
            if (!item) return {code:1006}
            if (item.frames.length) {
              const text = item.frames.shift()
              item.count -= text.length
              return {text}
            }
            if (item.end) return {code:item.end}
            return await new Promise(resolve => { item.waiting = resolve })
            """, ["key": id]) as? [String: Any]
        if let message = frame?["text"] as? String { return .string(message) }
        closed = frame?["code"] as? Int ?? 1006
        cancel()
        throw URLError(.networkConnectionLost)
    }

    func cancel(with code: URLSessionWebSocketTask.CloseCode = .goingAway, reason: Data? = nil) {
        if let native { native.cancel(with: code, reason: reason); return }
        if closed == nil { closed = code.rawValue }
        opening?.cancel()
        guard let central else { return }
        Task { [id] in
            _ = try? await central.evaluate("""
                const item = fmrSockets.get(key)
                if (item) { item.socket.close(); fmrSockets.delete(key) }
                return true
                """, ["key": id])
        }
    }
}
